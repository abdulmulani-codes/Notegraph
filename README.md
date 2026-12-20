# NoteGraph — Active Mastery Study Studio

A zero-build, installable PWA that turns study notes (`.txt`, `.md`, typed/handwritten `.pdf`, and note photos) into an interactive **concept graph**, **adaptive blind-spot quizzes**, **Devil's Advocate teach-back challenges**, **grounded Q&A with line-level citations**, and **37 real exam-pattern mock papers** covering universities, school boards, CA/CS/CMA, UPSC/MPSC, entrance, banking, SSC, defence, and global exams.

## Key Features
- **37 Exam Blueprints ([exams.js](exams.js) + [exams.html](exams.html)):**
  - **Universities (9):** SPPU 2024 NEP (60M ESE + 40M CCE), Mumbai Univ NEP (60M), VTU, Anna Univ Reg 2025, AKTU (70M), GTU (70M), JNTUH (75M), Delhi Univ UGCF (70M), Custom Mix.
  - **School Boards (6):** CBSE Class 10 & 12 (50-20-30), ICSE Class 10, ISC Class 12, Maharashtra SSC & HSC.
  - **CA / CS / CMA (5):** ICAI CA Foundation, CA Inter (30:70), CA Final (30:70 + Open-Book IBS), ICSI CS Executive/Prof, ICMAI CMA Inter/Final.
  - **Civil Services & PSC (3):** UPSC Prelims (`+2/−0.66`), UPSC Mains (`10M/15M`), MPSC Rajyaseva (`+2/−0.50`).
  - **Entrance Exams (6):** JEE Main, JEE Advanced, NEET UG, GATE (MCQ/MSQ/NAT), MHT-CET (0 neg), CLAT UG.
  - **Govt, MBA & Global (8):** CAT (MCQ + TITA), SSC CGL, IBPS/SBI PO, RRB NTPC, UGC NET, CUET UG, NDA/CDS, Digital SAT.
- **Live Concept Graph** — Drag-to-arrange nodes with mastery heat colors (*New / Blind Spot / Shaky / Mastered*).
- **PDF & Image OCR Pipeline** — Lazy-loaded **PDF.js** for typed PDFs + **Gemini multimodal OCR** for scanned/handwritten notes.
- **Rich Markdown, Tables & KaTeX Math** — Headings, bullet lists, truth tables, K-maps, and `$...$` / `$$...$$` equations.
- **Installable Offline PWA** — `manifest.webmanifest` + `sw.js` (`v3` caching all pages and `exams.js`).
- **Backup / Restore & Shareable Papers** — Validated JSON backup/restore + UTF-8 URL hash (`#paper=...`) and optional Supabase short-links (`?paper=<slug>`).
- **Secure Serverless Backend (Zero npm deps):**
  - [`netlify/functions/ai.mjs`](netlify/functions/ai.mjs) — `/api/ai` Gemini proxy (`GET` health, 20 req/min/IP, 25s timeout, LRU + optional Supabase cache, OCR).
  - [`netlify/functions/community.mjs`](netlify/functions/community.mjs) — `/api/community` optional Supabase-backed shared papers & community notes library.
- **Full SEO:** `exams.html` searchable directory with `ItemList` JSON-LD, `index.html` `WebApplication` JSON-LD, Open Graph / Twitter Cards, `robots.txt`, `sitemap.xml`, `404.html`, and HSTS/security headers in `netlify.toml`.

## Run Locally & Deploy
- **Offline:** Open `index.html` (or `exams.html`) directly in any browser.
- **With `/api/ai` proxy:** Copy `.env.example` to `.env`, set `GEMINI_API_KEY`, run `netlify dev`.
- **Deploy to Netlify:** Push to GitHub → import on Netlify → set `GEMINI_API_KEY` (Functions scope) → update canonical domain (`notegraph.netlify.app`) in `index.html`, `exams.html`, `robots.txt`, and `sitemap.xml`.
