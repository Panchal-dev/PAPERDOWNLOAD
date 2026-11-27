# GTU Papers & Syllabus Downloader (fixed build)

Next.js 16 app that fetches previous-year GTU question papers and the official
syllabus for any course + subject codes. No login, no captcha, no database.
Requires Node 22.23.4+ / 24.22.1+ / 26.12.1+ (Node 24 LTS recommended).

## What each subject gets

- Syllabus
- Single paper for every session listed in GTU's official repository
- Merge Summer: all summer papers, oldest → newest, one PDF
- Merge Winter: all winter papers, oldest → newest, one PDF
- Merge All: every paper, oldest → newest (S2017, W2017, S2018 …), one PDF

Select any files (checkboxes / Select all) and pick one of three actions:

1. Individually: each file is saved directly (no new tab)
2. Merge in order: one PDF (per subject: syllabus first, then papers oldest → newest; duplicates removed)
3. .zip: one archive built in the browser with a progress bar

## How it works (and why)

- Each subject starts two independent lookups: a metadata request to the
  [official GTU repository](https://www.gtu.ac.in/student-corner/examination/question-paper-repository)
  through `/api/papers`, and a syllabus `HEAD` through `/api/pdf`. The interface
  shows each result as soon as its lookup finishes. Search downloads no PDF bodies.
- Papers open directly on GTU. Downloads and merge/ZIP source reads use `/api/pdf`,
  which verifies and streams the upstream PDF with a download filename.
- Vercel can cache archive metadata for five minutes and streamed PDFs for one
  hour. The app writes no PDFs to server storage. The tab's in-memory file cache
  is capped at 32 MiB; entries expire after five minutes.
- Merge and ZIP are built in the browser. Merging uses a module Web Worker with
  a main-thread fallback.
- `/` is statically rendered. Shareable `?course=…&subjects=…` state is read in
  the client inside a `<Suspense>` boundary, not with `await searchParams`.

## Security

- A CSP is sent from `next.config.ts`. In production, `connect-src` allows only
  this origin.
  `script-src` uses `'unsafe-inline'` because Next's bootstrap and the no-flash
  theme script are inline; a nonce would force every page to be dynamic.
- The archive and PDF proxies follow no redirects, so an upstream
  redirect cannot move a request off the allow-listed hosts.
- `/api/visitors` accepts only UUID visitor ids, caps the request body at 1 KB,
  runs `PFADD` + `PFCOUNT` in one Upstash pipeline, and is rate-limited with
  `@upstash/ratelimit`. The in-memory limiter used by `/api/pdf` prefers
  `x-real-ip` and the last `x-forwarded-for` entry, so it is not spoofable by a
  client-supplied first value.
- `/api/health` no longer exposes the Node version.

## Run

```bash
pnpm install           # Node 22.23.4+ / 24.22.1+ / 26.12.1+
pnpm dev               # http://localhost:3000
pnpm lint && pnpm typecheck && pnpm test
pnpm build && pnpm start
```

pnpm is the only supported package manager: `pnpm-lock.yaml` is the single
lockfile and `packageManager` pins the pnpm version. Vercel detects both
automatically, so no build settings are needed.

Self-contained Node server (any VPS / box):

```bash
NEXT_OUTPUT=standalone NEXT_PUBLIC_APP_URL=https://your.domain pnpm build
cp -r .next/static .next/standalone/.next/static
cd .next/standalone && PORT=3000 HOSTNAME=0.0.0.0 node server.js
```

## Deploy to Vercel

Import the repo, framework Next.js, no build settings needed. Environment variables:

| Name | Required | Purpose |
|---|---|---|
| `NEXT_PUBLIC_APP_URL` | recommended | Canonical site URL for metadata, robots.txt and sitemap.xml (default `https://paper.devang.live`) |
| `UPSTASH_REDIS_REST_URL`, `UPSTASH_REDIS_REST_TOKEN` | optional | Visitor counter; hidden when unset |

No Turnstile keys any more; the captcha was removed.

## Structure

```
src/app/api/papers/[course]/[subject]/route.ts  GTU archive metadata
src/app/api/pdf/[course]/[subject]/[session]/route.ts  streamed PDFs and syllabus metadata
src/app/api/visitors/route.ts  UUID-validated, rate-limited HyperLogLog counter
src/lib/paper-engine.ts     progressive lookups, lazy full fetch, Blob cache, merge orchestration
src/lib/pdf-merge.ts        shared pdf-lib merge routine
src/lib/merge-worker.ts     module Web Worker for merging
src/lib/zip-client.ts       client-zip archive
src/lib/sessions.ts         exam session ordering
src/server/rate-limit.ts    in-memory limiter + trusted client-key derivation
src/components/download/    results panel, rows, bulk toolbar
src/proxy.ts                404 (not 500) for malformed /papers/... URLs
```
