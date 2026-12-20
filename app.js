(() => {
  'use strict';

  const STORAGE_KEY = 'notegraph_mvp_v1';
  const THEME_KEY = 'notegraph_theme_v1';
  const AI_CACHE_KEY = 'notegraph_ai_cache_v1';
  const PDFJS_CDN = 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/4.4.168/pdf.min.mjs';
  const MAX_OCR_PAGES = 5;

  const STOPWORDS = new Set([
    'the','be','to','of','and','a','in','that','have','i','it','for','not','on','with','he','as','you',
    'do','at','this','but','his','by','from','they','we','say','her','she','or','an','will','my','one',
    'all','would','there','their','what','so','up','out','if','about','who','get','which','go','me',
    'when','make','can','like','time','no','just','him','know','take','into','your','some','could',
    'them','see','other','than','then','now','only','come','its','over','also','after','use','two',
    'how','our','work','first','well','way','even','new','want','because','any','these','most','us',
    'is','are','was','were','been','being','has','had','does','did','more','very','each','such','may',
    'both','many','much','through','between','during','before','where','while','without','within',
    'using','used','often','usually','helps','help','makes','called','known','form','forms',
    'part','parts','types','type','example','examples','including','include','includes','based','since',
    'thus','however','therefore','instead','though','although','still','must','should','might','needs',
    'need','allow','allows','keep','keeps','lead','leads','become','becomes','another','same'
  ]);

  const EMPTY_STATES = {
    quiz: '<div class="empty-state"><p>Add notes to generate adaptive questions straight from your material.</p></div>',
    debate: '<div class="empty-state"><p>Load notes to start a teach-back challenge.</p></div>',
    exam: '<div class="empty-state"><p>Pick an exam pattern (SPPU, UPSC, CBSE 10th/12th, JEE/NEET) and click <strong>Generate Paper</strong> to build a mock questionnaire.</p></div>'
  };

  const SAMPLES = {
    neural: {
      title: 'Neural Networks Basics',
      content: `# Neural Networks Basics

Neural networks learn patterns from data by adjusting numerical weights across interconnected layers of neurons.

## Architecture
Input Layer: The input layer receives raw features such as pixels, words, or sensor readings without transforming them.
Hidden Layers: Hidden layers apply weighted sums followed by non-linear activation functions so the network can model complex relationships.
Output Layer: The output layer converts the final representation into a prediction, such as class probabilities or a continuous number.
Activation Function: Non-linear functions like ReLU and Sigmoid allow neural networks to learn curved decision boundaries instead of collapsing into a single linear equation.

## Training & Optimization
Loss Function: The loss function measures how far the network's prediction is from the true target value.
Backpropagation: Backpropagation computes the gradient of the loss function with respect to every weight using the chain rule of calculus.
Gradient Descent: Gradient descent updates each weight in the opposite direction of its gradient scaled by the learning rate to minimize loss.
Learning Rate: If the learning rate is too high, training overshoots the minimum and diverges; if it is too low, convergence becomes painfully slow.

## Generalization
Overfitting: Overfitting happens when a model memorizes noise in the training set and performs poorly on unseen validation data.
Regularization: Regularization techniques like dropout and weight decay penalize overly complex weights to reduce overfitting and improve generalization.
Batch Normalization: Batch normalization stabilizes layer activations during training, enabling higher learning rates and faster convergence.`
    },
    history: {
      title: 'Fall of the Roman Republic',
      content: `# Fall of the Roman Republic

The Roman Republic collapsed over roughly a century of social inequality, military privatization, and escalating political violence.

## Social & Economic Strain
Latifundia: Wealthy senators bought up small family farms to build massive slave-worked estates called latifundia, displacing rural citizens into Rome.
Gracchi Brothers: Tiberius and Gaius Gracchus pushed land reform to redistribute public land to poor veterans, breaking unwritten norms and ending in their assassinations by conservative rivals.
Populares and Optimates: Roman politics polarized between populares who appealed directly to citizen assemblies and optimates who defended the traditional authority of the Senate.

## Military Transformation
Marian Reforms: Gaius Marius abolished property requirements for army enlistment, creating professional legions loyal to their general rather than to the Republic.
Client Armies: Because soldiers depended on their commanders for land and retirement bonuses, generals like Sulla and Julius Caesar gained the leverage to march armies on Rome.

## Constitutional Breakdown
First Triumvirate: Julius Caesar, Pompey, and Crassus formed an informal alliance called the First Triumvirate to bypass Senate opposition through shared wealth, fame, and military power.
Crossing the Rubicon: When ordered to disband his legions, Caesar crossed the Rubicon river in 49 BCE, igniting a civil war and eventually securing appointment as dictator for life.
Augustan Principate: After Caesar's assassination and the defeat of Mark Antony and Cleopatra, Octavian became Augustus and preserved republican titles while consolidating real military and fiscal power under the Principate.`
    }
  };

  // --- App State ---
  let state = loadState();
  let graph = { nodes: [], edges: [], nodeMap: new Map() };
  let chunks = [];
  let selectedNodeId = null;
  let currentQuiz = null;
  let currentDebate = null;
  let currentExam = null;
  let dragState = null;
  let proxyState = 'unknown'; // 'unknown' | 'live' | 'unavailable'
  let pdfJsPromise = null;

  // --- DOM Helpers ---
  const $ = (id) => document.getElementById(id);

  function escapeHtml(str) {
    return String(str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function stemWord(w) {
    if (w.length > 4 && w.endsWith('ies')) return w.slice(0, -3) + 'y';
    if (w.length > 4 && (w.endsWith('ches') || w.endsWith('shes') || w.endsWith('xes'))) return w.slice(0, -2);
    if (w.length > 3 && w.endsWith('s') && !w.endsWith('ss')) return w.slice(0, -1);
    return w;
  }

  function tokenize(text) {
    // Split hyphenated terms so "flip-flop", "flip flop", and "flip flops" all match
    return (String(text).toLowerCase().match(/[a-z0-9]+/g) || [])
      .filter(t => !STOPWORDS.has(t) && t.length > 1)
      .map(stemWord);
  }

  function titleCase(str) {
    return str.replace(/\b[a-z]/g, c => c.toUpperCase());
  }

  function loadState() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        return {
          sources: Array.isArray(parsed.sources) ? parsed.sources : [],
          mastery: parsed.mastery && typeof parsed.mastery === 'object' ? parsed.mastery : {},
          streak: Number.isFinite(parsed.streak) ? parsed.streak : 0,
          geminiKey: typeof parsed.geminiKey === 'string' ? parsed.geminiKey : '',
          geminiModel: typeof parsed.geminiModel === 'string' && parsed.geminiModel ? parsed.geminiModel : 'gemini-3.5-flash-lite'
        };
      }
    } catch (_) { /* ignore corrupt storage */ }
    return {
      sources: [],
      mastery: {},
      streak: 0,
      geminiKey: '',
      geminiModel: 'gemini-3.5-flash-lite'
    };
  }

  function saveState() {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
    } catch (_) { /* quota or private mode */ }
  }

  function uid() {
    return 'id_' + Math.random().toString(36).slice(2, 9) + Date.now().toString(36).slice(-4);
  }

  // --- Note Parsing & Concept Graph ---
  function rebuildKnowledge() {
    chunks = [];
    const conceptStats = new Map(); // id -> { id, label, count, snippets[], sources: Set, definitions: [] }
    const docFreq = new Map();
    const allTermCounts = new Map();

    for (const src of state.sources) {
      const lines = src.content.split(/\r?\n/);
      let heading = '';
      lines.forEach((rawLine, idx) => {
        const line = rawLine.trim();
        if (!line) return;
        if (/^#{1,4}\s+/.test(line)) {
          heading = line.replace(/^#{1,4}\s+/, '').trim();
          return;
        }
        // Split long paragraphs into sentences
        const sentences = line.match(/[^.!?]+[.!?]?/g) || [line];
        for (const s of sentences) {
          const text = s.trim();
          if (text.length < 18) continue;
          const terms = tokenize(text);
          const chunk = {
            id: `${src.id}:${idx + 1}:${chunks.length}`,
            sourceId: src.id,
            sourceTitle: src.title,
            line: idx + 1,
            heading,
            text,
            terms,
            termSet: new Set(terms)
          };
          chunks.push(chunk);

          // Count unique terms per chunk for IDF
          for (const t of chunk.termSet) {
            docFreq.set(t, (docFreq.get(t) || 0) + 1);
          }
          for (const t of terms) {
            allTermCounts.set(t, (allTermCounts.get(t) || 0) + 1);
          }
        }
      });

      // Extract explicit definitions like "Term: description" or "**Term**: description"
      lines.forEach((rawLine, idx) => {
        const m = rawLine.trim().match(/^(?:\*\*|[-*]\s*\*\*|[-*]\s*)?([A-Za-z][A-Za-z0-9 '&/-]{2,34})(?:\*\*)?\s*:\s+(.{20,})$/);
        if (!m) return;
        const label = m[1].trim().replace(/\s+/g, ' ');
        const defText = m[2].trim();
        const key = label.toLowerCase();
        if (key.split(' ').length > 4) return;
        if (!conceptStats.has(key)) {
          conceptStats.set(key, {
            id: key,
            label: label[0] === label[0].toLowerCase() ? titleCase(label) : label,
            score: 8,
            snippets: [],
            sources: new Set(),
            definitions: [],
            chunkIds: new Set()
          });
        }
        const entry = conceptStats.get(key);
        entry.score += 4;
        entry.sources.add(src.title);
        entry.definitions.push({ text: defText, sourceTitle: src.title, line: idx + 1, fullLine: `${label}: ${defText}` });
      });
    }

    // Also pull top TF-IDF terms if we have fewer than 12 explicit concepts
    if (conceptStats.size < 14 && chunks.length > 0) {
      const N = chunks.length;
      const scoredTerms = [];
      for (const [term, count] of allTermCounts.entries()) {
        if (count < 2 && chunks.length > 6) continue;
        const df = docFreq.get(term) || 1;
        const tfidf = count * (Math.log((N + 1) / (df + 1)) + 1);
        scoredTerms.push({ term, count, tfidf });
      }
      scoredTerms.sort((a, b) => b.tfidf - a.tfidf);
      for (const item of scoredTerms) {
        if (conceptStats.size >= 16) break;
        if (conceptStats.has(item.term)) continue;
        // Skip if already part of an existing concept label
        const covered = Array.from(conceptStats.keys()).some(k => k.includes(item.term));
        if (covered) continue;
        conceptStats.set(item.term, {
          id: item.term,
          label: titleCase(item.term),
          score: item.tfidf,
          snippets: [],
          sources: new Set(),
          definitions: [],
          chunkIds: new Set()
        });
      }
    }

    // Match chunks to concepts
    const concepts = Array.from(conceptStats.values())
      .sort((a, b) => b.score - a.score)
      .slice(0, 18);

    const nodeMap = new Map();
    for (const c of concepts) {
      const words = tokenize(c.id);
      for (const ch of chunks) {
        const lower = ch.text.toLowerCase();
        const matches = lower.includes(c.id) || (words.length > 0 && words.every(w => ch.termSet.has(w)));
        if (matches) {
          c.chunkIds.add(ch.id);
          c.sources.add(ch.sourceTitle);
          if (c.snippets.length < 4 && !c.snippets.some(s => s.text === ch.text)) {
            c.snippets.push({
              text: ch.text,
              sourceTitle: ch.sourceTitle,
              line: ch.line
            });
          }
        }
      }
      // Remove totally unmentioned concepts unless they have a definition
      if (c.snippets.length === 0 && c.definitions.length > 0) {
        const d = c.definitions[0];
        c.snippets.push({ text: d.fullLine, sourceTitle: d.sourceTitle, line: d.line });
      }
      nodeMap.set(c.id, c);
    }

    // Build edges from co-occurrence in same chunk or mentioning each other in definitions
    const edges = [];
    const edgeSeen = new Set();
    for (let i = 0; i < concepts.length; i++) {
      for (let j = i + 1; j < concepts.length; j++) {
        const a = concepts[i];
        const b = concepts[j];
        let weight = 0;
        for (const cid of a.chunkIds) {
          if (b.chunkIds.has(cid)) weight += 2;
        }
        const aText = a.snippets.map(s => s.text.toLowerCase()).join(' ');
        const bText = b.snippets.map(s => s.text.toLowerCase()).join(' ');
        if (aText.includes(b.id)) weight += 2;
        if (bText.includes(a.id)) weight += 2;
        if (weight > 0) {
          const key = `${a.id}||${b.id}`;
          if (!edgeSeen.has(key)) {
            edgeSeen.add(key);
            edges.push({ source: a.id, target: b.id, weight });
          }
        }
      }
    }

    // Ensure graph looks connected even if definitions are isolated (connect sequential concepts in same source softly)
    for (const src of state.sources) {
      const inSrc = concepts.filter(c => c.sources.has(src.title));
      for (let i = 0; i < inSrc.length - 1; i++) {
        const a = inSrc[i];
        const b = inSrc[i + 1];
        const connected = edges.some(e =>
          (e.source === a.id && e.target === b.id) || (e.source === b.id && e.target === a.id)
        );
        if (!connected && edges.length < concepts.length * 2) {
          edges.push({ source: a.id, target: b.id, weight: 0.6, weak: true });
        }
      }
    }

    // Preserve previous positions where possible
    const prevMap = graph.nodeMap || new Map();
    const svg = $('graph-svg');
    const w = svg.clientWidth || 560;
    const h = svg.clientHeight || 420;
    const cx = w / 2;
    const cy = h / 2;
    const r = Math.min(w, h) * 0.34;

    concepts.forEach((c, idx) => {
      const prev = prevMap.get(c.id);
      if (prev && Number.isFinite(prev.x) && Number.isFinite(prev.y)) {
        c.x = prev.x;
        c.y = prev.y;
      } else {
        const angle = (idx / Math.max(1, concepts.length)) * Math.PI * 2;
        c.x = cx + Math.cos(angle) * r * (0.7 + (idx % 3) * 0.16);
        c.y = cy + Math.sin(angle) * r * (0.7 + (idx % 3) * 0.16);
      }
      c.vx = 0;
      c.vy = 0;
      c.radius = Math.min(26, Math.max(14, 12 + c.snippets.length * 2.4 + c.definitions.length * 2));
    });

    graph = { nodes: concepts, edges, nodeMap };
    runForceLayout(120);
    renderAll();
  }

  function runForceLayout(iterations = 100) {
    const svg = $('graph-svg');
    const w = svg.clientWidth || 560;
    const h = svg.clientHeight || 420;
    const nodes = graph.nodes;
    const edges = graph.edges;
    if (nodes.length === 0) return;

    const pad = 48;
    for (let it = 0; it < iterations; it++) {
      // Repulsion
      for (let i = 0; i < nodes.length; i++) {
        for (let j = i + 1; j < nodes.length; j++) {
          const a = nodes[i];
          const b = nodes[j];
          let dx = b.x - a.x;
          let dy = b.y - a.y;
          let dist = Math.hypot(dx, dy) || 0.1;
          const minDist = 115;
          if (dist < minDist * 2.4) {
            const force = (minDist * minDist) / (dist * dist) * 1.4;
            const fx = (dx / dist) * force;
            const fy = (dy / dist) * force;
            a.vx -= fx;
            a.vy -= fy;
            b.vx += fx;
            b.vy += fy;
          }
        }
      }

      // Edge attraction
      for (const e of edges) {
        const a = graph.nodeMap.get(e.source);
        const b = graph.nodeMap.get(e.target);
        if (!a || !b) continue;
        const dx = b.x - a.x;
        const dy = b.y - a.y;
        const dist = Math.hypot(dx, dy) || 0.1;
        const ideal = e.weak ? 145 : 105;
        const k = e.weak ? 0.015 : 0.04;
        const f = (dist - ideal) * k;
        const fx = (dx / dist) * f;
        const fy = (dy / dist) * f;
        a.vx += fx;
        a.vy += fy;
        b.vx -= fx;
        b.vy -= fy;
      }

      // Gentle gravity to center
      for (const n of nodes) {
        n.vx += (w / 2 - n.x) * 0.012;
        n.vy += (h / 2 - n.y) * 0.012;
        n.vx *= 0.78;
        n.vy *= 0.78;
        n.x = Math.max(pad, Math.min(w - pad, n.x + n.vx));
        n.y = Math.max(pad, Math.min(h - pad, n.y + n.vy));
      }
    }
  }

  // --- Mastery Helpers (theme-aware CSS colors) ---
  function getThemeColor(cssVar, fallback) {
    try {
      const val = getComputedStyle(document.documentElement).getPropertyValue(cssVar).trim();
      if (val) return val;
    } catch { /* ignore */ }
    return fallback;
  }

  function applyTheme(name) {
    const next = ['paper', 'sage', 'night'].includes(name) ? name : 'paper';
    document.documentElement.setAttribute('data-theme', next);
    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta) {
      meta.setAttribute('content', next === 'night' ? '#0f172a' : (next === 'sage' ? '#eef4f0' : '#f6f3ec'));
    }
    try { localStorage.setItem(THEME_KEY, next); } catch { /* ignore */ }
    document.querySelectorAll('[data-theme-pick]').forEach(btn => {
      btn.classList.toggle('active', btn.dataset.themePick === next);
    });
    if (graph.nodes.length > 0) renderGraph();
  }

  function getMasteryInfo(conceptId) {
    const rec = state.mastery[conceptId];
    if (!rec || rec.attempts === 0) {
      return { status: 'untested', label: 'New', color: getThemeColor('--untested', '#64748b'), pct: null, attempts: 0, correct: 0 };
    }
    const pct = Math.round((rec.correct / rec.attempts) * 100);
    if (pct < 50 || (rec.lastScore !== undefined && rec.lastScore < 45)) {
      return { status: 'weak', label: 'Blind spot', color: getThemeColor('--rose', '#e11d48'), pct, attempts: rec.attempts, correct: rec.correct };
    }
    if (pct < 80) {
      return { status: 'learning', label: 'Shaky', color: getThemeColor('--amber', '#d97706'), pct, attempts: rec.attempts, correct: rec.correct };
    }
    return { status: 'strong', label: 'Mastered', color: getThemeColor('--teal', '#0d9488'), pct, attempts: rec.attempts, correct: rec.correct };
  }

  function recordMastery(conceptId, scoreFraction, isQuiz = true) {
    if (!state.mastery[conceptId]) {
      state.mastery[conceptId] = { attempts: 0, correct: 0, lastScore: 0 };
    }
    const rec = state.mastery[conceptId];
    rec.attempts += 1;
    rec.correct += scoreFraction;
    rec.lastScore = Math.round(scoreFraction * 100);

    if (isQuiz) {
      if (scoreFraction >= 0.75) state.streak += 1;
      else state.streak = 0;
    }
    saveState();
    renderStats();
    renderGraph();
    if (selectedNodeId === conceptId) renderInspector(conceptId);
  }

  // --- Rendering ---
  function renderAll() {
    renderStats();
    renderSources();
    renderGraph();
    renderAiBadge();
    if (selectedNodeId && graph.nodeMap.has(selectedNodeId)) {
      renderInspector(selectedNodeId);
    } else {
      selectedNodeId = null;
      $('node-inspector').classList.add('hidden');
    }
  }

  function renderAiBadge() {
    const badge = $('ai-mode-badge');
    if (proxyState === 'live') {
      badge.textContent = 'Proxy Live';
      badge.className = 'ai-badge live';
    } else if (state.geminiKey) {
      badge.textContent = 'Gemini BYOK';
      badge.className = 'ai-badge live';
    } else {
      badge.textContent = 'Local Engine';
      badge.className = 'ai-badge offline';
    }
  }

  function hasAiAccess() {
    return proxyState === 'live' || Boolean(state.geminiKey);
  }

  function setSourceStatus(msg, kind = '') {
    const el = $('source-status');
    if (!el) return;
    if (!msg) {
      el.className = 'source-status hidden';
      el.textContent = '';
      return;
    }
    el.className = `source-status ${kind}`.trim();
    el.textContent = msg;
  }

  function hashKey(str) {
    let h = 2166136261;
    for (let i = 0; i < str.length; i++) {
      h ^= str.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    return 'c_' + (h >>> 0).toString(36);
  }

  function readAiCache() {
    try { return JSON.parse(localStorage.getItem(AI_CACHE_KEY) || '{}') || {}; }
    catch { return {}; }
  }

  function writeAiCache(key, text) {
    try {
      const cache = readAiCache();
      cache[key] = text;
      const keys = Object.keys(cache);
      if (keys.length > 40) delete cache[keys[0]];
      localStorage.setItem(AI_CACHE_KEY, JSON.stringify(cache));
    } catch { /* ignore quota */ }
  }

  function renderRichText(raw) {
    const lines = String(raw || '').split(/\r?\n/);
    const out = [];
    let i = 0;
    const inline = (s) => escapeHtml(s)
      .replace(/`([^`]+)`/g, '<code>$1</code>')
      .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');

    while (i < lines.length) {
      // Markdown table block (header + separator + rows)
      if (lines[i].includes('|') && i + 1 < lines.length && /^\s*\|?[\s:-]+\|[\s|:-]+\|?\s*$/.test(lines[i + 1])) {
        const parseRow = (r) => r.trim().replace(/^\||\|$/g, '').split('|').map(c => inline(c.trim()));
        const headers = parseRow(lines[i]);
        i += 2;
        const rows = [];
        while (i < lines.length && lines[i].includes('|') && lines[i].trim()) {
          rows.push(parseRow(lines[i]));
          i++;
        }
        out.push(`<div class="rich-table-wrap"><table class="rich-table"><thead><tr>${headers.map(h => `<th>${h}</th>`).join('')}</tr></thead><tbody>${rows.map(r => `<tr>${r.map(c => `<td>${c}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`);
        continue;
      }
      // Markdown bullet list block
      if (/^\s*[-*]\s+/.test(lines[i])) {
        const items = [];
        while (i < lines.length && /^\s*[-*]\s+/.test(lines[i])) {
          items.push(`<li>${inline(lines[i].replace(/^\s*[-*]\s+/, ''))}</li>`);
          i++;
        }
        out.push(`<ul>${items.join('')}</ul>`);
        continue;
      }
      const line = lines[i];
      if (!line.trim()) {
        out.push('');
      } else if (/^###\s+/.test(line)) {
        out.push(`<h4>${inline(line.replace(/^###\s+/, ''))}</h4>`);
      } else if (/^#{1,2}\s+/.test(line)) {
        out.push(`<h3>${inline(line.replace(/^#{1,2}\s+/, ''))}</h3>`);
      } else {
        out.push(`<p>${inline(line)}</p>`);
      }
      i++;
    }
    return `<div class="rich-text">${out.join('')}</div>`;
  }

  async function probeProxyHealth() {
    if (!location.protocol.startsWith('http')) return;
    try {
      const res = await fetch('/api/ai', { method: 'GET', signal: AbortSignal.timeout(2500) });
      if (res.ok) {
        const info = await res.json();
        if (info?.ok) {
          proxyState = 'live';
          renderAiBadge();
        }
      } else if (res.status === 404 || res.status === 503) {
        proxyState = 'unavailable';
      }
    } catch {
      proxyState = 'unavailable';
    }
  }

  function typesetMath(el) {
    if (!el || typeof window.renderMathInElement !== 'function') return;
    try {
      window.renderMathInElement(el, {
        delimiters: [
          { left: '$$', right: '$$', display: true },
          { left: '$', right: '$', display: false }
        ],
        throwOnError: false
      });
    } catch { /* KaTeX optional */ }
  }

  function renderStats() {
    const total = graph.nodes.length;
    let sum = 0;
    let tested = 0;
    let blindspots = 0;
    for (const n of graph.nodes) {
      const m = getMasteryInfo(n.id);
      if (m.pct !== null) {
        sum += m.pct;
        tested += 1;
      }
      if (m.status === 'weak') blindspots += 1;
    }
    const masteryPct = tested > 0 ? Math.round(sum / total) : 0;
    $('stat-mastery').textContent = `${masteryPct}%`;
    $('stat-blindspots').textContent = String(blindspots);
    $('stat-streak').textContent = String(state.streak);
  }

  function renderSources() {
    const list = $('source-list');
    if (state.sources.length === 0) {
      list.innerHTML = `<div class="muted tiny" style="padding:12px 2px;text-align:center;">No notes yet. Drop a file or click a sample above.</div>`;
      return;
    }
    list.innerHTML = state.sources.map(src => {
      const words = src.content.trim().split(/\s+/).filter(Boolean).length;
      const preview = src.content.replace(/^#+\s*/gm, '').slice(0, 120);
      return `
        <article class="source-card">
          <div class="source-card-top">
            <span class="source-title">${escapeHtml(src.title)}</span>
            <button class="icon-btn" data-remove-src="${escapeHtml(src.id)}" title="Remove source" aria-label="Remove ${escapeHtml(src.title)}" type="button">&times;</button>
          </div>
          <span class="source-meta">${words} words</span>
          <div class="source-preview">${escapeHtml(preview)}</div>
        </article>
      `;
    }).join('');
  }

  function renderGraph() {
    const svg = $('graph-svg');
    const empty = $('graph-empty');
    if (graph.nodes.length === 0) {
      svg.innerHTML = '';
      empty.classList.remove('hidden');
      return;
    }
    empty.classList.add('hidden');

    const neighborSet = new Set();
    if (selectedNodeId) {
      neighborSet.add(selectedNodeId);
      for (const e of graph.edges) {
        if (e.source === selectedNodeId) neighborSet.add(e.target);
        if (e.target === selectedNodeId) neighborSet.add(e.source);
      }
    }

    const edgesMarkup = graph.edges.map(e => {
      const a = graph.nodeMap.get(e.source);
      const b = graph.nodeMap.get(e.target);
      if (!a || !b) return '';
      const hl = selectedNodeId && (e.source === selectedNodeId || e.target === selectedNodeId);
      const dash = e.weak ? 'stroke-dasharray="4 4"' : '';
      const sw = Math.min(3.2, 1 + (e.weight || 1) * 0.45);
      return `<line class="graph-edge ${hl ? 'highlighted' : ''}" x1="${a.x.toFixed(1)}" y1="${a.y.toFixed(1)}" x2="${b.x.toFixed(1)}" y2="${b.y.toFixed(1)}" stroke-width="${sw}" ${dash} />`;
    }).join('');

    const nodesMarkup = graph.nodes.map(n => {
      const m = getMasteryInfo(n.id);
      const isSelected = selectedNodeId === n.id;
      const isDimmed = selectedNodeId && !neighborSet.has(n.id);
      const shortLabel = n.label.length > 18 ? n.label.slice(0, 17) + '…' : n.label;
      return `
        <g class="graph-node ${isSelected ? 'selected' : ''} ${isDimmed ? 'dimmed' : ''}" data-node-id="${escapeHtml(n.id)}" transform="translate(${n.x.toFixed(1)}, ${n.y.toFixed(1)})">
          <circle class="node-ring" r="${n.radius + 5}" fill="${m.color}" fill-opacity="0.14" stroke="${m.color}" stroke-opacity="0.45" stroke-width="1" />
          <circle class="node-core" r="${n.radius}" fill="${m.color}" fill-opacity="0.92" stroke="var(--graph-halo)" stroke-width="2.2" />
          <text y="${n.radius + 14}" text-anchor="middle">${escapeHtml(shortLabel)}</text>
        </g>
      `;
    }).join('');

    svg.innerHTML = `<g class="edges-layer">${edgesMarkup}</g><g class="nodes-layer">${nodesMarkup}</g>`;
  }

  function renderInspector(nodeId) {
    const node = graph.nodeMap.get(nodeId);
    if (!node) return;
    const m = getMasteryInfo(node.id);
    const insp = $('node-inspector');
    insp.classList.remove('hidden');

    const statusTag = $('insp-status');
    statusTag.textContent = m.pct !== null ? `${m.label} (${m.pct}%)` : m.label;
    statusTag.className = `status-tag ${m.status}`;

    $('insp-title').textContent = node.label;
    const links = graph.edges
      .filter(e => e.source === node.id || e.target === node.id)
      .map(e => graph.nodeMap.get(e.source === node.id ? e.target : e.source)?.label)
      .filter(Boolean);
    $('insp-meta').textContent = links.length
      ? `Connected to: ${links.slice(0, 6).join(' · ')}`
      : `Sources: ${Array.from(node.sources).join(', ')}`;

    $('insp-snippets').innerHTML = node.snippets.slice(0, 3).map(s => `
      <div class="snippet">
        ${escapeHtml(s.text)}
        <cite>${escapeHtml(s.sourceTitle)} · line ${s.line}</cite>
      </div>
    `).join('') || `<p class="tiny muted">No direct snippet found.</p>`;
    typesetMath($('insp-snippets'));
  }

  // --- Mode Switching ---
  function switchMode(mode) {
    document.querySelectorAll('.mode-tab').forEach(btn => {
      const active = btn.dataset.mode === mode;
      btn.classList.toggle('active', active);
      btn.setAttribute('aria-selected', String(active));
    });
    document.querySelectorAll('.mode-pane').forEach(pane => {
      pane.classList.toggle('active', pane.id === `mode-${mode}`);
    });
  }

  // --- Retrieval Engine (Grounded Q&A) ---
  function retrieveChunks(query, topK = 4) {
    const qTerms = Array.from(new Set(tokenize(query)));
    if (qTerms.length === 0 || chunks.length === 0) return [];
    const qLower = query.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();

    const scored = chunks.map(ch => {
      let score = 0;
      const tNorm = ch.text.toLowerCase().replace(/[^a-z0-9]+/g, ' ');
      const hNorm = (ch.heading || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ');
      const hSet = new Set(tokenize(ch.heading || ''));
      for (const qt of qTerms) {
        if (ch.termSet.has(qt)) score += 2.2;
        else if (hSet.has(qt)) score += 1.4;
        else if (qt.length >= 4 && (tNorm.includes(qt) || hNorm.includes(qt))) score += 1.2;
      }
      // Bonus for exact phrase overlap (hyphen-normalized)
      if (qTerms.length >= 2) {
        for (let i = 0; i < qTerms.length - 1; i++) {
          if (tNorm.includes(`${qTerms[i]} ${qTerms[i + 1]}`)) score += 2.5;
          if (hNorm.includes(`${qTerms[i]} ${qTerms[i + 1]}`)) score += 1.5;
        }
      }
      if (ch.text.includes(':') && qTerms.some(t => tNorm.startsWith(t))) score += 1.5;
      if (qLower.length > 4 && tNorm.includes(qLower)) score += 2.0;

      const norm = score / Math.sqrt(Math.max(1, qTerms.length));
      return { chunk: ch, score: norm, rawScore: score };
    });

    return scored
      .filter(s => s.rawScore > 0)
      .sort((a, b) => b.score - a.score)
      .slice(0, topK);
  }

  function highlightMatches(text, queryTerms) {
    let html = escapeHtml(text);
    const uniq = Array.from(new Set(queryTerms.filter(t => t.length >= 2)));
    for (const term of uniq.slice(0, 8)) {
      const esc = term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const re = new RegExp(`\\b(${esc}[a-z]*)\\b`, 'gi');
      html = html.replace(re, '<mark>$1</mark>');
    }
    return html;
  }

  async function callGemini(prompt) {
    const model = state.geminiModel || 'gemini-3.5-flash-lite';
    const cacheKey = hashKey(`${model}::${prompt}`);
    const cached = readAiCache()[cacheKey];
    if (cached) return cached;

    let text = null;

    // 1. Prefer secure server-side proxy (/api/ai) when hosted over HTTP(S)
    if (location.protocol.startsWith('http') && proxyState !== 'unavailable') {
      try {
        const res = await fetch('/api/ai', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ action: 'generate', model, prompt })
        });
        if (res.ok) {
          proxyState = 'live';
          renderAiBadge();
          const data = await res.json();
          text = data?.text || null;
        } else if (res.status === 404 || res.status === 503) {
          proxyState = 'unavailable';
          renderAiBadge();
        } else if (res.status === 429) {
          throw new Error('Rate limit hit (20 req/min). Wait a moment.');
        }
      } catch (err) {
        if (String(err?.message).includes('Rate limit')) throw err;
        proxyState = 'unavailable';
        renderAiBadge();
      }
    }

    // 2. Optional browser-only BYOK fallback
    if (!text && state.geminiKey) {
      const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`;
      const res = await fetch(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-goog-api-key': state.geminiKey
        },
        body: JSON.stringify({
          contents: [{ parts: [{ text: prompt }] }],
          generationConfig: { temperature: 0.4 }
        })
      });
      if (!res.ok) throw new Error(`Gemini API error (${res.status})`);
      const data = await res.json();
      text = data?.candidates?.[0]?.content?.parts?.[0]?.text || null;
    }

    if (text) writeAiCache(cacheKey, text);
    return text;
  }

  async function callGeminiOcr(mimeType, base64Data) {
    const model = state.geminiModel || 'gemini-3.5-flash-lite';
    if (location.protocol.startsWith('http') && proxyState !== 'unavailable') {
      try {
        const res = await fetch('/api/ai', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ action: 'ocr', model, mimeType, data: base64Data })
        });
        if (res.ok) {
          proxyState = 'live';
          renderAiBadge();
          const data = await res.json();
          if (data?.text) return data.text;
        } else if (res.status === 404 || res.status === 503) {
          proxyState = 'unavailable';
          renderAiBadge();
        } else if (res.status === 429) {
          throw new Error('OCR rate limit reached — wait a minute and retry.');
        }
      } catch (err) {
        if (String(err?.message).includes('rate limit')) throw err;
        proxyState = 'unavailable';
        renderAiBadge();
      }
    }
    if (!state.geminiKey) {
      throw new Error('Add a Gemini key in Settings or deploy with /api/ai to OCR handwritten notes.');
    }
    const ocrPrompt = 'Transcribe these study notes into clean Markdown. Use #/## headings, "Term: definition." lines, Markdown tables for truth tables/K-maps, and $...$ LaTeX for equations.';
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`;
    const res = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-goog-api-key': state.geminiKey
      },
      body: JSON.stringify({
        contents: [{ parts: [{ text: ocrPrompt }, { inlineData: { mimeType, data: base64Data } }] }],
        generationConfig: { temperature: 0.1 }
      })
    });
    if (!res.ok) throw new Error(`OCR API error (${res.status})`);
    const data = await res.json();
    return data?.candidates?.[0]?.content?.parts?.[0]?.text || '';
  }

  async function handleAsk(question) {
    const log = $('chat-log');
    log.insertAdjacentHTML('beforeend', `
      <div class="chat-msg user"><p>${escapeHtml(question)}</p></div>
    `);
    log.scrollTop = log.scrollHeight;

    if (state.sources.length === 0) {
      log.insertAdjacentHTML('beforeend', `
        <div class="chat-msg assistant">
          <div class="msg-meta"><span class="confidence-tag weak">No Sources</span></div>
          <p>Upload or load a sample note first so I can ground answers in your material.</p>
        </div>
      `);
      log.scrollTop = log.scrollHeight;
      return;
    }

    const hits = retrieveChunks(question, 4);
    const qTerms = tokenize(question);

    let confidenceClass = 'weak';
    let confidenceLabel = 'Not in Notes';
    if (hits.length > 0 && hits[0].score >= 2.2) {
      confidenceClass = 'grounded';
      confidenceLabel = 'Grounded in Notes';
    } else if (hits.length > 0) {
      confidenceClass = 'partial';
      confidenceLabel = 'Partial Match';
    }

    const placeholderId = 'msg_' + uid();
    log.insertAdjacentHTML('beforeend', `
      <div id="${placeholderId}" class="chat-msg assistant">
        <div class="msg-meta"><span class="confidence-tag ${confidenceClass}">${confidenceLabel}</span> Thinking...</div>
      </div>
    `);
    log.scrollTop = log.scrollHeight;

    let answerHtml = '';
    let usedGemini = false;
    const citesHtml = hits.map(h => `
      <div class="snippet">
        ${highlightMatches(h.chunk.text, qTerms)}
        <cite>${escapeHtml(h.chunk.sourceTitle)} · line ${h.chunk.line}</cite>
      </div>
    `).join('');

    if (hasAiAccess() && hits.length > 0) {
      try {
        const context = hits.map((h, i) => `[${i + 1}] (${h.chunk.sourceTitle}, line ${h.chunk.line}): ${h.chunk.text}`).join('\n');
        const prompt = `Answer the user's question ONLY using the provided note excerpts. Cite excerpts inline like [1]. Use Markdown tables for truth tables/comparisons and $...$ LaTeX for math. If excerpts don't fully answer it, clearly say what is missing.\n\nExcerpts:\n${context}\n\nQuestion: ${question}`;
        const reply = await callGemini(prompt);
        if (reply) {
          answerHtml = renderRichText(reply);
          usedGemini = true;
        }
      } catch (err) {
        answerHtml = `<p class="tiny danger-text">AI fallback (${escapeHtml(err.message)}) — showing local grounded answer:</p>`;
      }
    }

    if (!usedGemini) {
      if (hits.length === 0) {
        answerHtml += `<p>Your uploaded notes don't mention this directly. Try asking about one of the concepts on your graph (like <strong>${escapeHtml(graph.nodes[0]?.label || 'a key term')}</strong>) or upload more material.</p>`;
      } else {
        const best = hits[0].chunk.text;
        const second = hits[1]?.chunk?.text;
        answerHtml += `<p>${highlightMatches(best, qTerms)}${second && hits[1].score >= 1.5 ? ' ' + highlightMatches(second, qTerms) : ''}</p>`;
      }
    }

    const msgEl = $(placeholderId);
    if (msgEl) {
      msgEl.innerHTML = `
        <div class="msg-meta">
          <span class="confidence-tag ${confidenceClass}">${confidenceLabel}</span>
          ${usedGemini ? (proxyState === 'live' ? 'Proxy AI + Proof' : 'Gemini + Proof') : 'Local Retrieval'}
        </div>
        ${answerHtml}
        ${citesHtml ? `<div class="snippet-list">${citesHtml}</div>` : ''}
      `;
      typesetMath(msgEl);
    }
    log.scrollTop = log.scrollHeight;
  }

  // --- Adaptive Blind-Spot Quiz ---
  function pickConceptForStudy(forcedId = null) {
    if (forcedId && graph.nodeMap.has(forcedId)) {
      return graph.nodeMap.get(forcedId);
    }
    const candidates = graph.nodes.filter(n => n.snippets.length > 0);
    if (candidates.length === 0) return null;

    const focusWeak = $('quiz-focus-weak').checked;
    const weighted = candidates.map(n => {
      const m = getMasteryInfo(n.id);
      let w = 2;
      if (m.status === 'weak') w = focusWeak ? 8 : 3;
      else if (m.status === 'untested') w = 4.5;
      else if (m.status === 'learning') w = 3.2;
      else w = 1;
      // Avoid repeating the exact same concept twice in a row
      if (currentQuiz && currentQuiz.conceptId === n.id && candidates.length > 1) w *= 0.15;
      return { node: n, w };
    });

    const total = weighted.reduce((acc, x) => acc + x.w, 0);
    let r = Math.random() * total;
    for (const item of weighted) {
      r -= item.w;
      if (r <= 0) return item.node;
    }
    return weighted[0].node;
  }

  function shuffle(arr) {
    const copy = arr.slice();
    for (let i = copy.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [copy[i], copy[j]] = [copy[j], copy[i]];
    }
    return copy;
  }

  function buildQuizQuestion(forcedNodeId = null) {
    const node = pickConceptForStudy(forcedNodeId);
    const area = $('quiz-area');
    if (!node) {
      area.innerHTML = EMPTY_STATES.quiz;
      return;
    }

    const others = shuffle(graph.nodes.filter(n => n.id !== node.id));
    const hasDef = node.definitions.length > 0;
    const useDefinitionMode = hasDef && (others.length < 3 || Math.random() < 0.65);

    let prompt = '';
    let correctLabel = node.label;
    let options = [];
    let proof = node.snippets[0];
    let qType = 'Concept Match';

    if (useDefinitionMode && hasDef) {
      const def = node.definitions[0];
      // Mask concept name if it appears inside definition
      const cleanDef = def.text.replace(new RegExp(node.label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gi'), '_____');
      prompt = `Which concept from your notes matches this description?\n“${cleanDef}”`;
      options = shuffle([node.label, ...others.slice(0, 3).map(o => o.label)]);
      proof = { text: def.fullLine, sourceTitle: def.sourceTitle, line: def.line };
      qType = 'Definition Recall';
    } else if (others.length >= 3) {
      // Cloze fill-in-the-blank from snippet
      const snip = node.snippets[Math.floor(Math.random() * node.snippets.length)];
      const re = new RegExp(node.label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
      if (re.test(snip.text)) {
        prompt = `Fill in the blank based on your notes:\n“${snip.text.replace(re, '________')}”`;
        options = shuffle([node.label, ...others.slice(0, 3).map(o => o.label)]);
        proof = snip;
        qType = 'Cloze Recall';
      } else {
        // Reverse: pick the true statement about this concept
        prompt = `Which statement accurately describes “${node.label}” according to your notes?`;
        const distractors = others
          .filter(o => o.snippets.length > 0)
          .slice(0, 3)
          .map(o => ({ label: o.snippets[0].text, isCorrect: false }));
        const correctOpt = { label: snip.text, isCorrect: true };
        const mixed = shuffle([correctOpt, ...distractors]);
        correctLabel = correctOpt.label;
        options = mixed.map(x => x.label);
        proof = snip;
        qType = 'True Statement';
      }
    } else {
      prompt = `Based on your notes, which statement belongs to “${node.label}”?`;
      options = [node.snippets[0].text];
      correctLabel = node.snippets[0].text;
      qType = 'Note Recall';
    }

    currentQuiz = {
      conceptId: node.id,
      conceptLabel: node.label,
      qType,
      prompt,
      options,
      correctLabel,
      proof,
      answered: false
    };

    renderQuiz();
  }

  function renderQuiz() {
    const q = currentQuiz;
    const area = $('quiz-area');
    if (!q) return;
    const m = getMasteryInfo(q.conceptId);

    area.innerHTML = `
      <div class="study-card">
        <div class="card-tags">
          <span class="confidence-tag concept">${escapeHtml(q.qType)}</span>
          <span class="status-tag ${m.status}">${m.status === 'weak' ? 'Blind Spot Target' : m.label}</span>
          <span class="tiny muted">${escapeHtml(q.proof.sourceTitle)} · line ${q.proof.line}</span>
        </div>
        <p class="question-text">${escapeHtml(q.prompt).replace(/\n/g, '<br/>')}</p>
        <div class="options-list" id="quiz-options">
          ${q.options.map((opt, i) => `
            <button class="option-btn" type="button" data-opt-idx="${i}">
              ${escapeHtml(opt)}
            </button>
          `).join('')}
        </div>
        <div id="quiz-feedback"></div>
      </div>
    `;
    typesetMath(area);

    area.querySelectorAll('.option-btn').forEach(btn => {
      btn.addEventListener('click', () => {
        if (q.answered) return;
        q.answered = true;
        const chosen = q.options[Number(btn.dataset.optIdx)];
        const isCorrect = chosen === q.correctLabel;

        area.querySelectorAll('.option-btn').forEach(b => {
          b.disabled = true;
          const val = q.options[Number(b.dataset.optIdx)];
          if (val === q.correctLabel) b.classList.add('correct');
          else if (b === btn && !isCorrect) b.classList.add('wrong');
        });

        recordMastery(q.conceptId, isCorrect ? 1 : 0, true);
        selectedNodeId = q.conceptId;
        renderGraph();
        renderInspector(q.conceptId);

        $('quiz-feedback').innerHTML = `
          <div class="feedback-box ${isCorrect ? 'ok' : 'bad'}">
            <strong>${isCorrect ? 'Nailed it! Concept reinforced.' : `Missed — “${escapeHtml(q.conceptLabel)}” flagged as a Blind Spot.`}</strong>
            <div class="snippet" style="margin-top:6px;">
              ${escapeHtml(q.proof.text)}
              <cite>${escapeHtml(q.proof.sourceTitle)} · line ${q.proof.line}</cite>
            </div>
            <div style="margin-top:9px;display:flex;justify-content:flex-end;">
              <button class="btn btn-primary btn-xs" id="btn-inline-next" type="button">Next adaptive question →</button>
            </div>
          </div>
        `;
        typesetMath($('quiz-feedback'));
        $('btn-inline-next').addEventListener('click', () => buildQuizQuestion());
      });
    });
  }

  // --- Exam Pattern Blueprints (loaded from exams.js single source of truth) ---
  const EXAM_LIST = Array.isArray(window.NOTEGRAPH_EXAMS) ? window.NOTEGRAPH_EXAMS : [];
  const EXAM_BLUEPRINTS = Object.fromEntries(EXAM_LIST.map((e) => [e.id, e]));

  function populateExamSelector(filterText = '', keepId = null) {
    const sel = $('exam-blueprint');
    if (!sel) return;
    const prev = keepId || sel.value || EXAM_LIST[0]?.id || 'sppu_endsem';
    const q = filterText.trim().toLowerCase();
    const matches = EXAM_LIST.filter((e) => {
      if (!q) return true;
      return `${e.name} ${e.shortLabel} ${e.category} ${e.region} ${e.scoringNote} ${e.description}`.toLowerCase().includes(q);
    });
    if (matches.length === 0) {
      sel.innerHTML = `<option value="${escapeHtml(prev)}">No exams match “${escapeHtml(filterText)}”</option>`;
      renderExamInfoStrip();
      return;
    }
    const grouped = new Map();
    for (const e of matches) {
      if (!grouped.has(e.category)) grouped.set(e.category, []);
      grouped.get(e.category).push(e);
    }
    sel.innerHTML = Array.from(grouped.entries()).map(([cat, items]) =>
      `<optgroup label="${escapeHtml(cat)}">${items.map((e) =>
        `<option value="${escapeHtml(e.id)}">${escapeHtml(e.shortLabel || e.name)}</option>`
      ).join('')}</optgroup>`
    ).join('');
    if (matches.some((e) => e.id === prev)) sel.value = prev;
    else sel.value = matches[0].id;
    renderExamInfoStrip();
  }

  function renderExamInfoStrip() {
    const strip = $('exam-info-strip');
    const sel = $('exam-blueprint');
    if (!strip || !sel) return;
    const bp = EXAM_BLUEPRINTS[sel.value];
    if (!bp) {
      strip.innerHTML = '';
      return;
    }
    strip.innerHTML = `
      <span><strong>${escapeHtml(bp.region)}</strong> · ${escapeHtml(bp.mode)}</span>
      <span>⏱ ${escapeHtml(bp.duration)}</span>
      <span>Marks: <strong>${escapeHtml(bp.totalMarks)}</strong></span>
      <span>Pass: <strong>${escapeHtml(bp.passing)}</strong></span>
    `;
  }

  function getOrderedConceptsForExam(count, prioritizeWeak) {
    const pool = graph.nodes.filter(n => n.snippets.length > 0);
    if (pool.length === 0) return [];
    const scored = pool.map(n => {
      const m = getMasteryInfo(n.id);
      let priority = Math.random();
      if (prioritizeWeak) {
        if (m.status === 'weak') priority += 3.0;
        else if (m.status === 'untested') priority += 1.4;
        else if (m.status === 'learning') priority += 1.1;
      }
      return { node: n, priority };
    });
    scored.sort((a, b) => b.priority - a.priority);
    const out = [];
    for (let i = 0; i < count; i++) {
      out.push(scored[i % scored.length].node);
    }
    return out;
  }

  function mutateStatementToFalse(text, targetNode, otherNodes) {
    const alt = otherNodes.find(o => o.id !== targetNode.id && o.label.toLowerCase() !== targetNode.label.toLowerCase());
    if (!alt) return null;
    const esc = targetNode.label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const re = new RegExp(`\\b${esc}\\b`, 'i');
    if (re.test(text)) {
      return text.replace(re, alt.label);
    }
    // If snippet doesn't contain label directly, prepend wrong attribution
    const cleaned = text.replace(/^[A-Za-z][A-Za-z0-9 '&/-]{2,28}:\s*/, '');
    return `${alt.label}: ${cleaned}`;
  }

  function makeUpscStatementMcq(node, allNodes, idx) {
    const others = shuffle(allNodes.filter(o => o.id !== node.id && o.snippets.length > 0));
    const s1Base = node.definitions[0]?.fullLine || node.snippets[0].text;
    const s2Node = others[0] || node;
    const s2Base = s2Node.definitions[0]?.fullLine || s2Node.snippets[0].text;
    // Prefer a third distinct concept so swapped statements never duplicate the other statement's heading
    const swapPoolForS1 = others.length > 1 ? others.slice(1) : others;
    const swapPoolForS2 = others.length > 1 ? [...others.slice(1), node] : [node];

    const pattern = idx % 4;
    let s1True = pattern === 0 || pattern === 2;
    let s2True = pattern === 1 || pattern === 2;

    const st1 = s1True ? s1Base : (mutateStatementToFalse(s1Base, node, swapPoolForS1) || s1Base);
    const st2 = s2True ? s2Base : (mutateStatementToFalse(s2Base, s2Node, swapPoolForS2) || s2Base);
    if (st1 === s1Base) s1True = true;
    if (st2 === s2Base) s2True = true;

    let correctIdx = 3; // Neither 1 nor 2
    if (s1True && !s2True) correctIdx = 0;      // 1 only
    else if (!s1True && s2True) correctIdx = 1; // 2 only
    else if (s1True && s2True) correctIdx = 2;  // Both 1 and 2

    return {
      id: 'eq_' + uid(),
      section: 'Section A · Prelims Statement-Based MCQs',
      type: 'upsc_stmt',
      typeLabel: 'Statement Trap',
      marks: 2,
      negPenalty: 0.66,
      conceptId: node.id,
      conceptLabel: node.label,
      prompt: `Consider the following statements regarding ${node.label} and ${s2Node.label}:`,
      statements: [st1, st2],
      subPrompt: 'Which of the statements given above is/are correct?',
      options: ['1 only', '2 only', 'Both 1 and 2', 'Neither 1 nor 2'],
      correctIdx,
      userIdx: null,
      rubric: `Statement 1 is ${s1True ? 'CORRECT' : 'INCORRECT (term swapped from notes)'}. Statement 2 is ${s2True ? 'CORRECT' : 'INCORRECT (term swapped from notes)'}.`,
      proof: node.snippets[0],
      showAnswer: false
    };
  }

  function makeAssertionReason(node, allNodes, marks, sectionName) {
    const others = shuffle(allNodes.filter(o => o.id !== node.id && o.snippets.length > 0));
    const defLine = node.definitions[0]?.text || node.snippets[0].text;
    const isCorrectLink = others.length === 0 ? true : Math.random() < 0.65;
    const assertion = `${node.label} plays a distinct role in this topic according to the notes.`;
    const reason = isCorrectLink
      ? defLine
      : (others[0].definitions[0]?.fullLine || others[0].snippets[0].text);
    const options = [
      'Both A and R are true, and R is the correct explanation of A',
      'Both A and R are true, but R is NOT the correct explanation of A',
      'A is true, but R is false',
      'A is false, but R is true'
    ];
    const correctIdx = isCorrectLink ? 0 : 1;

    return {
      id: 'eq_' + uid(),
      section: sectionName,
      type: 'assertion_reason',
      typeLabel: 'Assertion-Reason',
      marks,
      negPenalty: 0,
      conceptId: node.id,
      conceptLabel: node.label,
      prompt: 'Evaluate the Assertion (A) and Reason (R) below:',
      assertion,
      reason,
      options,
      correctIdx,
      userIdx: null,
      rubric: isCorrectLink
        ? `R directly defines/explains ${node.label} from your notes, so option (A) is correct.`
        : `R actually describes ${others[0].label}, not ${node.label} — both facts exist in your notes, but R doesn't explain A.`,
      proof: node.snippets[0],
      showAnswer: false
    };
  }

  function makeCaseStudy(node, marks, sectionName) {
    const passage = node.snippets.map(s => s.text).slice(0, 2).join(' ');
    const subPrompt = `Read the excerpt from your notes above. (a) Identify the core mechanism or cause of ${node.label}. (b) Explain one implication or linked concept using your own words.`;
    return {
      id: 'eq_' + uid(),
      section: sectionName,
      type: 'case_study',
      typeLabel: 'Case / Source-Based',
      marks,
      negPenalty: 0,
      conceptId: node.id,
      conceptLabel: node.label,
      passage,
      prompt: subPrompt,
      rubric: `Award marks for citing the core idea accurately (${node.label}) and linking it to supporting details in the source snippet.`,
      proof: node.snippets[0],
      showAnswer: false
    };
  }

  function makeStandardMcq(node, allNodes, marks, negPenalty, sectionName, label) {
    const others = shuffle(allNodes.filter(o => o.id !== node.id && o.snippets.length > 0));
    const def = node.definitions[0];
    let prompt = '';
    let options = [];
    let correctIdx = 0;

    if (def && others.length >= 3) {
      const masked = def.text.replace(new RegExp(node.label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gi'), '_____');
      prompt = `Identify the concept best described by: “${masked}”`;
      const raw = shuffle([node.label, ...others.slice(0, 3).map(o => o.label)]);
      options = raw;
      correctIdx = raw.indexOf(node.label);
    } else if (others.length >= 3) {
      const snip = node.snippets[0].text;
      prompt = `Which statement accurately corresponds to “${node.label}”?`;
      const items = shuffle([
        { t: snip, ok: true },
        ...others.slice(0, 3).map(o => ({ t: o.snippets[0].text, ok: false }))
      ]);
      options = items.map(x => x.t);
      correctIdx = items.findIndex(x => x.ok);
    } else {
      prompt = `Select the statement grounded in your notes about “${node.label}”:`;
      options = [node.snippets[0].text];
      correctIdx = 0;
    }

    return {
      id: 'eq_' + uid(),
      section: sectionName,
      type: 'mcq',
      typeLabel: label || 'MCQ',
      marks,
      negPenalty,
      conceptId: node.id,
      conceptLabel: node.label,
      prompt,
      options,
      correctIdx,
      userIdx: null,
      rubric: `Correct answer: ${options[correctIdx]}.`,
      proof: node.snippets[0],
      showAnswer: false
    };
  }

  function makeDescriptive(node, marks, sectionName, wordLimit, directive, extraHint = '') {
    const neighbors = graph.edges
      .filter(e => e.source === node.id || e.target === node.id)
      .map(e => graph.nodeMap.get(e.source === node.id ? e.target : e.source)?.label)
      .filter(Boolean);
    const linkPart = neighbors.length
      ? ` Relate your answer to ${neighbors.slice(0, 2).join(' and ')}.`
      : '';
    return {
      id: 'eq_' + uid(),
      section: sectionName,
      type: 'descriptive',
      typeLabel: wordLimit ? `${wordLimit} words` : `${marks >= 5 ? 'Long' : 'Short'} Answer`,
      marks,
      negPenalty: 0,
      conceptId: node.id,
      conceptLabel: node.label,
      prompt: `${directive} ${node.label} in the context of your notes.${linkPart}${extraHint ? ' ' + extraHint : ''}`,
      rubric: `Key points to cover: ${tokenize(node.snippets.map(s => s.text).join(' ')).filter(t => !node.id.includes(t)).slice(0, 6).join(', ') || node.label}.`,
      proof: node.snippets[0],
      showAnswer: false
    };
  }

  function makePassageMcq(node, allNodes, marks, negPenalty, sectionName, label) {
    const passage = node.snippets.map(s => s.text).slice(0, 2).join(' ');
    const others = shuffle(allNodes.filter(o => o.id !== node.id && o.snippets.length > 0));
    const options = shuffle([node.label, ...others.slice(0, 3).map(o => o.label)]);
    const correctIdx = options.indexOf(node.label);
    return {
      id: 'eq_' + uid(),
      section: sectionName,
      type: 'mcq',
      typeLabel: label || 'Passage MCQ',
      marks,
      negPenalty,
      conceptId: node.id,
      conceptLabel: node.label,
      passage,
      prompt: 'Based ONLY on the excerpt above, which concept is primarily explained?',
      options,
      correctIdx: correctIdx >= 0 ? correctIdx : 0,
      userIdx: null,
      rubric: `The excerpt defines/discusses ${node.label}.`,
      proof: node.snippets[0],
      showAnswer: false
    };
  }

  function makeTypeInPrompt(node, marks, sectionName, label, hint) {
    const def = node.definitions[0]?.text || node.snippets[0].text;
    const masked = def.replace(new RegExp(node.label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gi'), '_____');
    return {
      id: 'eq_' + uid(),
      section: sectionName,
      type: 'descriptive',
      typeLabel: label || 'TITA / NAT (0 Neg)',
      marks,
      negPenalty: 0,
      conceptId: node.id,
      conceptLabel: node.label,
      prompt: `${hint || 'Type/write the exact concept or key result'}:\n“${masked}”`,
      rubric: `Expected answer: ${node.label}.`,
      proof: node.snippets[0],
      showAnswer: false
    };
  }

  function buildLocalExamPaper(blueprintId, count, difficulty, prioritizeWeak) {
    const bp = EXAM_BLUEPRINTS[blueprintId] || EXAM_LIST[0];
    const mode = bp?.generator || blueprintId;
    const nodes = getOrderedConceptsForExam(count, prioritizeWeak);
    const allNodes = graph.nodes.filter(n => n.snippets.length > 0);
    const questions = [];
    const neg = bp?.negative ? (bp.negPenalty || 0) : 0;
    const dirs = ['Explain in detail', 'Compare and discuss', 'Describe the working and significance of', 'Write a short note on', 'Analyze and justify'];

    if (mode === 'sppu') {
      const marksCycle = [6, 6, 7, 5];
      const unitPairs = Math.max(2, Math.round(count / 2));
      let idx = 0;
      for (let u = 1; u <= unitPairs && idx < nodes.length; u++) {
        const sec = `Unit ${u} · SPPU 2024 NEP · Q${u * 2 - 1} / OR Q${u * 2} (12 Marks)`;
        const nA = nodes[idx++];
        const mA = marksCycle[(idx - 1) % marksCycle.length];
        questions.push(makeDescriptive(nA, mA, sec, mA >= 7 ? '150–200' : '110–150', dirs[(idx - 1) % dirs.length], 'Include diagrams/points where relevant.'));
        if (idx < nodes.length) {
          const nB = nodes[idx++];
          const mB = marksCycle[(idx - 1) % marksCycle.length];
          questions.push(makeDescriptive(nB, mB, sec, mB >= 7 ? '150–200' : '110–150', dirs[(idx - 1) % dirs.length], 'Support with clear examples from your notes.'));
        }
      }
    } else if (mode === 'mu_nep') {
      const compCount = Math.max(2, Math.round(count * 0.35));
      nodes.forEach((n, i) => {
        if (i < compCount) {
          questions.push(makeDescriptive(n, 5, 'Q1 (Compulsory · 15M Overview)', '60–90', 'Briefly explain'));
        } else {
          const qNum = 2 + Math.floor((i - compCount) / 2);
          const marks = (i - compCount) % 2 === 0 ? 8 : 7;
          questions.push(makeDescriptive(n, marks, `Q${qNum} (Attempt any 3 of Q2–Q6 · 15M each)`, '150–200', dirs[i % dirs.length]));
        }
      });
    } else if (mode === 'vtu') {
      const pairs = Math.max(2, Math.round(count / 2));
      let idx = 0;
      for (let m = 1; m <= pairs && idx < nodes.length; m++) {
        const sec = `Module ${m} · Q${m * 2 - 1} OR Q${m * 2} (20 Marks each)`;
        questions.push(makeDescriptive(nodes[idx++], 10, sec, '180–220', 'Explain with neat diagram/steps'));
        if (idx < nodes.length) {
          questions.push(makeDescriptive(nodes[idx++], 10, sec, '180–220', 'Derive/Analyze'));
        }
      }
    } else if (mode === 'anna') {
      const aCnt = Math.max(2, Math.round(count * 0.4));
      const bCnt = Math.max(1, count - aCnt - 1);
      let idx = 0;
      for (let i = 0; i < aCnt && idx < nodes.length; i++, idx++) {
        questions.push(i % 2 === 0
          ? makeStandardMcq(nodes[idx], allNodes, 1, 0, 'Part A · Compulsory (1M/3M)', 'Part A MCQ')
          : makeDescriptive(nodes[idx], 3, 'Part A · Compulsory (1M/3M)', '40–60', 'Define and state key use of'));
      }
      for (let i = 0; i < bCnt && idx < nodes.length; i++, idx++) {
        questions.push(makeDescriptive(nodes[idx], 13, 'Part B · Either/Or Descriptive (13M)', '220–260', dirs[i % dirs.length]));
      }
      while (idx < nodes.length) {
        questions.push(makeCaseStudy(nodes[idx++], 15, 'Part C · Case / Design HOTS (15M)'));
      }
    } else if (mode === 'aktu') {
      const aCnt = Math.max(2, Math.round(count * 0.35));
      const bCnt = Math.max(1, Math.round(count * 0.3));
      let idx = 0;
      for (let i = 0; i < aCnt && idx < nodes.length; i++, idx++) {
        questions.push(makeDescriptive(nodes[idx], 2, 'Section A · Compulsory Short (2M each)', '30–40', 'Define / State'));
      }
      for (let i = 0; i < bCnt && idx < nodes.length; i++, idx++) {
        questions.push(makeDescriptive(nodes[idx], 7, 'Section B · Choice-Based Medium (7M each)', '140–180', 'Explain'));
      }
      while (idx < nodes.length) {
        questions.push(makeDescriptive(nodes[idx++], 7, 'Section C · Unit Either/Or Long (7M each)', '160–200', 'Analyze in detail'));
      }
    } else if (mode === 'gtu') {
      const split = [3, 4, 7];
      nodes.forEach((n, i) => {
        const m = split[i % split.length];
        const qNum = Math.floor(i / 3) + 1;
        questions.push(makeDescriptive(n, m, `Q${qNum} · GTU Subdivisions (14M total)`, m >= 7 ? '160–200' : '60–100', m >= 7 ? 'Explain with architecture/steps' : 'Briefly explain'));
      });
    } else if (mode === 'jntuh') {
      const aCnt = Math.max(2, Math.round(count * 0.4));
      let idx = 0;
      for (let i = 0; i < aCnt && idx < nodes.length; i++, idx++) {
        questions.push(makeDescriptive(nodes[idx], 3, 'Part A · Compulsory Short (25M)', '40–60', 'Define'));
      }
      while (idx < nodes.length) {
        questions.push(makeDescriptive(nodes[idx++], 10, 'Part B · Unit Either/Or (10M each)', '180–220', dirs[idx % dirs.length]));
      }
    } else if (mode === 'du') {
      const compCnt = Math.min(2, Math.max(1, Math.round(count * 0.25)));
      nodes.forEach((n, i) => {
        if (i < compCnt) {
          questions.push(makeDescriptive(n, 7, 'Q1 · Compulsory Short Notes', '100–130', 'Write a short note on'));
        } else {
          questions.push(makeDescriptive(n, 14, 'Attempt any 4 (14M each)', '250–300', 'Critically discuss'));
        }
      });
    } else if (mode === 'icse' || mode === 'isc') {
      const is12 = mode === 'isc';
      const aCnt = Math.max(2, Math.round(count * 0.4));
      let idx = 0;
      for (let i = 0; i < aCnt && idx < nodes.length; i++, idx++) {
        questions.push(makeStandardMcq(nodes[idx], allNodes, 1, 0, 'Section A · Compulsory Objective / Short', is12 ? 'ISC Obj' : 'ICSE Obj'));
      }
      while (idx < nodes.length) {
        const m = is12 ? 5 : 10;
        questions.push(makeDescriptive(nodes[idx++], m, is12 ? 'Section B/C/D · Descriptive & Analytical' : 'Section B · Structured Long (Choose 4 of 6)', is12 ? '120–160' : '180–220', 'Explain with clear reasoning'));
      }
    } else if (mode === 'mh_board') {
      const objCnt = Math.max(1, Math.round(count * 0.25));
      const saCnt = Math.max(1, Math.round(count * 0.45));
      let idx = 0;
      for (let i = 0; i < objCnt && idx < nodes.length; i++, idx++) {
        questions.push(makeStandardMcq(nodes[idx], allNodes, 1, 0, 'Section A · Objective (25% Weight)', 'Board MCQ'));
      }
      for (let i = 0; i < saCnt && idx < nodes.length; i++, idx++) {
        questions.push(makeDescriptive(nodes[idx], 2, 'Section B · Short Answer (2–3M)', '40–60', 'State and explain'));
      }
      while (idx < nodes.length) {
        questions.push(makeDescriptive(nodes[idx++], 4, 'Section C · Long Answer (4–5M)', '100–140', 'Explain in detail'));
      }
    } else if (mode === 'ca_foundation') {
      const mcqCnt = Math.max(1, Math.round(count * 0.5));
      let idx = 0;
      for (let i = 0; i < mcqCnt && idx < nodes.length; i++, idx++) {
        questions.push(makeStandardMcq(nodes[idx], allNodes, 1, neg || 0.25, 'Papers 3 & 4 · Objective MCQ (+1 / −0.25)', 'CA MCQ'));
      }
      while (idx < nodes.length) {
        questions.push(makeDescriptive(nodes[idx++], 10, 'Papers 1 & 2 · Descriptive Reasoning', '160–220', 'Explain and illustrate'));
      }
    } else if (mode === 'ca_30_70' || mode === 'ca_final') {
      const mcqCnt = Math.max(1, Math.round(count * 0.3));
      const openCase = mode === 'ca_final' ? 1 : 0;
      const descCnt = Math.max(1, count - mcqCnt - openCase);
      let idx = 0;
      for (let i = 0; i < mcqCnt && idx < nodes.length; i++, idx++) {
        questions.push(makePassageMcq(nodes[idx], allNodes, 2, 0, 'Part I · Case-Scenario MCQs (30% · 0 Neg)', 'Case MCQ'));
      }
      for (let i = 0; i < descCnt && idx < nodes.length; i++, idx++) {
        questions.push(makeDescriptive(nodes[idx], 10, 'Part II · Descriptive & Practical (70%)', '180–240', 'Analyze and advise on'));
      }
      while (idx < nodes.length) {
        questions.push(makeCaseStudy(nodes[idx++], 20, 'Paper 6 IBS · Open-Book Multidisciplinary Case'));
      }
    } else if (mode === 'cs_exec') {
      const mcqCnt = Math.max(1, Math.round(count * 0.2));
      let idx = 0;
      for (let i = 0; i < mcqCnt && idx < nodes.length; i++, idx++) {
        questions.push(makePassageMcq(nodes[idx], allNodes, 2, 0, 'Part I · Case-Based Objective (20% · 0 Neg)', 'CS Case MCQ'));
      }
      while (idx < nodes.length) {
        questions.push(makeDescriptive(nodes[idx++], 8, 'Part II · Analytical & Compliance (80%)', '150–200', 'Comment on / Analyze'));
      }
    } else if (mode === 'upsc_prelims') {
      nodes.forEach((n, i) => {
        if (difficulty === 'foundation' && i % 3 === 2) {
          questions.push(makeStandardMcq(n, allNodes, bp?.defaultMarks || 2, neg, `Section A · ${bp?.name || 'Objective'}`, 'Prelims MCQ'));
        } else {
          const stmt = makeUpscStatementMcq(n, allNodes, i);
          stmt.marks = bp?.defaultMarks || 2;
          stmt.negPenalty = neg;
          stmt.section = `Section A · ${bp?.name || 'Prelims Statement MCQs'}`;
          questions.push(stmt);
        }
      });
    } else if (mode === 'upsc_mains') {
      const directives = ['Critically examine', 'Discuss the significance of', 'Elucidate the role of', 'Analyze the causes and impact of', 'Evaluate the working of'];
      nodes.forEach((n, i) => {
        const isLong = i >= Math.ceil(count * 0.55);
        questions.push(makeDescriptive(
          n,
          isLong ? 15 : 10,
          isLong ? 'Section B · Long Analytical (250 words)' : 'Section A · Short Analytical (150 words)',
          isLong ? '250' : '150',
          directives[i % directives.length],
          isLong ? 'Support with intro, core arguments, and balanced conclusion.' : 'Keep response structured and evidence-backed.'
        ));
      });
    } else if (mode === 'cbse_10' || mode === 'cbse_12') {
      const is12 = mode === 'cbse_12';
      const compCount = Math.max(1, Math.round(count * 0.5));
      const mcqCount = Math.max(1, Math.round(count * 0.2));
      const descCount = Math.max(1, count - compCount - mcqCount);
      let idx = 0;
      for (let i = 0; i < compCount && idx < nodes.length; i++, idx++) {
        questions.push(i % 2 === 0
          ? makeCaseStudy(nodes[idx], 4, 'Section A · Competency-Based (50%)')
          : makeAssertionReason(nodes[idx], allNodes, 1, 'Section A · Competency-Based (50%)'));
      }
      for (let i = 0; i < mcqCount && idx < nodes.length; i++, idx++) {
        questions.push(makeStandardMcq(nodes[idx], allNodes, 1, 0, 'Section B · Select-Response MCQs (20%)', 'Board MCQ'));
      }
      for (let i = 0; i < descCount && idx < nodes.length; i++, idx++) {
        const isLA = i === descCount - 1;
        questions.push(makeDescriptive(
          nodes[idx],
          isLA ? 5 : (is12 ? 3 : 2),
          'Section C · Constructed-Response (30%)',
          isLA ? '120–150' : '40–60',
          isLA ? (is12 ? 'Analyze and justify' : 'Explain in detail') : 'Briefly explain',
          isLA ? 'Use labeled points or step-by-step reasoning.' : ''
        ));
      }
    } else if (mode === 'jee_main') {
      const mcqCnt = Math.max(1, Math.round(count * 0.75));
      nodes.forEach((n, i) => {
        if (i < mcqCnt) {
          questions.push(makeStandardMcq(n, allNodes, 4, 1, 'Section A · Single-Choice MCQ (+4 / −1)', 'JEE MCQ'));
        } else {
          questions.push(makeTypeInPrompt(n, 4, 'Section B · Numerical / Key-Term (0 Neg)', 'Section B · 0 Neg', 'Compute or write the exact concept'));
        }
      });
    } else if (mode === 'jee_neet') {
      nodes.forEach((n, i) => {
        if (difficulty === 'hard' && i % 3 === 1) {
          const ar = makeAssertionReason(n, allNodes, 4, 'Section A · Objective (+4 / −1)');
          ar.negPenalty = 1;
          questions.push(ar);
        } else {
          questions.push(makeStandardMcq(n, allNodes, 4, 1, 'Section A · Objective (+4 / −1)', 'Single-Choice MCQ'));
        }
      });
    } else if (mode === 'gate') {
      nodes.forEach((n, i) => {
        const slot = i % 3;
        if (slot === 0) {
          const m = i < count / 2 ? 1 : 2;
          questions.push(makeStandardMcq(n, allNodes, m, m === 1 ? 0.33 : 0.66, `MCQ Section (${m}M · −${m === 1 ? '1/3' : '2/3'})`, 'GATE MCQ'));
        } else if (slot === 1) {
          const ar = makeAssertionReason(n, allNodes, 2, 'MSQ / Reasoning (2M · 0 Neg)');
          ar.negPenalty = 0;
          ar.typeLabel = 'MSQ / Multi-Check';
          questions.push(ar);
        } else {
          questions.push(makeTypeInPrompt(n, 2, 'NAT / Exact Answer (2M · 0 Neg)', 'NAT · 0 Neg', 'Enter the exact term/value from notes'));
        }
      });
    } else if (mode === 'mht_cet') {
      nodes.forEach((n, i) => {
        const m = i % 3 === 2 ? 2 : 1;
        questions.push(makeStandardMcq(n, allNodes, m, 0, 'MHT-CET Speed MCQs (0 Negative)', m === 2 ? '2M Maths-Weight' : '1M Speed MCQ'));
      });
    } else if (mode === 'clat') {
      nodes.forEach((n) => {
        questions.push(makePassageMcq(n, allNodes, bp?.defaultMarks || 1, neg, `${bp?.name || 'Passage'} · Reading MCQs`, neg ? `Passage (+1 / −${neg})` : 'Passage (0 Neg)'));
      });
    } else if (mode === 'cat') {
      nodes.forEach((n, i) => {
        if (i % 4 === 3) {
          questions.push(makeTypeInPrompt(n, 3, 'TITA · Type-In (3M · 0 Neg)', 'TITA · 0 Neg', 'Type the exact concept described'));
        } else {
          questions.push(makeStandardMcq(n, allNodes, 3, 1, 'CAT MCQ (+3 / −1)', 'CAT MCQ'));
        }
      });
    } else if (mode === 'banking') {
      const descSlot = count >= 5 ? 1 : 0;
      nodes.forEach((n, i) => {
        if (i >= count - descSlot) {
          questions.push(makeDescriptive(n, 25, 'Mains Descriptive · Essay / Letter', '200–250', 'Draft a concise analytical note on'));
        } else {
          questions.push(makeStandardMcq(n, allNodes, 1, 0.25, 'Prelims / Mains Objective (+1 / −0.25)', 'Banking MCQ'));
        }
      });
    } else if (mode === 'ugc_net') {
      nodes.forEach((n, i) => {
        if (i % 3 === 1) {
          questions.push(makeAssertionReason(n, allNodes, 2, 'UGC NET · +2 / 0 Neg'));
        } else {
          questions.push(makeStandardMcq(n, allNodes, 2, 0, 'UGC NET · +2 / 0 Neg', 'NET MCQ'));
        }
      });
    } else if (mode === 'speed_mcq') {
      nodes.forEach((n) => {
        questions.push(makeStandardMcq(n, allNodes, bp?.defaultMarks || 2, neg, `${bp?.name} · Speed MCQs`, `${bp?.defaultMarks || 2}M MCQ`));
      });
    } else {
      const mcqCount = Math.max(1, Math.round(count * 0.45));
      const saCount = Math.max(1, Math.round(count * 0.35));
      let idx = 0;
      for (let i = 0; i < mcqCount && idx < nodes.length; i++, idx++) {
        questions.push(makeStandardMcq(nodes[idx], allNodes, 2, 0, 'Part A · Objective Checks', 'MCQ'));
      }
      for (let i = 0; i < saCount && idx < nodes.length; i++, idx++) {
        questions.push(makeDescriptive(nodes[idx], 5, 'Part B · Short Answer', '80–120', 'Explain'));
      }
      while (idx < nodes.length) {
        questions.push(makeDescriptive(nodes[idx++], 10, 'Part C · Analytical Long Answer', '200–250', 'Critically evaluate'));
      }
    }

    return questions;
  }

  async function generateExamPaper() {
    const area = $('exam-area');
    const metaBar = $('exam-meta-bar');
    if (graph.nodes.length === 0) {
      metaBar.classList.add('hidden');
      area.innerHTML = `<div class="empty-state"><p>Upload or load a sample note first to generate a personalized exam paper.</p></div>`;
      return;
    }

    const blueprintId = $('exam-blueprint').value;
    const count = Number($('exam-count').value) || 8;
    const difficulty = $('exam-difficulty').value;
    const prioritizeWeak = $('exam-prioritize-weak').checked;
    const bp = EXAM_BLUEPRINTS[blueprintId];

    const btn = $('btn-generate-exam');
    btn.disabled = true;
    btn.textContent = hasAiAccess() ? 'Generating with AI...' : 'Building...';

    let questions = buildLocalExamPaper(blueprintId, count, difficulty, prioritizeWeak);
    let engineLabel = 'Local Blueprint Engine';

    // Upgrade via secure proxy or BYOK Gemini when available
    if (hasAiAccess()) {
      try {
        const refText = chunks.slice(0, 28).map(c => `- (${c.sourceTitle}, L${c.line}): ${c.text}`).join('\n');
        const prompt = `Create a ${count}-question mock exam paper STRICTLY from the provided notes following the exact pattern of "${bp.name}" (${bp.description}). Difficulty: ${difficulty}.
Return ONLY valid JSON array of objects, each with:
- section (string)
- type ("mcq" | "upsc_stmt" | "assertion_reason" | "case_study" | "descriptive")
- typeLabel (short string)
- marks (number)
- prompt (string)
- statements (optional array of 2 strings, for upsc_stmt)
- subPrompt (optional string, for upsc_stmt)
- assertion (optional string, for assertion_reason)
- reason (optional string, for assertion_reason)
- passage (optional string, for case_study)
- options (optional array of 4 strings, for mcq/upsc_stmt/assertion_reason)
- correctIdx (optional integer 0-3)
- rubric (string explanation of answer & grading points)
- conceptLabel (string matching a core concept from notes)

Notes:
${refText}`;
        const raw = await callGemini(prompt);
        const match = raw && raw.match(/\[[\s\S]*\]/);
        if (match) {
          const parsed = JSON.parse(match[0]);
          if (Array.isArray(parsed) && parsed.length > 0) {
            questions = parsed.map(q => ({
              id: 'eq_' + uid(),
              section: q.section || bp.name,
              type: q.type || 'descriptive',
              typeLabel: q.typeLabel || 'Question',
              marks: Number(q.marks) || bp.defaultMarks,
              negPenalty: bp.negative ? bp.negPenalty : 0,
              conceptId: (q.conceptLabel || '').toLowerCase(),
              conceptLabel: q.conceptLabel || 'Notes',
              prompt: q.prompt || '',
              statements: Array.isArray(q.statements) ? q.statements : null,
              subPrompt: q.subPrompt || '',
              assertion: q.assertion || '',
              reason: q.reason || '',
              passage: q.passage || '',
              options: Array.isArray(q.options) ? q.options : null,
              correctIdx: Number.isFinite(q.correctIdx) ? q.correctIdx : 0,
              userIdx: null,
              rubric: q.rubric || '',
              proof: null,
              showAnswer: false
            }));
            engineLabel = 'Gemini Exam Architect';
          }
        }
      } catch (_) { /* silently fall back to local blueprint */ }
    }

    const totalMarks = questions.reduce((sum, q) => sum + (q.marks || 0), 0);
    currentExam = {
      blueprintId,
      blueprint: bp,
      engineLabel,
      difficulty,
      totalMarks,
      questions
    };

    $('btn-share-exam').disabled = false;
    $('btn-export-exam').disabled = false;
    $('btn-print-exam').disabled = false;
    btn.disabled = false;
    btn.textContent = 'Generate Paper';
    renderExamPaper();
  }

  function renderExamPaper() {
    const area = $('exam-area');
    const metaBar = $('exam-meta-bar');
    if (!currentExam) return;

    const { blueprint, questions, totalMarks, engineLabel } = currentExam;
    let earned = 0;
    let attemptedMcq = 0;
    for (const q of questions) {
      if (q.options && q.userIdx !== null) {
        attemptedMcq += 1;
        if (q.userIdx === q.correctIdx) earned += q.marks;
        else earned -= (q.negPenalty || 0);
      }
    }
    const scoreFixed = Number(earned.toFixed(2));
    const maxObjMarks = questions.filter(q => q.options).reduce((s, q) => s + q.marks, 0);

    metaBar.classList.remove('hidden');
    metaBar.innerHTML = `
      <div>
        <strong>${escapeHtml(blueprint.name)}</strong>
        <span class="muted"> · ${questions.length} Qs · ${totalMarks} Marks · ${escapeHtml(engineLabel)}</span>
        <div class="tiny muted">${escapeHtml(blueprint.scoringNote)}</div>
      </div>
      <div class="toolbar-right">
        ${maxObjMarks > 0 ? `<span class="exam-score-chip ${scoreFixed < 0 ? 'neg' : ''}">Obj Score: ${scoreFixed} / ${maxObjMarks}${attemptedMcq ? ` (${attemptedMcq} tried)` : ''}</span>` : ''}
        <button id="btn-toggle-all-keys" class="btn btn-ghost btn-xs" type="button">Reveal All Keys</button>
      </div>
    `;

    let lastSection = '';
    const cardsHtml = questions.map((q, idx) => {
      let sectionHeader = '';
      if (q.section !== lastSection) {
        lastSection = q.section;
        const secMarks = questions.filter(x => x.section === q.section).reduce((s, x) => s + x.marks, 0);
        sectionHeader = `<div class="exam-section-head"><span>${escapeHtml(q.section)}</span><span>${secMarks} Marks</span></div>`;
      }

      const stmtsHtml = q.statements
        ? `<ol class="exam-statements">${q.statements.map(st => `<li>${escapeHtml(st)}</li>`).join('')}</ol>${q.subPrompt ? `<p class="tiny" style="margin:2px 0 0;font-weight:600;">${escapeHtml(q.subPrompt)}</p>` : ''}`
        : '';
      const arHtml = (q.assertion && q.reason)
        ? `<div class="exam-ar-box"><div><strong>Assertion (A):</strong> ${escapeHtml(q.assertion)}</div><div><strong>Reason (R):</strong> ${escapeHtml(q.reason)}</div></div>`
        : '';
      const passageHtml = q.passage
        ? `<div class="exam-passage">${escapeHtml(q.passage)}</div>`
        : '';
      const optionsHtml = q.options
        ? `<div class="options-list">
            ${q.options.map((opt, oi) => {
              const cls = q.userIdx !== null
                ? (oi === q.correctIdx ? 'correct' : (oi === q.userIdx ? 'wrong' : ''))
                : '';
              return `<button class="option-btn ${cls}" type="button" data-eq-id="${q.id}" data-eq-opt="${oi}" ${q.userIdx !== null ? 'disabled' : ''}>(${String.fromCharCode(65 + oi)}) ${escapeHtml(opt)}</button>`;
            }).join('')}
          </div>`
        : '';
      const ansHtml = q.showAnswer
        ? `<div class="exam-answer-box">
            <strong>Answer Key / Rubric:</strong> ${escapeHtml(q.rubric)}
            ${q.proof ? `<div class="snippet" style="margin-top:6px;">${escapeHtml(q.proof.text)}<cite>${escapeHtml(q.proof.sourceTitle)} · line ${q.proof.line}</cite></div>` : ''}
          </div>`
        : '';

      return `
        ${sectionHeader}
        <article class="exam-q-card">
          <div class="exam-q-head">
            <div class="card-tags">
              <span class="marks-badge">Q${idx + 1} · ${q.marks}M${q.negPenalty ? ` (−${q.negPenalty})` : ''}</span>
              <span class="confidence-tag concept">${escapeHtml(q.typeLabel)}</span>
              <span class="tiny muted">${escapeHtml(q.conceptLabel)}</span>
            </div>
          </div>
          ${passageHtml}
          <p class="question-text" style="font-size:13.5px;">${escapeHtml(q.prompt)}</p>
          ${stmtsHtml}
          ${arHtml}
          ${optionsHtml}
          <div class="exam-card-foot">
            <span class="tiny muted">${q.userIdx !== null ? (q.userIdx === q.correctIdx ? 'Marked correct' : `Incorrect${q.negPenalty ? ` (−${q.negPenalty})` : ''}`) : (q.options ? 'Select an option to auto-grade' : 'Write your answer on paper, then check rubric')}</span>
            <button class="btn btn-ghost btn-xs" type="button" data-toggle-key="${q.id}">${q.showAnswer ? 'Hide Key' : 'Show Key / Proof'}</button>
          </div>
          ${ansHtml}
        </article>
      `;
    }).join('');

    area.innerHTML = cardsHtml;
    typesetMath(area);

    const toggleAllBtn = $('btn-toggle-all-keys');
    if (toggleAllBtn) {
      const allShown = questions.every(q => q.showAnswer);
      toggleAllBtn.textContent = allShown ? 'Hide All Keys' : 'Reveal All Keys';
      toggleAllBtn.addEventListener('click', () => {
        questions.forEach(q => { q.showAnswer = !allShown; });
        renderExamPaper();
      });
    }

    area.querySelectorAll('[data-eq-id]').forEach(btn => {
      btn.addEventListener('click', () => {
        const q = questions.find(x => x.id === btn.dataset.eqId);
        if (!q || q.userIdx !== null) return;
        q.userIdx = Number(btn.dataset.eqOpt);
        q.showAnswer = true;
        if (q.conceptId && graph.nodeMap.has(q.conceptId)) {
          recordMastery(q.conceptId, q.userIdx === q.correctIdx ? 1 : 0, true);
        }
        renderExamPaper();
      });
    });

    area.querySelectorAll('[data-toggle-key]').forEach(btn => {
      btn.addEventListener('click', () => {
        const q = questions.find(x => x.id === btn.dataset.toggleKey);
        if (!q) return;
        q.showAnswer = !q.showAnswer;
        renderExamPaper();
      });
    });
  }

  function exportExamMarkdown() {
    if (!currentExam) return;
    const { blueprint, questions, totalMarks } = currentExam;
    let md = `# ${blueprint.name} — Personalized Practice Paper\n`;
    md += `> ${blueprint.scoringNote} | Total Marks: ${totalMarks} | Questions: ${questions.length}\n\n`;
    let lastSec = '';
    questions.forEach((q, i) => {
      if (q.section !== lastSec) {
        lastSec = q.section;
        md += `## ${q.section}\n\n`;
      }
      md += `### Q${i + 1}. (${q.marks} Marks${q.negPenalty ? `, -${q.negPenalty} negative` : ''}) [${q.typeLabel}]\n`;
      if (q.passage) md += `> ${q.passage}\n\n`;
      md += `${q.prompt}\n\n`;
      if (q.assertion && q.reason) {
        md += `- **Assertion (A):** ${q.assertion}\n- **Reason (R):** ${q.reason}\n\n`;
      }
      if (q.statements) {
        q.statements.forEach((s, si) => { md += `${si + 1}. ${s}\n`; });
        if (q.subPrompt) md += `\n*${q.subPrompt}*\n\n`;
      }
      if (q.options) {
        q.options.forEach((opt, oi) => { md += `- (${String.fromCharCode(65 + oi)}) ${opt}\n`; });
        md += `\n`;
      }
    });
    md += `---\n## Answer Key & Grading Rubric\n\n`;
    questions.forEach((q, i) => {
      const letter = q.options ? `Option (${String.fromCharCode(65 + q.correctIdx)}) — ` : '';
      md += `**Q${i + 1}:** ${letter}${q.rubric}\n\n`;
    });

    const blob = new Blob([md], { type: 'text/markdown;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${currentExam.blueprintId}_practice_paper.md`;
    a.click();
    URL.revokeObjectURL(url);
  }

  // --- Devil's Advocate / Teach Back ---
  function startDebate(forcedNodeId = null) {
    const node = pickConceptForStudy(forcedNodeId);
    const area = $('debate-area');
    if (!node) {
      area.innerHTML = EMPTY_STATES.debate;
      return;
    }

    const neighbors = graph.edges
      .filter(e => e.source === node.id || e.target === node.id)
      .map(e => graph.nodeMap.get(e.source === node.id ? e.target : e.source)?.label)
      .filter(Boolean);

    const templates = [
      `“Honestly, <strong>${escapeHtml(node.label)}</strong> sounds like unnecessary jargon. Convince me why it matters using your notes — and explain how it works.”`,
      `“Prove to me that you actually understand <strong>${escapeHtml(node.label)}</strong>, not just memorized the name. What breaks or changes without it?”`,
      neighbors.length
        ? `“Explain <strong>${escapeHtml(node.label)}</strong> in your own words and show how it connects to <strong>${escapeHtml(neighbors[0])}</strong>.”`
        : `“Teach <strong>${escapeHtml(node.label)}</strong> back to me like I've never read your notes. Hit the core mechanism and one key detail.”`
    ];

    const promptHtml = templates[Math.floor(Math.random() * templates.length)];
    const sourceText = node.snippets.map(s => s.text).join(' ');
    const rubricTerms = Array.from(new Set(tokenize(sourceText)))
      .filter(t => !node.id.includes(t))
      .slice(0, 7);

    currentDebate = {
      conceptId: node.id,
      conceptLabel: node.label,
      promptHtml,
      rubricTerms,
      snippets: node.snippets,
      neighbors
    };

    const m = getMasteryInfo(node.id);
    area.innerHTML = `
      <div class="study-card">
        <div class="card-tags">
          <span class="confidence-tag concept">Devil's Advocate</span>
          <span class="status-tag ${m.status}">${m.label}</span>
          <span class="tiny muted">${escapeHtml(node.label)}</span>
        </div>
        <div class="debate-prompt">${promptHtml}</div>
        <textarea id="debate-input" class="debate-textarea" rows="5" placeholder="Write your explanation or defense in your own words..."></textarea>
        <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;">
          <span class="tiny muted">We'll score coverage against your notes &amp; update the graph.</span>
          <button id="btn-submit-debate" class="btn btn-primary btn-xs" type="button">Grade my defense</button>
        </div>
        <div id="debate-feedback"></div>
      </div>
    `;

    $('btn-submit-debate').addEventListener('click', gradeDebate);
    $('debate-input').addEventListener('keydown', (e) => {
      if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') gradeDebate();
    });
    typesetMath(area);
  }

  async function gradeDebate() {
    if (!currentDebate) return;
    const answer = ($('debate-input')?.value || '').trim();
    const feedbackEl = $('debate-feedback');
    if (answer.length < 15) {
      feedbackEl.innerHTML = `<p class="tiny danger-text">Give me at least a full sentence so I can challenge and score your reasoning.</p>`;
      return;
    }

    const d = currentDebate;
    const btn = $('btn-submit-debate');
    btn.disabled = true;
    btn.textContent = 'Grading...';

    const answerTokens = new Set(tokenize(answer));
    const answerLower = answer.toLowerCase();
    const hitTerms = [];
    const missTerms = [];
    for (const term of d.rubricTerms) {
      // Prefix-friendly matching (e.g. "gradient" matches "gradients")
      const stem = term.slice(0, Math.max(4, term.length - 2));
      if (answerTokens.has(term) || answerLower.includes(stem)) hitTerms.push(term);
      else missTerms.push(term);
    }

    const coverage = d.rubricTerms.length > 0 ? hitTerms.length / d.rubricTerms.length : 0.5;
    const depthBonus = Math.min(0.25, answer.split(/\s+/).length / 100);
    const localScore = Math.min(100, Math.round((coverage * 0.78 + depthBonus) * 100));

    let finalScore = localScore;
    let critiqueHtml = '';

    if (hasAiAccess()) {
      try {
        const ref = d.snippets.map(s => `- ${s.text}`).join('\n');
        const prompt = `You are a strict but encouraging Devil's Advocate tutor. Grade the student's explanation of "${d.conceptLabel}" strictly against the reference notes.\nReturn JSON ONLY with keys: score (0-100 integer), verdict (short phrase), critique (2 sentences pointing out what was accurate and what nuance was missing), followup (1 sharp probing question).\n\nReference notes:\n${ref}\n\nStudent answer:\n${answer}`;
        const raw = await callGemini(prompt);
        const jsonMatch = raw && raw.match(/\{[\s\S]*\}/);
        if (jsonMatch) {
          const parsed = JSON.parse(jsonMatch[0]);
          if (Number.isFinite(parsed.score)) finalScore = Math.max(0, Math.min(100, Math.round(parsed.score)));
          critiqueHtml = `
            <p><strong>${escapeHtml(parsed.verdict || 'Assessment')}:</strong> ${escapeHtml(parsed.critique || '')}</p>
            ${parsed.followup ? `<p class="tiny muted" style="margin-top:6px;"><em>Follow-up pushback:</em> ${escapeHtml(parsed.followup)}</p>` : ''}
          `;
        }
      } catch (_) { /* fall back gracefully to local rubric */ }
    }

    if (!critiqueHtml) {
      const verdict = finalScore >= 75
        ? 'Solid defense — you captured the core idea.'
        : finalScore >= 45
          ? 'Halfway there — you missed a few important nuances from your notes.'
          : 'Weak spot exposed — review the source snippet below and retry.';
      critiqueHtml = `<p><strong>${verdict}</strong></p>`;
    }

    const boxClass = finalScore >= 75 ? 'ok' : finalScore >= 45 ? 'mid' : 'bad';
    recordMastery(d.conceptId, finalScore / 100, false);
    selectedNodeId = d.conceptId;
    renderGraph();
    renderInspector(d.conceptId);

    feedbackEl.innerHTML = `
      <div class="feedback-box ${boxClass}">
        <div style="display:flex;justify-content:space-between;align-items:center;">
          <strong>Reasoning Score</strong>
          <strong>${finalScore}/100</strong>
        </div>
        <div class="score-bar"><div class="score-fill" style="width:${finalScore}%"></div></div>
        ${critiqueHtml}
        <div class="keyword-pills">
          ${hitTerms.map(t => `<span class="kw-pill hit">✓ ${escapeHtml(t)}</span>`).join('')}
          ${missTerms.map(t => `<span class="kw-pill miss">missing: ${escapeHtml(t)}</span>`).join('')}
        </div>
        ${d.snippets[0] ? `
          <div class="snippet" style="margin-top:8px;">
            ${escapeHtml(d.snippets[0].text)}
            <cite>${escapeHtml(d.snippets[0].sourceTitle)} · line ${d.snippets[0].line}</cite>
          </div>
        ` : ''}
      </div>
    `;
    typesetMath(feedbackEl);
    btn.disabled = false;
    btn.textContent = 'Re-grade defense';
  }

  // --- Source Actions ---
  function addSource(title, content) {
    const cleanTitle = (title || 'Untitled Notes').trim();
    const cleanContent = (content || '').trim();
    if (!cleanContent) return;
    state.sources.unshift({
      id: uid(),
      title: cleanTitle,
      content: cleanContent,
      addedAt: Date.now()
    });
    saveState();
    rebuildKnowledge();
    // Auto-populate quiz & debate so user sees immediate value
    buildQuizQuestion();
    startDebate();
  }

  function removeSource(id) {
    state.sources = state.sources.filter(s => s.id !== id);
    saveState();
    rebuildKnowledge();
    if (state.sources.length === 0) {
      currentQuiz = null;
      currentDebate = null;
      currentExam = null;
      $('quiz-area').innerHTML = EMPTY_STATES.quiz;
      $('debate-area').innerHTML = EMPTY_STATES.debate;
      $('exam-meta-bar').classList.add('hidden');
      $('exam-area').innerHTML = EMPTY_STATES.exam;
      $('btn-share-exam').disabled = true;
      $('btn-export-exam').disabled = true;
      $('btn-print-exam').disabled = true;
    } else {
      buildQuizQuestion();
      startDebate();
    }
  }

  async function loadPdfJs() {
    if (pdfJsPromise) return pdfJsPromise;
    pdfJsPromise = import(PDFJS_CDN).then((mod) => {
      mod.GlobalWorkerOptions.workerSrc = 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/4.4.168/pdf.worker.min.mjs';
      return mod;
    });
    return pdfJsPromise;
  }

  function fileToBase64(file) {
    return new Promise((resolve, reject) => {
      const r = new FileReader();
      r.onload = () => resolve(String(r.result || '').split(',')[1] || '');
      r.onerror = () => reject(new Error('Could not read file'));
      r.readAsDataURL(file);
    });
  }

  async function extractPdfSource(file) {
    setSourceStatus(`Reading ${file.name}…`);
    const pdfjs = await loadPdfJs();
    const buf = await file.arrayBuffer();
    const doc = await pdfjs.getDocument({ data: buf }).promise;
    const total = doc.numPages;
    const textPages = [];
    for (let p = 1; p <= total; p++) {
      const page = await doc.getPage(p);
      const tc = await page.getTextContent();
      const str = tc.items.map(it => it.str).join(' ').replace(/\s+/g, ' ').trim();
      textPages.push(str);
    }
    const avgChars = textPages.join('').length / Math.max(1, total);
    if (avgChars >= 40) {
      const md = textPages.map((t, i) => `## Page ${i + 1}\n${t}`).join('\n\n');
      setSourceStatus(`Extracted text from ${total} PDF pages.`, 'ok');
      return md;
    }

    // Scanned / handwritten PDF → multimodal OCR on first MAX_OCR_PAGES pages
    const limit = Math.min(total, MAX_OCR_PAGES);
    const ocrParts = [];
    for (let p = 1; p <= limit; p++) {
      setSourceStatus(`Scanned PDF detected — OCR page ${p}/${limit}…`);
      const page = await doc.getPage(p);
      const vp = page.getViewport({ scale: 1.5 });
      const canvas = document.createElement('canvas');
      canvas.width = vp.width;
      canvas.height = vp.height;
      await page.render({ canvasContext: canvas.getContext('2d'), viewport: vp }).promise;
      const b64 = canvas.toDataURL('image/jpeg', 0.85).split(',')[1];
      const pageMd = await callGeminiOcr('image/jpeg', b64);
      if (pageMd) ocrParts.push(`## Page ${p}\n${pageMd}`);
    }
    const note = total > limit ? ` (first ${limit} of ${total} pages — paste/split rest as needed)` : '';
    setSourceStatus(`OCR finished for ${limit} scanned page(s)${note}.`, 'ok');
    return ocrParts.join('\n\n');
  }

  async function handleFiles(fileList) {
    const files = Array.from(fileList || []);
    for (const file of files) {
      const lower = file.name.toLowerCase();
      const cleanTitle = file.name.replace(/\.[^.]+$/, '');
      try {
        if (lower.endsWith('.pdf')) {
          const md = await extractPdfSource(file);
          if (md) addSource(cleanTitle, md);
        } else if (/\.(png|jpe?g|webp)$/.test(lower)) {
          setSourceStatus(`Transcribing image ${file.name}…`);
          const b64 = await fileToBase64(file);
          const md = await callGeminiOcr(file.type || 'image/jpeg', b64);
          if (md) {
            addSource(cleanTitle, md);
            setSourceStatus(`Transcribed ${file.name} into notes.`, 'ok');
          }
        } else {
          const text = await file.text();
          addSource(cleanTitle, text);
          setSourceStatus(`Loaded ${file.name}.`, 'ok');
        }
      } catch (err) {
        setSourceStatus(`${file.name}: ${err.message}`, 'error');
      }
    }
  }

  function exportBackupJson() {
    const payload = {
      version: 2,
      exportedAt: new Date().toISOString(),
      sources: state.sources,
      mastery: state.mastery,
      streak: state.streak
    };
    const url = URL.createObjectURL(new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = `notegraph_backup_${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    URL.revokeObjectURL(url);
    setSourceStatus('Backup JSON downloaded.', 'ok');
  }

  async function importBackupJson(file) {
    try {
      const parsed = JSON.parse(await file.text());
      if (!Array.isArray(parsed.sources)) throw new Error('Invalid backup format');
      const validSources = parsed.sources
        .filter(s => s && typeof s.title === 'string' && typeof s.content === 'string' && s.content.trim().length > 0)
        .map(s => ({ id: typeof s.id === 'string' && s.id ? s.id : uid(), title: s.title.slice(0, 160), content: s.content, addedAt: Number(s.addedAt) || Date.now() }));
      if (!validSources.length) throw new Error('No valid notes found in backup');
      state.sources = validSources;
      const cleanMastery = {};
      if (parsed.mastery && typeof parsed.mastery === 'object') {
        for (const [k, v] of Object.entries(parsed.mastery)) {
          if (v && Number.isFinite(v.attempts) && Number.isFinite(v.correct)) {
            cleanMastery[k] = { attempts: Math.max(0, v.attempts), correct: Math.max(0, v.correct), lastScore: Number.isFinite(v.lastScore) ? v.lastScore : 0 };
          }
        }
      }
      state.mastery = cleanMastery;
      state.streak = Number.isFinite(parsed.streak) ? Math.max(0, Math.floor(parsed.streak)) : 0;
      saveState();
      rebuildKnowledge();
      buildQuizQuestion();
      startDebate();
      setSourceStatus(`Restored ${state.sources.length} note(s) and mastery progress.`, 'ok');
    } catch (err) {
      setSourceStatus(`Restore failed: ${err.message}`, 'error');
    }
  }

  function encodeUtf8Base64Url(str) {
    const bytes = new TextEncoder().encode(str);
    let bin = '';
    bytes.forEach((b) => { bin += String.fromCharCode(b); });
    return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  }

  function decodeUtf8Base64Url(b64url) {
    const b64 = b64url.replace(/-/g, '+').replace(/_/g, '/');
    const pad = b64 + '='.repeat((4 - (b64.length % 4)) % 4);
    const bin = atob(pad);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return new TextDecoder().decode(bytes);
  }

  async function copyExamShareLink() {
    if (!currentExam) return;
    try {
      const b64 = encodeUtf8Base64Url(JSON.stringify(currentExam));
      const shareUrl = `${location.origin}${location.pathname}#paper=${b64}`;
      if (shareUrl.length > 32000) {
        setSourceStatus('Paper too large for URL link — use Export .md instead.', 'error');
        return;
      }
      if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
        await navigator.clipboard.writeText(shareUrl);
      } else {
        window.prompt('Copy this shareable paper link:', shareUrl);
      }
      const btn = $('btn-share-exam');
      const prev = btn.textContent;
      btn.textContent = 'Copied!';
      setTimeout(() => { btn.textContent = prev; }, 1600);
    } catch {
      setSourceStatus('Clipboard blocked — use Export .md instead.', 'error');
    }
  }

  async function loadSharedPaperFromUrl() {
    // 1. Optional Supabase short-link (?paper=<slug>)
    const params = new URLSearchParams(location.search);
    const slug = params.get('paper');
    if (slug && location.protocol.startsWith('http')) {
      try {
        const res = await fetch(`/api/community?kind=paper&slug=${encodeURIComponent(slug)}`);
        if (res.ok) {
          const data = await res.json();
          const paper = data?.paper?.paper_json;
          if (paper && Array.isArray(paper.questions) && paper.blueprint) {
            currentExam = paper;
            $('btn-share-exam').disabled = false;
            $('btn-export-exam').disabled = false;
            $('btn-print-exam').disabled = false;
            switchMode('exam');
            renderExamPaper();
            return true;
          }
        }
      } catch { /* fall through */ }
    }

    // 2. Zero-backend URL hash link (#paper=<base64url>)
    if (!location.hash.startsWith('#paper=')) return false;
    try {
      const parsed = JSON.parse(decodeUtf8Base64Url(location.hash.slice(7)));
      if (parsed && Array.isArray(parsed.questions) && parsed.blueprint && parsed.questions.every(q => q && typeof q.prompt === 'string' && Number.isFinite(q.marks))) {
        currentExam = parsed;
        $('btn-share-exam').disabled = false;
        $('btn-export-exam').disabled = false;
        $('btn-print-exam').disabled = false;
        switchMode('exam');
        renderExamPaper();
        return true;
      }
    } catch { /* ignore malformed hash */ }
    return false;
  }

  // --- Graph Pointer Interactions (Drag + Click) ---
  function setupGraphInteractions() {
    const svg = $('graph-svg');

    const getSvgPoint = (evt) => {
      const rect = svg.getBoundingClientRect();
      return { x: evt.clientX - rect.left, y: evt.clientY - rect.top };
    };

    svg.addEventListener('pointerdown', (evt) => {
      const nodeEl = evt.target.closest('.graph-node');
      if (!nodeEl) {
        selectedNodeId = null;
        $('node-inspector').classList.add('hidden');
        renderGraph();
        return;
      }
      const id = nodeEl.dataset.nodeId;
      const node = graph.nodeMap.get(id);
      if (!node) return;
      const pt = getSvgPoint(evt);
      dragState = { id, startX: pt.x, startY: pt.y, origX: node.x, origY: node.y };
      svg.setPointerCapture(evt.pointerId);
    });

    svg.addEventListener('pointermove', (evt) => {
      if (!dragState) return;
      const node = graph.nodeMap.get(dragState.id);
      if (!node) return;
      const pt = getSvgPoint(evt);
      node.x = Math.max(36, Math.min((svg.clientWidth || 560) - 36, dragState.origX + (pt.x - dragState.startX)));
      node.y = Math.max(36, Math.min((svg.clientHeight || 420) - 36, dragState.origY + (pt.y - dragState.startY)));
      renderGraph();
    });

    const endDrag = () => {
      if (!dragState) return;
      const id = dragState.id;
      dragState = null;
      selectedNodeId = id;
      renderGraph();
      renderInspector(id);
    };
    svg.addEventListener('pointerup', endDrag);
    svg.addEventListener('pointercancel', endDrag);
  }

  // --- Wire Up Events ---
  function init() {
    let savedTheme = 'paper';
    try { savedTheme = localStorage.getItem(THEME_KEY) || 'paper'; } catch { /* default */ }
    applyTheme(savedTheme);
    document.querySelectorAll('[data-theme-pick]').forEach(btn => {
      btn.addEventListener('click', () => applyTheme(btn.dataset.themePick));
    });
    setupGraphInteractions();

    // Sample buttons
    document.querySelectorAll('[data-sample]').forEach(btn => {
      btn.addEventListener('click', () => {
        const s = SAMPLES[btn.dataset.sample];
        if (!s) return;
        const already = state.sources.some(x => x.title === s.title);
        if (!already) addSource(s.title, s.content);
        else {
          rebuildKnowledge();
          buildQuizQuestion();
          startDebate();
        }
      });
    });

    // File upload & drag/drop
    const fileInput = $('file-input');
    const dropzone = $('dropzone');
    fileInput.addEventListener('change', () => {
      handleFiles(fileInput.files);
      fileInput.value = '';
    });
    ['dragenter', 'dragover'].forEach(ev => {
      dropzone.addEventListener(ev, e => { e.preventDefault(); dropzone.classList.add('drag-over'); });
    });
    ['dragleave', 'drop'].forEach(ev => {
      dropzone.addEventListener(ev, e => { e.preventDefault(); dropzone.classList.remove('drag-over'); });
    });
    dropzone.addEventListener('drop', e => handleFiles(e.dataTransfer?.files));

    // Remove source
    $('source-list').addEventListener('click', e => {
      const btn = e.target.closest('[data-remove-src]');
      if (btn) removeSource(btn.dataset.removeSrc);
    });

    // Reset all
    $('btn-clear-all').addEventListener('click', () => {
      state.sources = [];
      state.mastery = {};
      state.streak = 0;
      selectedNodeId = null;
      currentQuiz = null;
      currentDebate = null;
      currentExam = null;
      saveState();
      rebuildKnowledge();
      $('quiz-area').innerHTML = EMPTY_STATES.quiz;
      $('debate-area').innerHTML = EMPTY_STATES.debate;
      $('exam-meta-bar').classList.add('hidden');
      $('exam-area').innerHTML = EMPTY_STATES.exam;
      $('btn-share-exam').disabled = true;
      $('btn-export-exam').disabled = true;
      $('btn-print-exam').disabled = true;
    });

    // Paste modal
    $('btn-add-paste').addEventListener('click', () => {
      $('paste-title').value = '';
      $('paste-content').value = '';
      $('modal-paste').classList.remove('hidden');
      $('paste-title').focus();
    });
    $('btn-save-paste').addEventListener('click', () => {
      const title = $('paste-title').value.trim() || 'Pasted Notes';
      const content = $('paste-content').value.trim();
      if (!content) return;
      addSource(title, content);
      $('modal-paste').classList.add('hidden');
    });

    // Backup / Restore
    $('btn-backup').addEventListener('click', exportBackupJson);
    $('restore-input').addEventListener('change', (e) => {
      const f = e.target.files?.[0];
      if (f) importBackupJson(f);
      e.target.value = '';
    });

    // Settings modal
    $('btn-settings').addEventListener('click', () => {
      $('gemini-key-input').value = state.geminiKey || '';
      $('gemini-model-input').value = state.geminiModel || 'gemini-3.5-flash-lite';
      $('settings-feedback').textContent = proxyState === 'live'
        ? 'Connected to secure /api/ai server proxy.'
        : (state.geminiKey ? 'Using personal browser-only Gemini key.' : 'Running in zero-setup Local Engine mode.');
      $('modal-settings').classList.remove('hidden');
    });
    $('btn-save-settings').addEventListener('click', () => {
      state.geminiKey = $('gemini-key-input').value.trim();
      state.geminiModel = $('gemini-model-input').value.trim() || 'gemini-3.5-flash-lite';
      saveState();
      renderAiBadge();
      $('modal-settings').classList.add('hidden');
    });
    $('btn-clear-cache').addEventListener('click', () => {
      try { localStorage.removeItem(AI_CACHE_KEY); } catch {}
      $('settings-feedback').textContent = 'AI response cache cleared.';
    });
    $('btn-clear-key').addEventListener('click', () => {
      state.geminiKey = '';
      $('gemini-key-input').value = '';
      saveState();
      renderAiBadge();
      $('modal-settings').classList.add('hidden');
    });

    // Close modals (click or Escape key)
    document.querySelectorAll('[data-close-modal]').forEach(btn => {
      btn.addEventListener('click', () => $(btn.dataset.closeModal).classList.add('hidden'));
    });
    document.querySelectorAll('.modal').forEach(modal => {
      modal.addEventListener('click', e => { if (e.target === modal) modal.classList.add('hidden'); });
    });
    document.addEventListener('keydown', e => {
      if (e.key === 'Escape') {
        document.querySelectorAll('.modal').forEach(modal => modal.classList.add('hidden'));
      }
    });

    // Graph controls
    $('btn-relayout').addEventListener('click', () => {
      graph.nodeMap.forEach(n => { n.x = undefined; n.y = undefined; });
      rebuildKnowledge();
    });
    $('insp-close').addEventListener('click', () => {
      selectedNodeId = null;
      $('node-inspector').classList.add('hidden');
      renderGraph();
    });
    $('insp-quiz').addEventListener('click', () => {
      if (!selectedNodeId) return;
      switchMode('quiz');
      buildQuizQuestion(selectedNodeId);
    });
    $('insp-debate').addEventListener('click', () => {
      if (!selectedNodeId) return;
      switchMode('debate');
      startDebate(selectedNodeId);
    });

    // Mode tabs
    document.querySelectorAll('.mode-tab').forEach(btn => {
      btn.addEventListener('click', () => {
        switchMode(btn.dataset.mode);
        if (btn.dataset.mode === 'exam' && !currentExam && graph.nodes.length > 0 && !state.geminiKey) {
          generateExamPaper();
        }
      });
    });

    // Quiz, Exam Paper & Debate actions
    populateExamSelector('', 'sppu_endsem');
    $('exam-search').addEventListener('input', (e) => populateExamSelector(e.target.value));
    $('exam-blueprint').addEventListener('change', renderExamInfoStrip);
    $('btn-new-question').addEventListener('click', () => buildQuizQuestion());
    $('btn-new-debate').addEventListener('click', () => startDebate());
    $('btn-generate-exam').addEventListener('click', () => generateExamPaper());
    $('btn-share-exam').addEventListener('click', () => copyExamShareLink());
    $('btn-export-exam').addEventListener('click', () => exportExamMarkdown());
    $('btn-print-exam').addEventListener('click', () => window.print());

    // Ask Notes form
    $('ask-form').addEventListener('submit', e => {
      e.preventDefault();
      const input = $('ask-input');
      const q = input.value.trim();
      if (!q) return;
      input.value = '';
      handleAsk(q);
    });

    // Resize relayout gently
    window.addEventListener('resize', () => {
      if (graph.nodes.length > 0) {
        runForceLayout(40);
        renderGraph();
      }
    });

    // Initial load: seed sample if empty, detect proxy, handle shortcuts/shared papers, register PWA SW
    if (state.sources.length === 0) {
      addSource(SAMPLES.neural.title, SAMPLES.neural.content);
    } else {
      rebuildKnowledge();
      buildQuizQuestion();
      startDebate();
    }
    if (location.hash === '#mode=exam') {
      switchMode('exam');
      if (!currentExam && graph.nodes.length > 0) generateExamPaper();
    } else if (location.hash === '#mode=quiz') {
      switchMode('quiz');
    } else if (location.hash.startsWith('#exam=')) {
      const targetId = location.hash.slice(6).trim();
      if (EXAM_BLUEPRINTS[targetId]) {
        populateExamSelector('', targetId);
        switchMode('exam');
        if (graph.nodes.length > 0) generateExamPaper();
      }
    }
    loadSharedPaperFromUrl();
    probeProxyHealth();
    if ('serviceWorker' in navigator && location.protocol.startsWith('http')) {
      navigator.serviceWorker.register('/sw.js').catch(() => { /* optional offline cache */ });
    }
  }

  init();
})();
