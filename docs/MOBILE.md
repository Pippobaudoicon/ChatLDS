# ChatLDS Mobile — Backend Sync Contract

The native apps (`../chatlds-app`, SwiftUI on iOS and Compose on Android) are
**thin clients over THIS API**. The backend stays unchanged for the happy path. When you change any
of the surfaces below, update the mobile app **in the same change** and add a
`CHANGELOG.md` entry.

Architecture and plan: `docs/MOBILE_APP_PLAN.md` (written for the old Expo app) and
`../chatlds-app/SPEC.md`.

## What the app consumes

- **Auth** — `Authorization: Bearer <token>` on every request; `401` when it is missing
  or no longer valid. Since 0.12.145 the token is ours (Better Auth); a Clerk session token
  is still accepted until 30 days after the cutover (`CLERK_BRIDGE_UNTIL`).
  - **Already signed in with Clerk:** call **POST `/api/auth/clerk`** once with the Clerk
    token. `204`, and our token is in the **`set-auth-token` response header**. Store it, then
    sign out of the Clerk SDK. Safe to repeat if the response is lost. `409`: this account
    can't be moved (its email has another account here, or it is banned): show the sign-in
    screen.
  - **Signing in:** the standard endpoints, all `POST` with JSON:
    `/api/auth/sign-in/email` `{email, password}`;
    `/api/auth/email-otp/send-verification-otp` `{email, type: "sign-in"}` then
    `/api/auth/sign-in/email-otp` `{email, otp}` (existing accounts only; an unknown email
    gets the same `200` but no code);
    `/api/auth/sign-up/email` `{email, password, name}` then
    `/api/auth/email-otp/verify-email` `{email, otp, password}`: since 0.12.172 send the password
    just typed (at sign-up, or at the sign-in that answered `EMAIL_NOT_VERIFIED`) again with the
    code, and it becomes the account's. `password` is optional: without it the account keeps the one of the
    sign-up, but if two sign-ups with different passwords came before the code it has none, and
    `/sign-in/email` answers `INVALID_EMAIL_OR_PASSWORD` until a reset;
    `/api/auth/email-otp/request-password-reset` `{email}` then
    `/api/auth/email-otp/reset-password` `{email, otp, password}`;
    `/api/auth/sign-in/social` `{provider: "google", idToken: {token}}` with a Google ID token
    whose audience is our **web** client id.
    Every one that signs in returns the token in `set-auth-token`. Use that header, **not**
    the `token` in the body, which is unsigned and refused.
  - Errors are `{code, message}` (`INVALID_EMAIL_OR_PASSWORD`, `EMAIL_NOT_VERIFIED` (a new code
    was just sent), `INVALID_OTP`, `OTP_EXPIRED`, `TOO_MANY_ATTEMPTS`), or `429` with
    `X-Retry-After` seconds. One address gets at most 5 emails an hour; after that the answer
    is the same but nothing is sent, and the last code still works.
  - Since 0.12.176: `name` has at most 100 characters; a longer one at `/sign-up/email` (or `/update-user`)
    answers `400 INVALID_NAME`. Android already stops at 100. A longer name from Google is cut.
  - Since 0.12.172: `429 CODE_ATTEMPTS` when a code is asked for or given, after 20 wrong codes on
    one account, until 6 hours after the first. The password and Google still work.
  - The token does not change. It lasts 90 days from the last day it was used; any API
    request extends it. Sign out: **POST `/api/auth/sign-out`**.
  - `GET /api/auth/get-session` returns `{session, user: {id, name, email, image}}` or `null`.
    Since 0.12.154 `user` also has `role`, `banned`, `banReason`, `banExpires` and
    `twoFactorEnabled`: ignore them.
  - Admins only (0.12.154): with two-factor on, `/sign-in/email` answers `200`
    `{twoFactorRedirect: true}` **without** `set-auth-token`. The apps have no screen for the code:
    an admin signs in with an emailed code or Google.
  - `403 BANNED_USER` from any sign-in: an admin banned the account.
  - Since 0.12.157, new codes worth their own message: `400 PASSWORD_COMPROMISED` (sign-up, new
    password, and the password sent with `verify-email`: it is in a known data breach, choose another; at a reset or `verify-email` the emailed code is still
    good), `400 DISPOSABLE_EMAIL` (sign-up), `429 PASSWORD_ATTEMPTS` (`/sign-in/email`, 5 wrong
    passwords from this address: up to 15 minutes, or an emailed code, or a reset, which lets them in
    at once). From the third wrong password on an account an answer takes 2
    seconds more. Don't send an `Origin` header: with our site's own, Vercel BotID would refuse the app.
  - Send `Accept-Language`: it picks the language of the emails.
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
  A regenerate whose `messageId` is no longer an answer of the chat gets `409 { "error": "answer_changed" }` (0.12.183), before
  it counts against the limit: load the chat again. It happens with a stream's message id, after another device regenerated the
  answer; the stored numeric `id` that the apps send stays the same, so nothing changes for them. It used to regenerate the
  last answer instead. Optional `versionCount`: how many versions of that answer the client knows (1 if none are stored); if the
  server has another number, the same `409`. The website sends it: otherwise its own index in `versions`, when it shares, could
  name a version made on another device. The other `409` of this route, a plain text, still means that an answer is being written.
  Sources arrive before the answer text: after each tool step the stream sends
  `message-metadata` `{sources}` (same list as the final `finish` metadata), so
  clients that merge it show citation chips while the text streams (0.12.110).
  Since 0.12.137 it can come again during the text, with a longer or changed list, when
  the answer cites a source of an earlier answer: replace the previous list. `[n]` still
  opens `sources[n - 1]` of the same answer, and an answer written without a search now has
  the earlier sources it cites in its own `sources`. Released apps need no change.
- **GET `/api/conversations`**, **GET `/api/conversations/[id]`** — list / history (M2).
  The list takes optional `?q=` (case-insensitive title search, 0.12.80).
  Since 0.12.182 a message of GET `/api/conversations/[id]` can have `feedback` (`"up"`|`"down"`): the caller's own
  latest vote on it (`POST /api/feedback`), absent with no vote. A regenerated answer keeps it, as on the website.
- **GET `/api/chat/[id]/stream`** — resume in-flight answer (M2).
- **POST / DELETE `/api/chat/[id]/notify`** (0.12.165, Android) — "answer ready" push, see the
  section below.
- Used by the app since mobile 1.0.5: **POST `/api/conversations/[id]/follow-ups`**
  returns `{ messageId, followUps: string[] }` (suggested next questions for the
  latest answer), also stored as `details.followUps` on that message in
  GET `/api/conversations/[id]`. Both are additive; ignoring them is fine.
- **Share chat** (0.12.183) — not used by the apps yet. Bearer auth; guests get `401` (offer sign-up), someone
  else's chat `404`. Every method of `/api/conversations/[id]/share` answers with the state it leaves:
  `{ "title": "…", "shared": { "url", "title", "updatedAt" } | null }`. The outer `title` is the chat's title now, the one that
  would be published; the inner one is the published one.
  - **GET** reads it; call it when the window opens. It publishes nothing.
  - **POST** creates the link, only after the user confirms a window that says anyone with the link can read the chat
    without an account, shows `title` and asks to check for personal things. If already shared, it refreshes the copy.
  - **PUT** is "Update": publishes the chat as it is now, same `url`. `shared: null` means it was closed elsewhere, and stays closed.
  - **DELETE** closes the link at once. A later POST gives a different `url`.
  - **Up to an answer**: `?upTo=<answer id>` on all four methods is another link, with the chat from the start through that
    answer. Use it for the share icon under an answer, in place of sending its text, with a window that says it stops there.
    The id is the message's `id`, or the stream's message id for an answer just received. One link for each answer,
    independent of the others and of the whole chat's: GET finds the one already made, PUT never goes past the answer, DELETE
    closes only that one. A regenerated answer keeps its link. `404` also if the id isn't an answer of this chat.
  - POST and PUT body: `{ "versions": { "<answer id>": 0 } }`, for **every** answer on screen the index in `versionsJson` of
    the version shown; `0` if it has only one, or none stored (old chats). The key is the message's `id`, or the stream's message
    id for an answer just received. The text comes from the server. An index that doesn't exist: the latest version.
  - Always send `versions`: then nothing that isn't on screen gets published. Without it (old builds) the latest of every
    answer is, with no check. With `?upTo=`, only the answers up to that one count; the others may be there too.
  - POST and PUT, `409`, nothing published and an existing link left as it was:
    - `{ "error": "answer_not_on_screen" }`: an answer to publish isn't in `versions` (regenerated or written on another
      device, or hidden here). Load GET `/api/conversations/[id]` again, show it, say that the chat has been updated and to
      read it again before sharing. Don't resend by yourself.
    - `{ "error": "answer_not_ready" }`: an answer is being written, or there is none yet. Try again when it is finished.
  - With `?upTo=<stream id>`, a `404` can also mean that the answer was regenerated elsewhere: do the same as for `answer_not_on_screen`.
  - The check goes by id: an answer stopped halfway has the right id and the whole text on the server. Load the chat again before sharing it.
  - POST and PUT: `429` over 60 an hour.
  - **GET `/api/conversations/shared`** lists the open links, newest copy first:
    `{ "items": [{ "conversationId", "upToMessageId", "lastQuestion", "title", "url", "updatedAt" }] }`. `upToMessageId` is a number, or
    null for the whole chat; say which one it is ("Up to the answer to “lastQuestion”"; `lastQuestion` can be null).
    Delete one with DELETE on its conversation, plus `?upTo=<upToMessageId>` unless that is null.
  - Send `url` through the system share sheet, as it is. "Share chat" for the whole chat stays with the chat's own actions.
- **Open a shared chat in the app** (0.12.185): `https://chatlds.it/share/<token>` (dev: `https://dev.chatlds.it/share/<token>`).
  Without the app the link stays the web page.
  - App links: take only the path prefix `/share/`, no other address of the site, each build only its own host.
    `/.well-known/assetlinks.json` names `it.chatlds.app` in production and `it.chatlds.app.dev` on dev and previews.
  - **GET `/api/share/<token>`**: public. Send no `Authorization`; guests can read it too. Never cached (`no-store`): don't
    keep a copy on the device either, because the owner can close the link at any time.
    ```json
    {
      "title": "La carità",
      "updatedAt": "2026-12-28T18:40:30.000Z",
      "messages": [
        { "id": 1, "role": "user", "content": "Che cos'è la carità?", "sourcesJson": [] },
        { "id": 2, "role": "assistant", "content": "L'amore puro di Cristo [1].", "sourcesJson": [
          { "id": "1", "source": "scriptures", "title": "Moroni 7:47", "book": "Moroni", "chapter": 7, "verse": "47",
            "url": "https://www.churchofjesuschrist.org/study/…" }
        ] }
      ]
    }
    ```
  - `messages` are the ones of GET `/api/conversations/[id]`, with only these four fields, oldest first. `role` is `user` or
    `assistant`; `content` is never blank. `[n]` in an answer is `sourcesJson[n - 1]`, as in the chat.
  - `id`s are positions, not the stored ids: don't send them to other endpoints, and don't keep them (an update can change them).
  - `sourcesJson` has only the sources the answer cites, numbered again from 1: the web page can show another number for the same
    source. A source has `id`, `source`, `title` (can be `""`: show the source's name) and, when known, `book`, `chapter`, `verse`,
    `section`, `speaker`, `date`, `url`. No `text`, `score` or `language`: hide the excerpt. No `url`: no link.
    Copies made before 0.12.185 (only on dev) have only `title` and `url` until the owner updates them.
  - Read-only: no votes, versions, details, regenerate or reply. "Try ChatLDS" opens a new, empty chat.
  - `404` (plain text): unknown, closed or malformed code, or a banned owner. Say that the link doesn't exist or was closed;
    don't open the browser, which shows the same. No rate limit, as for the page.
- **GET `/api/sources`** (0.12.102) — public, no auth, cached 5 min:
  `{ "standard": [...ALL_SOURCES], "super": [...SUPER_SOURCES] }` (ids only, display
  order, straight from `types.ts`). Apps read the source lists from here instead of
  hardcoding them; Standard now includes `gospel_teachings`.
- **GET `/api/study-weeks`** (0.12.166) — public, no auth, cached 5 min: `{ "weeks": [{ "startDate": "2026-12-28",
  "eng": { "passage", "questions": [...] }, "ita": {...}, "spa": {...} }] }`: the week we are in (sometimes also the
  one just over) and the next ones, six at most. `startDate` is a Monday; the first question is Monday's; with fewer
  than seven they start over. The app shows the daily study reminder by itself, from its last good answer.
- **GET `/api/whats-new?language=ita`** (0.12.200) — public, no auth, cached 5 min: `{ "items": [{ "id": "condividi-chat",
  "date": "2026-12-29", "on": "both", "web": "0.12.187", "app": "0.1.143", "title": "…", "body": "…" }] }`, newest first.
  - `language`: `eng`, `ita` or `spa`; any other, or none, gives English.
  - `on` is always there: `web`, `app` or `both`, where it can be used. The app shows `app` and `both`.
  - `both` has `web` and `app`, `web` only `web`, `app` only `app`. `app` is the app version needed to have it or, when it
    came from the server, the one on Play that day. The app shows only `app`; the website only `web` (`app` when app-only).
  - `id` and `date` never change once published, so the newest `id` can tell what has been read.
- **GET `/api/study-lessons?day=2026-12-29&language=ita`** (0.12.194) — public, no auth, cached 1 h: `{ "weeks": [{ "startDate":
  "2027-01-04", "dates": "4–10 gennaio 2027", "title": "Siamo venuti per adorarLo", "passage": "Matteo 2; Luca 2" }] }`: every
  week of the "Come, Follow Me" manual that `day` belongs to (52, or 53 in some years), oldest first, for the home page.
  - `day` (required) is today on the phone's clock, not UTC: the 2027 manual starts on 28 December 2026. The current week is the last
    one with `startDate` (a Monday) not after `day`.
  - `language`: `eng`, `ita` or `spa`; any other, or none, gives English.
  - Show `dates`, `title` (with its quotation marks) and `passage` as they are: no date to take out of the title. `passage` can be a
    holiday ("Natale") and is up to 60 characters, or more: when it does not fit, the site shows the whole books that do and how many are left
    ("Matteo 21–23 +3"; "Luca 8; 13" is one book), and "JS–Matteo" for "Joseph Smith – Matteo" (`src/lib/passage-label.ts`).
  - `400`: `day` missing or not a date. `404`: we don't have that manual. In both, and on any error, don't show the tab.
  - The questions the site sends, in three languages, are in `study.choices` in `src/components/chat/locales/`. They must have `dates`
    and `passage` of the week chosen, or the assistant takes today's week. The one for a class asks for material only: the
    assistant does not write lessons ("Talks and lessons" below).
- **Sources in Spanish** (0.12.167): a source's `language` can also be `"spa"` ("Come, Follow Me" lessons and, since 0.12.198, the General Handbook). The apps
  read it as free text: nothing to change.
- **Talks and lessons** (0.12.178): asked to write one, the chat gives questions, passages and a first step instead (only
  the outline of a talk is given, when asked for). The rule is in the server's prompt, so the apps get it with no update
  and no change.
- **News** (0.12.166): the admin app sends one notification per language to the Firebase topic `news-eng`,
  `news-ita` or `news-spa` (`dev-news-…` from every server but production). The app subscribes to its own language's
  topic, once notifications are allowed, and must create the channel **`news`**. With the app open Firebase shows nothing: the app
  does it from `onMessageReceived`. A tap just opens the app.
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
  (the account and its data are still there, so a retry is safe). Since 0.12.153 a failed Clerk
  delete, the last step, is only logged: by then everything here is gone and the answer is `204`.
  A retry after a lost `204` gets `401`. First cancels any website (Stripe) subscription
  immediately (no proration/refund handling), then erases all stored user data
  and the account; transient caches (Redis usage counters, remember keys,
  resumable streams, logs) expire on their own TTL. On `204` the app must drop
  its token and cancel in-flight requests. Consumed by the native apps in
  `../chatlds-app`, not the old Expo app.
- **POST `/api/billing/handoff`** (0.12.90) — Bearer auth, no body, `401 { error }`
  if not signed in, else `200 { url }`: a
  link on the server's own origin (dev.chatlds.it -> dev.chatlds.it) that signs the browser
  in and opens `/billing`. Single-use, 60s, so open it in the system browser immediately.
  A browser already signed in keeps its own account (no purchase on the wrong one).
  Consumed by `../chatlds-app`.
- **Sensitive-data consent: removed in 0.12.135** (added in 0.12.114). `GET /api/settings`
  no longer returns `sensitiveDataConsent` (released Android builds read a missing field
  as "no consent on this server" and ask nothing), `PUT /api/settings` still accepts the
  boolean and ignores it, and no route returns `403 consent_required`. Apps have no
  consent step.
- **Google Play Billing** (0.12.117) — see the section below.
- On the M2 radar: `/api/feedback`, `/api/memory`, `/api/settings`, `/api/search`.

## "Answer ready" push contract (0.12.165, Android)

The server finishes and saves an answer after the app disconnects. Going to the background during
one, the app asks for a notification on **this device**, for **this conversation's running answer**.
Nothing is registered: ask again for every answer.

- **POST `/api/chat/[id]/notify`** `{ "token": "<Firebase installation ID>" }` (1–4096 characters): the `fid`
  of FCM's `onRegistered()`, not a registration token (deprecated by Firebase).
  `204` always means "nothing more to do": the push comes when the answer is saved, or at once if
  it was already `complete`, or never if the turn failed or none is running. Also `204` while the
  server has no `FIREBASE_SERVICE_ACCOUNT_JSON`. `400` bad body, `401` not signed in (guests too), `404` not
  this user's conversation.
- **Call it only after the turn's `queued` progress event** (or for a first turn, after
  `POST /api/conversations`). Before that the server still has the previous turn, which is
  `complete`: it would announce the old answer.
- **DELETE `/api/chat/[id]/notify`** when the app returns to the foreground: `204` (`401`, `404` as
  above). Wait for a POST still in flight first. A push already on its way still arrives.
- One token per conversation: the last device that asked gets the push.
- A POST repeated after a lost response can push twice; same `tag`, so one notification shows.
- The message (FCM HTTP v1, high priority, dropped after 1 hour) is a notification, so Android shows
  it with the app killed: string resources **`push_answer_title`** and **`push_answer_body`**, channel
  **`answers`** (the app must create it), `tag` = the conversation id, `data.conversationId` = the
  conversation to open. It never has the question, the answer or the title.

## Google Play Billing contract (0.12.117)

Package `it.chatlds.app`, subscription `chatlds_pro` (1.99 EUR/month, 18.99 EUR/year,
7-day trial). The server verifies and **acknowledges**; the app never acknowledges.

**Account id (required).** Pass `setObfuscatedAccountId(sha256(userId))`, UTF-8,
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
  // billingConfigured, billingStatus, subscription (website only; has `autoRenewing` since
  // 0.12.144), limits,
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

## Chat and search limits (0.12.189)

- Per 30 days, sliding: guest 5 chat / 60 search, free 40 / 60, Pro 200 / 300. Read the numbers from
  `limits` and `usage`; don't hard-code them: since 0.12.190 the owner can change them at any time.
- New in 0.12.190: `limits.maxSources`, the most sources one answer may use (free 10, Pro 30). `limits.maxTopK`
  stays, and is only the results of one search on `/api/search`.
- Shapes unchanged: `429 { "error": "Rate limit exceeded", "plan", "reset", "upgradeUrl" }`,
  `limits.window` (now `"30d"`), `usage.chat|search.{used, limit, remaining, resetAt, …}`.
- `reset` (429 body) and `usage.*.resetAt` are always `null` for chat and search, as a clock time
  alone would mislead: say "try again later". `Retry-After` and `X-RateLimit-Reset` carry the real
  value: the latest moment by which at least one request is back (messages come back a few at a time).
- A `/api/chat` request that gets no answer (400, 404, 409, error, empty answer) does not count. Don't
  decrement a local counter on send; read `usage` again.

## What the plan can do (0.12.192)

`GET /api/billing/subscription` and `POST /api/billing/play/verify` also return `capabilities`. Additive: released apps ignore
it, and nothing has to change in the app now.

```jsonc
"capabilities": {
  "chatSources": ["scriptures", "conference", "…"], // collections the user can choose; the server drops the others
  "studySources": [],       // weekly study, not used yet
  "maxStudyExcerpts": 0,    // weekly study, not used yet
  "retrievalCalls": 1,      // topic searches per answer (Pro 2)
  "refreshMemory": false    // POST /api/memory (Pro)
}
```

To lock a feature in the app, prefer these to `plan`: they can change between plans without an app release.

## Limits (0.12.171)

- A question over 12,000 characters gets `400`, on the first message (as before) and now on every later one in
  `POST /api/chat`. Android builds after 0.1.111 say so before sending, like the website; older ones and iOS show
  their generic error. `regenerateQuestion` has the same limit (it was 4,000).
- In `fixedChunks`, `id` and `verse` are at most 500 characters. The server's own sources are far shorter.
- `POST /api/feedback` ignores `sources`. `comment`, `question` and `answerText` keep their limits.
- Hourly caps answer `429 { "error": "Rate limit exceeded", "reset": <epoch ms> }` with `Retry-After`: feedback 120
  (guests 30), new conversations 400 (guests 30), follow-ups 400, sharing a chat 60. Normal use doesn't reach them.
- Answers load no images, on the website (since 0.12.171) and in the apps' Markdown renderers. Keep it so.

## Copied types

The native apps' hand-copied models (`../chatlds-app`) are a subset of `src/lib/types.ts` +
`src/lib/api/validation.ts` (`SourceType`, `UiLanguage`, `DEFAULT_SOURCES`, the
create-conversation response). **If you change those shapes, update the copy.**

## Don'ts

- Don't require CORS for native — native `fetch` has no CORS. But keep the current
  LAN dev IP in `next.config` `allowedDevOrigins` so phone testing works.
- Don't surface the web Stripe checkout inside a store build (App/Play IAP
  rules — see `docs/MOBILE_APP_PLAN.md` billing).
