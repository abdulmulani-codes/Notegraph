-- NoteGraph v2 — Supabase / Postgres Schema
-- Run this in your Supabase SQL Editor to enable:
--   1. Cross-device private notes & mastery sync (with Auth + RLS)
--   2. Shareable mock exam paper short-links (/api/community?kind=paper&slug=...)
--   3. Opt-in Community Study Library (e.g., pooled Op-Amp / SPPU notes with upvotes + full-text search)
--   4. Shared server-side AI response cache (repeat queries cost $0)

-- 1. Private User Notes
create table if not exists public.notes (
  id text primary key,
  user_id uuid not null references auth.users(id) on delete cascade,
  title text not null,
  content text not null,
  updated_at timestamptz not null default now()
);

alter table public.notes enable row level security;

create policy "Users manage own notes"
  on public.notes for all
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);

-- 2. Concept Mastery & Streak State
create table if not exists public.mastery_state (
  user_id uuid primary key references auth.users(id) on delete cascade,
  mastery jsonb not null default '{}'::jsonb,
  streak integer not null default 0,
  updated_at timestamptz not null default now()
);

alter table public.mastery_state enable row level security;

create policy "Users manage own mastery"
  on public.mastery_state for all
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);

-- 3. Shareable Mock Exam Papers
create table if not exists public.shared_papers (
  slug text primary key,
  owner_id uuid not null references auth.users(id) on delete cascade,
  blueprint_id text not null,
  title text not null,
  paper_json jsonb not null,
  created_at timestamptz not null default now()
);

alter table public.shared_papers enable row level security;

create policy "Anyone can read shared papers"
  on public.shared_papers for select
  using (true);

create policy "Authenticated users publish own papers"
  on public.shared_papers for insert
  to authenticated
  with check (auth.uid() = owner_id);

create policy "Owners delete own papers"
  on public.shared_papers for delete
  to authenticated
  using (auth.uid() = owner_id);

-- 4. Opt-In Community Study Library (authenticated submit + moderation + FTS)
create table if not exists public.community_notes (
  id text primary key,
  owner_id uuid not null references auth.users(id) on delete cascade,
  title text not null,
  subject text not null default 'General',
  unit text not null default '',
  content text not null,
  visibility text not null default 'public' check (visibility in ('public', 'hidden')),
  moderation_status text not null default 'pending' check (moderation_status in ('pending', 'approved', 'rejected')),
  upvotes integer not null default 0,
  search_vec tsvector generated always as (
    to_tsvector('english', coalesce(title, '') || ' ' || coalesce(subject, '') || ' ' || coalesce(content, ''))
  ) stored,
  updated_at timestamptz not null default now()
);

create index if not exists community_notes_search_idx on public.community_notes using gin (search_vec);
create index if not exists community_notes_subject_idx on public.community_notes (subject, upvotes desc);

alter table public.community_notes enable row level security;

create policy "Public reads approved community notes"
  on public.community_notes for select
  using (visibility = 'public' and moderation_status = 'approved');

create policy "Owners read own community notes"
  on public.community_notes for select
  to authenticated
  using (auth.uid() = owner_id);

create policy "Authenticated users submit pending notes"
  on public.community_notes for insert
  to authenticated
  with check (
    auth.uid() = owner_id
    and visibility = 'public'
    and moderation_status = 'pending'
    and upvotes = 0
  );

create policy "Owners update own community notes"
  on public.community_notes for update
  to authenticated
  using (auth.uid() = owner_id)
  with check (auth.uid() = owner_id and moderation_status = 'pending');

create policy "Owners delete own community notes"
  on public.community_notes for delete
  to authenticated
  using (auth.uid() = owner_id);

-- 5. Server-Side AI Response Cache (service-role key only from backend proxy)
create table if not exists public.ai_cache (
  cache_key text primary key,
  model text not null,
  response_text text not null,
  created_at timestamptz not null default now()
);

alter table public.ai_cache enable row level security;
-- Intentionally no anon policies: accessed strictly via SUPABASE_SERVICE_ROLE_KEY in ai.mjs.
