-- Migration: Articles feed (breakout Substack articles)
-- Run once in Supabase → SQL Editor. Safe to re-run: every statement is
-- idempotent, and it only ADDS two new tables, so nothing existing changes.
--
--   articles         one row per breakout article. Public read, like `outliers`.
--   article_sources  the publications the ingest watches. Service role only.
--
-- Written by /api/ingest-articles (api/ingest.js?job=articles), which runs
-- several times a day from vercel.json crons.

create table if not exists articles (
  id text primary key,                 -- '<publication_id>/<slug>'
  host text not null,                  -- 'www.noorman.blog', 'alexanderomance.substack.com'
  pub_name text,
  author_name text,
  author_photo text,
  title text not null,
  subtitle text,
  excerpt text,
  url text not null,
  cover_url text,
  published_at timestamptz not null,
  likes int not null default 0,        -- Substack reaction_count
  restacks int not null default 0,
  comments int not null default 0,
  baseline numeric,                    -- the publication's median likes
  multiple numeric,                    -- likes / baseline
  paid boolean default false,          -- audience = only_paid (title and cover still public)
  first_seen timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists articles_published_idx on articles (published_at desc);
create index if not exists articles_multiple_idx on articles (multiple desc);
create index if not exists articles_likes_idx on articles (likes desc);

alter table articles enable row level security;
drop policy if exists "anyone can read articles" on articles;
create policy "anyone can read articles" on articles for select using (true);
-- No insert/update/delete policies: only the service role writes.

create table if not exists article_sources (
  host text primary key,               -- where /api/v1/archive is served
  name text,
  pub_id bigint,                       -- Substack publication id (for recommendations)
  origin text,                         -- 'seed' | 'category' | 'recommended'
  baseline numeric,
  last_checked timestamptz,
  recs_checked timestamptz,
  top_checked timestamptz,
  fails int not null default 0,
  active boolean not null default true,
  added_at timestamptz not null default now()
);

create index if not exists article_sources_due_idx on article_sources (active, last_checked asc nulls first);

alter table article_sources enable row level security;
-- No policies: the service role is the only reader and writer.

-- Discovery cursor (which category page to crawl next). One row.
create table if not exists article_crawl (
  id int primary key default 1,
  cursor int not null default 0,
  updated_at timestamptz default now()
);
alter table article_crawl enable row level security;
