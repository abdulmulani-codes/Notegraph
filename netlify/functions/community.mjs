// Optional Community Library & Shared Exam Papers API (Supabase-backed).
// Zero npm dependencies — uses Supabase PostgREST over native fetch.
// Gracefully reports { configured: false } until SUPABASE_URL + SUPABASE_ANON_KEY are set.

const MAX_NOTE_CHARS = 50000;
const MAX_PAPER_BYTES = 120000;

function json(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff'
    }
  });
}

function makeSlug() {
  const bytes = new Uint8Array(6);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

export default async (req) => {
  const supabaseUrl = Netlify.env.get('SUPABASE_URL');
  const anonKey = Netlify.env.get('SUPABASE_ANON_KEY');
  const configured = Boolean(supabaseUrl && anonKey);

  if (req.method === 'GET') {
    const url = new URL(req.url);
    const kind = url.searchParams.get('kind') || 'status';
    if (!configured) {
      return json({ ok: false, configured: false, message: 'Community sync not configured yet' }, 200);
    }

    if (kind === 'paper') {
      const slug = (url.searchParams.get('slug') || '').trim();
      if (!/^[a-f0-9]{8,24}$/i.test(slug)) return json({ error: 'Invalid slug' }, 400);
      const res = await fetch(`${supabaseUrl}/rest/v1/shared_papers?slug=eq.${encodeURIComponent(slug)}&select=slug,blueprint_id,title,paper_json,created_at`, {
        headers: { apikey: anonKey, Authorization: `Bearer ${anonKey}` },
        signal: AbortSignal.timeout(5000)
      });
      if (!res.ok) return json({ error: 'Database lookup failed' }, 502);
      const rows = await res.json();
      if (!rows?.length) return json({ error: 'Shared paper not found' }, 404);
      return json({ ok: true, paper: rows[0] });
    }

    if (kind === 'notes') {
      const q = (url.searchParams.get('q') || '').trim();
      const subject = (url.searchParams.get('subject') || '').trim();
      const filters = [
        'visibility=eq.public',
        'moderation_status=eq.approved',
        'select=id,title,subject,unit,upvotes,content,updated_at',
        'order=upvotes.desc,updated_at.desc',
        'limit=12'
      ];
      if (subject) filters.push(`subject=ilike.${encodeURIComponent('*' + subject + '*')}`);
      if (q) filters.push(`title=ilike.${encodeURIComponent('*' + q + '*')}`);
      const res = await fetch(`${supabaseUrl}/rest/v1/community_notes?${filters.join('&')}`, {
        headers: { apikey: anonKey, Authorization: `Bearer ${anonKey}` },
        signal: AbortSignal.timeout(5000)
      });
      if (!res.ok) return json({ error: 'Database lookup failed' }, 502);
      return json({ ok: true, notes: await res.json() });
    }

    return json({ ok: true, configured: true });
  }

  if (req.method === 'POST') {
    if (!configured) {
      return json({ error: 'Community sync not configured (set SUPABASE_URL & SUPABASE_ANON_KEY)' }, 503);
    }

    let payload;
    try {
      payload = await req.json();
    } catch {
      return json({ error: 'Invalid JSON body' }, 400);
    }

    // Require authenticated Supabase user token for all writes
    const authHeader = req.headers.get('authorization') || '';
    if (!authHeader.startsWith('Bearer ') || authHeader.length < 24) {
      return json({ error: 'Authentication required (missing Bearer token)' }, 401);
    }

    // Resolve verified user ID from Supabase Auth
    const userRes = await fetch(`${supabaseUrl}/auth/v1/user`, {
      headers: { apikey: anonKey, Authorization: authHeader },
      signal: AbortSignal.timeout(4000)
    });
    if (!userRes.ok) return json({ error: 'Invalid or expired auth token' }, 401);
    const user = await userRes.json();
    if (!user?.id) return json({ error: 'Unable to resolve user identity' }, 401);

    const kind = payload?.kind;

    if (kind === 'publish_paper') {
      const paper = payload?.paper;
      const serialized = JSON.stringify(paper || {});
      if (!paper || !Array.isArray(paper.questions) || serialized.length > MAX_PAPER_BYTES) {
        return json({ error: 'Invalid or oversized paper payload' }, 400);
      }
      const slug = makeSlug();
      const res = await fetch(`${supabaseUrl}/rest/v1/shared_papers`, {
        method: 'POST',
        headers: {
          apikey: anonKey,
          Authorization: authHeader,
          'Content-Type': 'application/json',
          Prefer: 'return=representation'
        },
        body: JSON.stringify({
          slug,
          owner_id: user.id,
          blueprint_id: String(paper.blueprintId || 'custom').slice(0, 40),
          title: String(paper.blueprint?.name || 'Mock Paper').slice(0, 120),
          paper_json: paper
        }),
        signal: AbortSignal.timeout(5000)
      });
      if (!res.ok) return json({ error: 'Could not publish paper' }, 502);
      return json({ ok: true, slug, sharePath: `/?paper=${slug}` }, 201);
    }

    if (kind === 'contribute_note') {
      const title = String(payload?.title || '').trim().slice(0, 140);
      const subject = String(payload?.subject || 'General').trim().slice(0, 80);
      const unit = String(payload?.unit || '').trim().slice(0, 60);
      const content = String(payload?.content || '').trim();
      if (!title || content.length < 40 || content.length > MAX_NOTE_CHARS) {
        return json({ error: 'Note must have a title and 40–50,000 characters' }, 400);
      }
      const res = await fetch(`${supabaseUrl}/rest/v1/community_notes`, {
        method: 'POST',
        headers: {
          apikey: anonKey,
          Authorization: authHeader,
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({
          id: 'cn_' + makeSlug(),
          owner_id: user.id,
          title,
          subject,
          unit,
          content,
          visibility: 'public',
          moderation_status: 'pending',
          upvotes: 0
        }),
        signal: AbortSignal.timeout(5000)
      });
      if (!res.ok) return json({ error: 'Could not submit community note' }, 502);
      return json({ ok: true, moderation_status: 'pending' }, 201);
    }

    return json({ error: 'Unsupported action' }, 400);
  }

  return json({ error: 'Method not allowed' }, 405);
};

export const config = {
  path: '/api/community',
  method: ['GET', 'POST'],
  rateLimit: {
    action: 'rate_limit',
    aggregateBy: ['ip'],
    windowSize: 60,
    windowLimit: 30
  }
};
