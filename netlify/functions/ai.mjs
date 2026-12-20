// Secure server-side Gemini proxy for NoteGraph.
// Zero npm dependencies — uses Web Request/Response, native fetch, and optional Supabase cache.
// Env vars (scope: Functions): GEMINI_API_KEY (required), GEMINI_MODEL (optional),
// SUPABASE_URL + SUPABASE_SERVICE_ROLE_KEY (optional persistent AI response cache).

const MAX_PROMPT_CHARS = 24000;
const MAX_IMAGE_BASE64_CHARS = 6_000_000; // ~4.5 MB decoded image
const UPSTREAM_TIMEOUT_MS = 25000;
const MEM_CACHE_LIMIT = 60;
const ALLOWED_MODELS = new Set([
  'gemini-3.5-flash-lite',
  'gemini-3.5-flash',
  'gemini-3.5-pro',
  'gemini-2.5-flash',
  'gemini-2.5-flash-lite',
  'gemini-2.5-pro'
]);

const DEFAULT_OCR_PROMPT = `Transcribe these study notes (typed or handwritten) into clean, structured Markdown.
- Use # and ## headings for units/topics.
- Format key definitions as "Term: concise explanation." so concept extraction works cleanly.
- Use standard Markdown tables for truth tables, comparisons, and K-maps.
- Use LaTeX ($...$ or $$...$$) for equations and boolean formulas.
- Flag any obvious arithmetic or typo from handwritten notes with a brief [Check: ...] note.
Return only the transcribed Markdown.`;

// Warm-instance in-memory LRU cache (zero latency, $0 repeat cost)
const memCache = new Map();

function json(body, status = 200, extraHeaders = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      ...extraHeaders
    }
  });
}

async function sha256Hex(input) {
  const buf = new TextEncoder().encode(input);
  const digest = await crypto.subtle.digest('SHA-256', buf);
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
}

function memGet(key) {
  if (!memCache.has(key)) return null;
  const val = memCache.get(key);
  memCache.delete(key);
  memCache.set(key, val);
  return val;
}

function memSet(key, val) {
  if (memCache.has(key)) memCache.delete(key);
  memCache.set(key, val);
  if (memCache.size > MEM_CACHE_LIMIT) {
    const oldest = memCache.keys().next().value;
    memCache.delete(oldest);
  }
}

async function readSupabaseCache(cacheKey) {
  const url = Netlify.env.get('SUPABASE_URL');
  const serviceKey = Netlify.env.get('SUPABASE_SERVICE_ROLE_KEY');
  if (!url || !serviceKey) return null;
  try {
    const res = await fetch(`${url}/rest/v1/ai_cache?cache_key=eq.${encodeURIComponent(cacheKey)}&select=response_text`, {
      headers: {
        apikey: serviceKey,
        Authorization: `Bearer ${serviceKey}`
      },
      signal: AbortSignal.timeout(3000)
    });
    if (!res.ok) return null;
    const rows = await res.json();
    return rows?.[0]?.response_text || null;
  } catch {
    return null;
  }
}

async function writeSupabaseCache(cacheKey, model, text) {
  const url = Netlify.env.get('SUPABASE_URL');
  const serviceKey = Netlify.env.get('SUPABASE_SERVICE_ROLE_KEY');
  if (!url || !serviceKey || !text) return;
  try {
    await fetch(`${url}/rest/v1/ai_cache`, {
      method: 'POST',
      headers: {
        apikey: serviceKey,
        Authorization: `Bearer ${serviceKey}`,
        'Content-Type': 'application/json',
        Prefer: 'resolution=merge-duplicates'
      },
      body: JSON.stringify({ cache_key: cacheKey, model, response_text: text }),
      signal: AbortSignal.timeout(3000)
    });
  } catch { /* non-blocking best effort */ }
}

function extractResponseText(data) {
  const parts = data?.candidates?.[0]?.content?.parts;
  if (!Array.isArray(parts)) return '';
  return parts
    .map((p) => (typeof p?.text === 'string' ? p.text : ''))
    .filter(Boolean)
    .join('\n')
    .trim();
}

export default async (req, context) => {
  const rawKey = Netlify.env.get('GEMINI_API_KEY') || '';
  const apiKey = rawKey.trim().replace(/^['"]+|['"]+$/g, '');
  const envModelRaw = (Netlify.env.get('GEMINI_MODEL') || 'gemini-3.5-flash-lite').trim();
  const defaultModel = ALLOWED_MODELS.has(envModelRaw) ? envModelRaw : 'gemini-3.5-flash-lite';

  // Free health check for client auto-detection ($0 Gemini cost)
  if (req.method === 'GET') {
    return json({
      ok: Boolean(apiKey),
      configured: Boolean(apiKey),
      mode: apiKey ? 'proxy' : 'unconfigured',
      model: defaultModel,
      ocr: Boolean(apiKey),
      rateLimitPerMin: 20
    }, apiKey ? 200 : 503);
  }

  if (req.method !== 'POST') {
    return json({ error: 'Method not allowed' }, 405);
  }

  if (!apiKey) {
    return json({ error: 'Server proxy not configured (missing GEMINI_API_KEY)' }, 503);
  }

  let payload;
  try {
    payload = await req.json();
  } catch {
    return json({ error: 'Invalid JSON body' }, 400);
  }

  const action = payload?.action === 'ocr' ? 'ocr' : 'generate';
  const requestedModel = typeof payload?.model === 'string' ? payload.model.trim() : '';
  const model = ALLOWED_MODELS.has(requestedModel) ? requestedModel : defaultModel;

  let contents;
  let temperature = 0.4;
  let cacheKey = null;

  if (action === 'ocr') {
    const mimeType = typeof payload?.mimeType === 'string' ? payload.mimeType : '';
    const data = typeof payload?.data === 'string' ? payload.data : '';
    if (!['image/png', 'image/jpeg', 'image/webp'].includes(mimeType)) {
      return json({ error: 'Unsupported image mimeType (use png, jpeg, or webp)' }, 400);
    }
    if (!data || data.length > MAX_IMAGE_BASE64_CHARS) {
      return json({ error: 'Image missing or exceeds size limit (~4.5 MB)' }, 413);
    }
    temperature = 0.1;
    contents = [
      {
        parts: [
          { text: DEFAULT_OCR_PROMPT },
          { inlineData: { mimeType, data } }
        ]
      }
    ];
  } else {
    const prompt = typeof payload?.prompt === 'string' ? payload.prompt.trim() : '';
    if (!prompt) {
      return json({ error: 'Missing prompt' }, 400);
    }
    if (prompt.length > MAX_PROMPT_CHARS) {
      return json({ error: `Prompt exceeds ${MAX_PROMPT_CHARS} character limit` }, 413);
    }
    contents = [{ parts: [{ text: prompt }] }];
    cacheKey = await sha256Hex(`${model}::${prompt}`);

    // Check warm memory cache first, then optional Supabase cache
    const memHit = memGet(cacheKey);
    if (memHit) {
      return json({ text: memHit, model, action, cached: 'memory' });
    }
    const dbHit = await readSupabaseCache(cacheKey);
    if (dbHit) {
      memSet(cacheKey, dbHit);
      return json({ text: dbHit, model, action, cached: 'db' });
    }
  }

  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`;

  try {
    const upstream = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-goog-api-key': apiKey
      },
      body: JSON.stringify({
        contents,
        generationConfig: { temperature }
      }),
      signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS)
    });

    if (!upstream.ok) {
      const errText = await upstream.text().catch(() => '');
      const status = upstream.status === 429 ? 429 : 502;
      return json(
        { error: `Upstream Gemini error (${upstream.status})`, detail: errText.slice(0, 1500) },
        status
      );
    }

    const data = await upstream.json();
    const text = extractResponseText(data);
    if (!text) {
      return json({ error: 'Empty response from Gemini API' }, 502);
    }

    if (cacheKey) {
      memSet(cacheKey, text);
      if (context && typeof context.waitUntil === 'function') {
        context.waitUntil(writeSupabaseCache(cacheKey, model, text));
      }
    }

    return json({ text, model, action, cached: false });
  } catch (err) {
    const isTimeout = err?.name === 'TimeoutError' || err?.name === 'AbortError';
    return json(
      {
        error: isTimeout ? 'Gemini request timed out' : 'Failed to reach Gemini API',
        detail: String(err?.message || err)
      },
      isTimeout ? 504 : 502
    );
  }
};

export const config = {
  path: '/api/ai',
  method: ['GET', 'POST'],
  rateLimit: {
    action: 'rate_limit',
    aggregateBy: ['ip'],
    windowSize: 60,
    windowLimit: 20
  }
};
