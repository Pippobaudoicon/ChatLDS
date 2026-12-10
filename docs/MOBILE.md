# ChatLDS Mobile — Backend Sync Contract

The native apps (`../chatlds-app`, SwiftUI on iOS and Compose on Android) are
**thin clients over THIS API**. The backend stays unchanged for the happy path. When you change any
of the surfaces below, update the mobile app **in the same change** and add a
`CHANGELOG.md` entry.

Architecture and plan: `docs/MOBILE_APP_PLAN.md` (written for the old Expo app) and
`../chatlds-app/SPEC.md`.

## What the app consumes

- **Auth** — Clerk **bearer** (`Authorization: Bearer <session token>`), verified
  by `src/proxy.ts`. Unauthenticated API requests `307 → /sign-in`; a valid
  bearer passes straight through. Keep bearer auth working.
- **POST `/api/conversations`** — create; app reads `id` + `initialMessageId`.
- **POST `/api/chat`** — **AI SDK UI Message Stream** (SSE, protocol `v1`; the
  server runs ai@7, the app parses it with ai@6 — verified compatible in 0.12.85)
  with `useChat`. Don't change the stream protocol without bumping the mobile client's
  `ai` / `@ai-sdk/react` pins to match. **Request contract:** send only the
  latest UI message (`messages: messages.slice(-1)`) — the server reads only
  `messages.at(-1)` and loads history from the DB, while every message's
  `metadata` carries its full sources/versions. The schema is unchanged
  (`messages` is any array), so older clients that send everything still work.
  Only `trigger: "regenerate-message"` regenerates an answer; a retry that
  resends the history as a submit becomes a new turn, even when it carries a
  `messageId` (0.12.75).
  Sources arrive before the answer text: after each tool step the stream sends
  `message-metadata` `{sources}` (same list as the final `finish` metadata), so
  clients that merge it show citation chips while the text streams (0.12.110).
- **GET `/api/conversations`**, **GET `/api/conversations/[id]`** — list / history (M2).
  The list takes optional `?q=` (case-insensitive title search, 0.12.80).
- **GET `/api/chat/[id]/stream`** — resume in-flight answer (M2).
- Used by the app since mobile 1.0.5: **POST `/api/conversations/[id]/follow-ups`**
  returns `{ messageId, followUps: string[] }` (suggested next questions for the
  latest answer), also stored as `details.followUps` on that message in
  GET `/api/conversations/[id]`. Both are additive; ignoring them is fine.
- **GET `/api/sources`** (0.12.102) — public, no auth, cached 5 min:
  `{ "standard": [...ALL_SOURCES], "super": [...SUPER_SOURCES] }` (ids only, display
  order, straight from `types.ts`). Apps read the source lists from here instead of
  hardcoding them; Standard now includes `gospel_teachings`.
- **Default sources** (0.12.108): `DEFAULT_SOURCES` = scriptures, conference, handbook,
  study_helps, gospel_teachings. The apps keep a hand-copied list; saved choices on
  existing installs are not migrated.
- **SourceChunk** (0.12.105) gains three optional fields: `authority` (string),
  `verseNotes` and `citedInTalks` (`Record<verse, string[]>`, scripture chunks only).
  They travel in message sources and `sourcesJson`; the apps' models ignore unknown keys
  (Kotlin `ignoreUnknownKeys`, Swift `Codable`), so no app change is needed. Payload
  impact: about +0.4 KB per scripture source on average (p90 1 KB).
- **Exact-verse sources** (0.12.127): scripture sources may now have ids ending in
  `:verses` (`scriptures:ita:zech:9:9-11:verses`) with the usual fields — `title`
  "Zaccaria 9:9-11", `verse` "9-11", numbered `text`, `url` with
  `&id=p9-p11#p9`. A new tool name `get_verses` can appear in progress events.
  Cross-referenced scriptures and short semantic scripture hits arrive the same way
  (one `:verses` source per run of cited verses). No app change needed (the apps
  neither parse ids nor branch on tool names).
- Realtime voice (`/api/realtime/*`, 0.12.86) is web-only for now; the app does not use it.
- **DELETE `/api/account`** (0.12.88) — in-app account deletion required by App
  Store / Play. Bearer auth, no body, `204` on success, `502 { error }` on failure
  (safe to retry). First cancels any paid Clerk Billing subscription items
  immediately (no proration/refund handling), then erases all stored user data
  and the Clerk user; transient caches (Redis usage counters, remember keys,
  resumable streams, logs) expire on their own TTL. On `204` the app must drop
  its token and cancel in-flight requests. Consumed by the native apps in
  `../chatlds-app`, not the old Expo app.
- **POST `/api/billing/handoff`** (0.12.90) — Bearer auth, no body, `401 { error }`
  if not signed in, else `200 { url }`: a `/sign-in?__clerk_ticket=…&redirect_url=/billing`
  link on the server's own origin (dev.chatlds.it -> dev.chatlds.it). The ticket is
  single-use and expires in 60s, so open it in the system browser immediately. If
  that browser is already signed in as the same user (`uid` in the URL), the server
  skips the ticket and sends it straight to `/billing`; if it is signed in as a
  different user, it stays on that account's home (no purchase on the wrong
  account). Consumed by `../chatlds-app`.
- **Sensitive-data consent** (0.12.114, GDPR art. 9) — `GET /api/settings` now also
  returns `sensitiveDataConsent: { version: string, consentedAt: string } | null`;
  `PUT /api/settings` accepts `{ "sensitiveDataConsent": true }` (record: server stamps
  now + policy version) or `false` (withdraw), alone or with the other fields. The web
  chat asks before the first message. **Since 0.12.122 the server rejects signed-in
  users without consent**: `POST /api/chat`, `POST /api/conversations` and
  `POST /api/feedback` return `403 {"error":"consent_required"}`; app builds without
  the consent step can no longer send. Apps must show the same step (since 0.12.123: one line, one "Accept and continue"
  button, no checkbox, link to the policy; a bottom sheet; block sending
  until `true` is saved, a withdraw action in Settings). The Android `UserSettings`
  model decodes with `ignoreUnknownKeys`, so the extra field is safe.
  Since 0.12.115 memory needs it too: without recorded consent the server does not
  build, update or use memory (no cron refresh, no feedback memory, no memory tools or
  memory brief in chat), a manual `POST /api/memory` returns `result.enabled: false`,
  and `POST /api/conversations/{id}/follow-ups` returns `{ messageId, followUps: [] }`
  (no model call), which the apps already treat as "no suggestions".
- **Google Play Billing** (0.12.117) — see the section below.
- On the M2 radar: `/api/feedback`, `/api/memory`, `/api/settings`, `/api/search`.

## Google Play Billing contract (0.12.117)

Package `it.chatlds.app`, subscription `chatlds_pro` (1.99 EUR/month, 18.99 EUR/year,
7-day trial). The server verifies and **acknowledges**; the app never acknowledges.

**Account id (required).** Pass `setObfuscatedAccountId(sha256(clerkUserId))`, UTF-8,
lowercase hex, 64 chars, on **every** purchase and plan change. A different value
means `409`; a missing one makes the purchase belong to whoever verifies it first.
Don't use `DEFERRED` replacement mode for plan changes until it has been checked with
a license tester.

### `GET /api/billing/subscription` (additive fields)

```jsonc
{
  "plan": "pro",              // "guest" | "free" | "pro": gate the UI on this
  "isPro": true,
  "source": "play",           // "web" | "play" | "both" | null (not Pro); see below
  "play": {                   // null when there is nothing current
    "productId": "chatlds_pro",
    "basePlanId": "monthly",  // string | null
    "state": "SUBSCRIPTION_STATE_ACTIVE",  // Google's value
    "expiresAt": 1799999999000,            // epoch ms | null
    "autoRenewing": true
  }
  // billingConfigured, billingStatus, subscription (web/Clerk only), limits,
  // usage, usageAvailable, configuredPlans: unchanged
}
```

- `play` can be set while `plan` is `free`: `…_ON_HOLD`, `…_PAUSED`, `…_PENDING`
  (show the state and the Play subscription centre link, not a Subscribe button).
- `source` is **absent** (not null) while the server has no Google Play service-account
  key: offer no Play purchase then (`verify` would answer 503). `play` can still be
  present.
- `source` `web` in a Play install: no offers, and no link to web billing.
- `expiresAt` can be slightly in the past while `plan` is `pro` (Play's 24 h silent
  grace period).
- Call it at launch and on foreground: it also recovers a renewal whose notification
  was lost.

### `POST /api/billing/play/verify`

Bearer (or cookie) auth. Body `{ "purchaseToken": "…" }`. Idempotent. Call it right
after a purchase; after sign-in, at app start and on foreground, call it for every
`queryPurchasesAsync(SUBS)` result that is not acknowledged, and for all of them when
the server's `plan` is not `pro`. **Google refunds a purchase that is not acknowledged
within 3 days**, and a first purchase can't be attributed to a user until this call.

| Status | Body | App |
|---|---|---|
| 200 | same as the GET | `plan` decides; a pending purchase answers 200 with `plan: "free"` |
| 400 | `{ "error": "unknown_product" }` (or `"Bad Request"` for a bad body) | not a current `chatlds_pro` purchase: don't retry |
| 401 | `{ "error": "Unauthorized" }` | sign in (guests can't buy) |
| 409 | `{ "error": "owned_by_other_account" }` | "linked to another ChatLDS account", no Subscribe button |
| 429 | `{ "error": "rate_limited", "reset": <epoch ms> }` + `Retry-After` (seconds) | more than 120 calls per user in an hour: treat as "retry later" (silent on background checks), don't loop |
| 502 | `{ "error": "google" }` | **re-read the GET first**: Pro may already be on (only the acknowledge failed). Show no failure then; retry verify later |
| 503 | `{ "error": "not_configured" }` | server not set up: retry later |
| 500 | `{ "error": "internal" }` | retry later |

### Account deletion

`DELETE /api/account` now also cancels renewing Play subscriptions (no refund) before
deleting anything; `502` still means nothing was deleted and a retry is safe. The
delete confirmation must say "An active Google Play subscription will be cancelled."

`POST /api/billing/play/rtdn` is for Google Pub/Sub only; the app never calls it.

## Copied types

The native apps' hand-copied models (`../chatlds-app`) are a subset of `src/lib/types.ts` +
`src/lib/api/validation.ts` (`SourceType`, `UiLanguage`, `DEFAULT_SOURCES`, the
create-conversation response). **If you change those shapes, update the copy.**

## Don'ts

- Don't require CORS for native — native `fetch` has no CORS. But keep the current
  LAN dev IP in `next.config` `allowedDevOrigins` so phone testing works.
- Don't surface the web Stripe/Clerk checkout inside a store build (App/Play IAP
  rules — see `docs/MOBILE_APP_PLAN.md` billing).
