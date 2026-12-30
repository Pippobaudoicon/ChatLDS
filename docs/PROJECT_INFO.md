# ChatLDS Project Knowledge Base

Last updated: 2026-12-25

This document is the single source of truth for project context.
Read this first before deep code exploration.

## 1) What this app is

- A Next.js app that provides LDS-focused RAG chat.
- It is authenticated (Better Auth) with a quota-limited guest mode for signed-out
  visitors, stores conversation history (Postgres via Drizzle),
  retrieves context from Qdrant, and generates responses via AI SDK.
- It is independent from the Python backend in `hymns/`, but intentionally mirrors
  key behavior (prompting and retrieval conventions) for consistency.

## 2) Current stack

- Framework/UI: Next.js 16.5.3, React 19, Tailwind 4. The shadcn variants and keyframes the UI uses are in
  `src/app/shadcn.css`; the `shadcn` CLI is not a dependency (`pnpm dlx shadcn` to add a component).
- Package manager: pnpm 10.34.5, pinned through `packageManager`; installs are
  locked by `pnpm-lock.yaml`. The npm lockfile is intentionally absent so Vercel
  auto-detects pnpm 10 for dependency installation.
- Auth: Better Auth, in our own database (`src/lib/auth/`). Clerk only through the temporary bridge.
- Billing: Stripe, directly (web, Managed Payments), and Google Play Billing (Android).
- DB: Neon Postgres + Drizzle ORM.
- Vector DB: Qdrant (Pinecone was the original backend; commented out since 0.12.136 — see the HOWTO in `src/lib/rag/vector-store.ts`).
- Embeddings: Voyage AI (`voyage-4-large`, 1024 dims).
- Runtime: Node.js 22+ (24 recommended), required by AI SDK 7.
- LLM runtime: Vercel AI SDK 7 (`ai@7`, `@ai-sdk/react@4`, explicit `@ai-sdk/gateway@4`; `streamText`) through gateway. The mobile app stays on ai@6 and parses the same UI Message Stream protocol (`v1`). `toUIMessageStream` is called with `redactToolErrors: true`: a failed tool's error text is not sent to clients. `streamdown`'s control classes are listed in `@source inline(...)` in `globals.css`, because Tailwind does not scan `node_modules`.
- Cache and resumable stream transport: Upstash Redis REST plus
  `resumable-stream/generic` (status-polling fallback when Redis is absent).
- Observability: Vercel Analytics + Speed Insights (`src/components/SiteAnalytics.tsx`; not on `/share/`, whose address is the secret).

## 3) User-facing capabilities

- Multi-turn chat with persisted conversation history.
- Navigation-safe generation: the first submitted message is persisted before
  generation, active work is visible in the sidebar, and returning to a
  conversation resumes its Redis-backed stream or reloads the completed result.
- Search-scope toggle (chat composer, replaces the old per-source toggles):
  - `Standard` — sends `ALL_SOURCES` (scriptures, conference, handbook, study_helps, topics, teachings); the model may narrow *within* this scope.
  - `Super` — sends `SUPER_SOURCES` (every vector namespace). Persisted to `localStorage` under `chat:search-scope`.
  - `/search` uses the same composer-style card: a "Sources" dropdown with per-source checkboxes (`ALL_SOURCES`), the same `SearchScopeToggle` for Super, and a results-count dropdown (6/10/20). Before the first search it is centered like an empty chat (title, box, example cards); results show a one-line summary (count · detected language · sources · translated query when different).
- Language selector: UI-only language preference. Users can pick only the languages with UI copy: English, Italian, Spanish (`SELECTABLE_UI_LANGUAGES` in `src/components/chat/i18n.ts`, derived from `UI_TEXT`). French, Portuguese, and German remain valid `UiLanguage` values in the types and API schemas (unchanged for clients such as the mobile app) but are hidden from the selector until they have copy; a stored pick of one of them is ignored in favor of the device language. Adding a `locales/<lang>.ts` file and its `UI_TEXT` entry makes a language selectable.
- Installable PWA: web manifest (`src/app/manifest.ts`), service worker
  (`public/sw.js` — network-first navigation with an offline `/chat` fallback,
  stale-while-revalidate for static assets, nothing for `/share/`; `BrowserDataCleanup`
  (`src/components/auth/`, root layout, `useAuth()`) empties every Cache
  Storage cache and removes the `chat:conversations:*` sidebar caches from
  localStorage when the signed-in user goes away or changes (sign-out and
  account deletion are soft `router.push` navigations, so it watches auth
  state, not the URL) or on a full load with `?signed_out`; logic in
  `src/lib/browser-data.ts`, test `pnpm run test:browser-data`), and install prompts
  (`src/components/pwa/`): Android `beforeinstallprompt`, iOS Add-to-Home-Screen
  instructions. The mobile shell (`AppShell.tsx`) adds a swipe-open sidebar drawer
  and safe-area-aware layout.
- Overscroll is locked on the vertical axis only (`overscroll-behavior-y`, `globals.css` and `AppShell.tsx`): no
  pull-to-refresh or bounce, and the browser keeps horizontal overscroll for the trackpad back/forward swipe.
- Share chat (0.12.183): the top bar of an open chat has "Share", and each answer a share button for the chat up to there: both open
  the one window mounted by `ChatInterface` (`src/components/chat/ShareChat.tsx`, a Base UI Drawer with a handle:
  bottom sheet on phones, centered window from `md`), laid out like ChatGPT's. Nothing is published before "Create link", and closing a
  link, here or in the account page's list, asks first (`ConfirmDialog.tsx`, also used to delete a chat). The
  link opens `/share/[token]` (`src/app/share/[token]/page.tsx`), a read-only page outside the app shell with a copy of
  the chat as it was: a stored copy, not a live view, so later, edited or regenerated messages show only after "Update". Server
  logic and the list of public fields: `src/lib/chat/share.ts`. Guests can't share (whoever loses the cookie could never close
  the link) and an impersonated session gets 403. The page is `noindex` but not in `robots.ts`' disallow list: crawlers must be able to
  read the tag, and preview bots the title. Unknown, closed and malformed codes get the same 404. `src/proxy.ts`
  skips `/share/` and `/api/share/`, so the code never goes through Clerk's redirects. A link up to an answer is separate from the whole chat's and
  its copy always ends there, "Update" included; a regenerated answer is the same row, so the link follows it. The browser says
  which version of each answer is on screen (its number, never its text). A banned owner's links are 404. Test: `pnpm run test:share-chat`.
  With the Android app installed the link opens there (0.12.185): `/.well-known/assetlinks.json` (`src/app/.well-known/`) names
  `it.chatlds.app` in production, with Google Play's signing keys, and `it.chatlds.app.dev` elsewhere, with the debug key of the
  Mac that builds it. A build signed with any other key keeps opening the web page.
- Link previews and crawlers: `metadataBase` comes from `SITE_URL` (`src/lib/site.ts`:
  chatlds.it on production, dev.chatlds.it on the `development` deployment, the Vercel URL on
  previews, localhost otherwise). `src/app/opengraph-image.tsx` renders one 1200x630 preview
  (purple tile + wordmark, built statically) used by every page. Preview copy (image
  tagline and alt, global and `/chat` descriptions, manifest) stays general: questions about the
  Church, answers grounded in official Church content, an independent project; no list of sources; the root layout sets the
  default og/twitter tags (`summary_large_image`); a page with its own `openGraph` (chat, sign-in/up,
  privacy, delete-account) lists `OG_IMAGE` again, since Next replaces the whole object. `/chat`, `/sign-in` and `/sign-up` have their
  own title/description (`meta` in the locales, device language); `/chat/[id]` keeps the generic
  ones (no conversation title or content) and is `noindex`. `src/app/robots.ts`: production
  allows `/` (so `/` → `/chat` stays indexable) and disallows `/api/`, `/chat/` (conversations),
  `/search`, `/memory`, `/billing`, `/account`, `/two-factor`; every other deployment disallows
  everything. `src/app/sitemap.ts` lists the public pages only. `src/app/not-found.tsx` is the
  404 for unknown URLs and every `notFound()` (copy in `notFound`, device language, "Back to the
  chat" → `/chat`).
- Chat layout is ChatGPT-style: one top bar on all viewports (`AppShell.tsx`:
  sidebar toggle, new chat, wordmark, language, and Log in for guests (the sidebar footer too); Sign up is only in the chat guest banner),
  the desktop sidebar starts collapsed each visit (not persisted; the onboarding
  tour opens it for sidebar steps), and an empty chat centers the composer with
  the greeting above it and three suggestion cards below it. Behind the composer's top edge
  a "Come, Follow Me" tab (`StudyTab.tsx`, 0.12.194) opens a panel with the weeks of the year and four questions to send
  (`study.choices` in the locales, with the week's dates and passage). It is out of the page's flow, so nothing moves when it loads, and it
  is not there without its endpoint, with a draft or once the chat has started. The composer shows
  the response-style picker (icon + label pill that opens an upward menu of
  described styles with a "Use for new chats" checkbox) and the Super toggle.
- Branding: the logo is the Liahona-around-a-spark mark whose masters live in
  `chatlds-app/design/brand` (owner-approved, never redrawn here). Favicons
  (`src/app/favicon.ico` 16/32/48, `public/icons/icon0.svg`, `icon1.png`),
  the Apple touch icon and the PWA manifest icons are the full purple tile
  (`icon-full.svg`); on the (always dark) UI the sidebar, sign-in pages and
  legal-page header show the pre-rendered 96px white mark
  `public/icons/logo-mark-white.png` (no CSS filter). Older files kept at
  their URLs (`logo.png`, `logo-no-bg.png`, `icon-*.png`, `maskable-*`) hold
  the new logo too. The mobile drawer only moves initial
  focus inside on keyboard opens (no focus ring on the logo on touch); the
  "ChatLDS" wordmark uses Fraunces via the `font-brand` utility (rest of the UI
  is Geist). On desktop the top-bar wordmark and new-chat icon hide while the
  sidebar is open and fade in (`TOP_BAR_ENTER`) when it closes.
- Native mobile direction: keep this Next.js app as the web PWA and hosted API
  backend, unchanged. The native iOS/Android client is a **separate Expo / React
  Native app** (sibling repo `chatlds-mobile/`) that talks to this API with a
  **bearer** token — no backend changes for the happy path, and native
  `fetch` needs no CORS. The decision, contracts, and milestones live in
  `docs/MOBILE_APP_PLAN.md`. (The earlier Capacitor/WebView plan was superseded
  on 2026-07-21.)
- Inline numeric citations linked to source cards.
- Sources panel with scripture coverage behavior for chapter/book requests. The
  coverage chip expands to the full book list on tap (no hover tooltip), and the
  source rail's scroll arrows are hidden on touch screens (`pointer-coarse:hidden`).
  The count and the first cards are the sources the answer cites (`splitCitedSources`);
  the rest follow under "Other sources retrieved" and keep their original `#n`. Nothing
  cited, or still streaming: all sources. Label: "5 fonti citate" closed, "5 fonti citate ·
  21 recuperate" open; "21 fonti" when nothing is cited or while streaming.
- Conversation CRUD in sidebar (create/list/open/delete) and title updates.
- "Novità" page (`/novita`, guests too): what changed, reached from the sidebar, with a dot until opened.
- UUID conversation URLs and API identifiers.
- Semantic search endpoint (`/api/search`) for retrieval-only use cases.
- Dedicated semantic search page (`/search`) for authenticated retrieval-only source inspection.
- Subscription-aware Free/Pro entitlements through Stripe (web) or Google Play.
- **Guest access** (`src/lib/auth/guest.ts`): signed-out visitors can use
  `/chat` without logging in. `src/proxy.ts` gives them a random-UUID httpOnly
  `chatlds_guest` cookie; `getViewer()` resolves it to the id `guest:<uuid>`,
  which is stored as `clerk_user_id`, so conversations/caches/ownership checks
  are unchanged. The `guest` plan allows 5 chat requests per rolling 30 days,
  plus a looser per-IP cap (4×) so clearing cookies doesn't reset it; the chat
  banner shows "N of 5 left" with a Sign-up CTA, and a `429` returns
  `upgradeUrl: "/sign-up"`. Super search scope is signed-in only (UI toggle
  locked with a sign-up tooltip that also opens on tap; `/api/chat` clamps guest sources to
  `ALL_SOURCES`). Guests get no long-term memory (memory writers and the
  cron skip `guest:` ids). On the first page load after sign-in/up, the proxy moves
  the guest's conversations and feedback to the account and clears the
  cookie. The proxy hands out the guest cookie only on `/chat*`, `/novita`, `/api/chat*`,
  `/api/conversations*`, `/api/feedback`, `/api/settings`,
  `/api/billing/subscription` (`GUEST_PATHS`, plain path check). It does no
  auth checks: every page and route checks auth where it reads data, via
  `getViewer()` (guest-capable) or `requireUserId(path)` / `getUserId()` (signed-in only:
  Search, Memory, Billing pages redirect to sign-in with a return URL;
  `/api/memory` and `/api/search` return 401). A new page or route that reads
  user data must add its own check. In the sidebar, guests get locked
  Search/Memory/Billing buttons (`FeatureGate`, `src/components/ui/feature-gate.tsx`, reusable for Pro-only buttons) that open a sign-up card instead
  of navigating.
- **Sign-in** (`src/lib/auth/`, Better Auth). Email and password, a 6-digit emailed code, or
  Google. Nothing outside the module knows the library: routes and pages ask `user.ts`
  (`getUserId()`, `requireUserId(path)`), browser code uses `client.ts` (`useUser()`,
  `authClient`, `signOut()`), and the website and the app use only the standard
  `/api/auth/*` endpoints, so it can move to its own service.
  - `server.ts` is the configuration. Sessions last 90 days and move forward once a day
    while in use. In a browser only `GET /api/auth/get-session` (called by `useUser()` on
    every page load) extends one, because it also renews the cookie; a server render must
    not (`disableRefresh`), or the cookie would expire under an active user. For a bearer
    token any API request extends it.
  - Tables `auth_users`, `auth_sessions`, `auth_accounts`, `auth_verifications`
    (`schema.ts`, migration `0015_better_auth.sql`). People from Clerk keep their `user_…`
    id, so `clerk_user_id` columns and Play's account hash still match.
  - Passwords: scrypt; bcrypt hashes brought over from Clerk still verify.
  - Rate limits: Better Auth's defaults (3 sign-ins per 10 s, 3 codes per minute, per IP),
    counted in Upstash per the visitor's IP from `x-vercel-forwarded-for` (`client-ip.ts`, set by
    Vercel, never the client's; also the session `ip_address` and the guest chat
    limit); off in `next dev`. In production without Redis every sign-in
    endpoint answers 429. Sign-up has its own: 60 an hour per IP, enough for a room of people on one
    Wi-Fi. One address gets at most 5 emails an hour (`email.ts`): over that no code is made (the last
    one stays valid) and the answer is the same, so nobody learns who has an account. For the same reason
    `customSyntheticUser` makes the sign-up answer to a known address equal to a new one's.
  - Confirming a new account (`confirmedPasswordPlugin` in `server.ts`): `/email-otp/verify-email` takes
    the password with the code, and that one becomes the account's; earlier Google links and
    sessions go (after a reset too). `startClean()` does it once the code is accepted and before the account counts
    as confirmed (`beforeEmailVerification`, `onPasswordReset`), so a failure halfway is repaired by a new code. Released apps send the code alone: the password of the sign-up stays, but a second
    sign-up with another password removes it, and they need a reset.
  - `disabledPaths`: what no client of ours uses: other ways to ask for or try a code, and
    `/get-access-token`, `/refresh-token`, `/account-info` (the tokens Google gave for an account).
  - A code by email signs in existing accounts only (`disableSignUp`). Accounts are made by
    the sign-up form, Google or the Clerk bridge.
  - Google One Tap (`src/components/auth/GoogleOneTap.tsx`) on the app pages, signed-out visitors only:
    its ID token goes to `/sign-in/social`, as from the apps. The site must be among the web client's
    "Authorized JavaScript origins" in Google Cloud.
  - Emails (`email.ts`): Resend's REST API, from `noreply+auth@chatlds.it`, in the
    `Accept-Language` language. Without `RESEND_API_KEY` in `next dev` the code is logged.
  - The account `name` has at most 100 characters (`name.ts`): sign-up and `update-user` answer `400
    INVALID_NAME`; a longer one from Google or Clerk is cut, so it never stops a sign-in.
  - `auth_users.last_active_at` (migration `0016`) is in the database but not in `schema.ts`:
    nothing writes it any more, and chatlds-admin still reads it for "last seen".
  - Plugin order in `server.ts` matters for the apps' token (`set-auth-token`, added by `bearer`):
    after `twoFactor`, which takes back a session that still needs a code, and before
    `dropHostCookiePlugin`, whose expired cookie would hide the real one. `test:admin` checks the
    token from every way the app signs in, with the shared cookie on.
  - `allowedHosts` in `server.ts` are also the origins allowed to send authenticated
    requests: list only our own hosts. The `vercel.app` ones are there except on production.
  - The session cookie is set for all of `chatlds.it` on production and on the `development`
    deployment (`hosts.ts`), so the admin app gets it. Both share that domain, so dev's cookies are
    called `chatlds-dev.*`. Other previews and `next dev` keep it on their own host. The
    `development` deployment can be signed in to only on dev.chatlds.it, not on its vercel.app URL.
- **Admin** (`admin.ts`; the app is the separate repo chatlds-admin, on admin.chatlds.it and
  dev.admin.chatlds.it). It uses the session cookie and Better Auth's `/api/auth/admin/*`.
  - The guard wants role `admin`, two-factor on, and a session that gave a code in the last 12 hours
    (`auth_sessions.two_factor_at`, `CODE_LASTS_MS`; a new password or signing out clears it): Better Auth
    asks for the code only after a password, not after Google, an emailed code or the Clerk bridge. Never a bearer token. Refusals are `403` with
    `ADMIN_ONLY`, `TWO_FACTOR_NOT_ENABLED` (turn it on) or `TWO_FACTOR_REQUIRED` (no code yet, or too old:
    `POST /api/auth/two-factor/verify-totp {code}`, at most 5 tries in 15 minutes; on production refused without
    Redis).
  - Allowed: `list-users`, `get-user`, `list-user-sessions`, `ban-user`, `unban-user`,
    `revoke-user-session(s)`, `set-role`, `impersonate-user` (1 hour, never renewed; not other admins; fails with `503 EVENT_NOT_LOGGED` if it can't
    be logged),
    `stop-impersonating`. Not create, update, set-password or the plugin's own delete.
  - `set-role` doesn't remove your own admin role (`400 CANNOT_DEMOTE_YOURSELF`), so at least one admin is left;
    `ban-user` doesn't ban an admin (`400 CANNOT_BAN_ADMIN`).
  - Our own (`admin.ts`), behind the same guard: `POST delete-user {userId}` goes through
    `deleteAccount()` (Play and Stripe cancelled first; if that fails, `502 DELETE_FAILED` and
    nothing is deleted; then the data, then the Clerk user); `400 CANNOT_DELETE_YOURSELF`, `400
    CANNOT_DELETE_ADMIN` (remove the role first), `404 USER_NOT_FOUND`. It answers `{success: true,
    clerkDeleted}`: `false` = still in Clerk, delete it there by hand or they can come back through
    the iPhone app or the bridge. `POST revoke-session {userId, sessionId}` ends one session by its
    id: `{success: true}`; `404 SESSION_NOT_FOUND`.
  - Our own, behind the same guard (`src/lib/billing/limits.ts`): `GET user-limits?userId=` gives
    `{userId, plan, source, limits: {chat, search, signInEmails, playVerify}, perRequest:
    {maxTopK, maxResponseSources}}`, each limit as `{limit, used, percentUsed, window, windowMs,
    resetAt}` (`used`, `percentUsed` and `resetAt` are null without Redis). `GET
    users-near-limit?percent=80` gives `{users: [the same]}` for chat or search, the closest first,
    among the 100 who chatted last. They read the Upstash counters that enforce the limits
    (`getRemaining()`), as the billing page and `GET /api/billing/subscription` do. Routes take their limiter
    from that file.
  - Our own, for the plans' numbers (`src/lib/billing/plan-limits.ts`): `GET plan-limits` → `{limits: {guest, free, pro: {chatRequests,
    searchRequests, maxSources}}, ranges: {chatRequests, searchRequests, maxSources: {min, max}}}` (guest `maxSources` is Free's);
    `POST save-plan-limits {plan, chatRequests?, searchRequests?, maxSources?}`, one plan at a time, only what changes (whole
    numbers, requests 1 to 5000, sources 1 to 50 and not for `guest`) → `{plan, before, after}`; a wrong one is `400`.
    `POST reset-usage {userId, kind: "chat" | "search" | "both"}` (`limits.ts`) clears that user's 30-day counters, the Free and the
    Pro one → `{userId, cleared: {chat?, search?}}`, the usage there was; `404 USER_NOT_FOUND`, `503 REDIS_NOT_CONFIGURED`. The log
    has what changed in `path`: `…/save-plan-limits?plan=free&chatRequests=40>50` (old>new), `…/reset-usage?chat=12&search=3`.
  - Our own (`src/lib/chat/voted-answers.ts`): `GET voted-answers?userId=` → `{answers: [{id, feedback, createdAt,
    comment, question, answer, sources: [{label, url}]}]}`, the newest 50 votes of that user cast from
    `READABLE_FROM` (2026-12-26 12:00 UTC, on the vote's `created_at`, which voting again moves; never earlier than the
    day the privacy text saying this went live). The texts are the copies
    on the vote (empty when there is none). The sources are `sources_json` of the
    rated message, only in that user's conversation, and only if it was never regenerated (at most one entry in
    `versions_json`) or its text is still the voted one; no other column of `rag_messages` is returned. Reading leaves no row in `auth_events`. Not in the admin service (MCP).
  - Our own, for the app's notifications: `GET study-weeks` (all of them), `POST save-study-week
    {startDate, eng, ita, spa}` (`src/lib/study-weeks.ts`: a Monday, replaces that week), `POST send-news
    {eng?, ita?, spa?: {title, body}}` → `{sent, failed}` (languages; `src/lib/push/news.ts`), `503
    PUSH_NOT_CONFIGURED` without `FIREBASE_SERVICE_ACCOUNT_JSON`. Not in the admin service (MCP).
  - Our own, for the assistant's guardrails (`src/lib/guardrails/active.ts`; see "Guardrails" below): `GET guardrails` → `{guardrails: [{id,
    title, prompt, enabled, added, edited, updatedAt}]}`; `POST save-guardrail {id?, title, prompt}` (no id: a new rule,
    its id made from the title), and `POST enable-guardrail`, `disable-guardrail`, `restore-guardrail` (a rule in the code,
    back to its text and on), `remove-guardrail` (one the owner added), all `{id}` → `{id}`. Title up to 60 characters, text
    up to 5,000, 10 rules in all. Errors: `404 GUARDRAIL_NOT_FOUND`, `400 GUARDRAIL_EXISTS`, `400 TOO_MANY_GUARDRAILS`.
    Not in the admin service (MCP).
  - Two-factor is TOTP, only admins can turn it on (the apps have no screen for the code), and it
    takes the account's password. Turning it off, new backup codes and reading the secret need a
    session that gave a code. The page is `/two-factor?redirect_url=` (signed-in admins only):
    password, QR code and backup codes the first time, then a code (or a backup code) whenever the
    last one is over 12 hours old; then back to `redirect_url` (the admin app).
  - A ban or its end is repeated in Clerk while the bridge is open (`setClerkBan()`).
  - The first admin: `pnpm run db:make-admin` (section 11). Better Auth's answers to the admin
    origin carry CORS headers (`next.config.ts`); `/sign-in?redirect_url=` accepts that origin.
- **Admin service** (`admin-service.ts`, route `/api/admin-service/[action]`): server to server, for
  the admin app's MCP. `Authorization: Bearer $ADMIN_SERVICE_TOKEN` (compared in constant time; unset =
  `503 SERVICE_DISABLED`). The actor is the MCP itself, an AI, never a person: its rows have
  `actor_type` `mcp`, `actor_label` `MCP (AI)`, no `user_id`, and in `on_behalf_of` whatever
  `x-admin-on-behalf-of` says (optional, plain text, 200 characters; the old `x-admin-actor` is read
  the same way): never verified, never used to decide. No TOTP: the token stands in for it. Only `POST` `ban-user`, `unban-user`,
  `revoke-user-sessions`, `set-role`, `delete-user`, `revoke-session`, `save-plan-limits`, `reset-usage` and `GET` `user-limits`,
  `users-near-limit`, `plan-limits`: same input and answers as the admin endpoints. Nothing there may lead
  to a session, a password or the admin role (an admin can impersonate): `set-role` takes only
  `user`, and not for an admin (`400 CANNOT_DEMOTE_ADMIN`): giving or taking that role is for the admin app,
  with a code. An admin can't be banned, signed out or deleted there either (`400 CANNOT_BAN_ADMIN`,
  `CANNOT_REVOKE_ADMIN`, `CANNOT_DELETE_ADMIN`).
  60 calls a minute in all. Every call is an `auth_events` row with whom
  (`target_user_id`), except a wrong action or method and rate-limited calls; a wrong token is one
  (`admin-service`, `blocked`, `UNAUTHORIZED`) at most once a minute per address. Errors are
  `{code, message}`.
- **Sentinel** (`sentinel.ts`): our own checks, each a row in `security_events` with the check as
  `reason`. No check, Redis or log failure makes a sign-in fail.
  - `WRONG_PASSWORDS`: counted in Upstash (`rag:sentinel:wrong:*`, email and IP hashed) for 15 minutes
    from the first. From 3 on an account each try waits 2 seconds (`challenged`). From 5 on it from
    one address, that address gets `429 PASSWORD_ATTEMPTS` (`blocked`) for that account; from 30 on any
    accounts, for all. The account is never blocked for everybody, or a stranger could keep its owner
    out. An IPv6 address counts as its /64. A password reset clears the account everywhere; signing in
    (password or emailed code) clears it for that address.
  - `WRONG_CODES` (`blocked`, `429 CODE_ATTEMPTS`): from 20 wrong emailed codes on an account, whatever
    addresses they come from, no code is sent or taken for it until 6 hours after the first. Its password and
    Google still work. Counted for any email, with an account or not, so the answer doesn't tell which. One row a
    minute per address.
  - `PASSWORD_COMPROMISED` (`blocked`, 400): on sign-up, password change, reset and the password sent with
    `verify-email`, with Better Auth's
    `isPasswordCompromised()`. Only 5 characters of the SHA-1 leave; no answer in 3 seconds = accepted
    and logged to the console.
  - `DISPOSABLE_EMAIL` (`blocked`, 400): sign-up only, list in `disposable-domains.ts`.
  - `IMPOSSIBLE_TRAVEL:<country before>` (`allowed`): another country than the last sign-in within an
    hour. Only logged.
  - `BOT`: Vercel BotID, Basic level (free), on the paths in `bot-paths.ts` (sign-up, sign-in, emailed
    codes). `src/instrumentation-client.ts` solves it in the browser, `withBotId()` in
    `next.config.ts` serves its script from our domain, `botCheck()` in the auth route asks Vercel
    (needs OIDC on the Vercel project). A bot is only logged (`allowed`), or with
    `BOTID_MODE=enforce` on production refused (`blocked`, `403 BOT_DETECTED`); dev and previews never
    refuse, `next dev` always says human. It runs before any rate limit, so both rows together are at
    most one a minute per address (`firstThisMinute()`), none without Redis. If its script doesn't load, the
    browser sends the request without the proof after a failure or 3 seconds, and the server lets it
    through: `BOT_NOT_CHECKED` (`allowed`). Requests without our own `Origin` (the apps) are not
    looked at. So BotID stops only scripts that run our pages; the others meet the rate limits.
- **Sign-in log** (`events.ts`): tables `auth_events` (every sign-in, sign-up, sign-out, password,
  two-factor and admin action; 90 days; deleted with the account) and `security_events` (the ones
  `failed`, `blocked` or `challenged`, and what Sentinel only noted, `allowed`; 180 days; outlives the account without its id). Columns:
  `type`, `outcome`, `reason` (error code), `user_id`, `target_user_id` (admin actions), `ip`, `actor_type`,
  `actor_label`, `on_behalf_of` (the admin MCP only, migration `0018`; null = a person),
  `country`, `city`, `user_agent`, `path`. A failed write is logged and never stops the request, but for
  `admin-impersonate`: it is written before the session is made, and without it there is none.
  `path` in a `rate-limit` row is Better Auth's endpoint (`/callback/:id`), or `unknown`; in the `admin-…-guardrail`
  rows it ends with which rule (`/admin/save-guardrail?id=talks-and-lessons`).
  `admin-reset-password`: an admin asked for someone's password-reset email (the admin app's button).
  A `sign-out` without `user_id`: usually the session was already over and the app signed itself out.
  Rate-limited requests make at most one row a minute per address. `/api/cron/auth-events` deletes
  old rows every day; crons run on production only.
- **Clerk bridge** (`clerk-bridge.ts`, temporary; its header lists what to delete with it).
  From `CLERK_BRIDGE_UNTIL` on, Clerk tokens and old cookies are refused. Until then nobody is
  signed out by the move:
  - Browser: on a page load without our cookie, the proxy turns a valid Clerk session or an
    old `chatlds_remember` cookie into our session for the same user id, then ends both (left
    alive, they would undo a sign-out) and reloads the page.
  - API: `getUserId()` also accepts a Clerk cookie or bearer token.
  - App: `POST /api/auth/clerk` swaps a Clerk bearer token for ours.
  - A Clerk user missing from `auth_users` is copied over on first use, without password.
    Banned users, and those whose email already belongs to another id, are refused: logged
    once, tried again after a day (Redis `bridge-refused:<id>`). Their Clerk session keeps
    working until the end date; `POST /api/auth/clerk` answers 409.
  - Only tokens made for our own sites are accepted (`azp`), and those without `azp`, like the
    app's. Don't use `authorizedParties` of `clerkMiddleware`: it refuses the app's tokens.
  - A password reset and "sign out other devices" also revoke the user's Clerk sessions and
    old cookies (`endClerkAccess()`; a failure is only logged). A Clerk token
    already issued lives up to a minute more.
- Auth pages (`/sign-in`, `/sign-up`) render `src/components/auth/AuthShell.tsx` around
  `AuthForm.tsx` (start, code and new-password steps). `?redirect_url=` takes only a path of
  this site (`safe-redirect.ts`). With no language picker before login, the root layout
  reads `Accept-Language` (`deviceLanguage()` in `AuthShell.tsx`) and picks the first
  language that has copy in `UI_TEXT` (it/en/es, fallback English), also for the SSR
  `<html lang>`. The app's `LanguageProvider` and the PWA install
  prompt use the same matcher (`pickLanguage()` in `src/components/chat/i18n.ts`,
  fed `navigator.languages`) as the default until the user picks a language;
  only an explicit pick is saved (`chat:language`).
  Both pages offer "Continue as a guest" (`/chat`). Sign-out goes to
  `/sign-in?signed_out=1`. `/` has no page; `next.config.ts` redirects it to `/chat`.
- `/account`: name, change or set the password (through an emailed code), sign out the
  other devices, the open links of shared chats (`SharedLinks.tsx`: title, whole chat or up to which answer, date, open, delete), link to account deletion.
- The sidebar account row always shows the confirmed subscription tier beside
  the account avatar: a gold Pro badge or a neutral, explicit Free badge. The
  account, plan, language, memory, and billing controls remain on one line
  without displaying the user's name. The badge uses the shared app tooltip,
  has no visible border, and links to `/billing`; while entitlements are
  loading or unavailable it shows a skeleton rather than mislabeling the user.
  A shared app-level billing context supplies both this badge and chat usage
  warnings without duplicate requests. Chat usage refreshes after successful
  AI SDK completions, not when saved histories mount already ready.
- Billing page with localized plan status, usage meters, monthly/annual checkout selection, and upgrade/manage actions.
- Dedicated memory page (`/memory`) for authenticated users to review and refresh saved personalization memory.
- Search, Memory, and Billing navigation provides immediate sidebar-driven loading
  feedback, hover/focus prefetching, and route-level skeletons while the target
  route renders. Each skeleton lives in the route's `loading.tsx` and mirrors
  that page's real layout (chat: `ChatLoadingSkeleton`, with an `empty` variant
  for `/chat`); keep them in sync when a page layout changes.
- Free-plan warning banner in chat when the user approaches the chat request limit.
- Suggested next messages: after an answer finishes, the client calls
  `POST /api/conversations/[id]/follow-ups` (it never delays the answer) and
  shows up to 3 suggestions (a mix of questions, requests and additions) for the latest answer (`src/lib/chat/follow-ups.ts`,
  `src/components/chat/interface/useFollowUps.ts` + `FollowUpSuggestions.tsx`).
  Touch screens (`pointer: coarse`): a thin scrollable row of chips above the
  composer; a tap sends the question immediately through the normal submit handler.
  Mouse/trackpad
  (`pointer: fine`): the first suggestion is the composer placeholder, Tab fills
  it, Tab again on an untouched suggestion cycles to the next; Shift+Tab and Tab
  in a typed draft keep their normal behavior. A small clickable `Tab` hint in
  the composer footer spells out the action until the user has pressed Tab 3
  times (`localStorage` `chat:follow-up-tab-uses`), then shows only the key.
  Hidden while generating, after a failed turn, and while the user has a draft.
- Tool-assisted answer refinement for:
  - scripture passage lookup
  - conference talk lookup with optional speaker/year constraints
  - citation codes validated against the sources shown to the model
- Visual tool-use feedback in chat responses (tool badges similar to major AI chats).

## 4) Runtime architecture flow

1. Opening `/chat` or the sidebar does **not** create a database row. On the first
   non-empty submit, the client calls `POST /api/conversations` with `title` and
   `initialMessage`; one batched operation atomically stores the owned conversation
   and first user message, marks the row as pending (`streaming` with no active
   turn id), and returns the conversation plus `initialMessageId`.
2. The client immediately exposes that conversation in the sidebar, switches the
   URL to `/chat/[id]`, and calls `POST /api/chat` with the same user content,
   `conversationId`, and `persistedUserMessageId`.
3. The chat route verifies auth (signed-in user or guest cookie), extracts the latest user question, derives
   the plan (`getSessionEntitlements`: one query on `rag_stripe_subscriptions` and one
   on `rag_play_subscriptions`, in parallel), and
   applies plan-aware chat rate limits plus the plan's sources per answer. These auth/ratelimit gates
   resolve first so a rejected request never pays for model/retrieval work; a rejected
   pending first turn is moved to `error` instead of remaining active.
4. The conversation **ownership gate** is a single indexed lookup (404 on a
   deleted/unowned id). When `persistedUserMessageId` is supplied, the stored row
   must be the current tail user message in that conversation and its content must
   match the submitted question; it is excluded from model history and is not
   inserted a second time. Old or already-completed message ids cannot be replayed.
   Once past the gate, mutually independent reads run concurrently: messages, the
   memory brief, and user preferences. There is no answer-language or translation
   model call in the preamble.
5. The main chat model infers the answer language directly from the original user message, judged by the words of the question itself: the user message tells it not to read the language from the English instructions around the question or from the sources, and that a short question made mostly of names is in the language of its other words ("Chi era Moroni?" is `und` for TinyLD and was often answered in English before 0.12.134). TinyLD does not supply an answer-language hint or scripture-language preference. During the same tool-decision step, the model translates `semantic_search` and `search_conference_talks` query/title arguments into the corpus language stated in each tool description, while preserving names and references. Both `semantic_search` and `lookup_scripture_passage` require the model to select the prompt's indexed scripture language (`"ita"` or `"eng"`; English fallback for unsupported languages). `RagToolContext` locks the first selection across the whole turn, and semantic retrieval filters primary, related, and cached chunks, so scripture source cards can never mix languages. The tools use those arguments as-is: there is no chat-side translation step. `RAG_LANGUAGE_ROUTING` only affects `GET /api/search`.
   Earlier turns reach the model with their sources (0.12.137, `src/lib/chat/history.ts`,
   `buildChatHistory`), rebuilt from `messages.content` + `sources_json`, with no new column:
   before each earlier answer, a user message "Sources of the next answer" lists its sources
   as `[Source k7m] | source N` (its code, see "Citation codes" below; N = its position in that
   answer's `sources_json`, the number the user saw), and the `[N]` in the answer text becomes
   `[k7m]`. A source repeated later is only referred to. The result depends only on the stored rows, so it is the same bytes
   on every turn. Cap: 80,000 characters (about 33K tokens; Claude Haiku 5.5 costs 5x above
   100K input tokens). Over it, history drops to half in one step (texts beyond 20,000
   characters go too). Since 0.12.138 the sources that no answer in the chat cites go first,
   then cited ones; in both, the oldest answer's first, from its last source. The latest
   answer keeps all its sources unless they alone pass the cap. The other codes do not change, and the
   marker of a dropped cited source is removed from the answer text.
   A blank stored answer is skipped with its sources. Regenerate with
   fixed chunks sends the first ones that fit in 120,000 characters (about 50K tokens); each
   chunk text is at most 40,000 characters (`src/lib/api/validation.ts`).
6. Server constructs an AI SDK `streamText` call with the RAG tool set and lets the model decide how to retrieve.
8. The model calls retrieval tools and supplies corpus-ready arguments in the same step:
   - `semantic_search` for general topical queries (caches via Upstash Redis).
   - `lookup_scripture_passage` for scripture references (also cached via Upstash Redis).
   - `search_conference_talks` for talks by title / speaker / year (also cached via Upstash Redis).
    A turn permits one retrieval round. Within it `semantic_search` runs at most
    twice (Pro) or once (free/guest); an extra call returns `limitReached` before
    doing any retrieval work. Scripture and talk lookups are what the user asked
    for, so they always run. Parallel calls in the round wait for each other and
    share the source cap round-robin (scripture, then talks, then topical): under
    the free/guest 10-source cap two calls keep their top five each instead of the
    first to finish taking all ten (0.12.79, `claimChunks` in
    `src/lib/rag/tools/shared/tool-context.ts`).
    A second round is refused by the tools (`limitReached`). Tools, tool choice and system
    prompt stay the same on every step, because changing them misses the prompt cache;
    only step 4, the last one, and regenerate with fixed chunks send `toolChoice: "none"`.
    When the earlier sources already answer the question, the model calls no tool.
9. Tool results register chunks in a shared per-turn `RagToolContext` so all
   citation codes remain stable across multiple tool calls.
10. The model generates the final answer in the original language of the user's prompt.
11. Before generation starts, the route claims the conversation with an atomic
   compare-and-set: a pending first row (`streaming` + null `active_turn_id`) or a
   terminal/idle row receives a unique `active_turn_id`, optional Redis
   `active_stream_id`, and fresh `generation_started_at`. A second active request
   gets `409`; only the matching active turn may later commit its result.
12. The LLM response is streamed through AI SDK. With Upstash REST configured,
   `resumable-stream/generic` publishes the SSE stream and a returning client uses
   `GET /api/chat/[id]/stream` to resume it. The producer continues after the
   original browser disconnects.
   Upstash REST subscribe is SSE split on newlines, so the publisher in
   `src/lib/chat/resumable-stream.ts` JSON-encodes every payload.
13. Without Redis stream resume, the server consumes the stream in a Next.js
   `after()` task so generation can continue while that function remains alive.
   Clients poll `GET /api/conversations/[id]?status=1` and load the persisted messages
   when the status stops being `streaming`; partial tokens cannot be replayed.
   The web chat puts them in the mounted chat, never through `router.refresh()`: that
   remounts it, which aborts a running stream and drops a question sent meanwhile. A status
   asked for before the server claimed the turn is the previous turn's and is ignored, and
   while the tab reads the stream only the stream ends the turn (a stream silent for one
   more poll after the saved end is stopped).
14. The chat route loads a compact personalization memory brief by default and puts it in
   the last user message, not in the system prompt, which must stay the same for the cache.
   The full saved
   memory is available only through the `read_personal_memory` tool when the
   model decides the current turn needs it.
16. A blank answer is not saved: the turn becomes `error` (a regenerate keeps the old answer).
   Otherwise assistant text + its sources + tool names used during the turn are
   persisted to DB and returned as metadata. The owning turn changes generation
   status to `complete` (or `error`) and clears the active ids/timestamp.
   The status row (three dots and what is happening) shows from the send until the answer
   has visible text, or the error card takes its place: one row, in place of the empty
   assistant message. It must not read the SDK status: since `ai` 7.0.66 `useChat` stays
   `submitted` after the empty message is in the list.
17. UI renders message, inline citations, and source cards. Conversation-level
   polling plus the sidebar spinner keep in-progress work visible across route or
   conversation changes.

## 5) API surface (internal app API)

- `POST /api/chat`
  - Auth or guest cookie required.
  - Retrieval + generation + streaming.
  - Per-user, plan-aware Upstash Redis rate limiting (see "Plan limits" below).
  - The question may be at most `MAX_QUESTION_CHARS` (12,000, `src/lib/types.ts`):
    `400` otherwise. The web composer shows a message and holds the send. `regenerateQuestion`
    has the same cap. In `fixedChunks`, `id` and `verse` are at most 500 characters.
  - Accepts an owned `conversationId` and optional `persistedUserMessageId`.
    When that id is present, it must be the matching tail user row for the current
    turn; the route reuses it instead of inserting a duplicate.
  - Reads only the last entry of `messages` (the new user turn; on regenerate, the
    user turn being re-answered) — history comes from the DB. Web and mobile send
    `messages: [latestMessage]`, not the full transcript; the schema still accepts
    any array.
  - Only `trigger: "regenerate-message"` marks a regenerate (with `messageId`
    naming the answer). A `messageId` on a plain submit, as sent by "Try again",
    is ignored (0.12.75). A `messageId` that names no answer of the chat (any more), or a `versionCount` (optional,
    sent by the website) other than the stored number of versions, gets `409 answer_changed` before the rate limit;
    the website then reloads the chat (0.12.183).
  - Claims persisted generation ownership before streaming, returns `409` while
    another non-stale turn is active, and commits only for the owning turn.
- Plan limits (0.12.190; `src/lib/billing/plan-limits.ts`): the owner changes them in the admin app, table `plan_limits`; without
  a row or the database, the numbers in the code, which are also where the table starts. Per 30 days: guest 5 chat / 60
  search, free 40 / 60, Pro 200 / 300. Sources one answer may use at most, over all its retrievals: free 10 (guests the
  same), Pro 30; one topic search still brings at most the `topK` the client asks (20), and free has one per answer.
  Read at most once a minute per server instance (`planLimits()`), so a change is in force everywhere within a minute.
  Results per search on `/search` are apart (`maxTopK`, env vars, 10 and 20) and not in the admin app.
- Plan capabilities (0.12.192; `src/lib/billing/capabilities.ts`): what guests, Free and Pro can do, in code only. The routes check
  `entitlements.capabilities`, never `plan`: `chatSources` (chat and `/api/search` drop any other collection), `retrievalCalls`
  (`semantic_search` calls per answer: 1, Pro 2), `refreshMemory` (`POST /api/memory`, Pro). `studySources` and `maxStudyExcerpts`
  are for the weekly study and not read yet. Super is open to Free for now. A failed subscription lookup reads as Free. The web
  controls (Super toggle, refresh button) still go by plan, and voice always uses `ALL_SOURCES`.
- The chat and search limits are an Upstash sliding window, counters `rag:ratelimit:{chat,search}:monthly:<plan>`,
  and `rag:ratelimit:dev:…` unless `VERCEL_ENV` is `production` (`limiterName`, `src/lib/billing/limits.ts`): production and
  previews share one Redis, and all other keys in it. There is no hourly or per-minute limit on
  chat or search. It approximates sliding with fixed 30-day blocks: requests come back a few at a
  time, and `reset` / `resetAt` is the latest moment by which at least one is back, not the moment
  all are (after lowering a limit below what someone used it can take longer). These limiters keep no in-memory cache of refusals and record no Upstash analytics. The
  `reset` of the chat, search and voice `429` bodies and `usage.*.resetAt` are always `null`: the apps
  show only the clock time. `Retry-After`, the headers and admin `user-limits` carry the real value.
  Guests are also capped per IP (four times their limit, `rag:ratelimit:chat:monthly:guest-ip`).
- A `POST /api/chat` that ends with no answer (non-2xx, throw, model or stream error before any text,
  empty answer) gives its message back, once (`giveBack` of `getChatRateLimiter`), to the 30-day block
  it was counted in. A stopped answer (the server goes on and saves it) and one that fails after some
  text stay counted. A failed refund is only logged. The stream sends no reasoning
  (`sendReasoning: false`), and a dropped model connection marks the turn as `error`. Not covered: voice session starts, and a
  generation cut off by the function time limit. Test: `test:chat-refund`.
- `POST /api/realtime/token` and `POST /api/realtime/tool` (web voice prototype,
  0.12.86; both `404` unless `NEXT_PUBLIC_REALTIME_VOICE=1`; signed-in only: `401`
  without a user, `403` for guests)
  - `token` counts each voice session start once against the plan's chat rate
    limiter (same `429` response as `/api/chat`), then mints a short-lived AI
    Gateway client secret with `gateway.experimental_realtime.getToken` for
    `REALTIME_MODEL` and returns `{ token, url, expiresAt, tools }`. The browser
    (`experimental_useRealtime` in `VoiceChat.tsx`) opens the model WebSocket
    directly; session config lives in `src/lib/realtime/config.ts`.
  - `tool` executes the single `semantic_search({ query, language, originalQuery })` tool on the
    server (zod-validated, `runSemanticRetrieval` over `ALL_SOURCES`, topK 6,
    ~600 chars per result). General retrieval uses the index language
    (`getIndexLanguage()`); `language` and `originalQuery` only select the
    scripture and General Handbook language. It shares
    `/api/search`'s `search:<plan>:<userId>` limiter bucket (same `429` response). The hook's client-side `onToolCall` POSTs here and
    returns the JSON to the model. Voice transcripts are not persisted.
  - Smoke check: `REALTIME_MODEL=<id> pnpm run realtime:smoke`.
- Hourly caps on the other write routes (`limitRoute`, `src/lib/chat/rate-limit.ts`;
  sliding window, fixed numbers, not counted against the chat quota): `POST /api/feedback`
  120 (guests 30), `POST /api/conversations` 400 (guests 30), follow-up model calls 400,
  `POST /api/memory` 10, sharing or updating a shared chat 60 (closing a link has no cap). Guests are also counted per IP (IPv6: per /64) at 4× their number. Over it:
  `429 { error, reset }` with `Retry-After`. Like the chat limit, off without Redis and a
  Redis error fails the request.
- Errors raised next to conversation text are logged and rethrown by name, code, HTTP status,
  finish reason and stack lines only (`src/lib/safe-error.ts`): database errors carry the query
  parameters.
- `GET /api/chat/[id]/stream`
  - Auth and conversation ownership required.
  - Resumes the current SSE stream through `resumable-stream/generic` when
    Upstash REST is configured; returns `204` when no stream is resumable.
- `POST` / `DELETE /api/chat/[id]/notify` (0.12.165; contract in `docs/MOBILE.md`)
  - Signed-in owner only. The Android app, going to the background during an answer, leaves its Firebase
    installation ID for that turn (`DELETE` takes it away).
  - Exactly one side sends: `setNotifyToken` is one UPDATE that stores the token only while
    `streaming` and returns the status, and the row lock puts it before or after the completion.
    Before: the completion returns the token and clears it in its transaction, and the chat route
    sends. After (`complete`): the notify route sends. Every error, recovery and new claim clears it.
  - The send (`src/lib/push/answer-ready.ts`) is never awaited: `after(promise)` keeps the function
    alive for it.
- `GET /api/search`
  - Auth required.
  - Retrieval only, no generation.
  - Plan-aware rate limiting and `topK` caps (same plan lookup as chat).
- `GET /api/billing/subscription`
  - Auth required.
  - Returns normalized Free/Pro entitlements from Stripe **or** Google Play
    plus `capabilities` (see plan capabilities above) and `usage` (read from the limiters' own counters); `source` (`web|play|both|null`) and `play`
    (`productId, basePlanId, state, expiresAt, autoRenewing` or null). `source` is
    absent while `GOOGLE_PLAY_SERVICE_ACCOUNT_JSON` is unset or unusable, so the app
    offers no purchase `verify` could not check. Refetches from Google the user's Play
    periods that lapsed in the last 7 days, waiting at most 3 s.
  - Nothing is cached. `?refresh=1` from released apps is ignored.
- `POST /api/billing/stripe/checkout` `{ period: "month" | "year" }`
  - Signed-in user only. Returns `{ url }`, the Stripe Checkout page to open.
    `409 { error: "already_subscribed" }` with Pro already, with a Play subscription
    on hold, paused or pending, when a subscription lookup failed, or when Stripe already
    has a live subscription for them (paid, but no webhook yet: it is stored on the way).
    `503 { error: "not_configured" }` without `STRIPE_SECRET_KEY`, `502 { error: "stripe" }`
    when Stripe refuses; the portal route answers the same two.
  - `GET …?session_id=cs_…` is where Stripe sends the browser after paying: stores the
    subscription, then redirects to `/billing`. No sign-in: the owner comes from Stripe.
- `POST /api/billing/stripe/portal`
  - Signed-in user only. Returns `{ url }`, Stripe's page to cancel, change card and see
    invoices; `404 { error: "no_subscription" }` for someone who never bought on the web.
- `POST /api/billing/stripe/webhook`
  - Stripe's `customer.subscription.*` events; only the signature
    (`STRIPE_WEBHOOK_SECRET`) opens it. The subscription is refetched, so event order
    does not matter. `400` bad signature, `503` not configured, `500` makes Stripe retry.
- `POST /api/billing/play/verify` `{ purchaseToken }`
  - Signed-in user only (cookie or bearer). Runs `syncPurchase` for the caller and
    returns the same body as `GET /api/billing/subscription`.
  - Errors are `{ error: <code> }`, never Google's body: `400 unknown_product`,
    `409 owned_by_other_account`, `503 not_configured`, `502 google` (re-read the
    subscription: only the acknowledge may have failed), `500 internal`.
  - 120 calls per user per hour (Redis sliding window; off when Redis is not
    configured), since each spends Google API quota: `429 { error: "rate_limited",
    reset }` with `Retry-After`.
- `POST /api/billing/play/rtdn?secret=…`
  - Google Pub/Sub push, no user auth (not a guest path, so the proxy passes it
    through). `401` unless `secret` equals `PLAY_RTDN_SECRET` (constant-time; unset
    rejects all).
  - Syncs the token of a `subscriptionNotification` or a subscription
    `voidedPurchaseNotification` for `it.chatlds.app`; the notification type is
    ignored, the purchase is refetched. `204` for done, test, foreign or unreadable
    messages and tokens Google rejects; `500` otherwise so Pub/Sub redelivers.
  - Contract for the app: `docs/MOBILE.md`.
- `GET /api/memory`
  - Auth required.
  - Returns the current user's saved profile memory, weekly/monthly rollups, and recent-conversation memory.
- `POST /api/memory`
  - Auth required. **Pro-only**: free users get `403` with `{ upgradeUrl: "/billing" }`.
    Free-tier memory still refreshes automatically via the cron job; only the
    manual (spam-prone) trigger is gated.
  - Refreshes recent-conversation memory and period rollups, then returns the updated memory snapshot.
    Memory model calls (also from feedback and cron) are capped at 8,000 output tokens.
    Weekly/monthly rollups are rewritten only when a chat is newer than the saved one (manual
    `force=true` always), from the period's start or the last rollup, whichever is earlier.
    Cron, manual refresh and rollups read the user's questions only, never the answers: up to 40
    a chat, from 20 chats (cron: `CHAT_MEMORY_CRON_CONVERSATION_LIMIT`; manual:
    `CHAT_MEMORY_MANUAL_CONVERSATION_LIMIT`) or 50 (rollups). The prompt is cut at 8,000
    characters from the end: chats go newest first, and so do the questions within a chat (the
    prompt says so), so the oldest are what is cut.
- `GET /api/cron/memory` (daily, 03:00 UTC, `CRON_SECRET`)
  - Due: non-guest users with a question newer than `rag_conversation_memories.last_message_at`
    (or none saved) whose `summarized_at` is at least 6.5 days old (or missing), oldest first.
  - Before each user's work `summarized_at` is set 6 days back, so a failure or a killed function
    is due again the next day; a success overwrites it. If the last try failed too
    (`summarized_at` and `updated_at` over 1 h apart) it is set to now, to wait a week: a user who
    always fails is tried on days 0, 1, 8, 15 and does not hold the queue. Such a row can have an
    empty `summary`, which readers treat as no memory. A rollup failing on its own is not retried
    until the next chat.
  - No new user starts after 90 s of the 180 s limit; the rest go the next day. Capacity is
    therefore bounded: watch `usersPending` against `usersScanned` (and `usersFailed`, which
    counts thrown and model errors) in the `Memory cron:` log line, which has counts only.
- `GET /api/conversations`
  - List user conversations (latest first), including `generationStatus` for
    sidebar activity indicators. Optional `?q=` filters by title
    (case-insensitive, LIKE wildcards escaped).
- `POST /api/conversations`
  - Creates a conversation with language/sources defaults plus optional
    `responseStyle`, `title`, and `initialMessage`.
  - When `initialMessage` is present, the conversation and first user message are
    written atomically in one batch and exposed immediately as pending work; the
    `201` response includes `initialMessageId`.
- `POST /api/feedback`
  - Auth or guest cookie, conversation ownership checked. `{ conversationId, assistantMessageId?,
    clientMessageId?, feedback: "up"|"down", comment? (2000), question? (2000), answerText? (12000) }`.
    One row per rated answer (updated on a second vote; simultaneous first votes can each add one).
    A just-streamed answer has no stored id in the client: `clientMessageId` is then the stream's message
    id, kept on the answer as `details_json.streamMessageId` (0.12.174), and the vote points to that row
    (`src/lib/chat/feedback.ts`). A vote sent before the answer is stored is attached in the batch that
    saves it, and the vote's insert repeats the lookup, so an answer saved meanwhile is not missed.
    No sources are copied into it (0.12.171): they stay on the rated message (`sources_json`,
    `versions_json`). A `sources` field from older clients is ignored, and
    voting again clears the copy an older row holds. A signed-in user's thumbs down,
    or thumbs up with a comment, updates their memory profile.
- `GET /api/conversations/[id]`
  - Fetch conversation with full messages.
  - A message the caller voted on has `feedback` (`up`|`down`): their own latest vote, read by
    `votesOn` (`src/lib/chat/feedback.ts`), which the website's chat page uses too.
  - `?status=1` returns only `{ id, generationStatus, updatedAt }` with `no-store`
    for lightweight polling. An unclaimed first turn older than 30 seconds, or a
    claimed generation older than four minutes, is recovered from `streaming` to
    `error` before the response.
- `PATCH /api/conversations/[id]`
  - Rename conversation and/or set its `responseStyle` override (at least one
    field required).
- `DELETE /api/conversations/[id]`
  - Delete conversation and cascading messages.
- `GET` / `POST` / `PUT` / `DELETE /api/conversations/[id]/share` (0.12.183; contract in `docs/MOBILE.md`)
  - Signed-in owner only: guests `401`, impersonated sessions `403`, anyone else's or a malformed id `404`.
  - Read, share (or refresh), refresh only if still shared, close. Every one answers
    `{ title, shared: { url, title, updatedAt } | null }`; `409 answer_not_ready` while an answer is being written or if there is none.
  - `?upTo=<answer id>`: the link that stops at that answer, `404` if it isn't an answer of this chat. Without it, the whole chat's.
  - `POST` and `PUT` body, optional: `{ versions: { [answer id]: index } }`, the versions on screen. If it's there, every answer to
    publish must be in it, else `409 answer_not_on_screen` and nothing changes; the website then reloads the chat. Without it, the latest.
- `GET /api/conversations/shared`
  - Same access. The user's open links: `{ items: [{ conversationId, upToMessageId, lastQuestion, title, url, updatedAt }] }`, newest copy first.
- `GET /api/share/[token]` (0.12.185; contract in `docs/MOBILE.md`)
  - Public. The same copy as the page `/share/[token]`, for the apps: `{ title, updatedAt, messages: [{ id, role, content, sourcesJson }] }`,
    where `[n]` is the n-th source. `private, no-store` and `noindex`; `404` in the same cases as the page.
- `POST /api/conversations/[id]/follow-ups`
  - Auth or guest cookie required, conversation ownership checked.
  - Returns `{ messageId, followUps }` for the latest assistant message; `409`
    while the conversation is still generating. Guests get `followUps: []` and no
    model call. Generated once per answer
    (small `FOLLOW_UP_MODEL` call, `meta/muse-ember-1.1` by default, minimum reasoning, 500 output tokens, temperature 0.2, one "- " suggestion per line (questions or requests), written in the question's language). Input: the latest question and answer (first 2500 chars each), up to 4 earlier messages (300 chars each) and up to 5 of the answer's sources (cited `[N]` first; reference, topics and summary, 220 chars each); the prompt keeps suggestions on what the answer and sources actually say and falls back to simple next questions on the topic (never "rephrase" or "repeat") when the answer is thin or nothing was found, and
    merged into that message's `details_json.followUps`, also when empty; later calls
    return the stored list, and model calls have an hourly cap. Not written if the
    answer was regenerated during the call.
- `GET /api/settings`
  - Signed-in user or guest (guest cookie). Returns the persistent preferences
    (`defaultResponseStyle`, `onboardingStatus`, `onboardingStep`).
- `PUT /api/settings`
  - Signed-in user or guest. Updates whichever preferences are present (default
    response style, onboarding tour state); at least one field is required.
    `sensitiveDataConsent` is still accepted and ignored (released Android builds).
- `DELETE /api/account`
  - Signed-in user only (cookie or bearer; guests get `401`).
    Deletes the user's rows in every `clerk_user_id` table (conversations,
    which cascade to messages; feedback; settings; memory profile, periods and
    conversation memory; Play and Stripe subscriptions) and the account itself (`auth_users`, with its sessions
    and sign-in methods) in one `db.batch`, then the Clerk user while Clerk is open. Before anything else, every Play subscription that can still renew
    (not replaced, auto-renewing, not expired or pending; on hold and paused count)
    is cancelled with `DEVELOPER_REQUESTED_STOP_PAYMENTS` (no refund). A `410`, or a
    refusal for one Google no longer renews, is ignored. Then
    every Stripe subscription that has not ended is cancelled immediately, with no
    proration/refund handling, so a billing failure leaves nothing deleted. `204` on
    success, `502 { error }` if a step before the wipe, or the wipe, fails; a failed Clerk delete (last step) is only logged (0.12.153); retry-safe (Stripe's `resource_missing`
    and Clerk's 404 count as done). Required by App Store / Play for the native apps.
  - Web UI: public `/delete-account` page (`src/app/delete-account/page.tsx`,
    `src/components/legal/DeleteAccountAction.tsx`; copy in the locales'
    `deleteAccount` section, language from `Accept-Language`). It is the
    Google Play "delete account URL": explains what is deleted/kept, links
    signed-out visitors to `/sign-in?redirect_url=/delete-account`, and for
    signed-in users confirms, calls this endpoint, then signs out to
    `/delete-account?deleted=1&signed_out=1` (confirmation; `signed_out` clears
    the chats this browser kept). Linked from the privacy policy and legal footer.
  - `/privacy-policy` (English, `src/app/privacy-policy/page.tsx`) describes
    what the web and Android apps really collect and which providers receive
    it (Clerk, AI Gateway models, Voyage, vector DB, Neon, Upstash, Vercel,
    Stripe), memory, feedback, voice features, cookies, retention and GDPR
    rights. It names the data controller and the model currently behind the
    answer step (Claude Haiku 5.5 via a Vercel AI Gateway virtual model), memory
    (DeepSeek V4.1 Flash, backup Meta Muse Ember 1.1) and follow-ups (Muse Ember 1.1),
    It sets the minimum age at 13 (under-13 accounts
    are closed and deleted), and covers Google Play distribution and Play
    Billing subscriptions (cancel in Google Play).
    Update it in the same PR as any change to collected data, processors or
    that answer model.
- Unofficial notice: `app.unofficial` in the locales ("ChatLDS is an
  independent, unofficial project...") shows under the composer on an empty
  chat (where the "AI can make mistakes" line shows once there are messages),
  under the sign-in/sign-up form, and in the legal-page footer
  (`LegalPageLayout` `notice` prop).
- `POST /api/billing/handoff`
  - Signed-in user only (cookie or bearer; `401 { error }` otherwise; `403` from an impersonated session). Returns `{ url }`, a
    single-use link valid for 60 s (`GET /api/auth/handoff?token=…`) that signs the browser
    in and opens `/billing`, for the
    native apps to open in the system browser (`src/lib/auth/billing-handoff.ts`).

## 6) Data model summary

- `rag_conversations`
  - UUID primary key, owner (`clerk_user_id`), title, language, sources,
    `response_style` (nullable per-conversation override), timestamps.
  - Generation lifecycle: `generation_status`
    (`idle|streaming|complete|error`, default `idle`), nullable
    `active_turn_id`, nullable `active_stream_id`, and nullable
    `generation_started_at`. Added by migration `0010_sad_pestilence.sql`.
  - `notify_token` (nullable, migration `0019_answer_notify_token.sql`; apply before deploying): the
    device to tell when the running answer is ready. Routes that return a row drop it with
    `withoutNotifyToken()`; the admin reader has no grant on it.
- `study_weeks` (migration `0020_study_weeks.sql`, which also fills it to the end of 2027: the 2026 Old Testament Christmas week, then the 2027 New Testament; apply before deploying)
  - `start_date` (primary key, a Monday) and `content` (passage and questions per language) for the app's study reminder.
- `rag_shared_chats` (migrations `0023_shared_chats.sql` and `0024_shared_chats_up_to_answer.sql`; apply before deploying)
  - The public copies of shared chats, one for the whole chat and one for each answer it was shared up to: `token` (primary key, 128 random bits, the code in the link),
    `conversation_id` (deleted with the conversation, and so with the account), `up_to_message_id` (unique; the answer the copy
    ends with, deleted with it; null for the whole chat, one per conversation by a partial index), `title`, `messages` (jsonb
    `SharedMessage[]`: role, text, cited sources), `updated_at`. No row: not shared. `admin_reader` has no grant on it.
- `guardrails` (migration `0022_guardrails.sql`; before or after deploying: without it the rules in the code hold)
  - What the owner changed or added in the admin app: `id` (primary key, of a rule in the code or of an added one), `title`
    and `prompt` (null: the ones in the code, e.g. a rule only turned off), `enabled`, `updated_at`. No row: the rule in the code.
    `admin_reader` has no grant on it.
- `plan_limits` (migration `0025_plan_limits.sql`, which also fills it; before or after deploying: without it the numbers in the code hold)
  - One row per plan: `plan` (primary key: `guest`, `free`, `pro`), `chat_requests` and `search_requests` per 30 days, `max_sources` per
    answer (null for guests, who follow Free). `admin_reader` has no grant on it.
- `study_lessons` (migration `0021_study_lessons.sql`; apply before deploying, then load it, §11)
  - One row per "Come, Follow Me" week and language (eng, ita, spa), primary key `start_date` (a Monday) + `language`:
    `manual`, `title`, `passage`, `url` and `content` (the whole lesson as text), from the official manual.
    `helps` (migration `0026_study_lessons_helps.sql`; apply before deploying, then load the lessons again): jsonb `{ title, url, text }`,
    the Church's "Scripture Helps" page on the passage, 5,700 to 16,800 characters in 2027 (English and Italian); null for a week without (Easter, Christmas)
    or whose page could not be read. Lists of lessons leave out `content` and `helps`. The chat
    and the home page's tab read only this table; `study_weeks` is the app's reminder and the admin app's.
- `rag_messages`
  - UUID conversation FK, integer message id, role (`user|assistant`), content,
    `sources_json`, `versions_json`, `details_json`, timestamp.
- `rag_message_feedback`
  - UUID conversation FK, optional assistant message FK, owner, rating/comment,
    copied question and answer text, timestamp. `sources_json` is no longer written (0.12.171).
- `rag_user_settings`
  - Owner (`clerk_user_id`) primary key, `default_response_style`,
    `onboarding_status` (`pending|completed|skipped`), `onboarding_step`
    (resume point), timestamps. `sensitive_data_consent_at` /
    `sensitive_data_consent_version` (migration `0011_cuddly_spitfire.sql`) are unused
    since 0.12.135 and keep their old data. Persistent per-user preferences, kept separate
    from the memory-profile tables so background profiling can never clobber a
    settings change.

- `scripture_books` / `scripture_book_names` / `scripture_verses` (migration `0013_scripture_verses.sql`)
  - Reference tables from lds-scraper `export-verses` (88 books; 42,033 eng / 42,032 ita
    verses in the 0.2.3 export). `scripture_books`: `book_id` PK (URL slug), `volume`,
    `ord`, `chapters` — nothing language-specific. `scripture_book_names`: one row per
    book and language, PK (`book_id` FK → scripture_books, `language`), index on
    `language`; `name` ("Zaccaria"), `abbreviations` (jsonb, "Zac."), `aliases` (jsonb,
    normalized forms the parser matches, name and abbreviations included),
    `strict_aliases` (jsonb, aliases that are also common words — "at", "is" — matched
    only capitalized). A new language is new rows here, never a new column.
    `src/lib/scripture/scripture_books.json` / `scripture_book_names.json` are the same
    rows bundled with the app: the parser (`references.ts`), the legacy matcher
    (`SCRIPTURE_BOOKS`, `bookMetadataName` in `scripture-reference.ts`) and verse titles
    (`bookName()`) read them, and the loader refuses an export that differs from them,
    so code and tables cannot drift. `scripture_verses`: PK
    (`language`, `book_id`, `chapter`, `verse`), exact verse `text`, English
    `canonical_key` (`<book>:<ch>:<v>`, from the reviewed ita→eng versification map),
    `anchor` (`p<N>`), chapter `url`, `ref`, `cross_refs` (jsonb: canonical keys the
    verse's footnotes cite, scripture only, footnote order; Italian rows carry the
    refs of their canonical verse). Loaded by `scripts/db/load-scripture-verses.ts`
    (runbook in §11); read only with `RAG_VERSE_TABLE` on.

- `rag_play_subscriptions` (migration `0012_play_subscriptions.sql`)
  - One row per Google Play purchase token (primary key): owner (`clerk_user_id`),
    `account_hash` (sha256 hex of that id), `product_id`, `base_plan_id`, Google
    `state`, `expires_at`, `entitled_until`, `auto_renewing`, `acknowledged`,
    `replaced_by` (the newer token after an upgrade/resubscribe), `updated_at`.
  - Written only by `syncPurchase` (`src/lib/billing/play.ts`); `updated_at` is when
    the stored snapshot was fetched from Google, and an older one never overwrites it.
    Deleted with the account.
- `rag_stripe_subscriptions` (migration `0014_stripe_subscriptions.sql`)
  - One row per Stripe subscription (primary key): owner (`clerk_user_id`, from the
    subscription's `userId` metadata), `customer_id`, Stripe `status`,
    `current_period_end`, `cancel_at_period_end`, `updated_at` (when Stripe was asked).
  - Written only by `syncSubscription` (`src/lib/billing/stripe.ts`). An ended
    subscription only updates an existing row, so the last webhook of a deleted account
    does not bring it back.

Notes:

- Assistant messages may include `sources_json` used by UI source panel.
- Assistant `details_json` stores response details and the `toolNames` list so
  tool-use badges remain visible after reloading a conversation, and optional
  `followUps` (suggested next questions, added after the turn by the follow-ups
  route; regenerating the answer replaces the details and drops them). It also stores a
  `retrieval` trace (`RetrievalTrace`): index language, source filters, topK,
  the retrieval-flag signature, and per-tool
  stats (`RetrievalToolEvent`: toolName / sourceCount / cacheHit / elapsedMs /
  `retrievalLanguage`). Rows written before 0.12.76 may also carry per-tool
  routing fields (`routingMs`, `translated`, `routingModel`, …) from the removed
  chat-side resolver; nothing reads them. The retrieved chunks live in
  `sources_json`; the trace captures the *how* so real conversations can be mined
  into the eval gold set.
- The persisted assistant `content` (and its `versions_json` entry) is the text of
  every step joined with a blank line (the prompt asks for no text before
  tool calls, so normally just the answer) — so a reload shows what streamed (`onEnd`'s own `text` is only the
  final step).
- Assistant `details_json` (written in `onEnd`) also stores cost/citation
  telemetry: `cachedInputTokens` (`usage.inputTokenDetails.cacheReadTokens`),
  `costUsd` (AI Gateway `providerMetadata.gateway.cost`, summed over steps;
  excludes gateway surcharges), `provider` / `resolvedModel` (final step's
  `gateway.routing.finalProvider` / `canonicalSlug`, since `model` is only the
  `CHAT_MODEL` alias), and `citations: { cited, outOfRange }` — a zero-token
  check of the final text's `[N]` markers (`extractCitationMarkers` in
  `src/lib/rag/citation-markers.ts`). `outOfRange` = markers that named no source the
  model was shown (a wrong code or a number, as the model wrote them; plain numbers in rows
  before 0.12.169); they are removed from the text (0.12.137).
- Assistant `details_json` also stores a versioned `latency` trace
  (`LatencyTrace` in `types.ts`) for quantifying chat-response latency from real
  traffic. It records independent pre-stream phase durations (auth, entitlements,
  ratelimit, convLoad, messagesLoad, routing, memoryBrief, userMsgInsert, prefs;
  `entitlements` is no longer recorded — it is now a no-network claims check), ordered milestones (`preStreamMs`, `firstModelChunkMs`,
  `firstToolCallMs`, `serverFirstTextMs`, `answerReadyMs` — generation/cache
  resolved, captured before the trailing DB/cache writes, so not total handler
  time), per-step **inclusive** wall time (`steps[].wallMs` covers model + any
  in-step tool execution, since `onStepEnd` fires after tools run), and
  per-tool `{name, durationMs, ok, cacheHit}`. The empty tool-decision turn is
  derived as `firstToolCallMs − preStreamMs` (not the gap from `firstToolCallMs`
  to `serverFirstTextMs`, which is retrieval plus later model work).
  `path` (`generated` | `regenerate`; older rows may carry the removed
  `answer-cache` path) separates regenerations from cold-path percentiles, and `release` (`VERCEL_GIT_COMMIT_SHA`) enables before/after
  comparison. Built by `src/lib/observability/latency.ts` (`createLatencyTrace`
  for independent `performance.now()` durations + `withToolTiming` to wrap the
  tool set). Written on completed responses only (failed/aborted requests are
  absent), so derived percentiles are an optimization baseline, not an SLO.
  `serverFirstTextMs` is the server's first emitted text after `smoothStream`,
  not browser first paint.
- Conversation auto-title is derived from the first user message.
- Conversation lists and titles are read straight from Postgres; there is no
  server-side conversation cache to invalidate (the removed Redis list cache
  cost a full-keyspace SCAN per invalidation on the chat hot path).
- A blank `/chat` view does not create an empty conversation merely because the
  sidebar opened. The first non-empty submit creates it, persists the initial user
  message before generation, inserts it into the sidebar immediately as pending,
  and starts the owned generation using the returned `initialMessageId`.
- Sidebar rows include persisted generation status. Active rows display a spinner
  and the sidebar polls while any row is `streaming`; an open conversation also
  polls its lightweight status endpoint and either resumes the Redis stream or
  loads the persisted completed/error state in place. First-page polling preserves any
  additional conversation pages the user already loaded.
- A failed conversation pre-create restores the local draft. Transport/claim
  failures have bounded recovery, and server-owned work uses a non-interactive
  composer progress indicator instead of implying that a local Stop cancels it.
- Sidebar conversation actions use a hover menu with rename and delete, and
  renames persist through `PATCH /api/conversations/[id]` while updating the
  local sidebar cache immediately.
- Sidebar conversations are grouped client-side by `updatedAt` into Recent,
  More than a week ago, and More than a month ago sections.

## 7) Retrieval and prompting behavior

- Uses Qdrant collection `lds-rag-v1` (override via `QDRANT_COLLECTION`, which
  defaults to `PINECONE_INDEX`, else `lds-rag-v1`) and per-source
  namespaces. All index reads go through `src/lib/rag/vector-store.ts`
  (Qdrant is the only backend since 0.12.136; the Pinecone code is commented out
  in that file with a bring-back HOWTO). The collection holds the same ids,
  vectors and metadata as the original Pinecone index (namespace = `namespace`
  payload field). v1 namespaces: scriptures, conference, handbook, study_helps,
  gospel_topics, gospel_selfreliance, gospel_teachings, gospel_other, gospel_study,
  gospel_history, gospel_youth (plus gospel_music kept as a planned-but-empty
  namespace). Legacy namespaces liahona / gospel_family / gospel_videos /
  gospel_handbook were retired (gospel_handbook content now lives under handbook).
  Standard scope (`ALL_SOURCES`) = scriptures, conference, handbook, study_helps,
  gospel_topics, gospel_teachings (Teachings of Presidents of the Church, eng + ita).
  The Family Proclamation and The Living Christ live in `gospel_topics`; Official
  Declarations 1–2 are in `scriptures` (volume `dc-testament`, book `od`).
  `gospel_topics` and `gospel_teachings` hold official Italian versions too
  (`TRANSLATED_SOURCES` in `retriever.ts`): for a non-English turn they are queried
  in both languages and the English twin of a document is dropped when its
  Italian version was retrieved (`preferTranslation`).
  The General Handbook (`handbook:<lang>:manual:general-handbook:…`) is also made for Italian and Spanish (0.12.198; the
  only source in Spanish). `retrieve()` takes `original: { language, query }`, the question's language and the query in
  it: for `ita` / `spa` it adds one `handbook` search in that language with that query, next to the English one. If it
  finds something, `preferTranslatedHandbook` drops the English General Handbook and the chapters of the English-only
  `general-handbook-selections` that came back translated (same chapter numbers); `leadership-lessons` and
  `member-and-leader-responsibilities` stay. If it finds nothing (translation not loaded) or fails (logged), the English results stay.
  With `RAG_RERANK` on, that search returns 50 chunks (`TRANSLATED_HANDBOOK_CANDIDATES`) instead of topK, and they are scored
  against the original query in a second, parallel request. If either request fails, both are ignored and the results are those
  without rerank (translated handbook cut to topK), because reranker and vector scores can't be compared.
  In the chat and in voice the model gives language and query (`language`, `originalQuery`); `/api/search` uses the
  detected language of the query, or the UI language when it is too short to tell (`handbookLanguage()`).
  `study_helps` is English-only in Qdrant, so the retriever always queries its
  English data and Italian turns receive it too (Bible Dictionary, Guide to the
  Scriptures, Topical Guide).
  The system prompt routes "what did President X teach about Y" to `semantic_search`
  (`search_conference_talks` only covers conference talks, not the Teachings manuals).
  Scripture-reference aliases for Official Declarations are the long forms only (the
  slug `od` stays internal; its `book` metadata is "Official Declaration" / "Dichiarazione Ufficiale").
  `GET /api/sources` (public, 5 min cache) exposes `{ standard, super }` for the native apps.
  Default sources (`DEFAULT_SOURCES`, used when a request omits `sources`) = scriptures, conference, handbook, study_helps, gospel_teachings, the same as the apps (0.12.108).
  Vectors carry a `related_ids` cross-reference projection from the graph.
  Both `lookup_scripture_passage` and `semantic_search` consume it via the shared
  `expandRelatedContext` helper: after retrieval they fetch the results'
  `related_ids` by id (cross-referenced verses + Bible Dictionary / Guide to the
  Scriptures study-help entries) and attach them as supporting context for fuller,
  scholar-grade answers. The scripture tool expands from every passage chunk (cap
  24); `semantic_search` is conservative — it seeds only from the strongest hits
  (top 4), caps the total (8), and keeps related context within the user's
  selected source filters.
  After expansion, results are **graph-reranked** (`tools/shared/graph-rerank.ts`):
  a chunk cross-referenced by several others in the retrieved neighborhood is
  central to the topic and gets a small, capped score boost. This is multi-hop
  (expanded chunks carry their own `related_ids`) and uses only the in-index
  edges — the 60MB `cross_references.jsonl` sidecar is never shipped to the
  runtime. `semantic_search` reranks the whole set; `lookup_scripture_passage`
  pins the requested passage and reranks only the supporting context.
  NOTE: `related_ids` are projected only onto English chunks (the graph is built
  from English footnotes), so Italian scripture chunks have none until a
  scraper-side cross-language projection + re-ingest. Full-graph authority signals
  (e.g. TG-hub co-citation) remain a future offline metadata enhancement.
  (The earlier scripture-reference language leak — Italian chunks surfacing for
  English reference lookups — was fixed in 0.9.1 via slug-based book matching.)
- **Optional ranking stack in `retrieve()`** (semantic fan-out path only; the
  structured scripture verse/chapter short-circuits are untouched). Three
  independent, flag-gated, default-OFF stages:
  - **Multi-query expansion** (`RAG_MULTI_QUERY`, `query-expansion.ts`): an LLM
    generates up to 2 alternative phrasings (canonical LDS wording + plainer
    rewording) that are embedded alongside the original and fanned out across the
    namespaces, then merged/deduped — lifting recall before reranking.
  - **Cross-encoder rerank** (`RAG_RERANK`, `reranker.ts`): the merged candidate
    pool is scored against the query by Voyage `rerank-2.5`. Because a cross-encoder
    scores every candidate directly, its scores ARE comparable across namespaces/
    languages (unlike raw vector cosine, where a 0.62 in `conference` is not worth
    a 0.62 in `gospel_study`). The relevance score becomes the primary sort key; the
    topic/entity boost and language tiebreak remain small secondary nudges. Fails
    open: on any API error it keeps the input order. This is distinct from the
    in-index **graph** rerank above (which runs later, in the tools).
  - **Diversity caps** (`RAG_MMR`): per-source (max 6) and per-title/talk (max 3)
    caps applied to the sorted top-k so one namespace or talk cannot crowd out
    complementary evidence; over-cap chunks spill to the end and can still backfill.
  - `retrieve()` accepts a `RetrieveOptions` override (`{ rerank, diversity,
    multiQuery }`) so the eval harness can force a stage on/off independent of env.
  - The reranker ranks the **globally strongest** candidates (the pool is sorted
    before the 100-candidate cap) and demotes any unreranked tail below all
    reranked chunks (cosine and Voyage relevance are different scales).
  - Retrieval **cache keys include `retrievalFlagsSignature()`** so toggling
    language routing or ranking flags is not masked by a stale cache (graph rerank
    excluded — it runs after the cache read in the tools).
- The language selector controls only UI labels. It does not affect search language or final answer language.
- In chat, the main model emits corpus-language semantic/conference queries as part of its existing tool call and infers answer language directly from the original prompt. Chat has no translation step. Only `GET /api/search` uses `routeQueryLanguage()`: with `RAG_LANGUAGE_ROUTING=true` it translates the query with the routing model; with routing disabled (the default) it sends the original query unchanged.
- `RAG_INDEX_LANGUAGE` controls the single-language semantic retrieval target. It defaults to English (`eng`) for `lds-rag-v1` (English-main corpus; scriptures also carry Italian chunks). Set to `ita` only to target the legacy `lds-rag` index.
- Retrieval preserves source-language metadata. Scriptures are bilingual; the main model selects `"ita"` or `"eng"` for every scripture-producing tool. A per-turn lock forces all tools to the same selection, semantic fan-out queries only that scripture language, and post-expansion filtering removes any opposite-language scripture chunk. Production callers disable cross-language scripture fallback: an empty result is returned instead of showing scriptures in the wrong language. Apart from `TRANSLATED_SOURCES` and the General Handbook (above), every other namespace is English-only, so the semantic fan-out (`retrieve`) and `retrieveConferenceCandidates` query them in the index language only (one vector query per namespace per query vector). Because scriptures are queried in a single language, a turn never holds an English/Italian pair of one passage, so there is no cross-language collapse step. Regression for the scripture-language guards: `pnpm run test:cross-language`.
- **Single-language direct-passage contract.** `lookup_scripture_passage` returns one language. The cross-reference graph's `related_ids` are stored as English ids, so `expandRelatedContext` **localizes** scripture cross-refs to the passage language: it rewrites the id's language segment (`scriptures:eng:<slug>:… → scriptures:ita:…`, `localizeScriptureId` — pure slug remap, no LLM) and fetches by id; any ref whose exact verse-range chunk doesn't exist in the target language (the languages chunked the same verses differently) is recovered by `fetchLocalizedScriptureRefs` — list that book+chapter in the target language by id prefix, keep chunks whose verse range overlaps (canonical slug+chapter resolution, still no LLM). `filterRelatedToLanguage` then drops anything still cross-language (e.g. English-only study helps). So an Italian `Giovanni 3:16` returns the Italian passage **plus its Italian cross-reference chunks**, never mixed English. Result is re-capped to `RELATED_CONTEXT_CAP` (exact-id matches first). The requested passage stays pinned first; the eval golden set has permanent `Giovanni 3` / `Giovanni 3:16` / `John 3` / `John 3:16` fixtures asserting first-result book/passage and scripture language (`expectFirstRefAnyOf` + `expectScriptureLanguage`).
- Structured scripture retrieval (verse + chapter, including bare chapter refs like "Alma 32") filters the index on `language` + `chapter` + `book` (the book's display name in that language: `bookMetadataName()` in `scripture-reference.ts` — the book's name in that language from `scripture_book_names` (`bookName()`), checked against every chunk of the corpus; `book_slug` is in the metadata since 0.12.105 but not used yet, so the lookup does not depend on the metadata update) with topK 40 (a chapter has at most 29 v1 chunks of one book; `scriptures_v2` windows hold 3–5 verses, so a long chapter such as Psalm 119 has more than 40 of them: there the exact verses from the table carry the full text). Without the book filter a chapter number alone matches ~280 chunks across all books: topK 300 doubled the response (160 → 320 KB per query) and a 20-chapter range took 2.5 s / 7.3 MB (measured with `scripts/eval/review/measure_chapter_topk.ts`, commented out since 0.12.136 — see its header). The requested book is still re-checked via its **slug** (chunk id 3rd segment `scriptures:<lang>:<bookSlug>:…` / URL path); the match is exact (no display-name/2-letter fallback). Alias matching is longest-first ("1 John" ≠ "John"; "Eter"/"Etere" are Ether), "Book of Mormon"/"Libro di Mormon" is a title and never a whole-book request (whole book only on explicit "intero/whole/entire/tutto il libro"). A reference that carries its own topic — **at least 3 content words besides the reference** (`ScriptureReferenceSelection.residualWords`; filler such as "cosa insegna", "what does", "chapter" and words of ≤3 letters are not counted) — no longer returns early: the structured chunks are pinned on top of the normal semantic search over the selected sources (topK/2 by default; `lookup_scripture_passage` passes `pinnedLimit: Infinity` and `retrieve()` never cuts pinned chunks, so the tool sees the whole passage and itself cuts it at 30, the schema's topK maximum; a range of chapters with more than 30 chunks carries a `truncated` sentence in the tool result, with or without a topic). With 0–2 such words ("Cosa insegna Alma 32?", "Alma 32 e la fede") the answer stays purely structural. Tool chunks reach the model with at most 1200 characters of text (`TEXT_PREVIEW_LIMIT`, `tools/shared/chunk-formatting.ts`; 2000 was tried in 0.12.96 and reverted: +10% cost, no measured gain). Exception (0.12.126): the strictly matched passage of `lookup_scripture_passage` is sent whole (`toToolChunk(..., { fullText })`, `toPassagePayload`), because 75% of v1 scripture chunks exceed 1200 characters and "Zaccaria 9:9-11" lost verse 10's end and verse 11; related context, the semantic fallback and the other tools keep the cut. The result also lists `passageVerses` (each passage chunk's verse range) with a `passageNote` telling the model never to call a verse inside those ranges unavailable. Cache key `v: 8`. Since 0.12.127 exact-verse chunks (id suffix `:verses`, below) are never cut either, and when they are present the passage chunks go back to the usual cut (the verses already carry the text).
- **Exact verses (0.12.127).** Vector chunks cannot carry a requested passage reliably (v1 scripture chunks have no verse numbers and 75% exceed the 1200-character cut: "Zaccaria 9:9-11" lost verse 11). The verse text now comes from the `scripture_verses` table (§6) through `src/lib/scripture/`:
  - **Switch:** everything in this list runs only with `RAG_VERSE_TABLE=true` (default off = the 0.12.126 behavior: no preload, no `get_verses`, vector chunks only). Turn it on only after the runbook in §11; turning it off is the kill-switch.
  - `references.ts` — multi-reference parser over the book names of every language in `scripture_book_names` (bundled `scripture_book_names.json`: 88 books × eng/ita, Italian Church/CEI + English names and abbreviations; strict aliases such as "Is", "Col", "Mal", "At" count only capitalized and with chapter:verse, so "at 5:30" is not Acts). `aliasLanguage` is the language whose name the user typed. Normalization is length-preserving and keeps `: , . ; -`, so "Zac 9,9-11", "Zaccaria 9.9-11", "Alma 32:21,27", "Alma 32:21-33:5", "Mosia 2:17; Giacomo 1:5", "JS—S 1:15-17", "DeA 4:2" all resolve exactly. `resolveFollowUpReference` turns "dal 9 all'11" / "versetti 9-11" / "versetti 9 e 11" (a list) / "verse 12" / "capitolo 10" into a reference on the last book+chapter; "da/from N a/to M" needs a verse word or a message made only of the range, so "da 1 a 3 volte al giorno", "from 2 to 5 years", "verse 3 of the hymn" and dates are not verses. `parseScriptureSelection` delegates to it for any reference with verses; chapters, whole books and free-form requests keep the legacy matcher.
  - `verse-store.ts` (Neon store, or `SCRIPTURE_VERSES_DIR` JSONL for tests/eval) and `verses.ts` — `fetchVerseChunks` builds one scripture `SourceChunk` per chapter span: text `"9 …\n10 …\n11 …"`, id `scriptures:<lang>:<slug>:<ch>:<a-b>:verses` (same shape as vector ids), title "Zaccaria 9:9-11", url with the verse highlight `?lang=ita&id=p9-p11#p9`; at most 8 chapter spans per call, all read in one query (`VerseStore.getSpans`), and 120 verses (`truncated` note beyond): "Salmi 1:1-150:6; Isaia 1:1-66:24; …" no longer fans out into hundreds of Neon queries.
  - **Preload** (`auto-detect.ts`, chat route step 6): verse references in the user message (≤5; chapter-only references are left to the tools), or a verse follow-up resolved against the user's previous messages, are fetched before streaming and injected as `initialChunks` (the Context block, with a one-line note that these are the exact verses). Tools stay enabled — `hasFixedChunks` is still only the regenerate path — and the preloaded scripture language locks the turn's scripture language (prompt language via tinyld, else the alias typed — "Zac" ita, "Zech" eng — else the UI language). A DB error, or a store slower than 1.5 s (`PRELOAD_TIMEOUT_MS`; the Neon HTTP driver has no timeout), skips the preload.
  - `get_verses` tool and `lookup_scripture_passage` — see the tool list below.
  - `cross-refs.ts` — `fetchCrossRefChunks`: the verses cited by the footnotes (`cross_refs`) of the requested verses first, then of the rest of the passage (`passageContextVerses`), round-robin per verse, never the passage itself, resolved in the passage language by `canonical_key`, capped at 16 verses / 4000 characters; one verse chunk per run of consecutive verses, plus `links` ("Zaccaria 9:9 → Matteo 21:4, …"). Replaces the whole related scripture chunks in `lookup_scripture_passage`.
  - `expandScriptureHits` (`verses.ts`) — `semantic_search` swaps every scripture hit of at most 8 verses (all `scriptures_v2` windows) for its exact numbered window from the table (same rank, score and enrichment: summary, topics, entities, `verseNotes`, `citedInTalks`, references); all hits in one query; wider v1 chunks and other sources are unchanged; a store error keeps the hits.
- Enrichment metadata is consumed (present on enriched namespaces — scriptures + conference): the retriever maps `summary`, `topics`, `entities` (people/places/doctrines), and `references` onto each chunk. Since 0.12.105 (lds-scraper `update-metadata` for Pinecone, `qdrant_bridge_load.py --set-metadata` for the Qdrant bridge; metadata-only updates) every vector also carries `authority_level` (scripture / proclamation / conference / teachings_manual / handbook / reference / history / study_manual) and, where known, `speaker_name` (clean, no calling), numeric `year`, `date`, `book_slug`; scripture chunks carry `verse_notes` ("4: ref; ref" = the footnotes / TG / BD of each verse) and `cited_in_talks` ("11 | Title | Speaker | YYYY-MM", the 3 most recent talks citing each verse, from the `cited_in_talk` graph edges; the lookup tool description says the list is partial, so for "which talks cite X" the model also calls `search_conference_talks`). The retriever maps them to `SourceChunk.authority` / `verseNotes` / `citedInTalks` and the tool payload sends `authority`, `notes` and `talks` (per verse; `references` is dropped when `notes` is present). These are (a) sent to the model as per-source context via `toToolChunk` (context only — not citable sources), (b) shown as tags/reference chips on source cards, and (c) used for a small, capped topic/entity rerank boost when query terms overlap a chunk's topics/entities.
- Special scripture handling for whole chapter/book requests:
  - parses scripture references,
  - enforces chapter-oriented retrieval,
  - sorts by verse start,
  - boosts chapter coverage in returned chunks.
- Retrieval is **tool-driven** end-to-end: the model decides which retrieval
  tools to invoke via the AI SDK tools API. To prevent runaway context growth,
  a turn allows one retrieval round with at most two `semantic_search` calls (one
  for free/guest; specific lookups are not counted, see §4 step 8);
  the tools refuse a second round (`createRagTools`), and the fourth and last step sends
  `toolChoice: "none"` so it must answer (`tool-loop-policy.ts`). After a tool step it also appends one user line at the end of the messages that repeats the raw question ("Now answer this question, in the language it is written in: ..."; after a tool step the model sometimes answers in English even when the passages are Italian, cause not established, and repeating the question reduces it). If the model returns a tool call despite `none`, `ai` raises `ToolChoiceViolationError` after the text: the route does not fail the turn on it, and `keepTextOnToolChoiceViolation` removes it from the stream when text was written (the finish event still says `finishReason: "error"`). Retrieval caching lives in the tool layer
  for `semantic_search`, `lookup_scripture_passage`, and `search_conference_talks`.
  `stopWhen: isStepCount(4)` is the emergency cap for model + tool steps per
  turn. The only pre-seeded context is the regenerate-with-fixed-chunks path
  (P1 eager retrieval was removed: it only fired on English prompts).
- AI function tools available in the chat runtime:
  - `semantic_search` — general topical retrieval over the sources implied by
    the chat search scope, with Upstash Redis caching. The model may override
    `sources`, but only WITHIN what the UI sent: the allow-list is exactly the
    derived scope (`Standard` → `ALL_SOURCES`, `Super` → the full namespace set).
    The model cannot reach namespaces outside the active scope. Scripture hits of at
    most 8 verses come back as their exact numbered window (`expandScriptureHits`, 0.12.127).
  - `lookup_scripture_passage` — scripture-by-reference retrieval with strict
    book/chapter (slug-based) filtering. Then expands the passage with its
    cross-reference graph (`related_ids`): cited passages + Bible Dictionary /
    Guide to the Scriptures entries, attached as supporting context (capped) for
    scholar-grade answers. Upstash Redis caches the **neutral, pre-rerank**
    `{ passage, related }` split; the flag-dependent graph rerank is applied after
    the cache read so toggling `RAG_GRAPH_RERANK` is honored on cache hits (same
    pattern as `semantic_search`). Since 0.12.127 the exact verse chunks of the
    reference (`fetchVerseChunks`, read after the cache) go first, ahead of the
    vector chunks that keep the per-verse notes/talks; cache key `v: 8` + index version.
    Since 0.12.127, when the verse table returns cited verses (at least one), the related **scripture** chunks are
    dropped and replaced by the exact verses the footnotes cite (`fetchCrossRefChunks`,
    result field `crossReferences`, `crossReferencesOmitted` when capped); study-help and
    other non-scripture related chunks stay whole. With `RAG_VERSE_TABLE` off, or no
    cited verse found, the 0.12.126 behavior is unchanged. The tool description follows the flag
    (0.12.129): only with it on does it promise exact verses and `crossReferences`.
  - `get_verses` (0.12.127) — exact verse-numbered text of explicit references
    (several per call), from `scripture_verses`; one citable chunk per chapter span,
    never truncated, highlight url. Counts as a retrieval tool for the step policy;
    not counted against the `semantic_search` budget. Not cached (primary-key read).
    Registered (and named in the system prompt) only with `RAG_VERSE_TABLE` on. When
    the table returns no verse at all (store error, table empty or half loaded), it
    runs `lookup_scripture_passage` on the same reference and returns that result with
    a `note`: the turn has one tool round, so an error telling the model to call the
    lookup would be unanswerable. Verses already in the Context (preload) are not
    repeated: `note: "Already in the Context as [k7m]"`.
  - `search_conference_talks` — conference-talk retrieval with optional
    speaker / year / title filters; speaker and year are first vector-store filters
    (`speaker_name` = calling-stripped name, `year`), relaxed to speaker only, then year only, then to
    no filter when nothing matches (partial names fall back to the post-filters); then
    strict speaker/year/title post-filtering, retries title-focused query variants, and returns a
    title-not-found result instead of unrelated same-speaker talks when a
    title given in `title` is not present in conference metadata (a title only guessed from quotes in
    `query` returns the talks on the topic, with a note; of the speaker and year asked, or of anyone if there are none); retrieval results are
    cached in Upstash Redis. **Deterministic title completion:** when a requested
    title is confirmed among the semantic results, the tool identifies the talk by
    its chunk-id prefix (`conference:<lang>:<year>:<session>:<slug>`) and fetches
    the COMPLETE talk in reading order via prefix listing (`fetchConferenceTalkChunks`),
    so the model sees the whole talk rather than whichever chunks semantic search
    surfaced (`matchType` exact/confirmed, `completedTalk: true`; `false` when the source cap left some of its parts out).
  - `come_follow_me` (0.12.167) — the "Come, Follow Me" program from `study_lessons` (`src/lib/study-lessons.ts`).
    `find` is a day, a book, chapter or holiday in English, or a year; `language` is eng, ita or spa. `study: true` (0.12.193; to
    understand or study a week) adds a second source, the week's Scripture Helps (`gospel_study:<lang>:scripture-helps:<start date>`,
    about 2,500 tokens), or a note when it has none. Otherwise it returns one citable
    source: the whole lesson (`gospel_study`, authority `study_manual`, about 4,400 tokens), or a year's schedule (about
    2,400) when a year is asked or words match nothing. A book or chapter out of the program gives no source, only the
    note "Not studied in 2026 or 2027" (the years in the table). Of several weeks that match, the next one from today; the others are in
    `allWeeks`. Not cached. A database error becomes a `note`, never a failed turn.
    The user message carries a `Calendar` block (`studyCalendar`): today's date in the time zone of Vercel's
    `x-vercel-ip-timezone` header (else UTC), "this year"/"next year", and the lessons of this week and the next, each with the `find` that gets it (with the start date alone, 4 of 42
    lessons for next week were asked for 2027-12-28 instead of 2026-12-28; with it, none of 42). It is
    there, not in the system prompt, to keep the prompt cache; after 1.5 s or an error only the date is left.
  - `read_personal_memory` — reads the user's full saved personalization memory
    on demand when the compact memory brief is insufficient for the current turn.
  - `update_personal_memory` — stores durable personalization memory only when
    the user explicitly asks to remember something or provides stable preferences,
    facts, recurring goals, or durable feedback.
- Tool source code lives under `src/lib/rag/tools/`, one folder per tool plus
  a `shared/` folder for cross-cutting infrastructure (`tool-context.ts`,
  `chunk-formatting.ts`, `text-normalize.ts`). The package entry point is
  `src/lib/rag/tools/index.ts` which exposes `createRagTools()`.
- **Citation codes (0.12.169):** clients open `[N]` as `sources[N - 1]` of that same answer, and
  answers are saved that way: unchanged. The model never sees those numbers as labels: with them
  it sometimes counted the sources as it used them, and a citation opened the wrong one. It
  cites by code: consonant, digit, consonant (`k7m`), one per source (chunk id) for the whole
  conversation, given by `createSourceCodes` (`src/lib/rag/source-codes.ts`) in order of first
  appearance, so history rebuilt from the database has the same codes (prompt cache) and old
  conversations need nothing. `createAnswerSources` (`src/lib/chat/history.ts`) turns codes into
  the answer's own `[N]` while it streams, before anything is sent or saved; it holds back the
  last word, so a code cut between two chunks never shows. A marker with an unknown code or a
  number is removed with the space before it and recorded in `outOfRange`; a number is never
  guessed at. A link such as `[1](https://…)` is not a marker, and a code written as a link is
  one. The codes in the prompt's examples have a 0, which no real code has.
  `source N` in the history only lets the model understand "source 3".
  Saved sources = what this turn retrieved, then each earlier source the answer cites
  (only those, when there was no search). The plan's source cap still holds: when the list
  is full, a cited earlier source takes the place of the last retrieved one not cited yet.
  When the list changes mid-answer, the stream sends `message-metadata` `{sources}` again.
- **Prompt cache (0.12.137):** the `CHAT_MODEL` virtual model has `caching: "auto"`, so AI
  Gateway marks the last message and the one before the last user message. The prefix is
  tools → system prompt (one per response style) → history; anything that varies belongs in
  the last message. `providerOptions.gateway.sessionId` = conversation id keeps the chat on
  the provider account that holds its cache. A turn's sources are written to the cache again
  on the next turn (the live tool result has another form than history) and read from then
  on. Entries expire after 5 minutes without use: a later reply pays the history in full.
- All tools share a per-turn `RagToolContext`, and the conversation's codes, so a chunk has
  one code across multiple tool calls. Persisted/UI sources are listed in the order they were
  first registered by tools.
- System prompt enforces:
  - retrieval unless the sources of earlier answers already hold the answer (follow-ups,
    clarifications, translations, "explain source 2" call no tool; the model decides, with no
    keyword rule or classifier); never from the model's own memory,
  - automatic use of retrieved cross-references, study-help entries, enrichment
    metadata, and related chunks when they improve the answer, without requiring
    the user to ask for "useful cross-references",
  - same-language answers based on the user's latest question, independent from the selected UI language,
  - no unsupported claims,
  - no fabricated citations,
  - citation mapping to tool-returned chunks and sources of earlier answers only,
  - inline code markers (`[N]` for the reader) plus markdown links on named scripture references, talk
    titles, books, manuals, and articles in every answer language, only with the url
    in chunk metadata; markers and linked references are never wrapped in parentheses,
  - no closing list of sources unless the user explicitly asks, because the source
    cards already show them (0.12.85; the rules are written for the literal
    instruction following of Claude Haiku 5.5, set through `CHAT_MODEL`),
  - no text before tool calls (the answer starts with its content) and no
    notes about the sources' language or translation (0.12.110, ported onto the
    0.12.85 prompt in 0.12.112),
  - careful source-grounded explanations, with length and depth matched to the
    requested style and user instructions,
  - answers help the user find answers and do not replace personal revelation
    (0.12.133, "Personal revelation:" section): objective questions (what a passage
    says, official teaching, history) get a plain answer; personal ones (own
    decisions, applying a principle, "is it true?") get teachings as help, not a
    verdict, plus a one-sentence invitation to read and pray. For that the prompt
    lists a pool of eight passages with a "when to use it" hint each (Moroni 10:4-5,
    James 1:5-6, D&C 9:7-9, D&C 8:2-3, Alma 5:45-46, Alma 32:27-28, 2 Nephi 32:3, 5,
    John 14:26; English and Italian names): the model fetches at most one or two,
    the closest to the question, with `get_verses` (`lookup_scripture_passage` with
    `RAG_VERSE_TABLE` off) in the same tool round, so they are ordinary cited
    chunks carrying their own code; a passage not retrieved is never quoted,
    linked or marked. The invitation names both prayer and the Holy Ghost. Each
    style adapts the invitation in its voice block.
- The system prompt is composed from a constant CORE (identity + the retrieval,
  grounding, citation, and memory rules above) plus a swappable **response-style**
  block that controls only voice/altitude — never grounding or citations.
  `system-prompt.ts` exports `RESPONSE_STYLES` (`balanced` | `scholar` | `simple`
  | `concise`), `DEFAULT_RESPONSE_STYLE` (`balanced`), and
  `buildSystemPrompt(styleId)`. `SYSTEM_PROMPT` = `buildSystemPrompt(default)`.
  Answers name sources inline and never end with a sources/bibliography list
  (the UI shows sources; 0.12.93).
- **Guardrails (0.12.178):** what the assistant must not do for the user is in `src/lib/guardrails/`. A rule is
  its text for the model (`<id>.ts`), its cases to refuse and to keep (`<id>.cases.ts`, only for the test and the eval
  script, so they stay out of the browser) and one entry in `GUARDRAILS`. `guardrailPrompt()` joins the texts;
  the system prompt (every style, before "Priorities"), the voice prototype and the follow-up suggestions include it.
  It is prompt text only: no check in code before or after the model.
  - The owner changes them in the admin app: a row in the table `guardrails` wins over the rule in the code with the same id.
    A title or text saved as it is in the code is not stored, so a later change in the code still arrives. No other part of
    the prompt may point at a rule: any of them can be off or renamed.
    `activeGuardrails()` (`active.ts`, server only) gives the chat and the follow-up suggestions the ones that are on, read at
    most once a minute per instance, with a 1-second limit; on a failure the last ones read, else those in the code. It
    never throws. The order is fixed (the code's, then the added ones by id), for the prompt cache. The voice prototype keeps
    the rules in the code: its instructions are in the browser's bundle. An edited text is not covered by
    `test:guardrails` or `eval:guardrails`, which read the code.
  - `talks-and-lessons` (issue #96): never a talk, lesson, testimony or prayer, whole or in part;
    instead questions, passages and talks with sources, and a first step. Asked for the outline of a talk, it gives one:
    points in order, each with a source and a few words, no text to read. A full plan with its activities and times is
    a lesson, and so is its outline; one activity explained step by step is not. A family evening is given whole and
    ready to use, unless it is for a class or a meeting. Whoever is preparing something, whatever the answer gave, is
    also invited, in one or two last sentences, to pray to Heavenly Father for personal revelation and to follow the
    Spirit (never to ask revelation or the Spirit for something), outside any text of theirs (0.12.179).
  The default "Balanced" style targets 80–150 words in one or two short
  paragraphs for ordinary questions, with essential supporting points and
  citations (0.12.74). Simple questions can be shorter; requested coverage and
  necessary qualifications take precedence over the target. Explicit requests
  for length, depth, or format override the selected style's default length.
  Scholar remains in depth by default. Related source context is included only
  when it helps answer the question, rather than automatically expanding the
  response.
- **Style resolution** (chat route): effective style =
  conversation `response_style` override → user `default_response_style`
  (`rag_user_settings`, via `getUserPreferences`) → `DEFAULT_RESPONSE_STYLE`
  (`balanced`). The client sends `responseStyle` only for an explicit
  per-conversation override; the chat route persists that override and calls
  `buildSystemPrompt(effectiveStyle)`. The chat composer toolbar exposes a
  compact `ResponseStylePicker` dropdown with the 4 styles plus a "set as
  default" action (`PUT /api/settings`); changing the style mid-conversation
  persists via `PATCH /api/conversations/[id]`. Its radio rows keep the selected
  style visibly tinted and bordered in addition to the check; opening the menu
  does not paint the first programmatically focused row as hovered. Pointer hover
  and keyboard focus use separate visual treatments.

## 8) Environment variables

- `BETTER_AUTH_SECRET` (`openssl rand -hex 32`, different per environment; changing it signs
  everyone out)
- `BOTID_MODE` (`log`, the default, or `enforce`: on production, refuse who Vercel BotID takes for a
  bot. No effect on dev and previews)
- `ADMIN_SERVICE_TOKEN` (the admin MCP's `/api/admin-service/*`; the same value in chatlds-admin.
  Preview and Development only; unset = refused)
- `RESEND_API_KEY` (sign-in emails; required outside `next dev`)
- `NEXT_PUBLIC_GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` (Google sign-in; without them the
  button is hidden)
- `NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY`, `CLERK_SECRET_KEY` (only for the Clerk bridge)
- `CLERK_BRIDGE_UNTIL` (ISO date, e.g. `2027-02-15`: when the Clerk bridge closes. Set it at the
  cutover, 30 days ahead; unset = open)
- `REALTIME_GATEWAY_API_KEY` is required by realtime voice: `getToken` rejects Vercel
  OIDC tokens with `403 Client secrets can only be minted with a Gateway API key`.
  Only the realtime token minting uses it (`createGateway({ apiKey })` in
  `src/lib/realtime/voice.ts`); text chat keeps OIDC. Do not set it as
  `AI_GATEWAY_API_KEY`: the shared provider would then prefer the key over OIDC for
  every call. Set it in the Vercel project env too wherever voice is enabled.
- `NEXT_PUBLIC_REALTIME_VOICE` (`1` shows the composer mic button and enables
  `/api/realtime/*`; absent = off) and `REALTIME_MODEL` (default
  `openai/gpt-realtime-mini`; `next.config.ts` inlines it for the browser codec).
- `DATABASE_URL`
- `UPSTASH_KV_REST_API_URL` / `UPSTASH_KV_REST_API_TOKEN` (set by the Vercel
  Upstash integration; `UPSTASH_REDIS_REST_URL` / `_TOKEN` take precedence when
  set). Since 2026-09-30 production uses a database whose primary is in
  us-east-1, next to the iad1 functions. The unprefixed `KV_REST_API_*`
  fallback was removed in 0.12.77.
- `VOYAGE_API_KEY`
- `QDRANT_URL`, `QDRANT_API_KEY` (the vector backend; required in every environment)
- `QDRANT_COLLECTION` (optional; defaults to `PINECONE_INDEX`, else `lds-rag-v1` — `QDRANT_COLLECTION` is unset in Vercel, so the default chain must stay intact)
- `PINECONE_INDEX` (optional; kept ONLY as the `QDRANT_COLLECTION` default above; defaults to `lds-rag-v1`; set to `lds-rag` for the legacy index)
- Pinecone (`PINECONE_API_KEY`, `VECTOR_BACKEND`) is off since 0.12.136: no active code reads those variables. Bring-back steps are in `src/lib/rag/vector-store.ts`.
- `RAG_INDEX_LANGUAGE` (optional; defaults to `eng` for `lds-rag-v1`; set to `ita` for the legacy index)
- `CHAT_MODEL` (optional; defaults to `deepseek/deepseek-v4.1-flash`)
- `RAG_ROUTING_MODEL` (optional; defaults to `openai/gpt-oss-120b`) — dedicated `/api/search` query routing/translation model (used only when `RAG_LANGUAGE_ROUTING=true`), independent from `CHAT_MODEL` (`reasoningEffort: low`, 600-token ceiling)
- `RAG_ROUTING_FALLBACK_MODEL` (optional; defaults to `openai/gpt-5.4-mini`) — one-shot fallback used once if the primary routing model returns no structured output
- `RAG_LANGUAGE_ROUTING` (optional; defaults to `false`) — `GET /api/search` only: set to `true` to translate search queries with the routing model. Chat never routes
- `FOLLOW_UP_MODEL` (optional; defaults to `meta/muse-ember-1.1`, pinned independently from `CHAT_MODEL`; deployed as `vmc/chatlds-followup-model`) — small model for the suggested next messages: one call per answer with `reasoning: "none"` (Muse Ember still reasons about 100 tokens; never set its effort through `providerOptions.meta`, which makes it spend the whole budget and return nothing), plain-text reply of one "- " suggestion per line, questions or requests (no structured output: the gateway model doesn't enforce it), 500-token ceiling, answer trimmed to 2500 characters, 10 s timeout (no suggestions on timeout)
- `RAG_GRAPH_RERANK` (optional; defaults to `true`) — graph-aware rerank kill-switch
- `RAG_RERANK` (optional; defaults to `false`) — Voyage cross-encoder rerank
- `RAG_MULTI_QUERY` (optional; defaults to `false`) — multi-query expansion
- `RAG_MMR` (optional; defaults to `false`) — per-source/per-title diversity caps
- `RAG_VERSE_TABLE` (optional; defaults to `false`) — exact verse text from the `scripture_verses` tables (preload, `get_verses`, exact verses and cited cross-references in the lookup, exact semantic windows). Turn on only after the verse-table runbook (§11)
- `RAG_SCRIPTURE_INDEX` (optional; `v1` default, `v2`) — `v2` reads the logical `scriptures` namespace from the verse-window namespace `scriptures_v2` (`physicalNamespace()` in `vector-store.ts`; lds-scraper `chunk-verses`). Flip only after `scriptures_v2` is ingested in the active vector backend
- `MEMORY_MODEL` (optional; falls back to `CHAT_MODEL`, deployed as `vmc/chatlds-memory-model`:
  DeepSeek V4.1 Flash with Meta Muse Ember 1.1 as backup) — the memory `generateObject`
  calls. Schema keys have no defaults and are also named in the instructions (some hosts
  never pass the schema; strict providers require every key). No maximums in the schemas:
  over-long answers are clamped on write. An empty summary is a logged failure that writes
  nothing; feedback with nothing durable writes nothing and logs nothing
  (`scripts/test/memory.test.ts`). Guests never load the memory brief.
- `CHAT_MEMORY_ENABLED` (optional; set to `false` to disable chat personalization memory)
- `CHAT_MEMORY_BRIEF_CHARS` (optional; defaults to 700; caps the compact memory brief injected into each chat request)
- `CHAT_MEMORY_CONTEXT_CHARS` (optional; defaults to 3500; caps full memory context available through the memory read tool)
- `GOOGLE_PLAY_SERVICE_ACCOUNT_JSON` (the service-account key file contents; used through
  `src/lib/google/service-account.ts` by `src/lib/billing/play.ts`, which throws `not_configured`
  without it. Server only)
- `FIREBASE_SERVICE_ACCOUNT_JSON` (optional; key file contents of the Android app's Firebase
  project, for the "answer ready" push. Server only. Unset = no push)
- `PLAY_RTDN_SECRET` (shared secret in the Pub/Sub push URL of
  `/api/billing/play/rtdn`; unset rejects every notification. Server only)
- `STRIPE_SECRET_KEY` (without it the website sells nothing; the test key everywhere
  except production. Server only)
- `STRIPE_WEBHOOK_SECRET` (signing secret of that environment's webhook endpoint;
  unset answers 503. Server only)
- `SUBSCRIPTION_FREE_MAX_TOP_K` (optional; defaults to 10) — results of one search on `/search`; the sources of an answer are in `plan_limits`
- `SUBSCRIPTION_PRO_MAX_TOP_K` (optional; defaults to 20)

Reference template: `.env.example`.

## 9) Directory map (high signal files)

- App shell/layout:
  - `src/app/layout.tsx`
  - `src/app/not-found.tsx`, `src/app/opengraph-image.tsx`, `src/app/robots.ts`, `src/app/sitemap.ts`, `src/lib/site.ts` (404, link preview, crawlers)
  - `src/app/(app)/layout.tsx`
  - `src/components/layout/AppShell.tsx`
- Chat UI and controls:
  - `src/components/chat/ChatInterface.tsx` (orchestration: chat transport, conversation creation, submit/retry/regenerate, new-chat reset, composer)
  - `src/components/chat/interface/` (`useGenerationState` + `useGenerationSync` — persisted
    generation status, progress, server-claim tracking, status polling/resume;
    `useMessageVersions` — answer versions incl. positional fallback for stored versions; a
    regenerate that gave no answer puts the old one back;
    `useResponseStyle`; `useSearchScope`; `SearchScopeToggle`, `ChatUsageBanner`, `ChatErrorCard`)
  - `src/components/chat/ChatMessage.tsx` (per-message render: response, action toolbar, feedback panels, sources, version nav, pending indicators)
  - `src/components/chat/useMessageFeedback.ts` (feedback state machine: thumbs persistence, follow-up auto-dismiss timer, submit, reset)
  - `src/components/chat/i18n.ts` (`UI_TEXT`, `uiText()`, `pickLanguage()`); the copy
    itself is one file per language in `src/components/chat/locales/` (`ita`, `eng`, `spa`)
  - `src/components/chat/chat-utils.tsx` (shared chat helpers + `ToolActivityIndicator`/`PendingIndicator`, imported by both `ChatInterface` and `ChatMessage`)
  - `src/components/chat/SourcesPanel.tsx`
  - `src/components/chat/ChatSidebar.tsx` (navigation, active row, rename/delete wiring)
  - `src/components/chat/sidebar/` (`useConversationList` — cached, paged, polled list;
    `ConversationRow`, `RenameConversationDialog`, `SidebarFooter`)
  - `src/lib/chat/conversation-list.ts` (pure list rules: page merge, upsert, age groups)
- Search UI:
  - `src/app/(app)/search/page.tsx`
  - `src/components/search/SearchPageClient.tsx`
- Memory UI:
  - `src/app/(app)/memory/page.tsx`
  - `src/components/memory/MemoryPageClient.tsx`
- API routes:
  - `src/app/api/chat/route.ts`
  - `src/app/api/chat/[id]/stream/route.ts` (resume the owned active stream)
  - `src/app/api/chat/[id]/notify/route.ts` + `src/lib/push/answer-ready.ts` ("answer ready" push;
    `pnpm run test:answer-push`)
  - `src/app/api/search/route.ts`
  - `src/app/api/billing/subscription/route.ts`
  - `src/app/api/conversations/route.ts`
  - `src/app/api/conversations/[id]/route.ts`
  - `src/app/api/conversations/[id]/share/route.ts` + `src/app/api/conversations/shared/route.ts` + `src/lib/chat/share.ts`
  - `src/app/api/settings/route.ts` (per-user prefs: response style + onboarding state)
  - `src/app/api/account/route.ts` + `src/lib/auth/delete-account.ts` (account deletion)
  - `src/app/api/billing/handoff/route.ts` + `src/lib/auth/billing-handoff.ts` +
    `src/app/api/auth/handoff/route.ts` (native billing handoff)
  - `src/app/api/auth/[...all]/route.ts` (Better Auth), `src/app/api/auth/clerk/route.ts` (token swap)
  - `src/app/api/cron/auth-events/route.ts` (daily, `CRON_SECRET`: deletes old sign-in log rows)
- "Novità" (0.12.200):
  - `src/lib/whats-new.ts` (the list; rule in §12), `src/app/(app)/novita/` and `src/components/news/` (page, open to guests;
    the unread dot, last id seen in localStorage `news:seen`)
  - `src/app/api/whats-new/route.ts` (public): `{items: [{id, date, on, web?, app?, title, body}]}`
- "Come, Follow Me":
  - `src/lib/study-lessons.ts` (weeks, search, calendar), `src/lib/rag/tools/come-follow-me/`
  - `src/app/api/study-lessons/route.ts` (public, 0.12.194): the weeks of the manual a `day` belongs to, `{weeks: [{startDate, dates, title,
    passage}]}` (`manualWeeks`: takes the dates out of the stored title and writes them from `startDate`). The client sends the day, so the CDN can
    cache the answer. Not `study-weeks`, the app's reminder.
  - `src/lib/study-lessons-import.ts` (reads the manual), used by `scripts/db/load-study-lessons.ts` and
    `src/app/api/cron/study-lessons/route.ts` (`CRON_SECRET`)
- User settings:
  - `src/lib/db/user-settings.ts` (read/write `rag_user_settings`)
- Chat generation lifecycle:
  - `src/lib/chat/client-lifecycle.ts` (bounded client claim/polling, when the status row
    shows, sidebar-page merge, error-card kind, and answer-version rules)
  - `src/lib/chat/stored-messages.ts` (stored row → chat message, for the page and for a
    turn that ended on the server)
  - `src/lib/chat/generation.ts` (active/stale/ownership and persisted-turn rules)
  - `src/lib/chat/turn-store.ts` (the chat route's generation-state DB writes: release
    pending first turn, stale recovery, claim, error, complete, push token; `ownedActiveTurn()` is
    the WHERE every post-claim write uses)
  - `src/lib/chat/history.ts` (earlier turns with their sources for the model, history cap,
    citation codes to numbers; `pnpm run test:chat-history`)
  - `src/lib/chat/turn.ts` (pure per-turn helpers: tool names,
    regenerate target/history, usage details, retrieval-trace events)
  - `src/lib/chat/rate-limit.ts` (plan-aware chat limiter + guest per-IP cap, 429 response)
  - `src/lib/chat/resumable-stream.ts` (`resumable-stream/generic` Upstash adapter)
  - `migrations/0010_sad_pestilence.sql` (conversation generation-state columns)
  - `migrations/0011_cuddly_spitfire.sql` (sensitive-data consent columns on
    `rag_user_settings`; apply before deploying the code that reads them)
  - `scripts/test/chat-lifecycle.test.ts` (pure lifecycle regression suite)
  - `scripts/test/chat-turn.test.ts` (per-turn helpers; `pnpm run test:chat-turn`)
- Onboarding tour (first-visit guided tutorial, issue #12):
  - `src/lib/onboarding/steps.ts` (pure step/anchor/auto-start logic; tested by `test:onboarding`)
  - `src/components/onboarding/OnboardingTour.tsx` (anchored callouts, replay, persistence, a11y; also a `localStorage` `onboarding:dismissed` flag that blocks auto-start on that device once closed)
  - mounted in `src/components/layout/AppShell.tsx`; anchors are `data-tour` attributes in
    `ChatInterface` (composer, `super-toggle`, `response-style`)/`SourcesPanel`/`ChatSidebar`;
    replay entry in `ChatSidebar`. The `source-toggles` step was removed with the chat's
    per-source UI.
- RAG internals:
  - `src/lib/rag/system-prompt.ts`
  - `src/lib/guardrails/` (what the assistant must not do: one text and one cases file per rule; `active.ts`: with the owner's changes)
  - `src/lib/rag/retriever.ts`
  - `src/lib/rag/embedder.ts`
  - `src/lib/rag/reranker.ts` (Voyage cross-encoder rerank, `RAG_RERANK`)
  - `src/lib/rag/query-expansion.ts` (multi-query expansion, `RAG_MULTI_QUERY`)
  - `src/lib/rag/flags.ts` (retrieval feature flags)
  - `src/lib/rag/cache.ts`
  - `src/lib/rag/scripture-reference.ts`
  - `src/lib/rag/source-codes.ts` (the codes the model cites by)
  - `src/lib/rag/citation-links.ts`
  - `src/lib/rag/citation-markers.ts` (post-answer `[N]` citation check)
  - `src/lib/rag/tools/index.ts` (factory)
  - `src/lib/rag/tools/shared/` (tool-context, chunk-formatting, text-normalize)
  - `src/lib/rag/tools/semantic-search/`
  - `src/lib/rag/tools/lookup-scripture-passage/`
  - `src/lib/rag/tools/get-verses/`
  - `src/lib/scripture/` (reference parser + `books.ts` over the bundled `scripture_books.json` / `scripture_book_names.json`, verse store, verse chunks, preload)
  - `scripts/db/load-scripture-verses.ts` + `scripture-verses-export.ts` (verse-table loader and export checks)
  - `src/lib/rag/tools/search-conference-talks/`
- Observability:
  - `src/lib/observability/latency.ts` (per-turn `LatencyTrace` builder + tool-timing wrapper)
- DB:
  - `src/lib/db/schema.ts`
  - `src/lib/db/index.ts`
  - `drizzle.config.ts`
- Billing:
  - `src/components/billing/BillingContext.tsx`
  - `src/lib/billing/entitlements.ts`
  - `src/lib/billing/plan-limits.ts` (the plans' numbers, changed in the admin app)
  - `src/lib/billing/capabilities.ts` (what each plan can do, in code)
  - `src/lib/billing/usage.ts`
  - `src/lib/billing/play.ts` (Google Play Billing core, see §10)
  - `src/lib/google/service-account.ts` (Google access tokens, one cached per scope)
  - `src/lib/billing/stripe.ts`, `src/lib/billing/prices.ts` (website subscriptions, see §10)
  - `src/app/api/billing/stripe/{checkout,portal,webhook}/route.ts`
  - `src/lib/billing/overview.ts` (body of the subscription and verify routes)
  - `src/app/api/billing/play/verify/route.ts`, `src/app/api/billing/play/rtdn/route.ts`
  - `src/app/(app)/billing/page.tsx`
  - `src/components/billing/BillingPageClient.tsx`
  - `src/components/billing/BillingActions.tsx`
  - `src/lib/billing/play-status.ts`

## 10) Known constraints and non-features

- Current generation model defaults to `deepseek/deepseek-v4.1-flash` and can be overridden with `CHAT_MODEL`.
- Pro comes from Stripe (web) or Google Play (Android).
- **Website subscriptions (0.12.144).** `src/lib/billing/stripe.ts`, with the `stripe`
  SDK (it pins the API version and checks webhook signatures).
  Tests must not inherit Stripe env from the build (Vercel Preview sets it): `play-billing.test.ts` unsets `STRIPE_*` first.
  - €1.99 a month or €18.99 a year, VAT included (`prices.ts`, sent inline with each
    Checkout session: there is no product to set up in Stripe; tax code `txcd_10105001`, AI as a service, personal use).
  - **Managed Payments**: Stripe is the seller ("Sold through Link"), collects and files
    the VAT, sends receipts and may refund within 60 days. It must be activated in each
    Stripe environment, or creating a Checkout session fails.
  - **Entitlement** (`isStripeEntitled`): `active`, `trialing` or `past_due`, until three
    days after `current_period_end` (room for a late renewal webhook), or exactly then for
    a subscription that was cancelled.
  - The Stripe customer is created before the first checkout, with a per-user idempotency
    key, so a second try finds a payment whose webhook has not arrived yet.
  - Migration `0014` must be applied before deploying: without the table Pro lookups read
    as "not Pro" and account deletion answers 502.
- **Google Play Billing (0.12.117).** `src/lib/billing/play.ts`
  calls the Android Publisher API with `fetch` and a service-account RS256 JWT
  signed with `node:crypto` (no SDK; access token cached 55 min per instance):
  `purchases.subscriptionsv2.get` / `.cancel` and
  `purchases.subscriptions.acknowledge`. Package `it.chatlds.app` and product
  `chatlds_pro` are constants. `syncPurchase(token, userId?)` refetches from Google,
  stores the row and acknowledges (the app never does). `entitled_until` is the
  latest expiry for `ACTIVE`, `IN_GRACE_PERIOD` and `CANCELED`, otherwise null.
  Ownership: a stored token keeps its user; a new one must match
  `obfuscatedExternalAccountId` = sha256 hex of the user id (the app passes it
  to `setObfuscatedAccountId`); without it, it stays with the linked/expired token's
  user, else the first claim wins; violations throw
  `PlayError("owned_by_other_account")`. A replaced token is turned off for good,
  but a pending plan change leaves the old one in force. A previous holder is also
  found through the expired account hash of an out-of-app resubscription, whose
  acknowledge stamps that hash on the new purchase (retried without the stamp if
  Google answers it with a 4xx). Google `400`/`410` on the refetch is
  `unknown_product`; `404` is `google` (it can be our setup), so it is retried.
  - **Entitlement** (`isEntitled`): `entitled_until` in the future, plus 24 h for a
    renewing `ACTIVE` row (Play's silent grace period does not extend the expiry).
    The cost: a lost "on hold"/"expired" notification keeps Pro at most 24 h longer.
  - `getBillingEntitlements` refetches rows lapsed in the last 7 days. After
    3 s it answers with the stored rows and leaves the refetch running.
  - A database error in a Play or Stripe lookup reads as "not Pro"; `getBillingEntitlements`
    also sets `lookupFailed` (not in the API body), and the billing page then offers a
    non-Pro user no web checkout. Account deletion does
    not swallow it, so migration `0012` must be applied before deploying (applied to
    the shared database on 2026-12-01; Play Billing reached production in 0.12.121,
    inactive there until the two Play env vars are set).
  - **Web billing page.** When the API returns `play`, `BillingPageClient` shows a
    "Managed in Google Play" card (status line from `playStatus`,
    `src/lib/billing/play-status.ts`; link to Play's subscription management).
    `source=play` hides the Stripe manage button and billing period; `both` shows them
    and the card. A free user with an on-hold, paused or pending Play subscription
    is offered no web checkout (`offersWebCheckout`: it could bill them twice),
    only the card.
  - Delete-account copy and the privacy policy cover Play: renewal is cancelled with
    no refund before anything is deleted, and stays off if the deletion then fails.
- Chat, search and voice read the plan with one query on each subscription table
  (`getSessionEntitlements`, latency phase `entitlements` in chat), never Stripe or
  Google; `/api/billing/subscription`, `/billing` and `/memory` add the details and the
  Play refetch.
- Chat and search usage display reads the limiters' own counters (`getBillingUsageSummary`, `src/lib/billing/limits.ts`). If Redis is unavailable, enforcement and usage display gracefully degrade.
- Chat generation and stream-resume routes have a 180-second execution limit.
  Navigation or closing the browser does not by itself cancel an active producer,
  but this is not a durable queue: a server process crash or deployment can still
  interrupt generation before the assistant message is persisted.
- A pending first turn (`streaming` with no `active_turn_id`) is stale after 30
  seconds; a claimed `streaming` generation is stale after four minutes. Recovery
  is compare-and-set and cannot clear a newer replacement turn.
- Upstash REST enables token-level stream resume. Without it, generation can still
  continue within the live server function and clients poll persisted status, but
  partial stream tokens cannot be replayed after navigation.
- **Mobile accessibility contract (0.12.29) — these are load-bearing, do not
  regress:**
  - The viewport must not set `maximumScale` / `userScalable: false` (WCAG 1.4.4),
    and the manifest must not lock `orientation` (WCAG 1.3.4).
  - Because zoom is unlocked, every focusable input must render at **>= 16px on
    mobile** or iOS Safari zooms the viewport on focus. The convention is
    `text-base md:<smaller>` (`ui/input.tsx`, `ui/textarea.tsx`); overriding it with
    a bare `text-[Npx]` silently reintroduces the bug, which is exactly how the
    composer regressed.
  - `<html lang>` is seeded to `it` by the root layout and synced to the stored UI
    language by `LanguageProvider` (`UI_LANGUAGE_BCP47`, WCAG 3.1.1). Screen-reader
    voice selection depends on it.
  - Composer focus is contextual: after an empty new chat has mounted and painted,
    it focuses on touch and desktop unless first-run onboarding is pending; an
    existing conversation focuses only for `(pointer: fine)`. Do not use the native
    `autoFocus` attribute here because streamed HTML can open the mobile keyboard
    while the route loading UI is still visible. An explicit New Chat action closes
    the mobile drawer, synchronously commits the blank-chat state, and only then
    focuses the ref inside the initiating gesture.
- **Verified on Android (Samsung S24 / Chrome, 0.12.29) — NOT on iOS:** pinch-zoom
  works (WCAG 1.4.4 — Android Chrome is the browser that *honored* the old
  `userScalable: false`, so the fix is confirmed on the platform where it actually
  bit; iOS ignores that flag); landscape rotation works in the installed PWA
  (WCAG 1.3.4 — the manifest `orientation` lock is only enforced in standalone, so a
  browser tab never showed it); tapping the composer does not zoom; and the
  composer stays visible with the keyboard up. The 0.12.34 contextual focus-timing
  policy (keyboard opens for a new chat, not an existing conversation) still needs
  physical Android and iOS PWA verification.
- **iOS is unverified, and is the platform two of these fixes actually target.**
  Android Chrome never auto-zooms on input focus, so an Android pass cannot exercise
  the 16px floor — that exists solely for iOS Safari. Android also resizes the
  viewport when the keyboard opens; iOS Safari does not, which is precisely why
  composers get buried there. So whether `visualViewport` handling is needed remains
  **open on iOS**, and no Android result can close it. Test on an iPhone before
  concluding either way.
- Mobile vertical budget: below `sm` the usage/guest banner is a single row and
  the composer disclaimer is one line, so the answer keeps most of a phone screen.
- Known mobile a11y gaps, not yet addressed: touch targets below `md` are 36px
  (composer submit, answer toolbar, sources toggle, top-bar buttons), under the
  44pt touch guidance (still clears WCAG 2.1 AA, which has no target-size
  criterion); and per-message `lang` (WCAG 3.1.2) is unset for answers whose
  language differs from the UI preference.
- This Next.js app is the hosted API + web PWA, not a bundled mobile artifact. It
  relies on request-time auth, server-rendered database reads, dynamic
  conversation routes, response headers, and POST/streaming Route Handlers. The
  native client (Expo / React Native, sibling repo `chatlds-mobile/`) consumes
  these as a thin client over bearer auth — same-origin/cookie for the web,
  bearer for native. Native work follows `docs/MOBILE_APP_PLAN.md` and preserves
  the hosted backend boundary.
- Embedding model must remain compatible with index dimensions.
- Chat route uses a limited recent history window for context size control.
- Vector search language defaults to English (`lds-rag-v1`). Scriptures retrieve in both English and Italian, the General Handbook in English, Italian and Spanish; `gospel_teachings` and `gospel_topics` are partly in Italian; the other namespaces are English-only.

## 11) Operations quick start

- Install: `corepack enable && pnpm install --frozen-lockfile`
- New Orca workspaces get the gitignored files listed in `.worktreeinclude` (`.env.local`) copied in.
- Dev: `pnpm run dev`
- Typecheck: `pnpm run typecheck`
- Lint: `pnpm run lint` (ESLint 9 flat config in `eslint.config.mjs`:
  `eslint-config-next` core-web-vitals + typescript; Next 16 has no `next lint`;
  generated `.next/` and `.vercel/` output is ignored).
  Lint is warning-free (0.12.131): the React Compiler rules
  (`react-hooks/set-state-in-effect`, `react-hooks/refs`) and
  `@next/next/no-html-link-for-pages` are errors again, as in `eslint-config-next`.
  The two guest "Log in" links (`AppShell`, `SidebarFooter`) stay plain
  `<a href="/sign-in">` (a full page load) behind a commented disable.
  `no-unused-vars` ignores rest siblings
  (`{ id: _id, ...rest }`). Any override of
  a plugin rule must use the same `files` glob as `eslint-config-next`
  (`**/*.{js,jsx,mjs,ts,tsx,mts,cts}`), or ESLint crashes on other files (e.g. `.cjs`).
- All unit tests: `pnpm run test` (runs every `test:*` suite in sequence). Tests
  that drive an expected failure wrap it in `captureConsole()`
  (`scripts/test/capture-console.ts`) and assert the log line, so the Vercel build
  log shows no expected-error stacks.
- Full check: `pnpm run check` = typecheck + lint + test.
- CI (no GitHub Actions, everything free): `vercel.json` sets
  `buildCommand: "pnpm run check && pnpm run build"`, so every Vercel deployment
  (preview and production) fails before `next build` if a check fails. Locally,
  `pnpm install` runs `prepare`, which points `core.hooksPath` at `.githooks/`:
  `pre-commit` runs `docs:guard`, `pre-push` runs `check`
  (skip once with `--no-verify`).
- Build: `pnpm run build`
- Start: `pnpm run start`
- Generate migrations: `pnpm run db:generate`
- Apply migrations: `pnpm run db:migrate`
- Docs guard: `pnpm run docs:guard`
- Chat lifecycle test: `pnpm run test:chat-lifecycle` (pure, network-free coverage
  for pending/active stale state, resume eligibility, turn ownership, tail-turn
  idempotency, bounded client claim recovery, the status row chunk by chunk through the installed AI SDK, and sidebar paging)
- Plan limits: `pnpm run test:plan-limits` (fallback to the code, validation, a change in force, one user's usage reset, previews' counters apart from production's, who is refused); `NODE_ENV=test` as for the auth tests below
- Plan capabilities: `pnpm run test:capabilities` (each plan and a failed lookup, through the real chat, search, memory and billing routes; no network)
- Guardrails: `pnpm run test:guardrails` (every rule is in every prompt and has examples in Italian, English and Spanish; the owner's changes win, and a database failure falls back). Their endpoints are in `test:admin`.
- Retrieval eval: `pnpm run eval` (golden set in `scripts/eval/dataset.ts`; reports
  MRR/recall/structural checks with the cross-encoder reranker off vs on, writes
  JSON to `scripts/eval/results/`). The harness forces both rerank arms itself, so
  off→on isolates `RAG_RERANK` regardless of the env value (graph rerank is held
  constant across both arms; multi-query/diversity follow their env flags and apply
  to both arms — toggle their env and re-run to measure those). Two retrieval calls
  per case. Hits live Qdrant + Voyage. Add a filter: `pnpm run eval -- faith`.
- Answer-level A/B eval: `pnpm exec dotenv -o -e .env -e .env.local -- tsx
  scripts/eval/answers.ts [idFilter]` runs 8 Italian questions through the real
  tool loop over the AI Gateway (no Redis/DB) in two variants — `base` and
  `nothink` (DeepSeek `thinking: { type: "disabled" }`) — and a blind pairwise
  LLM judge. It reports first-answer-text time, tokens, gateway cost and citations,
  and writes JSON to `scripts/eval/results/`. It costs well under $1 per run.
- RAG review eval (`scripts/eval/review/`, see its README): 104 questions (62% Italian,
  most answered by English sources) with verified gold; `pnpm eval:review <label>
  [standard] [super]` generates through the real chat turn over the AI Gateway
  (≈$0.25 per plan), scores deterministically and judges claim support through the
  `codex`/`muse` subscription CLIs; `pnpm eval:review:validate` checks gold
  against the local lds-scraper chunks (a reference listed in the cited chunk's own `references` metadata is not counted as a ref→[N] mismatch); `pnpm eval:review:probe` probes the
  structured scripture lookup, including reference + topic through the real tool (retrieval only, ~$0); `scripts/eval/review/probe_step2.ts` probes the step-2 metadata (speaker/year filter, per-verse notes, citing talks, Topical Guide, authority).
- Guardrail examples: `pnpm run eval:guardrails [ids]`, by hand only: asks Claude Haiku through the installed
  Claude Code (a subscription, no AI Gateway; at most 40 calls a run), with invented sources and no search. Read the
  answers in `scripts/eval/results/`. `--prompt <file>` tries another system prompt, e.g. the one before a change.
- Exact-verse eval (offline, deterministic): `pnpm run eval:verses -- <lds-scraper dir>`
  checks 50 references in user formats — parse, `get_verses` completeness, and the
  v1 baseline (v1 chunks of the chapter cut at 1200 characters). 0.12.127: parse
  50/50, `get_verses` 50/50, v1 baseline 28/50 (upper bound: assumes every chunk of
  the chapter was retrieved). Tests: `test:scripture-references` (parser, 100+ cases),
  `test:scripture-verses` (store, tool, preload, no truncation; fixture in
  `scripts/test/fixtures/verses`; also cross-refs and semantic expansion).
- Lookup payload tokens (offline estimate): `pnpm run eval:verse-tokens -- <lds-scraper dir>`
  rebuilds the `lookup_scripture_passage` payload for 8 reference questions before
  (passage + 24 related v1 chunks) and after (exact verses + passage + cited verses).
  0.12.127: ≈123k → 34k tokens total (−72%; chars/4).
- Sign-in: `pnpm run test:auth` runs Better Auth in memory with a fake Clerk and Redis. It runs twice, with the session
  cookie on its own host and shared with the admin app (`package.json` sets the `VERCEL_*` variables
  that decide it, so the build it runs in makes no difference), and sets `NODE_ENV=test` because Vercel's build runs the tests as production, where the rate limiter
  and Resend are required.
- Admin: `pnpm run test:admin` runs the same way: who is refused, what opens the admin endpoints,
  what is logged, the shared cookie.
- First admin: `pnpm run db:make-admin -- <email>` is a dry run (shows the database and the user);
  `--write` sets `role = admin` in `DATABASE_URL`. They then turn two-factor on at `/two-factor`
  (the admin app sends them there), with their password. Lost phone and backup codes: delete their `auth_two_factors` row, set
  `auth_users.two_factor_enabled` to false, and turn it on again.
- Read-only role of the admin app: `scripts/db/admin-reader.sql`, by hand in Neon's SQL editor, after
  migration 0017. It can run again: one block that takes every grant away, gives the listed ones,
  keeps the password, and fails if the role could still write; then it prints what the role can do. No secrets, no chat texts; `admin_message_stats` is
  `rag_messages` with only model, tokens, cost and latency. Grants are by column: a new column needs one.
- Clerk import: `pnpm run db:import-clerk -- <export.csv>` is a dry run (counts, and what to
  check by user id); `--write` stores the users in `DATABASE_URL`. Needs the CSV export from
  the Clerk dashboard (the only source of password hashes) and the `CLERK_SECRET_KEY` of the
  same instance. Can run again. Leaves out banned users, users without an email and all but
  the most recently active of those sharing one; a user that can't be stored is printed and
  doesn't stop the others. Two-factor users come over with one factor. Writing to production
  is the owner's decision.
- "Come, Follow Me" lessons: `pnpm run db:load-lessons -- <database host, up to the first dot>` loads into `study_lessons` every manual listed on
  the Church's "Come, Follow Me" page, in three languages, and stops if `DATABASE_URL` is on another host. A manual is
  written only when all its pages were read and its weeks follow one another; running it again picks up corrections.
  Each lesson also gets the Scripture Helps page it links to, when there is one: a week without is loaded with `helps` null and
  named in the summary, and never replaces a text already there. After 200 s no more of them are read, so the cron ends in its 300 s; the cron
  does not come back for them, running the command again does. `--dry-run` in place of the host reads the pages of every manual, prints
  weeks, Scripture Helps and lengths, and does not open the database.
  Next year's manual comes by itself: `/api/cron/study-lessons`, Mondays 05:00 UTC from September to January, loads one
  missing manual and language per run. 500 means a page could not be read or a language has no lesson two weeks from
  now: see `errors` in the response and `[study-lessons]` in the log. The lessons we had stay, and the next Monday retries.
  It does not write `study_weeks`: the reminder's weeks and questions after 26 December 2027 are added in the admin app.
- Verse tables: `pnpm run db:load-verses -- <lds-scraper>/data/verses` loads
  `scripture_books`, `scripture_book_names` and `scripture_verses` (needs migration 0013
  and `DATABASE_URL`). It first refuses an export with duplicate primary keys or with
  book files different from the bundled `src/lib/scripture/*.json`, then upserts and
  deletes the rows the export no longer has (per language that has a
  `scripture_verses_<lang>.jsonl` file), and prints the counts read back from the DB.
  The directory can also come from `SCRIPTURE_VERSES_DIR` (default
  `../lds-scraper/data/verses`); the `--` that pnpm forwards is skipped.
- **Verse-table runbook** (no step runs at build time):
  1. `pnpm run db:migrate` (migration 0013) against the target database.
  2. `pnpm run db:load-verses -- <lds-scraper>/data/verses`.
  3. Check the printed counts: `scripture_books` 88, `scripture_book_names` 88 per
     language, `scripture_verses` 42,033 eng / 42,032 ita (lds-scraper 0.2.3 export);
     every "rows (export N)" pair must match.
  4. Deploy the code, then set `RAG_VERSE_TABLE=true` and redeploy. Off again = instant
     rollback of the behavior.
  5. Rollback of the schema (only if needed): `DROP TABLE scripture_verses,
     scripture_book_names, scripture_books;` and delete the 0013 row from
     `drizzle.__drizzle_migrations` (hash of `0013_scripture_verses.sql`).
  6. `scriptures_v2` (for `RAG_SCRIPTURE_INDEX=v2`): window ids depend on the text, so a
     re-chunk can leave stale overlapping windows. Delete every vector in the
     `scriptures_v2` namespace before each re-ingest (lds-scraper docs/SCHEMA.md).
- **Adding a scripture language** (rows only, no schema or code change for the
  tables and the parser): (1) lds-scraper: scrape the scriptures with `?lang=xxx`;
  (2) map its versification onto the canonical English keys
  (`data/verses/versification_xxx_eng.json`, reviewed by hand where chapters diverge);
  (3) add the book names, abbreviations and aliases for `xxx` to
  `scraper/verses/book_aliases.py`; (4) `export-verses --lang xxx` →
  `scripture_verses_xxx.jsonl` and the new `scripture_book_names.json` rows;
  (5) copy `scripture_books.json` / `scripture_book_names.json` into
  `src/lib/scripture/` and ship them; (6) `db:load-verses`; (7) chunk and index the
  vectors (`chunk-verses`, ingest). Then add `xxx` to `INDEXED_LANGUAGES` and the tools'
  `language` enum so the chat can select it — that part is code, because a language
  without vectors cannot be searched.
- Routing fast-path test: `pnpm run test:routing` (`scripts/test/language-routing.test.ts`)
  — pure, network-free assertions that the local same-language short-circuit
  (`detectIndexLanguageMatch`) fires only for confidently, dominantly index-language
  prompts and that mixed/quoted/cross-language prompts fall through to the LLM.

### Feature flags (`src/lib/rag/flags.ts`)
- `RAG_GRAPH_RERANK` (default **on**) — graph-aware reranking. Enabled by default
  (eval shows it improves ranking with no regressions); set to `false` as a
  kill-switch.
- `RAG_RERANK` (default **off**) — Voyage `rerank-2.5` cross-encoder rerank of the
  merged candidate pool (`reranker.ts`). Adds an external API call (cost + latency);
  validate against `pnpm run eval` before enabling per-deployment. Applies uniformly
  to all languages — in production the query reaching the cross-encoder is already
  in the index language (the main model writes the tool arguments in it), so there is no
  per-input-language axis to gate on. Net-positive on the gold set (recall
  0.629 → 0.696). Caveat: the win is uneven per query — the reranker still demotes
  Alma 32 on faith queries (`italian-topic-faith` recall 1.0 → 0.0 even with the
  production-style translation now applied via the eval's `routeQuery` flag), so it
  is a narrow query-specific weakness, not a language one. Weigh per-deployment.
- `RAG_MULTI_QUERY` (default **off**) — multi-query expansion (`query-expansion.ts`).
  Adds one small LLM call per search.
- `RAG_MMR` (default **off**) — per-source / per-title diversity caps on the top-k.
- `RAG_SCRIPTURE_INDEX` (default **v1**) — `v2` swaps the scripture vector namespace
  to `scriptures_v2` (3–5 whole-verse windows, numeric `verse_start`/`verse_end`).
  Part of the retrieval cache signature.
- `RAG_VERSE_TABLE` (default **off**) — the whole verse-table path (preload,
  `get_verses`, exact verses + cited cross-references in the lookup, exact semantic
  windows). Off = 0.12.126 behavior. Not in the cache signature (verse reads happen
  after the cache). Runbook in §11.

## 12) Update policy for agents

### GitHub documentation

- `README.md` is the public project overview and local setup entry point.
- `CONTRIBUTING.md` records contribution, validation, and documentation requirements.
- `SUPPORT.md` directs questions and bug reports to GitHub issues.
- `DONATE.md` explains voluntary project support, separate from subscriptions.
  It and the README link to the PayPal donation page for hosted button
  `3NFDJJ3NCY33L`; `.github/FUNDING.yml` uses the same URL for GitHub sponsorships.
- `SECURITY.md` explains private vulnerability reporting, with a fallback when
  GitHub private reporting is unavailable. It does not promise a support schedule.
- `LICENSE` contains the standard Apache 2.0 text; `LICENSE.md` explains its scope.
  Application licensing does not relicense third-party corpus material.

### Novità (what users are told)

- `src/lib/whats-new.ts` is the list, newest first: the page `/novita` and `GET /api/whats-new` read it.
- **If someone using ChatLDS notices the change or can use it, write the item in Italian, English and Spanish in the same PR.
  Tommaso reads the Italian text before it is published.** Never announce internal fixes, speed, security or admin work. Several
  visible touches together are one item. App-only news goes in the first website release after that version is on Play.
- `date` is the day the item goes out on the website: check it again at release time. A new item always goes on top, also
  when the date is the same: the unread dot, on the website and in the app, comes back only if the top item changes.
- Website and app versions stay apart. An item `on` `both` has `web` and `app`, `web` only `web`, `app` only `app`
  (`pnpm run test:whats-new` fails otherwise). `web` is the production website version it holds from; `app` the app version
  needed to have it or, when it came from the server, the one on Play that day. The app shows only the `app` version;
  `/novita` shows only the `web` one, and `app` for an app-only item. A published `id` and `date` never change.
- The newest `CHANGELOG.md` section has a line `Novità: <id>` (or `<id>, <id>`), or `Novità: nessuna`: `pnpm run docs:guard`
  fails without it.

### Active implementation plan

- `docs/TOOL_SPECIFIC_LANGUAGE_ROUTING_PLAN.md` records the earlier dedicated
  routing design. The active chat path now performs answer-language inference and
  retrieval-query translation in `CHAT_MODEL`'s existing tool-decision step. The
  chat-side resolver was removed in 0.12.76; `RAG_LANGUAGE_ROUTING` now only
  affects `GET /api/search`.

When changing architecture, behavior, integrations, API contracts, or major UX flow:

1. Update this file in the same change.
2. Update `AGENTS.md` if process instructions changed.
3. Run `pnpm run docs:guard`.

The goal is to make future agent sessions start from this document and avoid repeated
exploratory searching.
