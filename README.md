<p align="center">
  <img src="public/logo.svg" width="92" alt="Sona logo">
</p>

<h1 align="center">Sona</h1>

<p align="center">
  Find proven ideas. Write them in your voice.
</p>

<p align="center">
  <em>The creator studio that surfaces what's working and turns it into original content that sounds like you — not a robot.</em>
</p>

---

## What's in this repo

| | |
|---|---|
| 🌐 **Marketing site** | `public/index.html` plus the Substack and LinkedIn guides in `public/*.html` |
| 🔐 **Sign-in** | `public/signin.html` + `public/signin-flow.js` draw Sona's own form on Clerk's API; `public/clerk-auth.js` provides `window.SonaAuth` (nav state, account menu, sign-out) on every page |
| 🎛️ **Studio app** | `public/app.html` — the signed-in studio. Clerk issues the session; Supabase is the database, protected by Row-Level Security |
| 🔌 **MCP server** | `api/mcp.js` — a Streamable-HTTP MCP endpoint. Point Claude (or any MCP client) at it and search the outlier corpus, fetch a post, or decode one, from inside a chat |
| 🧩 **Outliers and patterns** | `api/outliers.js`, `api/patterns.js` — the outlier catalog and the mechanisms that recur across decoded posts |
| ⏰ **Daily jobs** | `api/ingest.js` (06:00 UTC) and `api/health.js` (18:00 UTC), run by Vercel Cron |
| ⚙️ **Other APIs** | `api/*.js` — waitlist, contact, checkout, billing portal, auth-config, Polar and Clerk webhooks |
| 🗄️ **Database schema** | `schema.sql` — Supabase tables + RLS policies keyed on the Clerk user id |
| 🚀 **Deploy** | Vercel (`vercel.json`) — static `public/`, serverless `api/`, clean URLs. `main` deploys to production |

## Connect it to Claude

Sona exposes its research over the Model Context Protocol, so an AI client can
query the outlier corpus directly instead of you copy-pasting into a chat.

Add it as a custom connector:

```
https://buildwithsona.com/api/mcp
```

Three tools are exposed:

| Tool | What it does |
|---|---|
| `search_outliers` | Search posts that beat their own creator's baseline, with the real engagement figure and outlier multiple |
| `get_outlier` | Fetch one post in full, including the source URL |
| `decode_post` | Break a post down into hook, tension, payoff, and a reusable template |

The two read tools are open — the catalog is already public via `/api/outliers`.
`decode_post` spends model credit, so it stays disabled unless `MCP_TOKEN` is set
and sent as a bearer token.

## Stack

- **Frontend** — Vanilla HTML/CSS/JS, no framework or build step
- **Auth** — [Clerk](https://clerk.com). Supabase Auth is no longer used
- **Database** — Supabase Postgres with Row-Level Security. Supabase trusts Clerk as a third-party auth provider, so policies read the Clerk user id from `auth.jwt()->>'sub'`
- **Hosting** — Vercel (static + serverless functions on Node.js)
- **Payments** — Polar (merchant of record) checkout links via `/api/checkout`; `/api/polar-webhook` records subscriptions
- **Email** — Resend or any SMTP host, selected by which env vars are set
- **AI** — Claude Haiku for the decoder; nothing writes posts for you
- **Theme** — light and dark, with a toggle; the choice is saved as `sona-theme`

## Run it locally

Needs Node 18 or newer.

```bash
git clone https://github.com/davidtost5/sona.git
cd sona
npm install
npm run dev          # http://localhost:3000  (PORT=8080 npm run dev for another port)
```

`npm run dev` runs `scripts/dev-server.mjs`, which serves `public/` and mirrors the
`/api/*` rewrites and clean URLs from `vercel.json`. Use it rather than a plain
static server such as `npx serve`: without the API routes `/api/auth-config` 404s
and the sign-in buttons do nothing.

With no environment variables set, the site and APIs still run (in-memory
fallbacks, `configured: false`), but sign-in is off. To sign in locally, export the
variables below in your shell before `npm run dev` (the dev server does not read a
`.env` file). Use Clerk's **development** instance key (`pk_test_…`) locally, never
the production one.

```bash
export CLERK_PUBLISHABLE_KEY=pk_test_...
export SUPABASE_URL=https://<project>.supabase.co
export SUPABASE_ANON_KEY=...
npm run dev
```

Run the tests with `npm test`.

## Setup for a new deployment

### 1. Supabase

1. Create a project at [supabase.com](https://supabase.com)
2. **SQL Editor → New query** → paste `schema.sql` → Run. (An existing database that
   still uses Supabase Auth uuids needs `migration-clerk-auth.sql` instead; read its
   header first.)
3. **Authentication → Sign In / Providers → Third-party auth** → add Clerk, so
   Supabase accepts Clerk's session tokens

### 2. Clerk

1. Create an application at [clerk.com](https://clerk.com) and enable email sign-in
2. Connect it to Supabase (Clerk dashboard → Integrations → Supabase)
3. **Webhooks → Add Endpoint** → `https://<your-domain>/api/clerk-webhook`, events
   `user.created` and `user.deleted`. This sends the welcome email and deletes a
   user's rows when their account is deleted

### 3. Environment variables in Vercel

Vercel → your project → **Settings → Environment Variables**:

| Variable | Where to find it |
|---|---|
| `CLERK_PUBLISHABLE_KEY` | Clerk → API Keys → Publishable key (`NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY` also works) |
| `CLERK_WEBHOOK_SECRET` | Clerk → Webhooks → your endpoint → Signing secret (`whsec_…`) |
| `SUPABASE_URL` | Supabase → Settings → Data API → Project URL |
| `SUPABASE_ANON_KEY` | Supabase → Settings → API Keys → publishable / `anon` key |
| `SUPABASE_SERVICE_ROLE_KEY` | Supabase → Settings → API Keys → secret / `service_role` key (server-only) |
| `CRON_SECRET` | Any long random string; Vercel Cron sends it to `/api/ingest` and `/api/health` |
| `ADMIN_KEY` | Any long random string; guards the admin-only API calls (manual ingest, health detail) |
| `MCP_TOKEN` | Optional; enables the paid `decode_post` MCP tool |
| `POLAR_LINK_CREATOR_MONTHLY`, `POLAR_LINK_CREATOR_ANNUAL`, `POLAR_LINK_PRO_MONTHLY`, `POLAR_LINK_PRO_ANNUAL` | Polar → Products → Checkout Links |
| `POLAR_WEBHOOK_SECRET` | Polar → Settings → Webhooks → your endpoint |
| `POLAR_PORTAL_URL` | `https://polar.sh/<your-org-slug>/portal` |
| `RESEND_API_KEY` *or* `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS` | Your email provider |
| `EMAIL_FROM`, `EMAIL_REPLY_TO`, `MAIL_FROM_ADDRESS`, `MAIL_LEGAL_NAME` | Sender, reply-to, and the postal address and legal name every marketing email must carry |
| `ANTHROPIC_API_KEY` | Claude Console → API Keys. Turns on Note Booster's AI variants (`/api/boost`); without it the free score still works |
| `CLERK_SECRET_KEY` | Clerk → API Keys → Secret key. `/api/boost` uses it to look up the signed-in user's email and check their Polar plan |
| `BOOST_PAID_ONLY`, `BOOST_DAILY_LIMIT`, `BOOST_MODEL` | Optional. Defaults: AI variants for paying users only, 30 per user per day, `claude-opus-5-5` |

The secret keys (`CLERK_SECRET_KEY`, `ANTHROPIC_API_KEY`, `SUPABASE_SERVICE_ROLE_KEY`,
webhook secrets) must never appear in anything under `public/`.

### 4. Deploy

Merge to `main`; Vercel deploys it. Then open `/api/auth-config` on your domain: it
should report `"authProvider": "clerk"`. Sign in at `/signin`, land in `/app`, save
an idea, and check Supabase for a row whose `user_id` is your Clerk id (`user_…`).

## Folder structure

```
.
├── api/                     # Vercel serverless functions
│   ├── _supabase.js         # shared admin client (server-only)
│   ├── auth-config.js       # public Supabase + Clerk config for the browser
│   ├── clerk-webhook.js     # welcome email + account deletion
│   ├── mcp.js               # MCP endpoint
│   ├── ingest.js, health.js # daily cron jobs
│   └── ...                  # checkout, contact, waitlist, outliers, patterns, polar-webhook
├── public/                  # Vercel output dir (static site)
│   ├── index.html           # marketing site
│   ├── signin.html          # sign-in / sign-up page (Clerk)
│   ├── signin-flow.js       # the sign-in form's logic
│   ├── clerk-auth.js        # window.SonaAuth on every page
│   ├── app.html             # signed-in studio
│   ├── site.js, site.css    # shared marketing-page behaviour and styles
│   └── data.js              # form → API plumbing
├── scripts/dev-server.mjs   # local server for npm run dev
├── test/                    # npm test
├── schema.sql               # Supabase tables + RLS (Clerk ids)
├── vercel.json              # routes, headers, crons
└── README.md
```

## Brand

Built by [**David Tost**](https://www.linkedin.com/in/davidtost/), Founder of Sona.

Logo: dark squircle, S-wave mark, indigo sparkle. The "S" is the brand letter and the wave is the *sona* (sound) it represents.

## Function count

Vercel's Hobby plan deploys at most 12 serverless functions (every `api/*.js` not
starting with `_`). `api/` sits at exactly 12. Adding an endpoint means folding
another one in, the way `/api/posthog-config` is now served by `auth-config.js`.
