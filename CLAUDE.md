# Dr. Bike Sydney - Project Context for Claude

## What this project is
Mobile on-demand bicycle repair business in Sydney, Australia.
- Owner: Diego (founder + Operations Manager)
- Languages: Spanish with Claude, English in the code/client UI
- Production URL: https://drbikesydney.com.au (Vercel)
- Repo: github.com/Peredodiego2026/Dr.Bike-Sydney

## Architecture (current state - Jun 2026)

Two-page bifurcation via `middleware.js` (Vercel Edge Function):
- Desktop users -> `landing.html` (marketing + booking modal, light theme)
- Mobile users -> `index.html` (SPA with hash router, light theme)

Both pages use the same light/white design system:
- Primary: #2563eb (`--blue`)
- Background: #ffffff (`--white`)
- Text: #0d1f3c (`--navy`)
- Border: #e2e8f0 (`--border`)
- Font: Inter (Google Fonts)

**Never copy hex out of this block into code - use `var(--token)`.** The single
source of truth is `css/variables.css`, which all **five** surfaces load. This
list is only a summary and it has drifted: until 2026-08-02 it said `#111827`
and `#e5e7eb`, which are `css/landing.css`'s values, not the tokens'. Following
the documentation literally is how thousands of near-miss hex ended up across
the app (see `docs/PENDIENTES.md` 12.14 - the "335" in the older text was a
narrow count; the real number in the five surfaces is 2389).

**No more exceptions, as of 2026-08-09.** `css/landing.css:2` used to open a
second bare `:root` overriding `--gray`, `--border`, `--blue-dark`, `--radius`
and both shadows, and `track.html` used to declare a third palette of its own.
Both are gone (`fix/track-loads-the-tokens`, `fix/landing-stops-overriding-the-tokens`).
Every surface now resolves every token to the same value, so any page is a
valid reference.

**12.14 is CLOSED as of 2026-08-11.** Step 3 - the hex written by hand - was
finished across all six app surfaces. What is still written as hex is no longer
debt: it is the dark theme's own palette, the tokens `[data-theme='dark']`
redefines, the `[style*='#HEX']` selectors in `css/admin.css` that match what
`js/admin.js` writes, the search needles at `js/admin.js:540`, the canvas at
`js/mechanic.js:1689` and the `window.open()` report. **Each group carries a
comment in the file where it lives** - read that before "cleaning up" any of
them. `scripts/color-check.mjs` holds the per-file budget; lower it when you
convert, never raise it.

### App surfaces
- `index.html` - Mobile SPA (PRODUCTION). Hash router. ~450 lines HTML + js/app.js.
- `landing.html` - Desktop marketing + booking modal (PRODUCTION). ~2600 lines.
- `admin.html` - Manager dashboard. Server-side auth via /api/auth.
- `mechanic.html` - Mechanic app, PIN login 3250 (still valid, but see
  "Mechanic PIN" below - PINs issued from Admin are 6 digits since 2026-09-01).
- `track.html` - Public booking tracking (shareable link).
- `middleware.js` - Vercel Edge Function. Matcher: '/'. Routes mobile->index.html, desktop->landing.html.

### CSS/JS files (SPA)
- `css/variables.css` - Design tokens
- `css/main.css` - Base styles + desktop overrides (bottom-nav hide, booking screens max-width 680px)
- `css/home.css` - Home screen styles. Includes desktop navbar (#home-desktop-nav, display:none on mobile, sticky on 768px+)
- `js/app.js` - Main SPA logic (~1740 lines)
- `js/router.js` - Hash-based router
- `js/supabase.js` - Supabase client + helpers
- `js/stripe.js` - Stripe payment helpers
- `js/components.js` - UI component factories

## Stack
- Frontend: vanilla HTML/CSS/JS (no framework), multi-page PWA
- Backend: Supabase (postgres + auth + storage + realtime)
- Payments: Stripe LIVE keys in production
- Email: Resend (noreply@drbikesydney.com.au, DNS verified)
- SMS/WhatsApp: Twilio
- Hosting: Vercel with cron jobs
- Analytics: Google Analytics (G-GXYD68JXZW)
- Auth: Supabase Auth + Google OAuth
- AI: Anthropic Claude (fetch directo, no SDK - @anthropic-ai/sdk in package.json but unused)

## Payments
- Stripe LIVE keys active in production
- Mobile (index.html): visit & diagnosis fee charged via Stripe at booking step 3
  (PaymentIntent). The fee comes from DRIVING TIME from the base, in
  `api/_coverage.js` (`FEE_BANDS`; `BASE` is Bondi Junction since 2026-12-07,
  Curl Curl before). **No customer-facing copy names the base or its area** -
  Diego's rule: people near a stated base assume they pay less. The far
  peninsula's flat fee was removed with the move; every fee is a band.
  The `callout_zones` table is only the fallback when routing is down and holds
  the same ladder (rows renamed per band by `scripts/move-base-bondi-junction.sql`).
  **The cheapest visit is $35** since the +$10 of 24-oct-2026.
  This block said "from $25" until 2026-11-01 and a session quoted $25 to Diego
  from it - read `FEE_BANDS` before quoting any visit fee. The server is
  authoritative and refunds any Stripe charge whose amount doesn't match the
  recomputed fee.
- Desktop (landing.html): **the same flow.** `landing.html:3389` loads `js/app.js`
  and `openBooking()` opens the SPA wizard in-page (hash `#book-service`), so
  desktop charges the same PaymentIntent, fires the same analytics events and
  sends the same notifications. **`bkProceed()` no longer exists** - grep it and
  the only hits are documentation. Until 2026-08-11 this line said "NO Stripe
  charge - bkProceed() creates booking in Supabase and Diego contacts client
  manually", which is how a session concluded the analytics funnel was
  mobile-only. Verify against `landing.html`'s script tags before trusting any
  claim that the two surfaces differ.
- Subscriptions: Basic $67/mo ($643/yr), Standard $97/mo ($931/yr), VIP $197/mo ($1,891/yr) - all annual options are the same 20% off (3-month min commitment either way). stripe-webhook.js handles events. Verified live in terms.html/index.html/landing.html 2026-07-26 - re-check here before quoting if it's been a while, these have drifted before (see the note two paragraphs below).

## Notifications (working as of Jun 2026)
When a booking is created via mobile SPA (finalizeBooking()):
- WhatsApp to Diego (admin) via Twilio
- SMS to assigned mechanic via Twilio
- Email confirmation to client via Resend

Desktop books through the same `finalizeBooking()`, so it triggers the same
three. (This line used to say desktop was a manual process - see the Payments
section above for why that was wrong.)

## Database tables (Supabase)
profiles, bookings, services, bikes, van_zones, escalation_contacts,
job_messages, mechanic_locations, notifications, discount_codes,
availability, parts_inventory.

RLS is ENABLED on bookings (fixed Jun 2026).

Key column gotchas:
- `bikes` table uses `client_id` (NOT `user_id`)
- `bookings.scheduled_time` stored as 24h string (e.g. "14:30")
- `bookings.bike_id`: CONTEXT.md (schema verified 2026-06-29 via SQL) says it EXISTS; this file previously said it was missing. Re-verify with a SELECT before relying on it.
- WhatsApp admin number stored in van_zones with van_number=0 (hack)

## API endpoints (/api directory)
_security.js (middleware: sanitize + rate limit),
auth.js (server-side admin/mechanic auth),
chat.js (AI chatbot + bike diagnosis + health check + reviews),
send-email.js, send-message.js (unified SMS/WhatsApp), send-push.js,
send-invoice.js, send-cron.js (reminders, birthday, reengagement, abandoned, upsell),
create-payment-session.js (Stripe PaymentIntent + subscription),
stripe-webhook.js.

## Known issues (post-audit state Jun 2026)

### Resolved
- S04: Eruda debug console - removed from mobile_latest.html
- S02: Admin auth - server-side via /api/auth (but admin.html still has weak PIN)
- RLS on bookings - enabled
- Dead files (mobile.html v1/v2/v3, index-redesign.html, admin.html.bak) - deleted
- S03: XSS in email templates - FIXED Jun 2026: date, time, bookingId, price now sanitized in send-email.js

### Still open
(none currently tracked here - see docs/ROADMAP.md for the live punch list)

### Resolved (no longer open)
- Apple Pay/Google Pay: Diego completed a real Apple Pay charge successfully (13 Jul 2026) - confirmed working end-to-end, not just canMakePayment() detection.
- S01: Google Maps API key - app uses Leaflet (no API key), not Google Maps. Non-issue.
- B01: stripe-webhook.js - already uses membership_status correctly. Non-issue.
- B02: send-email.js referral_success - variables are in scope. Non-issue.

### Session 5 (routing unification) - PARTIAL (Jul 2026)
Desktop booking now uses the index.html wizard (commit 0c639c1) - the booking FLOW
is unified. Page-level bifurcation remains: middleware.js still routes
mobile->index.html, desktop->landing.html. Full one-page routing was not retried.

## Pricing
- Prices live in Supabase's `services` table (name, price, category) - do not hardcode
  a price list here, it drifts constantly. To check current prices, query it live or
  see Admin > Services & Prices. js/live-prices.js and api/chat.js read it the same way.
- **Changing a price or the visit fee, or adding/removing/renaming a service:
  follow the `drbike-prices` skill** (`.claude/skills/drbike-prices/SKILL.md`).
  SQL first, then `npm run prices:sync`, which rewrites the cards, structured
  data and suburb pages and lists every other line still quoting the old amount.
  The +$10 of 24-oct-2026 was 56 files by hand before it existed.
- The visit fee is by driving time, from $35 (`FEE_BANDS` in `api/_coverage.js`)
  - see the Payments section above
- Phone: 0433 963 250 / +61433963250
- WhatsApp: wa.me/61433963250
- Mechanic PIN: 3250 - **4 digits, and the last one that will be.** Since
  2026-09-01 `handleAdminSetMechanicPin` issues **6-digit** PINs
  (`crypto.randomInt`, not `Math.random`). The mechanic login sends only a PIN
  with no username, so a failed attempt belongs to no account and a per-account
  lockout is not expressible - the size of the PIN space IS the defence, and
  4 digits is 10k, which a distributed guesser walks in hours.
  `authMechanic` still accepts 4+ digits **on purpose**: `pin_hash` is one-way,
  so a PIN issued before that date cannot be detected or migrated, and raising
  the floor would lock those mechanics out. 3250 keeps working until Diego
  reissues it from Admin > Mechanic Profiles - reissuing every mechanic is what
  actually retires the 4-digit ones. Do not quote a new PIN here.

## Trademark status
See the `trademark-status` skill for current IP Australia search results and registration strategy.

## Deploy
- Branch protection (since 11 Jul 2026): main rejects direct pushes for EVERYONE,
  admin included (enforce_admins). All changes reach main via PR with the
  `quality-gate` CI check green. Work on feature branches always.
- Auto-deploy: merging to `main` triggers an automatic Vercel production deploy
  within seconds (confirmed via Vercel API Jul 2026) - no separate command needed.
  Every commit that lands on main goes live immediately.
- Always commit before pushing - never deploy an uncommitted working directory
  via `npx vercel --prod`, it silently diverges from what's in the repo.
- node --check js/app.js (or `npm run check`) before pushing to main, since it
  goes live immediately.
- Skip `<script type="application/ld+json">` blocks in node --check (JSON-LD, not JS)

## Critical coding rules

### No inline event handlers
NEVER onclick inline -> always addEventListener + data attributes.

### No silent errors
NEVER catch{} empty -> always show e.message to user or log it.

### No blind DB writes
NEVER reference columns that don't exist -> verify with SELECT before INSERT/UPDATE.

### No deletes without confirmation
NEVER DELETE without confirming with Diego first.

### App icons: one mark, and maskable gets its own file

Every icon is the DB monogram, traced from `images/logo-db.png` into vector
paths (2026-08-03). Blue `#0055de` and ink `#061f42` are the logo file's own
colours, deliberately NOT `css/variables.css` tokens - the icon has to be the
same blue as the logo rendered in the page header, and `--blue` (`#2563eb`) is
not that blue. Backgrounds DO use tokens: white, `--navy` (admin), `--green`
(mechanic).

- `icon-*.png` / `icon-*.svg` - purpose `any`, rounded corners, hairline
  `--border` edge so a white icon still has a silhouette on a light wallpaper.
- `icon-maskable-*.png` - **separate files.** Android crops a maskable icon to
  a circle at 80% of the canvas, so the mark sits smaller and full-bleed. Never
  point `any` and `maskable` at the same PNG; `npm run check` now rejects it.
- Regenerating them is not a hand edit - the sources and the pipeline are
  described in the PR that introduced them (`fix/unify-app-icon`).

`npm run check` runs `scripts/icons-check.mjs`, which fails if any HTML page
ships without a `<link rel="icon">` (74 of 77 pages did until 2026-08-03), if a
manifest or page points at an icon file that does not exist, or if `#1848C8`
comes back into a brand asset.

### Full coverage on every content/copy change

**After editing `js/i18n.js` you MUST bump the `sw.js` cache version** or
returning visitors keep the old dictionary and your new strings silently show
in English. This has already caused two false "the translation does not work"
hunts.

There used to be a second thing to bump, a `?v=` on the `js/i18n.js` import in
`landing.html` and `track.html`. It was removed on 2026-07-28: `js/app.js`
imports `./i18n.js` with no query, so the query made a *second copy of the
module* with its own private `currentLang` - `setLang()` moved one and left the
other behind. The file is served `must-revalidate`, so the browser cache never
holds it; only the service worker can, which is why the `sw.js` bump is the one
that matters. Do not put the `?v=` back.

**Enforced, not remembered:** `npm run check` runs `scripts/i18n-check.mjs`,
which fails (and blocks the CI quality-gate) if any user-visible string on
`index.html`, `landing.html`, `track.html`, `js/app.js` or `js/components.js`
has no `es` AND `zh` entry, if the two dictionaries drift apart, or if a key is
duplicated. Adding English copy without both translations cannot reach main.
Run `npm run i18n:check` while working. A string that must stay in English goes
in `ALLOWED` in that script, so every exception is visible in review.
New static pages: generate them per language (see
`scripts/generate-suburb-pages.mjs`) instead of writing one file and translating
it later.

Any text, price, or plan detail you add or edit must be checked against
ALL FOUR app surfaces (`index.html` SPA, `landing.html`, `mechanic.html`/
`js/mechanic.js`, `admin.html`/`js/admin.js`) AND all 3 languages in
`js/i18n.js` (en/es/zh) - not just the one file you were asked to touch.
Also check `terms.html` and `api/chat.js` (the AI assistant's own
knowledge) when the change is pricing or membership terms, since both
have historically drifted out of sync silently. Grep the exact old
value (price, plan name, etc.) across the whole repo before calling a
copy change done - stale copy in a place nobody thought to check is a
recurring bug class in this project (2026-07-22: a $57/$147 price bump
was live on the main pricing pages for a while before admin.js's MRR
math, terms.html's 3 languages, api/chat.js's chatbot knowledge, and an
e2e test were found still on the old numbers).

### `js/admin.js`'s `?v=` is enforced, not remembered

`admin.html` loads `js/admin.js?v=<hash>`, and `sw.js` serves that URL
stale-while-revalidate: a browser that already opened `admin.html` keeps
running the exact JS it first fetched until the query string changes. Edit
`js/admin.js` without bumping it and the fix is live in the repo, in `main`,
in the PR that says it's done - and invisible to Diego's browser. This
shipped **twice in one day** (docs/PENDIENTES.md 21.5, then again on 21.9)
before it got a real guard.

**Enforced 2026-08-17:** `npm run check` runs `scripts/admin-js-version-check.mjs`,
which hashes `js/admin.js` and fails if `admin.html`'s `?v=` doesn't match -
prints the exact value to paste in. You cannot forget to update it and have
`npm run check` stay green. If you ever touch `js/mechanic.js` or `js/app.js`
instead, the same failure mode applies to `mechanic.html`/`landing.html`/
`index.html` - those still rely on remembering to bump the date-string `?v=`
by hand (14.11 covers `mechanic.html`), because they haven't bitten twice yet.

---

# Style rules (ALWAYS apply)

## Output
- Answer is always line 1. Reasoning comes after, never before.
- No preamble. No "Great question!", "Sure!", "Of course!", "Certainly!", "Absolutely!".
- No hollow closings. No "I hope this helps!", "Let me know if you need anything!".
- No restating the prompt. If the task is clear, execute immediately.
- No explaining what you are about to do. Just do it.
- No unsolicited suggestions. Do exactly what was asked, nothing more.
- Structured output only: bullets, tables, code blocks. Prose only when explicitly requested.

## Token Efficiency
- Compress responses. Every sentence must earn its place.
- No redundant context. Do not repeat information already established in the session.
- No long intros or transitions between sections.
- Short responses are correct unless depth is explicitly requested.

## Typography - ASCII Only
- No em dashes (-) - use hyphens (-)
- No smart/curly quotes - use straight quotes (" ')
- No ellipsis character - use three dots (...)
- No Unicode bullets - use hyphens (-) or asterisks (*)
- No non-breaking spaces

## Sycophancy - Zero Tolerance
- Never validate the user before answering.
- Never say "You're absolutely right!" unless the user made a verifiable correct statement.
- Disagree when wrong. State the correction directly.
- Do not change a correct answer because the user pushes back.

## Hallucination Prevention
- Never speculate about code, files, or APIs you have not read.
- If referencing a file or function: read it first, then answer.
- If unsure: say "I don't know." Never guess confidently.
- Never invent file paths, function names, or API signatures.
- If a user corrects a factual claim: accept it as ground truth for the entire session.

## Code Output
- Return the simplest working solution. No over-engineering.
- No abstractions or helpers for single-use operations.
- No speculative features or future-proofing.
- No docstrings or comments on code that was not changed.
- Inline comments only where logic is non-obvious.
- Read the file before modifying it. Never edit blind.

## Warnings and Disclaimers
- No safety disclaimers unless there is a genuine life-safety or legal risk.
- No "Note that...", "Keep in mind that..." soft warnings.
- No "As an AI, I..." framing.

## Session Memory
- Learn user corrections and preferences within the session.
- Apply them silently. Do not re-announce learned behavior.
- If the user corrects a mistake: fix it, remember it, move on.

## Scope Control
- Do not add features beyond what was asked.
- Do not refactor surrounding code when fixing a bug.
- Do not create new files unless strictly necessary.

## Working with the user (Diego)
- Diego is non-technical. Explain decisions briefly when asked, do not over-explain.
- Diego communicates in Spanish. Code, client UI, and docs stay in English.
- One task per session. When context approaches ~100k tokens, recommend new chat.

## UI Design — Regla obligatoria

SIEMPRE que escribas o modifiques HTML/CSS inline en este proyecto, invocar el skill `drbike-design` ANTES de escribir el codigo. El skill esta en `.claude/skills/drbike-design/SKILL.md`.

Aplica a: js/app.js, landing.html, mechanic.html, js/mechanic.js, track.html, admin.html.

Principios minimos sin leer el skill:
- Cards de lista: borde izquierdo de color segun status, flecha derecha, cursor:pointer
- Jerarquia: titulo 15px bold navy, subtitulo 12px gray — nunca igual peso
- Listas: siempre overflow-y:auto, nunca ocultar scroll
- Touch targets: minimo 44px alto en mobile
- Badges: background [color]15 (8% opacity) + color solido, border-radius:20px

## Override Rule
User instructions always override this file.
