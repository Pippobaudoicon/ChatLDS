# Changelog

## 0.12.201

Novità: nessuna

- The Novità page shows one version per item: the website's, or the app's for an app-only item.
- Every item for the app (`both` and `app`) now has `app`, also in `GET /api/whats-new`; the test requires it.

## 0.12.200

Novità: nessuna

- **Novità**: a new page, `/novita`, open to guests, says what changed in ChatLDS in Italian, English and Spanish, with the date and
  the website and app versions. It is reached from the sidebar, where a "Novità v0.12.200" row replaces the plain version number. A purple
  dot (on the menu button and on the entry) says there is something not yet read; the browser remembers it, nothing is stored on the server.
- On `/novita` the "Install ChatLDS" banner is not shown: it covered the page title on phones.
- New public endpoint `GET /api/whats-new?language=ita`, the same list for the apps (`docs/MOBILE.md`).
- The list is `src/lib/whats-new.ts`. `pnpm run docs:guard` now fails unless the newest entry of this file has a `Novità:` line
  (ids from that list, or `nessuna`). No migration, no new environment variables.

## 0.12.199

- **Search when the reranker fails halfway**: a question in Italian or Spanish makes two rerank requests, one for the translated General
  Handbook and one for the other sources. If only one failed (a 429, for example), reranker scores were compared with vector scores, and
  the handbook took almost every place (9.8 of 10 on average over 20 questions). Now, if either fails, the order is the one without
  rerank, for all sources. Nothing changes when both answer, or for English questions.

## 0.12.198

- **General Handbook in Italian and Spanish**: a question in Italian or Spanish now searches the handbook in that language, with the
  question's own words, in the chat, in `/search` and in the voice prototype. Title, text and link (`?lang=ita`, `?lang=spa`) are the
  translated ones. The other sources are searched as before; in Spanish only the handbook exists.
- Until the translation is in the vector index, or if nothing comes back or that search fails, the English handbook is used as before:
  release and load can go in any order. Results are cached for 1 hour, so a question asked just before the load can still show the
  English text for that long.
- No section comes back in two languages: with the translation found, the English handbook is left out, and so are the chapters of the
  "General Handbook: Selections" (an extract of it, only in English) that came back translated. The other English-only manuals stay.
- `semantic_search` takes `language` (`eng`, `ita`, `spa`) in place of `scriptureLanguage`, and `originalQuery`, the query in Italian or
  Spanish. For these questions: one more vector search, in parallel, and one more text in the same embedding request. With `RAG_RERANK`
  on, the translated handbook is scored in its own request, in parallel, and that request gets its 50 closest chunks whatever the
  number of results asked for: the best section can be far down in vector order (32.6.1, on when a membership council is required, was
  22nd in Spanish and never reached the reranker). English questions run the same searches as before.

## 0.12.197

- **Memory reaches everyone with new chats**: the memory cron now runs every day (03:00 UTC, was Sunday) and takes every signed-in
  user who has a question newer than their memory and was not looked at for a week, the longest waiting first. Before, it took the
  2 users of the 40 most recent conversations, and the others waited for good. It starts no new user after 90 seconds (the rest
  go the next day), an error on one user no longer stops the others. A failed update is retried the next day, and after a second failure once a week.
  A weekly or monthly rollup that fails on its own waits for the next chat.
- The cron logs its counts (never user ids).
- **Memory reads your questions only**: answers are no longer sent to the memory model (cron, manual refresh, rollups), and the
  cron reads up to 20 recent chats instead of 2. The cap per model call is unchanged (8,000 characters), so the cost per call is
  too; past it, the oldest chats and, within a chat, the oldest questions are cut first (questions are sent newest first). The message count on the Memory page now counts questions.
- Weekly and monthly rollups call the model only when there is a chat newer than the saved one (before: every 24 hours), and also
  take the chats no rollup has seen yet, so last week's are not lost for a user processed on a Monday.
- `CHAT_MEMORY_CRON_USER_LIMIT` is gone. No migration.

## 0.12.195

- **"Come, Follow Me", study it on your own**: the question it sends now asks for what makes a study interesting. It starts with the
  reading, then asks for the verses to read slowly, the details people usually miss (words, context, links to other passages) from the
  Scripture Helps, and open questions that come from those details. Before, it only said "let's study the lesson together", and the answer
  tended to follow the prompt's five fixed points. In the three languages; the other three ways to go on are unchanged.

## 0.12.194

- **"Come, Follow Me" in the empty chat**: a thin tab behind the top edge of the message box shows this week's passage. It opens
  a panel with the week's lesson and a ruler for the 52 weeks of the year, and four ways to go on: study it, a family evening, questions to
  ponder, help to prepare the lesson. Each sends a normal question with the dates and passage of the week chosen. Also for guests; it
  leaves when there is text in the box or a chat has started.
- New public endpoint `GET /api/study-lessons?day=YYYY-MM-DD&language=ita`: the weeks of the manual that day belongs to. For the
  apps too (`docs/MOBILE.md`). `GET /api/study-weeks`, for the app's reminder, is unchanged.

## 0.12.193

- To study a "Come, Follow Me" week ("let's study this week's lesson together"), the chat also reads the Church's **Scripture
  Helps** for its passage (historical and doctrinal background) and cites them as a second source. The answer goes through a key
  verse, its background, how it leads to Christ, a conference talk and a question to ponder, and invites to seek personal revelation. "What do we study
  on Sunday?" is answered as before, and lessons for a class are still not written.
- `study_lessons` has a new column, `helps`. Migration `0026_study_lessons_helps.sql`: apply it **before** deploying, then run
  `pnpm run db:load-lessons` to fill it for the lessons already there.
- The lesson import reads the Scripture Helps each lesson links to. A week without them (Easter and Christmas in 2027), or whose page fails, is
  loaded anyway and named in the summary; loading again never replaces a text with nothing.
- `pnpm run db:load-lessons -- --dry-run` reads the Church's pages and prints what it finds, without the database.

## 0.12.192

- What each plan can do is now in one place in the code, `src/lib/billing/capabilities.ts`: collections in chat and search, topic
  searches per answer, manual memory refresh. Nothing changes for users: Super stays open to Free, and guests keep the standard
  collections. Two fields for the weekly study (`studySources`, `maxStudyExcerpts`) are there but not used yet.
- `capabilities` is new in `GET /api/billing/subscription` and `POST /api/billing/play/verify`; nothing else changed there.

## 0.12.191

- Opening a chat no longer downloads and runs the code, formula and diagram tools (about 315 KB compressed) unless an answer may
  need them, and no longer formats every answer twice. Answers look the same.

## 0.12.190

- **The owner can change the plans' limits from the admin app, without a release**: chat messages and searches per 30 days for
  guests, Free and Pro, and the most sources one answer may use for Free and Pro. In force everywhere within a minute.
  Migration `0025_plan_limits.sql`, before or after deploying: without it the numbers in the code hold (`src/lib/billing/plan-limits.ts`).
- **Pro answers use up to 30 sources instead of 50.** Free stays at 10. `CHAT_MAX_RESPONSE_SOURCES` and
  `SUBSCRIPTION_FREE_MAX_RESPONSE_SOURCES` are no longer read and can be removed.
- A conference talk cut by the source limit is no longer described to the model as complete.
- The owner can give one user their used chat messages, searches or both back.
- Previews (dev.chatlds.it) count chat messages and searches apart from production, in the same Redis (`rag:ratelimit:dev:…`).
  Production's counters are unchanged; those of the previews start from zero.
- Admin endpoints, also in the admin service (MCP): `plan-limits`, `save-plan-limits`, `reset-usage`. The log has the old and new
  numbers, or the usage that was cleared.
- The plan page says "up to N sources per answer" (it showed the results of one search). Fixed: its Free card showed the
  signed-in user's own chat limit, so Pro users read 200 there.
- `limits.maxSources` is new in `GET /api/billing/subscription`; nothing else changed there.

## 0.12.189

- Chat and search limits are now per 30 days (sliding) instead of per hour: free 40 messages and 60 searches, Pro 200 and
  300, guests unchanged at 5 messages. There is no hourly limit any more. Everyone starts from zero (new counters).
- The numbers and the window are in code (`src/lib/billing/entitlements.ts`). These env vars are no longer read and can be
  removed: `CHAT_RATE_LIMIT_MAX_REQUESTS`, `CHAT_RATE_LIMIT_WINDOW`, `SUBSCRIPTION_RATE_LIMIT_WINDOW`,
  `SUBSCRIPTION_PRO_CHAT_RATE_LIMIT`, `SUBSCRIPTION_FREE_SEARCH_RATE_LIMIT`, `SUBSCRIPTION_PRO_SEARCH_RATE_LIMIT`.
- The billing page, the limit messages (English, Italian, Spanish) and the privacy policy say that used messages come back
  gradually.
- Chat and search send no reset time (`reset` of the 429 body and `usage.*.resetAt` are `null`): the Android app
  shows only a clock time, so it now says to try again later. `Retry-After` and the headers still carry it.
- A chat message that gets no answer is given back: a refused request (400, 404, 409), a server or model error, or an
  empty answer. A stopped answer, and one that fails after it began, stay counted. The guests' per-IP counter is
  given back too, and also when it is the one that refuses; it starts from zero like the others.
- The model's reasoning is no longer sent to clients (none showed it). A dropped model connection marks the turn as
  failed, so the chat no longer stays "generating".
- The rate limiters no longer record Upstash analytics, which were kept without expiry.
- A Pro user at the limit is no longer offered Pro. The plan card says "more sources per answer".
- The usage shown by the billing page and the apps is read from the counter that enforces the limit, not from a second one.

## 0.12.188

- "Stop sharing" in the share window and the delete button in the list of shared links ask for confirmation before closing a link.
- Deleting a chat asks for confirmation too. If the request fails, the chat stays in the list and the window says so: before, it
  disappeared until the list was reloaded. Fixed: a chat deleted right after it was started stayed on screen.

## 0.12.187

- The share buttons (top bar and under each answer) use the same icon as the Android app.

## 0.12.186

- Fixed: a number at the end of an answer could turn into citations ("between 1820 and 1823." became "between 1820 and
  [1][8][2][3]."), in the chat and in shared copies. Only `[n]` is a citation now. A copy already shared with the wrong
  text is corrected at the next "Update".

## 0.12.185

- **Shared chats open in the Android app**, if it is installed; otherwise the link stays the web page. `/.well-known/assetlinks.json` names
  `it.chatlds.app` in production (Google Play's signing keys) and `it.chatlds.app.dev` everywhere else.
- `GET /api/share/[token]`: the public page's copy for the apps, with no sign-in, never cached; same 404 as the page
  (`docs/MOBILE.md`). Each cited source of a copy now also has its book, chapter, verse, section, speaker and date, which the page
  already showed in one line: copies made before get them at the next "Update". No migration.

## 0.12.184

- Fixed: a question sent while the browser was reloading a chat changed in another tab disappeared from the screen until
  the page was reloaded (it was saved, with its answer). The reload now leaves the screen alone while an answer is on its way.

## 0.12.183

- **Share chat.** The owner of a chat can create a public, read-only link to it from the top bar: a window says that
  anyone with the link can read it, shows the title of the preview and asks to check for personal things; nothing is
  published before "Create link". The link (`/share/<random code>`) shows a copy of the chat as it was: later or
  regenerated messages wait for "Update". "Stop sharing" closes the link at once, a new one is always different, and
  deleting the chat or the account deletes it. The account page lists the open links (title, date, open, delete).
- **Share up to an answer.** The share button under each answer makes another link, from the start of the chat through
  that answer. One link for each point of a chat, all independent: "Update" never goes past the answer, and the account
  page says which link is the whole chat and which stops at an answer. A regenerated answer keeps its link.
- The version of each answer on the owner's screen is the one published. The browser sends only its number. If the chat has
  an answer that isn't on that screen (regenerated in another tab, or hidden after regenerating an earlier one), nothing is
  published: `409 answer_not_on_screen`, and the browser reloads the chat and says so.
- The public page holds only the title, questions, answers and cited sources, linked only to
  `https://www.churchofjesuschrist.org`. Its preview shows the chat's title; it
  is `noindex`, and has no session, analytics, service worker copy or model call. Normal chat links keep the generic preview.
- Signed-in owners only: guests are asked to sign up, and "enter as user" sessions get 403. A banned owner's links are
  404 until the ban ends.
- Long chats no longer freeze the page when the Markdown plugins arrive (50 long answers on the shared page: from 11.7 s
  to under 0.1 s). `message.tsx`, so the chat too.
- Fixed: regenerating twice in one session lost count of the versions (2/2 instead of 3/3), and regenerating an earlier
  answer of the same session overwrote the last one.
- Fixed: a tab left behind regenerated the last answer instead of its own, or lost count of the versions. Now `POST /api/chat`
  answers `409 answer_changed` before counting the request, and the browser reloads the chat and says so. The apps send the
  stored id: nothing changes for them.
- Fixed: after regenerating an earlier answer, a new question could show an old answer's text, and an answer with more
  versions showed its old text until the new one was complete. Versions go by message id only, no longer by position.
- Fixed: "Log in" was cut off for guests on screens under 360 px.
- `GET/POST/PUT/DELETE /api/conversations/[id]/share` and `GET /api/conversations/shared`, for the apps too (`docs/MOBILE.md`).
- **Migrations `0023_shared_chats.sql` and `0024_shared_chats_up_to_answer.sql` (only the new `rag_shared_chats`): apply before deploying.** Privacy policy dated December 28, 2026.

## 0.12.182

- `GET /api/conversations/[id]`: an answer the user voted on now has `feedback` (`up`|`down`, their own latest vote),
  so the apps can show the thumb again after a reload, as the website does. Optional field, no migration.

## 0.12.181

- Impersonated sessions keep their one-hour limit: the daily renewal is for ordinary sessions only.
- `POST /api/billing/handoff` answers 403 to an impersonated session.
- Entering as a user needs its `auth_events` row: it is written first, and if it can't be, the request fails (503).
- Voted answers: `READABLE_FROM` is now 2026-12-26 12:00 UTC.
- Endpoints the apps do not use are off: `/get-access-token`, `/refresh-token`, `/account-info`.

## 0.12.180

- The admin app can show the answers a user voted on: `GET /api/auth/admin/voted-answers?userId=`, behind the admin
  role and the 12-hour code, the newest 50 cast from December 26, 2026 on (`READABLE_FROM`: earlier votes predate the
  new privacy text). Vote, date, comment, question and answer are the copies on the vote; the
  sources come from the rated message (if it was regenerated, only while it still says the voted text). Not in the admin service (MCP). No migration.
- Privacy policy (dated December 26, 2026): it now says that the operator can read answers rated from that day on to
  find and fix mistakes; that the operator can sign in to an account as its user, seeing chats and memory, and that each
  such access is recorded; and no longer that a vote copies the sources (it hasn't since 0.12.171; older rows may still
  hold a copy).
- Voting again clears an older vote's copy of the sources, which belonged to the answer voted then.

## 0.12.179

- The invitation given to whoever is preparing a talk, a lesson or a family evening now says to pray to
  Heavenly Father for personal revelation and to follow what the Spirit gives. Only the Father is asked, never revelation
  or the Spirit. It is now also given when the thing itself is not written.
- A text the user wrote is corrected only in its errors and translated word for word; the invitation stays outside it.
- Asked for help finding an experience to tell, the answer begins with what was asked. Rule text only, no migration.

## 0.12.178

- **Talks and lessons are left to the person (issue #96).** Asked for a talk, a lesson, a testimony or a prayer, whole
  or in part, the assistant no longer writes it: it gives questions to find one's own message, passages and talks with
  their sources, and a first step. This replaces the lessons "ready to use" of 0.12.167.
- Asked for the outline of a talk, it gives the points in order, each with a source and a few words, and no text to
  read. A family evening at home is still given whole and ready to use, now with a hymn and times. Explaining,
  summarizing, finding quotes, questions for a class, and comments, corrections or translations of a text the user
  wrote work as before.
- Whoever is preparing one of these is also invited, in one sentence, to seek revelation and the Spirit.
- **Guardrails** (`src/lib/guardrails/`): what the assistant must not do, one text and one file of cases per
  rule. The text chat, the voice prototype and the suggested messages all include them. This is the first rule.
- `pnpm run test:guardrails` checks every rule; `pnpm run eval:guardrails` tries its examples on Claude Haiku through
  Claude Code, by hand, without the AI Gateway.
- **Guardrails can be changed in the admin app.** The rules in the code are the defaults; the new table `guardrails` holds
  only what the owner changed, turned off or added. The text chat and the suggested messages read it at most once a minute;
  when the database fails or is slow they keep the last rules read, or those in the code. The voice prototype keeps
  the rules in the code. A title or text saved as it is in the code is not stored, so a later change in the code still
  arrives.
- New endpoints behind the admin role and the 12-hour code: `GET /api/auth/admin/guardrails` and `POST`
  `save-guardrail`, `enable-guardrail`, `disable-guardrail`, `restore-guardrail`, `remove-guardrail`. Each change is an
  `auth_events` row with who and which rule. Not in the admin service (MCP).
- Migration `0022_guardrails.sql` (one new table). Until it is applied the rules in the code hold, so it can come before
  or after the deploy. No new environment variables.

## 0.12.177

Tooling only. No app change, no migration.

- `.worktreeinclude` lists the local env file, so Orca copies it into each new workspace.

## 0.12.176

Admin, account name and sign-in log rules. No migration, no new environment variables.

- **Admin role changes keep at least one admin:** `/api/auth/admin/set-role` refuses removing your own admin role
  (`400 CANNOT_DEMOTE_YOURSELF`).
- `/api/auth/admin/ban-user` refuses an admin (`400 CANNOT_BAN_ADMIN`), as the admin service does.
- Admin service: `revoke-user-sessions` and `revoke-session` refuse an admin (`400 CANNOT_REVOKE_ADMIN`); use the admin
  app.
- **The account name has at most 100 characters**, as in the forms: sign-up and `update-user` answer
  `400 INVALID_NAME` over that. Longer names from Google or Clerk are cut. Stored names are left as they are.
- The log row of a rate-limited request names Better Auth's endpoint (`/callback/:id`), or `unknown`.
- A password-reset email asked for by an admin is logged: `admin-reset-password`, with who asked and for whom.
- A signed-in admin's authenticator code is refused on production when Redis can't count the try
  (`429 TOO_MANY_ATTEMPTS`), like the other sign-in limits.

## 0.12.175

Dependency upkeep. No change to the API, the database or the environment variables.

- `shadcn` is no longer a dependency. The CSS the app took from it is now `src/app/shadcn.css`; the built CSS is the
  same. To add a component, run `pnpm dlx shadcn`.
- Lockfile refresh within the same major versions: Next.js and `eslint-config-next` 16.5.3, `ai` 7.1.20,
  `@ai-sdk/react` 4.0.216, `@ai-sdk/gateway` 4.0.180, `streamdown` 2.8.4, `drizzle-orm` 0.45.4, Base UI 1.10, lucide
  1.96, Mermaid 11.17.2 and others. `@upstash/ratelimit` stays at 2.0.8 and `@upstash/redis` at 1.38.0; Better Auth,
  botid and Clerk are unchanged. `pnpm audit`: 113 findings before both steps, 2 after.
- **A failed tool's error text stays on the server.** Newer `ai` 7 sends it in the chat stream by default; the chat
  route sets `redactToolErrors`, so the stream is as before. No change for the apps.
- `streamdown` renamed some layout classes; the ones that place its code, table and diagram controls are added to the
  CSS build.
- Long tables and code blocks show in full, as before: newer `streamdown` puts them in a scroll box by default.
- **A tool call against `toolChoice: "none"` no longer fails an answer.** Newer `ai` reports it as an error (last step,
  or regenerate with fixed passages). If text was already written it is saved and the client gets no error; with no
  text the turn fails.

## 0.12.174

- **A vote on an answer that has just arrived is still there after a reload.** The website sends the stream's message
  id for it; the server now saves that id with the answer (`details_json.streamMessageId`) and points the vote to the
  stored message, also when the vote arrives before the answer is saved. No migration. Votes saved earlier without a
  message are left as they are. The apps already send the stored id and are unchanged.

## 0.12.173

- **The two-finger swipe for back and forward works again in browsers on a Mac.** The page blocked overscroll on both
  axes; it now blocks only the vertical one, so there is still no pull-to-refresh or bounce. The native apps are not
  affected.

## 0.12.172

Sign-up, code and redirect checks. No change to the database or the environment variables.

- **Confirming a new account** (`/api/auth/email-otp/verify-email`) takes an optional `password`, which becomes the
  account's password. The website sends the one just typed. Released apps don't: they keep the password of the sign-up,
  unless a second sign-up with another password came before the code; then the account has none until a reset. It is
  checked like a new password (`PASSWORD_COMPROMISED`); the website then asks for another one.
- Confirming an account, or resetting its password before it was confirmed, starts it clean: no earlier Google link or
  session. A sign-in with a code already did. It happens before the account counts as confirmed, so if it fails halfway
  a new code does it again.
- Sign-up answers with the same fields and values whether the address is new or known.
- **Emailed codes:** over 5 emails an hour to one address the answer is the same and the last code stays valid. After 20
  wrong codes on one account no code is sent or taken for it until 6 hours after the first (`429 CODE_ATTEMPTS`); the
  password and Google still work. Logged once a minute per address.
- Sign-up: 60 an hour from one network, instead of 3 every 10 seconds.
- Closed, as neither the website nor the apps use them: `/send-verification-email`, `/forget-password/email-otp`,
  `/email-otp/check-verification-otp` (under `/api/auth`).
- The app's billing link removes the browser's guest cookie, so guest chats are moved only by a sign-in made there.
- `redirect_url`: values whose path begins with `//` go to `/chat`.
- Admin service: `set-role` refuses an admin (`400 CANNOT_DEMOTE_ADMIN`, use the admin app), and a wrong token is logged,
  once a minute per address.
- `vercel.app` hosts are accepted for sign-in on previews and dev, not on production.

## 0.12.171

- **Request size and rate limits** on feedback, follow-ups, conversations and memory. Per hour: feedback 120 (guests
  30), new conversations 400 (guests 30), follow-up generations 400, manual memory refresh 10; guests are also counted
  per IP (an IPv6 address counts as its /64), at 4 times their limit. Over a limit the route answers `429` with `reset` and `Retry-After`.
- A chat question may be at most 12,000 characters, the limit a new conversation already had. The website says so
  under the composer and holds the send; the API answers `400`. Regenerate accepts the same length.
- `POST /api/feedback` ignores `sources`, and a feedback row no longer copies them: they stay on the rated message.
  Older app versions still work. The website cuts long feedback fields to the API's limits, so the vote is kept.
- A source sent back to regenerate an answer may have an `id` and a `verse` of at most 500 characters.
- Follow-up suggestions are stored also when there are none, and the question in their prompt is clipped like the
  answer. Memory model calls have an output cap.
- Answers show no images (their alt text instead). Mermaid diagrams with `@{ … }` shape data, image or media HTML
  tags, or CSS `url()` / `@import` are not drawn.
- Error logs next to conversation text keep only the error's name, code, HTTP status, finish reason and stack lines.
- zod 4.6.7.

## 0.12.170

- **Security update: Next.js 16.2.10 → 16.5.2** (with `eslint-config-next`). Fixes every published Next.js advisory
  that affected the version we had, critical ones included. The 16.2 line has no fix for the recent ones.
- Comes with it: `sharp` 0.34.5 → 0.35.6. `react` and `react-dom` stay at 19.2.4. No change to the API, the database
  or the environment variables.

## 0.12.169

- **Citations open the right source.** The model now cites each source by a short code (`k7m`) instead of its number.
  With numbers it sometimes counted the sources as it used them, and the citation opened another one. The server
  turns the codes into the usual [1], [2]… before the text is sent or saved: nothing changes for the site, the apps,
  the admin app and saved conversations.
- A source keeps its code for the whole conversation. This replaces the two-part labels (`[2.3]`) of earlier answers'
  sources and their special rules.
- A code that does not exist, or a number, is removed without leaving a space, and recorded in
  `details.citations.outOfRange` as the model wrote it.

## 0.12.168

- **Study reminder:** the week of 21 December 2026 follows the 2026 Old Testament manual (its Christmas lesson), not
  Matthew and Luke. Fixed in the seed of `0020_study_weeks.sql` (not yet applied in production) and in the dev row.

## 0.12.167

- **"Come, Follow Me" in the chat.** The chat knows today's date where the user is, the lesson of this week and the
  next, and the schedule of 2026 and 2027. It finds the week of a day, a passage or a holiday, and prepares personal
  study, family evenings, children's activities and classes from the official lesson, cited and linked, together with
  the scriptures and conference talks. In English, Italian and Spanish.
- New table `study_lessons` (the official manual's lessons) and new tool `come_follow_me`. If the database fails, the
  answer goes on without them.
- **New cron `/api/cron/study-lessons`:** every Monday from September to January it loads next year's manual when the
  Church publishes it, one language per run. It answers 500, and logs why, when a page cannot be read or when the
  lessons are about to run out.
- Conference search: a verse quoted in the query is no longer taken for a talk title that does not exist; the talks on
  the topic come back.
- Citations: the prompt's examples had the numbers in order ([1], [2]), and the model sometimes numbered the sources as
  it used them, so a talk opened a scripture. The examples are out of order now and say to copy each source's number.
- An answer that only reworks the previous one no longer loses the citations written with its own number
  or a plain one (`[2.1]` or `[1]` for `[1.1]`).
- A source's `language` can be `"spa"` (only these lessons).
- **Before deploying:** apply migration `0021_study_lessons.sql`, then
  `pnpm run db:load-lessons -- <database host, up to the first dot>` (about five minutes).

## 0.12.166

- **Study reminder content for the Android app.** New table `study_weeks`: one row per "Come, Follow Me" week
  (passage and up to seven questions in English, Italian and Spanish), seeded from 21 December 2026 to the end of 2027.
  `GET /api/study-weeks` (public) gives this week and the next ones; the phone shows the reminder by itself.
- **Notifications from the admin app:** `/api/auth/admin/study-weeks`, `save-study-week` and `send-news` (one text per
  language, to every Android app that allows notifications, by Firebase topic). The two writes are in the sign-in log.
- Privacy policy: Firebase also knows the app's language, for the news.
- **Before deploying:** apply migration `0020_study_weeks.sql` (new table with its rows).

## 0.12.165

- **"Answer ready" push for the Android app (server half).** When the app goes to the background
  during an answer it calls `POST /api/chat/[id]/notify` with its Firebase installation ID, and that device gets one
  notification when the answer is saved (`DELETE` takes it back). No question, answer or title in it.
  Contract in `docs/MOBILE.md`. The website has no notifications.
- New env var `FIREBASE_SERVICE_ACCOUNT_JSON` (unset = off), the Firebase project's own key. Play's token code
  moved from `billing/play.ts` to `src/lib/google/service-account.ts`, one cached token per scope.
- Privacy policy: Google Firebase Cloud Messaging.
- **Before deploying:** apply migration `0019_answer_notify_token.sql` (one nullable column). Without
  it every conversation read fails.

## 0.12.164

- **Sign-in log:** a sign-out from the app now says whose it is. Without a user it usually means
  the session was already over and the app signed itself out.

## 0.12.163

- **Google One Tap is back** for signed-out visitors on the app pages (it went away with Clerk in
  0.12.145): one tap signs in and keeps them on the page. No server change: Google's token goes to
  `/api/auth/sign-in/social`, as from the Android app. The privacy policy already said so.
- The service worker leaves other sites' files alone: its CSP would have blocked Google's script.
- A guest who signs in while an answer is streaming no longer loses it: the turn is saved by its id,
  whoever owns the conversation by then.
- **Before deploying:** in Google Cloud, the web client's "Authorized JavaScript origins" must list
  `https://chatlds.it` (dev's client: `https://dev.chatlds.it`), or Google shows nothing.

## 0.12.162

- **Link-preview copy speaks of the Church in general**, not a list of sources: title and
  description of `/chat` (en/it/es), the global description (og/twitter), the web manifest, and the
  tagline and alt text of the Open Graph image. They say ChatLDS is independent and that answers
  are grounded in official Church content, with cross-references and links to the sources.

## 0.12.161

- **Shared links have a preview**: one 1200x630 image (`src/app/opengraph-image.tsx`, purple tile
  and wordmark) on every page, og/twitter tags and a `metadataBase` per deployment
  (`src/lib/site.ts`). `/chat`, `/sign-in` and `/sign-up` get their own title and description
  in English, Italian and Spanish (device language). A conversation (`/chat/<id>`) keeps the
  generic ones, without its title or content, and is `noindex`.
- **`robots.txt` and `sitemap.xml`**. On production `/chat` stays crawlable (`/` redirects there);
  `/api/`, conversations and the signed-in pages are excluded. Dev and previews disallow everything.
- **A ChatLDS 404 page** (`src/app/not-found.tsx`) instead of the Next.js one, with "Back to the
  chat", in the three UI languages.

## 0.12.160

- **The Better Auth Infrastructure dashboard is gone**, from dev and previews (production never had
  it): only our own admin is left. `@better-auth/infra`, `dash()` and `BETTER_AUTH_API_KEY` are
  removed, so nothing goes to Better Auth Inc. Sign-in (Better Auth, the library) is unchanged.
- `auth_users.last_active_at` stays in the database, for the admin app's "last seen", but only the
  dashboard wrote it: its values stop moving, and the app no longer declares the column.

## 0.12.159

- **What the admin MCP does is logged as the MCP, not as a person.** Its rows in `auth_events` and
  `security_events` have `actor_type` `mcp`, `actor_label` `MCP (AI)` and no `user_id`. The optional
  header `x-admin-on-behalf-of` (free text, say which AI client) goes to `on_behalf_of` and decides
  nothing. `x-admin-actor` is no longer checked: it is read as that text. No admin account or
  two-factor needed; the token still is.
- Through `/api/admin-service`, an admin can't be banned before losing the role (`CANNOT_BAN_ADMIN`).
- Migration `0018_admin_mcp_actor.sql` (three nullable columns on both tables), applied on dev only.
  **On production apply it before the deploy: without it nothing is written to the two logs**
  (signing in still works). The old version works with it applied.

## 0.12.158

- **BotID starts in log-only mode**, on production too: it refuses only where `BOTID_MODE=enforce`, and
  never on dev or previews. Set it on Production once the `BOT` rows show no real people.
- `BOT`, `BOT_NOT_CHECKED` and rate-limit rows: at most one a minute per address for BotID and one for
  the rate limit (an IPv6 address counts as its /64). BotID's check runs before any rate limit, so a
  script could fill the database.
- A sign-in request can't go out twice when BotID loads its second script.

## 0.12.157

Our own Sentinel, and what the admin app and its MCP were missing.

- **Sign-in checks** (`src/lib/auth/sentinel.ts`), each logged in `security_events`:
  - Wrong passwords, in 15 minutes: after 3 on an account every try waits 2 seconds; after 5 from one
    address that address is refused for that account (`429 PASSWORD_ATTEMPTS`), after 30 for all. The
    owner always gets in from elsewhere or with an emailed code, and after a reset unless the address has those 30.
  - A new password found in a data breach is refused at sign-up, change and reset
    (`PASSWORD_COMPROMISED`, Have I Been Pwned). If that service is down the password is accepted.
  - Disposable email addresses are refused at sign-up (`DISPOSABLE_EMAIL`; a short list in the code).
  - A sign-in from another country within an hour of the last one is only logged.
  - Vercel BotID (Basic, free) on the website's sign-up, sign-in and emailed-code requests: refused on
    production, only logged on dev. Where its script can't load, sign-in works and is logged as
    `BOT_NOT_CHECKED`. The apps are not checked. New dependency `botid`.
- **Admin endpoints:** `POST /api/auth/admin/delete-user {userId}` (subscriptions cancelled first, or
  nothing is deleted; not another admin; `clerkDeleted: false` if they are still in Clerk) and `POST /api/auth/admin/revoke-session {userId, sessionId}`.
- **Admin MCP:** `/api/admin-service/*`, server to server with `ADMIN_SERVICE_TOKEN` and the admin's
  email in `x-admin-actor` (with two-factor on). It can't make an admin, only take the role away. Off where the token isn't set.
- **Better Auth Inc.'s Sentinel is gone from dev**, browser and server: it sent device fingerprints to
  them, and answered before ours. The dashboard stays. `NEXT_PUBLIC_BETTER_AUTH_SENTINEL` is no longer read.
- **Privacy policy** (December 21, 2026): these checks, legitimate interest, how long the logs are kept,
  Vercel BotID and Have I Been Pwned.
- Apps: nothing breaks; the new error codes are in `docs/MOBILE.md`. Android shows its generic message for
  a breached password or a disposable address until it knows them.
- No migration.

## 0.12.156

- **`/two-factor`** for admins: the first time, password, QR code (and the key) and backup codes, then
  the first code; afterwards a code from the app or a backup code, whenever the last one is over 12
  hours old. Then back to `redirect_url`, the admin app. Signed out: sign-in first; not an admin:
  `/chat`. Italian, English, Spanish. New dependency `uqr` (QR code as SVG, no dependencies).

## 0.12.155

- Tests only: `test:auth` failed in the Vercel build of `development` (0.12.154 never got to dev.chatlds.it) and would have failed in production's. There the session cookie is shared with the admin app, so each sign-in also deletes the old cookie, and the test sent that deleted cookie back, which a browser doesn't. It now runs both ways, whatever build it is in.

## 0.12.154

Server side of the admin app (chatlds-admin, on admin.chatlds.it and dev.admin.chatlds.it).

- **Admin endpoints** (`/api/auth/admin/*`): list users and sessions, ban, unban, end sessions, set
  role, impersonate. Only for role `admin`, in a browser session that gave a TOTP code in the last 12
  hours: Google, an emailed code and the Clerk bridge don't ask for one, so being enrolled is not
  enough. A new password asks for the code again. Banning
  someone also bans them in Clerk while the bridge is open. Deleting users is left out on purpose:
  it must go through `deleteAccount()`.
- **Two-factor sign-in** (TOTP), for admins only. `/sign-in` asks for the code after the password.
- **Limits per person** for admins: `GET /api/auth/admin/user-limits?userId=` (plan, and each limit
  with maximum, used, window and reset) and `GET /api/auth/admin/users-near-limit?percent=80`. They
  read the app's own counters and never change them.
- **`pnpm run db:make-admin -- <email> [--write]`** makes the first admin.
- **Sign-in log:** `auth_events` (90 days) and `security_events` (what was refused or challenged, 180
  days), with IP address, country, city and device. A failed write never stops a sign-in. New daily
  cron `/api/cron/auth-events` deletes the old rows. Privacy policy updated.
- **Session cookie for all of chatlds.it**, so the admin app gets it. On dev it is now called
  `chatlds-dev.*`, or it would clash with production's: everyone on dev.chatlds.it signs in once more.
  Nobody is signed out on chatlds.it.
- `scripts/db/admin-reader.sql`: read-only Postgres role for the admin app, without secrets or chat
  texts. Can run again.
- Migration `0017_admin_and_auth_events.sql`, applied on dev only. **On production apply it first,
  check it, then deploy: without it nobody can sign in. The old version works with it applied.**
- Apps: no change needed, `docs/MOBILE.md` updated.

## 0.12.153

- Account deletion: when only the last step fails (deleting the user in Clerk), `DELETE /api/account` now answers `204` and logs the user id to delete by hand. Before it answered `502` with the data and the session already gone, so the app said the deletion failed and a retry got `401`. `502` now always means the account and its data are still there. Apps need no change; `docs/MOBILE.md` updated.

## 0.12.152

- Dropped the old name "rag-chat" (product and repo are ChatLDS): package name `chatlds`, GitHub URLs, docs, comments, `.env.example` header, Grafana dashboard title/tag (`chatlds`). No runtime change. DB tables (`rag_*`) and the Redis `rag:` prefix keep their names on purpose. Mobile apps unaffected (comments only).

## 0.12.151

- **Privacy fix:** the Better Auth Sentinel browser client (since 0.12.147) was in every build,
  production included. On each page load it sends a device fingerprint and the page URL to
  Better Auth Inc. (kv.better-auth.com), whether or not `BETTER_AUTH_API_KEY` is set. It now
  needs `NEXT_PUBLIC_BETTER_AUTH_SENTINEL=1`, set on Preview and Development only; without it
  the build leaves the code out. 0.12.150 was live on chatlds.it for a few minutes on
  2026-12-19 and was rolled back for this.

## 0.12.150

- Web Pro's inline Stripe product uses tax code `txcd_10105001` (AI as a service, personal use; eligible for Managed Payments) instead of `txcd_10103000`.
- Privacy policy (Payments) and the delete-account refund line (EN/IT/ES) say Stripe may refund a web purchase within 60 days in some cases; "no refund on account deletion" is kept. Policy date: December 19, 2026.

## 0.12.149

- `test:play-billing` unsets `STRIPE_SECRET_KEY` / `STRIPE_WEBHOOK_SECRET`, so the Vercel build (Preview has Stripe set) no longer fails `pnpm run check`.

## 0.12.148

- Sign-in now reads the visitor's IP from `x-vercel-forwarded-for` (set by Vercel, never taken
  from the client) for Better Auth's rate limit, the session `ip_address` and the dashboard,
  which showed "Unknown IP". The guest per-IP chat limit uses the same header. Locally, where
  the header is absent, nothing changes.
- `test:auth` runs with `BETTER_AUTH_API_KEY` unset, so test users stop reaching the dashboard.

## 0.12.147

- Dev only, same `BETTER_AUTH_API_KEY` switch: the Better Auth dashboard now also gets
  activity tracking (last active, online users) and security detections (impossible travel,
  bots, suspicious IPs, leaked passwords, throwaway emails, dormant accounts coming back),
  all logged only. Repeated failed sign-ins get a proof-of-work challenge after 3 and a block
  after 5. Audit logs come with the plugin.
- Migration `0016_auth_last_active.sql` (nullable `auth_users.last_active_at`) is applied on
  dev only; the column is in our schema only where the key is set, so production does not
  need it and is unchanged.

## 0.12.146

- Dev only: connected to the Better Auth Infrastructure dashboard (`dash()`), to use as a
  reference for our own admin. Active only where `BETTER_AUTH_API_KEY` is set (Preview and
  Development on Vercel); production has no key and is unchanged. It sends sign-in events and
  user data to Better Auth Inc.

## 0.12.145

- **Sign-in is now our own** (Better Auth, in our database) instead of Clerk: email and
  password, a code by email, or Google. Sessions last 90 days from the last visit, so people
  who use ChatLDS stay signed in. New sign-in forms and emails in Italian, English and
  Spanish, and a new `/account` page (name, password, sign out other devices).
- **Nobody is signed out by the change.** A browser signed in with Clerk, or remembered by the
  old "stay signed in" cookie, gets the new session for the same account at its next page
  load. For 30 days the API also accepts Clerk tokens, then `CLERK_BRIDGE_UNTIL` ends it.
- A password reset ends every open session, old Clerk ones included; so does "sign out other
  devices", except this one. One address gets at most
  5 emails an hour. Without Redis, production refuses sign-ins instead of leaving them
  unlimited. Google One Tap is gone: the sign-in page has the Google button.
- Accounts keep their id, so chats, memory, settings and Google Play purchases stay attached.
  Clerk passwords keep working once imported (`pnpm run db:import-clerk`, dry run by default).
- **Before deploying:** apply migration `0015_better_auth.sql`, then set `BETTER_AUTH_SECRET`,
  `RESEND_API_KEY`, `NEXT_PUBLIC_GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET`. Before
  production, import the users first and set `CLERK_BRIDGE_UNTIL` to 30 days after the release.
- Native apps: released versions keep working. The next one calls `POST /api/auth/clerk` once
  to swap its Clerk token; the sign-in endpoints are in `docs/MOBILE.md`. The billing link is
  now `/api/auth/handoff?token=…`.

## 0.12.144

- **Pro on the website is sold directly through Stripe**, no longer through Clerk Billing:
  €1.99 a month or €18.99 a year, VAT included, with the price shown on the billing page.
  Stripe is the seller (Managed Payments): it handles VAT, receipts and refund requests.
  Cancelling, changing card and invoices are on Stripe's page ("Gestisci abbonamento").
- Pro is now read from our own tables on every request (`rag_stripe_subscriptions`,
  `rag_play_subscriptions`), so a purchase or a cancellation counts at once instead of
  within a minute. Deleting an account also cancels the Stripe subscription.
- Nobody had a paid Clerk plan, so none is carried over. Google Play purchases do not change.
- **Before deploying:** apply migration `0014_stripe_subscriptions.sql`, then set
  `STRIPE_SECRET_KEY` and `STRIPE_WEBHOOK_SECRET`. Without the two variables the website
  offers no purchase and everything else works. The `CLERK_BILLING_*` variables are no
  longer read.
- Native apps: `GET /api/billing/subscription` keeps its shape. `billingConfigured` is now
  true when Stripe or Google Play is set up; `?refresh=1` is ignored, nothing is cached.

## 0.12.143

- **Fewer English answers to Italian questions after a scripture lookup.** After a tool step the
  model sometimes answered in English even when the passages were Italian ("Cosa dice Mosia 4?");
  the cause is not established. After any
  tool step the chat now adds one line at the end of the messages that repeats the question
  word for word ("Now answer this question, in the language it is written in: ..."), so the
  last text the model reads is in the right language. Nothing before it changes, so the prompt
  cache is unaffected. Probe on chatlds-chat-model (Haiku 5.5), 5 chapter questions x 4: 15 of
  20 answers in English before, 2 of 20 after. English questions and "traduci in inglese"
  requests still answer in English.

## 0.12.142

- **A refused regenerate keeps the old answer.** When "Rigenera risposta" was refused before it
  started (message limit, offline), the old answer stayed off the screen until a reload, and the
  answer to the previous question got it as a version ("2/2"). The old answer now comes back
  under the error card and no version is recorded. Display only: nothing wrong was saved.

## 0.12.141

- **The three dots stay until the answer starts.** After "Invio della richiesta..." the row
  went empty while the model was thinking (about 2 s before a search, up to 8 s without one),
  on every turn since the AI SDK 7 upgrade (0.12.85): `useChat` now keeps the status
  `submitted` after the empty answer is already in the list, and neither place that draws the
  dots covered that. One row now shows from the send to the first visible text, or to the
  error card: first message (also while its conversation is created), later ones,
  regenerate, retry and a reload during a turn. Text made only of spaces does not count.
- **The end of a turn no longer remounts the chat.** When the status poll saw a turn end, it
  called `router.refresh()`. That could show a loading skeleton, abort the running answer, or
  drop a question sent while it was in flight. The saved messages are now put in the chat in
  place (`src/lib/chat/stored-messages.ts`), and a polled status that belongs to the previous
  turn is ignored.
- **A lost connection no longer hides a saved answer** in a chat opened from the list: before,
  the error card stayed until a reload. A stream that ends with no text shows the error card.
  A first message refused for the message limit keeps saying so.
- Native apps: no API change.

## 0.12.140

- **The sources label says what the count is.** Closed: "5 fonti citate" ("1 fonte citata");
  opened: "5 fonti citate · 21 recuperate" (nothing after the dot when all are cited). An
  answer that cites none, or is still streaming, keeps "21 fonti" ("1 fonte"). The divider
  reads "Altre fonti recuperate". Same in English (cited / retrieved) and Spanish
  (citadas / recuperadas). Label only.

## 0.12.139

- **The source count under an answer counts only cited sources.** "5 fonti" instead of all 38
  retrieved, cited cards first, then the rest after an "Altre fonti trovate" / "Other sources
  found" label. Cards keep their original `#n`, so `[n]` still matches. An answer that cites
  nothing shows all sources as before. While the answer streams every source is shown, the
  count settles when it ends. UI only (`SourcesPanel`, `splitCitedSources`).

## 0.12.138

- **A long chat keeps the sources it used.** Over the 80,000-character maximum, the history
  first drops the sources that no answer in the chat cited, oldest answers first, and only
  then cited ones, oldest first, down to half as before. The latest answer still keeps all
  its sources. A dropped source leaves a gap, so `[2.3]` always names the same source. A
  source repeated in several answers now counts once. No model call and no new stored data.

## 0.12.137

- **Chats keep their context, sources included.** Earlier answers now reach the model with
  the sources they were based on (`src/lib/chat/history.ts`, rebuilt from `sources_json`; no
  migration). The model decides whether those answer the question: follow-ups,
  clarifications, translations and "explain the second source" are answered at once, with no
  search; a new topic still searches. Claims stay grounded in sources, earlier or new.
- **Citations work across turns.** The model cites an earlier source as `[turn.n]`, and the
  server rewrites it to the answer's own `[n]` while it streams. An answer without a search
  saves the earlier sources it cites, so `[n]` opens the right source on the web, in the
  apps, after a reload and on regenerate. Before, such an answer had markers that opened
  nothing. The free/guest source cap still holds. A marker that names no source is removed.
- **The prompt cache works.** Tools and system prompt no longer change between steps (a
  second retrieval round is refused by the tools, and only the last step sends
  `toolChoice: "none"`), the memory brief moved to the last message, and the 20-message
  window that slid on every turn is gone. The conversation id is sent to AI Gateway as
  session id. History is capped at 80,000 characters (about 33K tokens) and trimmed to half
  in one step, oldest sources first. Regenerate sends at most 120,000 characters of sources.
- **A blank answer is a failed turn**, not a saved one, and a blank answer already stored is
  left out of the history: Anthropic rejects empty messages.
- **`fixedChunks` and feedback sources:** each `text` is at most 40,000 characters.
- **Native apps:** no change needed; `message-metadata` `{sources}` can arrive again during
  the text (see `docs/MOBILE.md`).

## 0.12.136

- **Qdrant is now the only vector backend (owner decision, December 2026).**
  Pinecone was the original store; its monthly read quota ran out in November
  2026 and took production down, and Qdrant took over through `VECTOR_BACKEND=qdrant`.
  `src/lib/rag/vector-store.ts` no longer reads `VECTOR_BACKEND`, no longer loads
  the Pinecone package (removed from `package.json` and the lockfile), and every
  read goes to Qdrant. The collection name resolves exactly as before
  (`QDRANT_COLLECTION`, else `PINECONE_INDEX`, else `lds-rag-v1` — `QDRANT_COLLECTION`
  is unset in Vercel, so that default chain stays intact).
- **Pinecone is commented out, not deleted, for an easy return.** One contiguous
  commented block in `vector-store.ts` (import, client, fetch helper, and the three
  replaced call arms) carries a header with why it is off and the exact steps to
  bring it back (reinstall `@pinecone-database/pinecone@^7.1.0`, uncomment the
  block, restore the backend switch, which env vars it needs). The Pinecone index
  stopped receiving updates at the switch and missed the December metadata backfill,
  so it must be reloaded from lds-scraper before trusting it again.
  `scripts/eval/review/measure_chapter_topk.ts` (queried Pinecone directly) is
  commented out the same way; its finding is already recorded in the docs.
- **Vercel env findings (names only, nothing changed):** `QDRANT_URL` and
  `QDRANT_API_KEY` exist for production, preview and development; `VECTOR_BACKEND`
  is set in all three (no longer read — cleanup candidate); `PINECONE_API_KEY`
  exists only for preview and production (not development); `QDRANT_COLLECTION` is
  unset everywhere (the default chain above covers it); `PINECONE_INDEX` is set in
  all three (kept as the collection-name default). `PINECONE_API_KEY` is a later
  cleanup candidate once nothing references Pinecone again.
- **Docs:** `docs/PROJECT_INFO.md`, `README.md`, `docs/MOBILE_APP_PLAN.md`,
  `.env.example` and the privacy policy now name Qdrant as the vector database;
  the "temporary bridge" wording is gone.

## 0.12.135

- **Memory no longer loses or silently drops summaries.** A host that did not pass the
  schema to the model returned its own keys, every field fell back to empty, and the
  weekly or monthly rollup was overwritten with "". Strict providers rejected the request
  instead. The three calls now name their keys, the schemas have no defaults, and an
  empty summary is a logged failure that writes nothing. An answer over a limit is
  clamped on write instead of rejected, and feedback with nothing durable to store is
  silently skipped. Guests no longer query for a memory brief.
- **Follow-up suggestions use Meta Muse Ember 1.1** (was the free NVIDIA Nemotron),
  `reasoning: "none"`, 500 output tokens. A thin or "not found" answer now gets next
  questions on the topic, never "rephrase" or "repeat".
- **The religious-data consent is removed** (owner decision 2026-12-16): no card, no
  withdrawal button, no `403 consent_required`, no record. Chat, search, voice,
  feedback, memory and follow-up suggestions no longer depend on it. The two
  `rag_user_settings.sensitive_data_consent_*` columns and their data stay, unused (no
  migration).
- **Memory** now covers every signed-in user with recent conversations, including
  those who never consented or had withdrawn.
- **Guests still get no follow-up suggestions** (now an explicit check).
- **Privacy policy** (Last updated December 16, 2026): the "Your Consent" and
  "NVIDIA may keep your text" sections are gone, follow-ups name Meta Muse Ember 1.1 and
  memory DeepSeek V4.1 Flash with Muse Ember as backup;
  minimum age **13** (was 14).
- **Native apps:** `GET /api/settings` no longer returns `sensitiveDataConsent`, which
  released Android builds read as "this server has no consent" and ask nothing. `PUT`
  still accepts the field and ignores it. See `docs/MOBILE.md`.

## 0.12.134

- **Short Italian name questions are answered in Italian.** "Chi era Moroni?",
  "Chi era Nefi?", "Chi era Alma?" got English answers in 16 of 40 eval runs (all 8 runs of "Chi era Moroni?" and "Chi era Alma?" with `RAG_VERSE_TABLE` off): TinyLD
  returns `und` for them, and the model read the language from the whole user message,
  which is three lines of English instructions around a three-word question, so it
  picked `scriptureLanguage: "eng"` and answered in English. The user message and the
  system prompt now say to judge the language by the question's own words, not by the
  instructions or the sources, and that a short question made mostly of names is in the
  language of its other words. The UI language still decides nothing.
- **People who share a name stay distinct**: a Grounding rule asks the model to say
  which Moroni / Alma / Nephi it describes and never merge their lives (one run had
  merged Captain Moroni into the prophet Moroni).
- Eval: seven `short_name` cases (five Italian, two English controls).

## 0.12.133

- **Answers help users find answers, not replace personal revelation.** The identity
  says so, and a new "Personal revelation:" section in the core rules separates
  objective questions (what a passage says, official teaching, history: plain answer,
  no invitation) from personal ones (own decisions, applying a principle, "is it
  true?", matters the sources leave open: teachings as help, not a verdict; for "is
  it true?" what the Church teaches plus an invitation to ask God). The invitation is
  about one sentence and only when the question calls for it.
- **Revelation passage pool**: a compact list of eight passages, English and Italian
  names, each with a "when to use it" hint (Moroni 10:4-5, James 1:5-6, D&C 9:7-9,
  D&C 8:2-3, Alma 5:45-46, Alma 32:27-28, 2 Nephi 32:3, 5, John 14:26). On a personal
  question the model fetches at most one or two, the closest, with `get_verses`
  (`lookup_scripture_passage` with `RAG_VERSE_TABLE` off) in the same tool round, so
  they are ordinary retrieved chunks with `[N]` and their url; if it did not fetch
  one it does not quote, link or mark it, and it may still invite prayer. A named pool
  passage carries the `[N]` of its own chunk, never another's. No grounding exception.
- The invitation names both prayer and the Holy Ghost. Personal decisions point to
  James 1:5-6; D&C 9:7-9 (counsel to Oliver Cowdery about translating) is presented as a
  pattern for seeking revelation, not a rule for every decision.
- `judge.py` closes the prompt file before removing the temp dir and reads/writes UTF-8,
  so the codex judge works on Windows.
- Each style adapts the invitation: Balanced one closing sentence (not an "automatic
  takeaway"), Scholar as the limit of study, Simple as a child's invitation to pray,
  Concise at most one short sentence.
- Tests for the section and pool in every style with `RAG_VERSE_TABLE` on and off;
  six `personal_revelation` eval cases (`invite_revelation` / `no_invitation`, known
  to the judge).
## 0.12.132

- **On-topic follow-up suggestions.** The suggested next messages under the composer
  often drifted off the conversation. They were generated from the latest question and
  the opening of the answer only, with a prompt that asked for variety ("ask for a talk",
  "tell me more about the second point") and the model's default temperature.
  - `POST /api/conversations/[id]/follow-ups` now also passes up to 4 earlier messages
    (300 chars each) and up to 5 of the answer's sources (cited `[N]` first; reference,
    topics and summary, 220 chars each), so a short question like "Why?" keeps its topic.
  - Stricter prompt (`src/lib/chat/follow-ups.ts`): only what the answer or its sources
    actually say, no new people, scriptures or topics, neutral tone, plain "clarify / go
    deeper / which scripture / how to apply" suggestions, generic safe ones when the
    answer is thin; always the user's voice and the conversation's language.
  - Temperature 0.2. A closing quote of an inner quotation is no longer cut off.
  - Same model, same once-per-answer cost; the API response is unchanged.

## 0.12.131

- **Quiet build log.** `pnpm run check` (what Vercel runs before `next build`) prints
  no warnings and no error stacks. No intended behavior change.
  - **Lint: 26 warnings to 0**, fixed rather than disabled. The React Compiler rules and
    `no-html-link-for-pages` are errors again (the `eslint.config.mjs` overrides are gone).
    - `ChatMessage`: the "paused" and "after tool" indicators are derived during render
      (no ref writes or synchronous `setState` in effects); feedback buttons take
      `hasConversation` (from `resolvedConversationId` state) instead of reading
      `conversationIdRef` while rendering.
    - `useMessageFeedback`: `setFeedbackFollowUp` resets the countdown itself instead of
      an effect doing it after the render.
    - `VoiceChat`: a session `error` resets the button state when the status arrives;
      the effect only disconnects and releases the mic.
    - `LanguageProvider`, `SearchPageClient` (stored sources, `?q=`) and `EmptySuggestions`
      read browser values with `useSyncExternalStore` (server snapshot on SSR and
      hydration, as before). Search saves the source pick when it is made.
    - `AppShell` (navigation pending) and `OnboardingTour` (prefs reload) reset state on
      path/user change during render; the tour's latest-value refs update in a layout effect.
    - `InstallPrompt`: copy and platform are set together with `visible` (nothing renders
      before), and the redundant `isStandalone` state is gone.
    - The two guest "Log in" `<a href="/sign-in">` links keep the full page load, with a
      commented disable: `<Link>` would turn sign-in into a client-side transition.
  - **Tests: no expected-error noise.** `captureConsole()` (`scripts/test/capture-console.ts`)
    captures the logs of deliberate failures in `language-policy`, `scripture-verses` and
    `play-billing`, and the tests now assert those logs. The slow-Google stub answers at 4s
    instead of 6s (still past the 3s cutoff) so its late failure is captured too.
  - **Install: no "Ignored build scripts" box.** `pnpm-workspace.yaml` lists
    `unrs-resolver: false` under `allowBuilds`: its build script was already skipped,
    now it is a reviewed decision and pnpm stops warning.

## 0.12.130

- **`db:load-verses -- <dir>` works**: pnpm forwards the `--` separator to the script,
  which read it as the export directory (`./--`) and stopped before writing. A leading
  `--` is now skipped; `SCRIPTURE_VERSES_DIR=<dir>` still works too.

## 0.12.129

- **`lookup_scripture_passage` description follows `RAG_VERSE_TABLE`**: with the flag
  off it no longer promises exact verse-numbered text or `crossReferences` (it returns
  vector passage chunks and related chunks, as in 0.12.126); with the flag on it
  describes the exact verses and cited cross-references, "when available".

## 0.12.128

- **Book names per language as rows.** `scripture_books` keeps only `book_id`,
  `volume`, `ord`, `chapters`; names, abbreviations and aliases move to the new
  `scripture_book_names` (PK `book_id`+`language`, FK to `scripture_books`, index on
  `language`; plus `strict_aliases`, the aliases matched only capitalized). Migration
  0013 is regenerated in place (never deployed). The bundled
  `src/lib/scripture/scripture_books.json` / `scripture_book_names.json` (replacing
  `books.json`) are the same rows: the parser, the legacy matcher (`SCRIPTURE_BOOKS`,
  `bookMetadataName`, no more `ENGLISH_BOOK_NAMES`) and verse titles read them, and the
  loader refuses an export that differs, so a new language is new rows only (steps in
  PROJECT_INFO §11). `ParsedReference.italianAlias` → `aliasLanguage`.
- **`RAG_VERSE_TABLE`** (default off): the whole verse-table path — preload,
  `get_verses` (tool and prompt line), exact verses and cited cross-references in
  `lookup_scripture_passage`, exact semantic windows. Off = 0.12.126 behavior; turn on
  only after migrate → load → count check (runbook in PROJECT_INFO §11).
- **`get_verses` falls back to `lookup_scripture_passage`** inside the same call when
  the table gives no verse (missing, empty, half loaded, DB error), since the turn has
  one tool round; and says "Already in the Context as [n]" when the preload already
  holds the verses instead of returning an empty result.
- **Bounded verse reads**: at most 8 chapter spans per call, read in one query
  (`VerseStore.getSpans`); semantic expansion reads all hits in one query; the preload
  gives up after 1.5 s. A message such as "Salmi 1:1-150:6; Isaia 1:1-66:24; …" made
  467 parallel Neon queries before.
- **Parser fixes**: "Alma 32:21-23, 27" no longer fails after a range; strict aliases
  ("At", "Is") need a capital, so "at 5:30" is not Acts 5:30; follow-ups need a verse
  word ("da 1 a 3 volte al giorno", "from 2 to 5 years" are not verses) and
  "versetti 9 e 11" is a list, not 9-11.
- **Semantic verse windows keep their enrichment** (summary, topics, entities, notes,
  citing talks, references); related scripture chunks are dropped in the lookup only
  when at least one cited verse replaces them.
- **Loader**: refuses duplicate primary keys (OD 2:11 was exported twice) and book files
  different from the bundled copy; discovers languages from the
  `scripture_verses_<lang>.jsonl` files; deletes rows the export no longer has; prints
  the counts read back from the database.

## 0.12.127

- **Exact verses for explicit references** (fixes "Zaccaria 9:9-11" answering
  without verse 11). New `scripture_books` / `scripture_verses` tables (migration
  `0013_scripture_verses.sql`, loaded by `pnpm run db:load-verses` from lds-scraper
  `export-verses`), a punctuation-aware multi-reference parser
  (`src/lib/scripture/references.ts`: "Zac 9,9-11", "Alma 32:21,27",
  "Alma 32:21-33:5", "Mosia 2:17; Giacomo 1:5", "JS—S 1:15-17", follow-ups such as
  "dal 9 all'11"), a `get_verses` tool, and a preload: verses named in the message
  reach the model whole and numbered before any tool call. `lookup_scripture_passage`
  puts the exact verses first (its passage chunks then keep the 1200-character cut). Verse chunks are never cut at 1200 characters and
  cite `?lang=ita&id=p9-p11#p9`. Offline eval: 50/50 references complete
  (v1 path: 28/50).
- **`RAG_SCRIPTURE_INDEX=v2`** (default `v1`) reads scripture vectors from the
  verse-window namespace `scriptures_v2` (lds-scraper `chunk-verses`). Flip only
  after that namespace is ingested.
- **Native apps:** no change needed. Verse sources keep the scripture id shape
  (`scriptures:<lang>:<slug>:<ch>:<a-b>:verses`) and the usual fields; the new
  `get_verses` tool name only appears in progress events, which the apps do not
  branch on.
- **Cross-references as cited verses.** lds-scraper `export-verses` now writes each
  verse's footnote targets (`cross_refs`, canonical keys; new `scripture_verses.cross_refs`
  jsonb column in migration 0013). `lookup_scripture_passage` no longer attaches up to 24
  whole related scripture chunks: it resolves the footnotes of the requested verses
  first, then of the rest of the passage, in the passage language, and sends only the
  cited verses (exact, numbered; cap 16 verses / 4000 characters) plus a
  `crossReferences` list ("Zaccaria 9:9 → Matteo 21:4, …"). Non-scripture related
  chunks (study helps) stay whole. Offline estimate on 8 reference questions
  (`pnpm run eval:verse-tokens`): lookup payload ≈123k → 34k tokens (−72%).
- **Semantic scripture hits expand to their exact window**: a scripture hit of at most 8
  verses (all `scriptures_v2` windows) is replaced by its numbered verse text from the
  table; wider v1 chunks are unchanged.

## 0.12.126

- **Scripture passages reach the model whole**: `lookup_scripture_passage` no longer
  cuts the requested passage at 1200 characters (75% of scripture chunks are longer;
  "Zaccaria 9:9-11" lost verse 11). Related context and other tools keep the cut.
  The result lists each passage chunk's verse range with an instruction not to call
  a verse inside it unavailable. Tool cache key `v: 8`. No API or app change.

## 0.12.125

- **Release to production** (`development` → `main`): the server enforces the
  religious-data consent for signed-in users (0.12.122), the consent step is one line
  and one button (0.12.123), and guests are no longer asked (0.12.124). No migration
  or settings change.

## 0.12.124

- **Guests are not asked for the religious-data consent** on the web (it is not tied
  to an identity); signed-in users are, as before. Guests keep getting no follow-up
  suggestions. Privacy policy updated to match. No API change.

## 0.12.123

- **Lighter religious-data consent**: one line, one "Accept and continue" button
  and a policy link replace the card with the checkbox (a bottom drawer on mobile).
  Same API, field and server enforcement. Privacy policy updated (Last updated
  December 4, 2026). **Native apps:** show the same one-line step.

## 0.12.122

- **The server now enforces the religious-data consent** for signed-in users:
  chat, conversation creation, feedback, search and voice answer
  `403 {"error":"consent_required"}` before any model call or message write. The
  web shows the consent card again on that answer. **Native apps:** builds without
  the consent step (including the current iOS code) can no longer send messages;
  Android with the consent step is unaffected in normal use. Guests are unchanged.

## 0.12.121

- **Release to production** (`development` → `main`): Google Play Billing server,
  routes and entitlements (0.12.116-0.12.117), Google Play on the web billing page
  and delete-account copy (0.12.118), no Pro purchase from the Clerk account window
  (0.12.119), and the privacy policy for the Play review (0.12.120). Migration `0012`
  is already applied to the shared database. Play stays off on production until
  `GOOGLE_PLAY_SERVICE_ACCOUNT_JSON` and `PLAY_RTDN_SECRET` are set there.

## 0.12.120

- **Privacy policy for the Play review** (Last updated December 2, 2026; consent
  version `2026-12-02`). The Android app now asks the religious-data consent the
  same way as the web (the "does not ask for this consent yet" paragraph is gone;
  withdrawal also in the app's Settings). New "Follow-up suggestions" paragraph:
  the free NVIDIA Nemotron model receives the latest question and the start of the
  answer, may retain them, and is treated as sharing; it runs only with consent.
  Minimum age is 14 (GDPR art. 8, Italy/Spain), with what happens to an under-14
  account. Payments: the app is distributed through Google Play and Pro is a Play
  Billing subscription cancelled in Google Play. Existing consents stay valid.

## 0.12.119

- **No buying Pro from the account window.** In Manage account > Billing, the
  "Switch plans" / "Subscribe to a plan" button is hidden unless the user has a web
  plan (active or past due), so a Google Play subscriber can't pay twice there.
  Checkout stays on `/billing`.

## 0.12.118

- **Google Play on the website.** The billing page shows a "Managed in Google Play"
  card with the Play subscription-management link and its status (renews, ends, grace
  period, on hold, paused, pending). A Play-only Pro plan no longer shows Clerk's
  manage button or billing period; with both web and Play active, both show. A free
  user whose Play subscription is on hold, paused or pending is offered no web
  checkout, so they can't pay twice. The same applies while the Play lookup fails.
- Delete-account copy (EN/IT/ES): a renewing Play subscription is cancelled with no
  refund, and renewal stays off even if the deletion then fails.
- Privacy policy: Google Play purchases (what is stored, that Google takes payment,
  what deletion removes). The date (December 1, 2026) and consent are unchanged.

## 0.12.117

- **Google Play Billing, routes and entitlements.** Pro is now Clerk Pro **or** an
  entitled Google Play subscription. New `POST /api/billing/play/verify` (signed-in
  user) and `POST /api/billing/play/rtdn?secret=…` (Pub/Sub push, new env var
  `PLAY_RTDN_SECRET`). `GET /api/billing/subscription` adds `source` and `play` and
  refetches Play periods that lapsed in the last 7 days. Chat, search and voice check
  the Play table when the session claims say not Pro (new `entitlements` latency
  phase). Account deletion cancels renewing Play subscriptions (no refund) and
  deletes the rows. Contract for the Android app in `docs/MOBILE.md`.
- Hardening from the 0.12.116 review: Google's error body is never kept in errors,
  24 h silent grace period, a racing acknowledge is tolerated, resubscriptions are
  stamped with the account hash, an older snapshot cannot overwrite a newer one, a
  401 drops the cached access token, rejected tokens are `unknown_product`.
- Hardening from the 0.12.117 review: `verify` allows 120 calls per user per hour
  (`429 rate_limited`); page loads wait at most 3 s for a lapsed-period refetch; a
  Google `404` is `google` (retried), not `unknown_product`; an acknowledge refused
  with the account-hash stamp is retried without it. The billing body carries
  `source` only when the Play service-account key is set, so the app offers no
  purchase the server could not verify.
- **Apply migration `0012` before deploying**: account deletion fails without the
  table (chat reads a failed lookup as "not Pro").

## 0.12.116

- **Google Play Billing, server core** (no routes, UI or entitlement change yet).
  `src/lib/billing/play.ts`: service-account JWT with `node:crypto` and `fetch` (no new
  dependency), `subscriptionsv2.get` / `.cancel`, `subscriptions.acknowledge`, and
  `syncPurchase` with the one-purchase-one-account rule. New table
  `rag_play_subscriptions` (migration `0012_play_subscriptions.sql`; 0011 and versions
  0.12.113–115 belong to PR #47). New env var `GOOGLE_PLAY_SERVICE_ACCOUNT_JSON`.
  `pnpm run test:play-billing`. The native apps are unaffected until the verify
  endpoint ships.

## 0.12.115

- **Browser data really cleared on sign-out and account deletion.** Clerk signs out with
  a soft `router.push`, so the root-layout mount effect that read `?signed_out` never
  re-ran. New `BrowserDataCleanup` (root layout) watches `useAuth()`: when the signed-in
  user goes away or changes it removes the `chat:conversations:*` caches and empties
  Cache Storage; a full load with `?signed_out` still clears. Test:
  `pnpm run test:browser-data`.
- **Memory only with consent (server-side).** The weekly memory cron selects only users
  with recorded art. 9 consent; `refreshUserMemory` (cron, manual `POST /api/memory`)
  and `recordFeedbackMemory` skip users without it; `/api/chat` offers the memory tools
  only with it, and injects the stored memory brief into the prompt only with it;
  `POST /api/conversations/{id}/follow-ups` returns `followUps: []` without consent (no
  call to the free follow-up model; stored suggestions are still returned). Matters for
  Android app users, who are not asked yet.
- **Privacy policy (December 1, 2026; consent version `2026-12-01`):** consent section
  says plainly that the Android app does not ask yet and its messages are still answered
  and stored, and that memory is built only with consent; "main models", with language
  detection and search translation on other models, rephrasing on the answer model; follow-up model
  retention spelled out. The consent box (EN/IT/ES) adds one sentence on it.
- Copy fixes: Spanish "desarrollada", Italian ’ in the delete-page strings; two stale
  comments removed or corrected.

## 0.12.114

- **Explicit consent for religious data (GDPR art. 9(2)(a)).** Before the first message
  the web chat shows a separate, unticked checkbox (EN/IT/ES, links the policy) with a
  Continue button in place of the composer; nothing is sent until it is saved. Covers
  guests, email/Google/One Tap sign-ups and existing users; the onboarding tour waits for
  it and `/search` redirects to `/chat` without it. Stored server-side with time and
  policy version (`rag_user_settings.sensitive_data_consent_at/_version`, migration
  `0011_cuddly_spitfire.sql`) through `GET/PUT /api/settings`
  (`sensitiveDataConsent`). Withdrawal: button on `/privacy-policy#consent`. Not enforced
  in `/api/chat`, so existing native app builds keep working (see `docs/MOBILE.md`).
- **Browser data cleared on sign-out and account deletion:** on `?signed_out` the site
  removes the `chat:conversations:*` sidebar caches from localStorage and empties the
  service worker's caches.
- **Privacy policy:** legal basis is explicit consent, with how it is asked, recorded and
  withdrawn; current models (answers Claude Haiku 5.5, memory DeepSeek V4.1 Flash,
  follow-ups the free NVIDIA Nemotron 3.5 Lightning, whose provider may retain prompts
  for model improvement per Vercel); browser data now cleared on sign-out/deletion.

## 0.12.113

- **Privacy policy rewritten from the code** (web + Android app): account data (Clerk),
  stored chats, guest chats, memory, feedback, settings, usage limits, payments (Clerk
  Billing + Stripe), technical logs, the providers that receive chat content (AI Gateway
  models, Voyage, vector DB, Neon, Upstash, Vercel), Android dictation and read aloud,
  the experimental web voice chat, cookies/local storage/analytics, retention and deletion,
  international transfers, GDPR rights, and a section on religious beliefs as special-category
  data (GDPR art. 9), and the 13+ audience decided for Play. English only, as before.
  It also states what stays in the browser (the sidebar's conversation list in local
  storage, chat pages in the service-worker cache; neither is cleared on sign-out or account
  deletion), the search filters the vector DB receives, the full memory the assistant can
  read, guest-cookie and usage-counter lifetimes, and third-party checkout/bot-protection
  scripts. It names the data controller (Tommaso Lo Piparo, an individual; no postal address)
  and says chat content goes through Vercel AI Gateway to third-party model providers that
  may change, answers currently by Claude Haiku 5.5 (Anthropic).
- **`/delete-account` copy (EN/IT/ES) made true:** short-lived technical data is tied to the
  account ID and expires on its own instead of "not linked to your profile"; the page names
  the Android app only (no iOS app is released).
- **"Independent, unofficial project" notice** (EN/IT/ES, `app.unofficial`): under the
  composer on an empty chat, under the sign-in/sign-up form, and in the legal-page footer.
- **New logo.** Favicons, Apple touch icon, PWA manifest icons, the sidebar and sign-in
  marks and the legal-page header (was a "C" placeholder) use the Liahona-around-a-spark
  logo from `chatlds-app/design/brand`. Old icon files keep their URLs with the new image.
  No API change; the native apps are unaffected.

## 0.12.112

- **Release merge of `main` into development (`release/0.12.x`).** Production runs the
  0.12.85 system prompt written for Claude Haiku 5.5, which development never received.
  That prompt is kept whole, and the 0.12.110 answer rules are ported onto it: the
  "Progress sentence" block becomes "Opening" (no text before tool calls, the answer starts
  with its content), the citation rules forbid markers or linked references in parentheses
  and ask for reference links in every answer language, and the language rules forbid
  notes about the sources' language or translation. `test:language-policy` checks the new
  link wording; `test:system-prompt` is unchanged.

## 0.12.111

- **Public account-deletion page at `/delete-account`** (Google Play "delete account URL").
  Works signed out: explains which app it covers, how to delete, what is erased and what
  payment providers keep, with a sign-in link back to the page. Signed in, it confirms,
  calls the existing `DELETE /api/account`, signs out and shows a confirmation. English,
  Italian and Spanish (device language). Linked from the privacy policy and legal footer.
  No API change; the native apps are unaffected.

## 0.12.110

- **Answers start with the answer.** The prompt asked the model for a progress sentence before the
  tool calls ("I'll look up Alma 32...", "Cercherò il capitolo..."), and it was streamed and saved as
  part of the answer. The prompt now asks for no text before tool calls; the interface already
  shows the search progress.
- **No citation chips in parentheses.** Answers keep the markdown link on the reference (now in
  every answer language) followed by the source chip, but the prompt forbids wrapping markers or
  linked references in parentheses, so "( [3] )" and "(Alma 32:15-22 [3])" become
  "[Alma 32:15-22](url) [3]".
- **No translation notes.** The prompt forbids notes about the sources' language
  ("Nota: le fonti sono in inglese; la traduzione è mia.").
- **No space before punctuation in source text.** The scraped text keeps a space where footnote
  markers were removed ("un seme .", "nel vostro cuore ,"). `tidySourceText` drops it when chunks
  are read (ellipses and decimals untouched). The scraper is the real source; fix it there on the
  next re-index.
- **Sources stream before the text.** After each tool step `/api/chat` sends `message-metadata`
  `{sources}`, so web and Android show citation chips while the answer streams instead of at the
  end (`docs/MOBILE.md`).

## 0.12.109

- **Follow-up suggestions are no longer only questions.** The follow-up model now writes a mix
  of questions, requests and additions ("Give me a practical example"), with a question mark
  only on real questions. The parser keeps "- " list items instead of only lines ending in "?".
  Suggestion labels read "Suggestions" / "Suggerimenti" / "Sugerencias".

## 0.12.108

- **Study Helps are a default source.** `DEFAULT_SOURCES` is now scriptures, conference,
  handbook, study_helps, gospel_teachings, on web and in the native apps. Used for new
  searches and for API requests that omit `sources`; saved source choices are unchanged.

## 0.12.107

- **Italian turns now receive `study_helps`.** The namespace is English-only in
  Qdrant (0 Italian points, 6,336 English), so before this fix no Italian turn
  ever retrieved it. The retriever always queries its English data (Bible
  Dictionary, Guide to the Scriptures, Topical Guide).

## 0.12.106

- **Web default sources match the native apps.** `DEFAULT_SOURCES` is now scriptures,
  conference, handbook, gospel_teachings (was without gospel_teachings), the same set and
  order as the apps. Used for new searches and for API requests that omit `sources`.

## 0.12.105

- **Step 2 of the RAG review: metadata and links, no re-embedding.** Reads the fields that
  lds-scraper writes on the existing vectors (Qdrant: `qdrant_bridge_load.py --set-metadata`,
  done; Pinecone: `update-metadata`, ready, to run after 1 December); without them every
  path behaves as before (the lookup still filters on the `book` name, not `book_slug`).
  - `search_conference_talks` passes speaker and year as vector-store filters (`speaker_name`,
    `year`, payload-indexed in Qdrant); it falls back to speaker only, then year only, then no filter, so a partial
    name ("Monson") still works through the existing post-filters. New cache key.
  - The lookup payload has per-verse `notes` (footnotes/TG/BD of each verse, replacing
    the chunk-level `references` list) and `talks` (the 3 most recent conference talks citing
    each verse). The tool description says `talks` is not complete: for "which talks cite
    Alma 7:11" the model also calls `search_conference_talks` (with the old wording it stopped
    at the 3 listed talks).
  - Every source carries `authority` (scripture, proclamation, conference, teachings_manual,
    handbook, reference, history, study_manual) for the model. No authority ranking.
  - `SourceChunk` gains optional `authority`, `verseNotes`, `citedInTalks` (apps unaffected).
  - "Eter 12:6" (the model's Italian spelling) is parsed as Ether; it used to fall back to a
    semantic search that matched "Eterno".
  - Topical Guide entries (3,630) are in `study_helps` (Qdrant; Pinecone after 1 December).
  - Eval: 5 new questions (Monson, Alma 7:11 talks, 2 Nephi 2:25 notes, TG Charity),
    `probe_step2.ts` retrieval probe, `run.ts` filter takes a comma-separated id list,
    judge/score see `notes`/`talks`.
- **Release merge with main (0.12.104).** The system prompt is main's 0.12.104 text; step 2's
  `notes`/`talks`/`authority` sentence is folded into its "A chunk's summary, topics…" line.

## 0.12.104

- **Release: development merged with main.** Brings main's 0.12.85 (#23, the system prompt
  rewritten for Claude Haiku 5.5: shorter rules with reasons, scripture references and
  titles written as markdown links next to the inline `[N]` markers, no closing list of
  sources, plus `test:system-prompt`) into the development line. The prompt is #23's text
  with one rule from development added to its semantic_search line (#32: "what did
  President X teach about Y" goes to `semantic_search`, which alone reaches the Teachings
  manuals). #29's "no closing sources list" rule is covered by #23's stricter wording.
  (main's 0.12.85 and development's 0.12.85, AI SDK 7, are different changes.)

## 0.12.103

- **Temporary Qdrant bridge for the vector index.** Pinecone's free-plan monthly read
  quota ran out (429 on every read until 1 December). `VECTOR_BACKEND=qdrant` sends the
  retriever's three reads (filtered query, fetch by id, prefix listing) to a Qdrant
  collection loaded from the same chunks and cached embeddings
  (`lds-scraper/scripts/qdrant_bridge_load.py`); unset it to go back to Pinecone.
  The reads moved from `retriever.ts` to `vector-store.ts`; retrieval behavior is unchanged.

## 0.12.102

- **Teachings of Presidents of the Church are now in Standard search.**
  `gospel_teachings` joins `ALL_SOURCES`, so Standard scope = scriptures,
  conference, handbook, study_helps, topics, teachings (Super is unchanged).
  The Family Proclamation and The Living Christ are indexed in `gospel_topics`
  (no new namespace), and Official Declarations 1 and 2 in `scriptures`
  (`od`, with "Dichiarazione ufficiale" and "Official Declaration" aliases
  in the reference parser). `gospel_topics`/`gospel_teachings` now also carry
  the official Italian text; for a non-English turn the retriever queries both
  languages and keeps only the Italian copy of a document that exists in both.
  The system prompt now sends "what did President X teach about Y" to
  `semantic_search` (it used `search_conference_talks`, which never sees the
  manuals): eval leader questions judged correct 17/38 → 27/38.
  The eval set gains 7 `cov-*` coverage questions (Proclamation, Living Christ,
  Official Declarations, Italian Teachings); `od` has its English book name for the
  structured lookup filter, and `od` is no longer a free-text alias (too short).
  New public `GET /api/sources` returns `{ standard, super }` (ids only, from
  `ALL_SOURCES`/`SUPER_SOURCES`) so the native apps stop hardcoding the lists.

## 0.12.101

- **Fix: `truncated` never fired for reference + topic.** `pinnedLimit: 30` already capped
  `retrieve()` at 30, so the tool's found count never exceeded 30. The tool now passes an
  unbounded `pinnedLimit` and cuts at 30 itself. Probe: `Isaiah 1-20` with and without a
  topic (eng + ita) returns 30 passage chunks plus the `truncated` sentence (3/3).

## 0.12.100

- **`lookup_scripture_passage`: a structured passage is cut at 30 chunks (the schema's topK
  maximum), not at topK.** With a topic ("Doctrine and Covenants 124 templi…", "Joseph
  Smith—History 1 la prima visione…") the passage came back with 16–18 of its 20–29 chunks:
  the tool cut it at topK 16 and `retrieve()` cut the final list at topK. The tool now passes
  `pinnedLimit: 30`, `retrieve()` keeps every pinned chunk, and a multi-chapter range with
  more than 30 chunks says so in the result (`truncated`: "at least N chunks; only the first
  30 are returned…") instead of cutting silently. Cache key `v: 7` (it now stores the found count).
- Probe: bare and with-topic lookups of Doctrine and Covenants 124 (20 chunks) and Joseph
  Smith—History 1 (28 eng / 29 ita) must come back whole (15/15 topical cases pass).
- Live check (read-only, Pinecone): the `book` filter names match the index metadata for
  all 87 books in eng and ita plus both Joseph Smith em-dash books.

## 0.12.99

- **Fix: `lookup_scripture_passage` with reference + topic returned half a chapter.**
  "Alma 32 e la fede nelle difficoltà" (topK 16) pinned only topK/2 structured chunks and
  the tool's book/chapter filter dropped every semantic result, so the model saw ~8 of the
  chapter's chunks. The tool now passes `pinnedLimit: topK` to `retrieve()`; the cache key
  is bumped (`v: 6`).
- **Structured chapter/verse query filters by book name instead of topK 300.** A chapter
  number alone matches ~280 chunks (all books), so topK 300 returned 320 KB per query and
  ~7.3 MB / 2.5 s for a 20-chapter range (topK 80: 160 KB, 4 MB, 2.1 s). The query now also
  filters on the `book` metadata (`bookMetadataName`, 87 English names, Italian =
  `canonicalBook`; `Joseph Smith—Storia/Matteo` fixed to the corpus' em dash) with topK 40:
  ~16 KB per query, 0.15 s for the 20-chapter range, read units unchanged (1/query).
- `residualWords` is counted around the matched alias position, not the first occurrence
  of its text ("almanacco alma 32").
- Eval tooling: `probe_scripture.ts` also calls the tool with reference + topic; new
  `measure_chapter_topk.ts`.

## 0.12.98

- **Reverted the 2000-char tool chunk preview (0.12.96) to 1200**: no measured quality
  gain on the review eval, +9% input tokens / +10% cost per turn.

## 0.12.97

- Review eval tooling fixes (no runtime change): `report.py` crashed on the `n` row;
  `score.py` no longer flags a scripture reference as mismatching its `[N]` when
  that cited chunk itself lists the reference in its `references` metadata
  (answers like "the study of Ether 12:1-7 also lists Alma 32:21 [1]").

## 0.12.96

- **Tool chunk text preview 1200 → 2000 characters** (`TEXT_PREVIEW_LIMIT` in
  `tools/shared/chunk-formatting.ts`). Long Conference/Handbook chunks were cut
  mid-passage with "...", so the model sometimes cited text it had not seen. Measured
  on the 104-question review eval (same config, only this change): see the RAG review
  step 0/1 results report for the token/cost delta.
- `lookup_scripture_passage` tool description now says it covers the Bible (Old and
  New Testament) too; the alias table and the corpus already did.
- Removed the dead `RAG_CLAIM_SUPPORT_AUDIT` flag from the local `.env` (nothing
  reads it since 0.12.7x; `.env` is untracked, so no code change).

## 0.12.95

- **Fix scripture reference lookup** (RAG review step 1, audit §2.1/§5).
  - "Book of Mormon" / "Libro di Mormon" is no longer parsed as the whole book of
    Mormon (chapters 1–9, which also pulled Mosiah/Moses/Moroni via the prefix
    fallback and returned before searching Conference/Gospel Topics). Whole book
    only on an explicit "intero / whole / entire / tutto il libro".
  - Book matching in the retriever is exact on the slug: the 2-letter display-name
    fallback is gone ("Marco 2:14" used to return Malachi 2, "Geremia 25" Genesis 25,
    "Giacobbe 4" James 4…).
  - Aliases are matched longest-first ("1 John 3" no longer becomes John 3) and
    more tolerant ("Abraamo", "Abramo", "DeA", "1Nefi", "3 Ne", "Morm"). The bare
    alias "da" (Italian "from") is gone: it turned "da 5 anni" into D&C 5.
  - A reference with its own topic ("Alma 32 e la fede nelle difficoltà") now ADDS the
    structured chapter/verse chunks (up to topK/2, pinned on top) to the semantic
    search over the selected sources instead of returning only the passage.
  - The chapter query asks Pinecone for 300 candidates (was 80): a chapter number
    alone matches ~280 chunks across all books, so e.g. Giacobbe 4 lost a chunk.
  - Unit tests: `pnpm run test:scripture-reference` (in `pnpm test`).

## 0.12.94

- **RAG review eval harness** (`scripts/eval/review/`, tooling only — no runtime change).
  104 questions (65 Italian, many answered by English Conference / Handbook /
  Gospel Topics sources), each with a gold source verified against the local
  chunk files (`pnpm eval:review:validate`), the expected behaviour (answer /
  not found / no official position) and reference facts. `pnpm eval:review
  <label> [standard] [super]` runs the real chat turn (same prompt, tools and loop
  policy as `route.ts`; Upstash off, Pinecone read-only), scores retrieval and
  `[N]` citations deterministically and judges claim support / reference fidelity
  through the `codex` / `muse` subscription CLIs (no paid judge API). `pnpm
  eval:review:probe` is a retrieval-only probe of the structured scripture
  lookup. The older `scripts/eval/{run,answers}.ts` evals are untouched.

## 0.12.93

- **Answers no longer end with a "Sources:"/"Fonti:" list.** The system prompt
  asked to "cite sources by title, author/book, and reference", which the model
  sometimes turned into a trailing bibliography repeating every cited source —
  redundant with the sources panel and a wall of links on web and mobile. It now
  names sources naturally in the text and is told never to end with a sources,
  references, or bibliography list. Prompt-only change; no API change.

## 0.12.92

- **Fix suggested follow-up questions returning empty.** The deployed
  `FOLLOW_UP_MODEL` (`vmc/chatlds-followup-model`, a reasoning model)
  spent the whole 300-token budget on reasoning and returned no text,
  so `POST /api/conversations/[id]/follow-ups` always answered
  `{ followUps: [] }` and web/mobile showed no suggestions. Generation
  now runs with `reasoning: "none"` and asks for one question per line
  in plain text (the gateway model doesn't enforce structured output,
  so the previous `Output.object` schema also failed most calls);
  lines are cleaned by the existing `normalizeFollowUps`, non-question
  lines are dropped, and one empty result is retried once (the free
  model is inconsistent). No API contract change.

## 0.12.91

- **Fix: stream resume (`GET /api/chat/[id]/stream`) hung with no events until
  the 180s timeout** (web reload mid-answer and native Stop→resume). Upstash
  REST subscribe is SSE split on newlines, so every published SSE chunk, the
  replay, and the DONE marker arrived truncated: the client got newline-less
  bytes it couldn't parse and the stream never closed. The Upstash publisher now
  JSON-encodes payloads (the subscriber's auto-deserialize decodes them).
  Test: `pnpm run test:resumable-stream`.

## 0.12.90

- **`POST /api/billing/handoff`** for the native apps (they can't take payments
  in-app). Signed-in users only (`401 { error }` otherwise; bearer works).
  Returns `{ url }` = `<request origin>/sign-in?__clerk_ticket=<single-use
  Clerk sign-in token, 60s>&redirect_url=/billing`, to open in the system
  browser (same ticket flow as the remember-me redirect). The URL also carries
  `uid`; when the browser is already signed in as that user, the proxy skips
  `/sign-in` (Clerk wouldn't redeem the ticket) and redirects to `redirect_url`
  (same-origin paths only, else `/`). Mobile contract in
  `docs/MOBILE.md`.

## 0.12.89

- **Account deletion review fixes.** `DELETE /api/account` now cancels paid
  Clerk Billing subscription items immediately (no proration/refund handling)
  before deleting anything, so a billing failure leaves the account intact and
  a deleted user is never left being charged; the 401 is JSON `{ error }`. The
  test checks the generated SQL of each delete and the cancel, batch, Clerk
  order. Proxy: requests carrying an `Authorization` header (native bearer
  clients, which have no cookie jar) no longer mint a `chatlds_remember` Redis
  key + cookie on every call. Docs: `MOBILE.md`/`AGENTS.md` now point at
  `../chatlds-app`.

## 0.12.88

- **`DELETE /api/account`** for in-app account deletion (App Store / Play
  requirement). Signed-in users only (`401` for guests/anonymous; bearer works).
  Deletes the user's conversations (cascading messages), feedback, settings and
  memory rows in one batch, then the Clerk user; `204`, or `502 { error }` if
  Clerk fails (retry-safe). (0.12.89 adds cancelling paid subscriptions first.)
  Consumed by the new native apps (`../chatlds-app`); `docs/MOBILE.md` updated.

## 0.12.87

- **Stay signed in on the web past Clerk's 7-day session cap.** Signed-in
  browsers get a 1-year httpOnly `chatlds_remember` cookie
  (`<userId>:<secret>`, Redis stores only `sha256(secret)` → userId). When the
  Clerk session has expired, a full page load trades the cookie (single use,
  rotated) for a Clerk sign-in token and redirects through
  `/sign-in?__clerk_ticket=…&redirect_url=…`, which `<SignIn/>` redeems. The
  user sees a short loading state on the sign-in page and then the app.
  `afterSignOutUrl` is now `/sign-in?signed_out=1`, which deletes the token.
  Redis/Clerk failures are logged and fall back to the old behaviour (signed
  out). Web only; mobile bearer auth is unaffected.

## 0.12.86

- **Web realtime voice prototype (flag `NEXT_PUBLIC_REALTIME_VOICE=1`, off by
  default).** Signed-in users get a mic button in the chat composer; a compact
  panel shows status, a live transcript and a stop button. Built on AI SDK 7
  `experimental_useRealtime` + AI Gateway (`REALTIME_MODEL`, default
  `openai/gpt-realtime-mini`). New routes `POST /api/realtime/token` (auth, `403`
  for guests, one chat rate-limit hit per session start) and
  `POST /api/realtime/tool` (runs `semantic_search` server-side via
  `runSemanticRetrieval`, topK 6). **Voice transcripts are not persisted to the
  conversation.** Web only; mobile is unaffected. `pnpm run realtime:smoke` runs
  a Node end-to-end check. Realtime requires `REALTIME_GATEWAY_API_KEY` (Gateway rejects
  OIDC when minting client secrets). It is a separate variable, passed only to the
  realtime token minting via `createGateway`, so text chat keeps using OIDC.
  Review fixes: the tool route shares `/api/search`'s per-plan limiter bucket;
  voice searches `ALL_SOURCES` in the index language (the tool's `language` only
  picks the scripture language); mic start is single-flight and stale
  `getUserMedia` streams are released; blank `REALTIME_MODEL` falls back to the
  default; the smoke script waits for the tool output and a final answer.

## 0.12.85

- **AI SDK 7.** Bump `ai` 6 → 7.0.142 and `@ai-sdk/react` 3 → 4.0.146, and add
  `@ai-sdk/gateway` 4.0.115 as an explicit dependency (pinned to the version `ai`
  depends on; it exposes `gateway.experimental_realtime`). No behavior change.
  Migration: `system` → `instructions` (including the `prepareStep` final-answer
  override), `stepCountIs` → `isStepCount`, `onStepFinish` → `onStepEnd`,
  `onFinish` → `onEnd` with `usage` (v7's `usage` is the all-steps total that v6
  called `totalUsage`), and `result.toUIMessageStream()` → the standalone
  `toUIMessageStream({ stream: result.stream, tools })`. v7's `onChunk` also
  receives boundary parts (`start`, `start-step`, `finish`, …), so the latency
  `firstModelChunkMs` milestone is limited to the v6 content-chunk types. The eval
  script gets the same renames plus `fullStream` → `stream`.
- Mobile wire contract unchanged: the server still emits UI Message Stream
  protocol `v1` with the same chunk types and headers, and the mobile app's ai@6
  `DefaultChatTransport` + `readUIMessageStream` parse a v7 tool-loop stream with
  no errors. Persisted messages need no migration: the DB stores plain `content`
  and JSON columns, and saved chats rebuild `{ type: "text" }` parts, whose
  shape is the same in v7.

## 0.12.84

- Clicking a follow-up suggestion chip sends the question immediately instead of
  filling the composer. The desktop Tab shortcut still fills and cycles suggestions.

## 0.12.83

- Add PayPal donation buttons to the README and donation page, and configure
  `.github/FUNDING.yml` with the same link for GitHub's Sponsor button.

## 0.12.82

- Add `DONATE.md` with voluntary support information, distinguish donations from
  Pro subscriptions, and link the donation page from the README. The payment
  link is pending configuration.

## 0.12.81

- Expand the GitHub README with features, setup requirements, service configuration,
  development commands, and project links. Add contribution, support, and security
  reporting guidance, plus the Apache 2.0 license and package license metadata.

## 0.12.80

- **Title search on `GET /api/conversations`.** Optional `?q=` filters the list by title (case-insensitive `ILIKE`, `%`/`_`/`\` escaped, query capped at 100 characters) and composes with the existing cursor pagination. The mobile history drawer uses it to search every chat instead of only the pages already loaded. Without `q` the endpoint is unchanged.

## 0.12.79

- **Parallel retrieval calls share the source cap instead of the first one taking it all.** Free and guest turns allowed a single retrieval call of any kind, so "Ether 12:27 and what leaders have said about it" refused the second tool and answered half the question. Now `maxRetrievalCalls` limits only `semantic_search` (Pro 2, free/guest 1); scripture and talk lookups always run, still in the single retrieval round. Parallel calls wait for each other (`trackCall`) and split the cap round-robin (`claimChunks`: scripture, then talks, then topical), so two calls keep their top five each under the free 10-source cap. A plain "lookups first" ordering was tried first and dropped: lookups pad to 10 chunks, so topical search always got 0, and a talk search finishing ~1 s before a passage lookup took all 10 slots and dropped the requested verse. Eval (11 Italian questions, free settings, old rule vs new): judge 7–4 for the new rule; multi-tool turns now register 5+5 instead of 10+0; retrieval time is unchanged (~2.5–3 s, the round already waited for every tool); cost/turn about the same ($0.00050 p50).

## 0.12.78

- **The onboarding tour stays closed once dismissed.** Closing it (skip, finish, Escape or outside click) now also sets `onboarding:dismissed` in `localStorage`, and auto-start checks that flag first. Before, only the server-side `onboardingStatus` was checked, so the tour came back whenever that write was lost. Replay from the sidebar still works.

## 0.12.77

- **Redis config reads only the `UPSTASH_*` variables.** The unprefixed `KV_REST_API_URL` / `KV_REST_API_TOKEN` fallback pointed at an old database and is gone. Production moved to a new Upstash database with its primary in us-east-1, next to the iad1 functions and Neon, so rate-limit, usage and stream writes no longer cross the Atlantic. That is env only, no code change. Counters started empty once.

## 0.12.76

- **Chat-side language routing removed.** `semantic_search` and `search_conference_talks` passed their `query`/`title` through a request-scoped resolver (`retrieval-query-resolver.ts`) that called `routeQueryLanguage()`. With `RAG_LANGUAGE_ROUTING=false` in production it was a passthrough, since the main model already writes tool arguments in the corpus language. The resolver is deleted, the tools use the model's arguments directly, and the never-populated per-tool routing telemetry (`routingMs`, `translated`, `inputLanguageCode`, `routingModel`, `routingFallbackUsed`, `routingCalls`) plus the dead `RetrievalTrace.inputLanguageCode`/`searchQuery` are gone from `ChatProgressData`, `RetrievalToolEvent` and the retrieval trace. `retrievalLanguage` stays. `GET /api/search` still uses `routeQueryLanguage()`; `RAG_LANGUAGE_ROUTING` now only affects it. Net −284 lines of code and tests. Old `details_json` rows may still hold the removed fields; nothing reads them. The mobile types still list them as optional fields, which is harmless.

## 0.12.75

- **Fix: "Try again" after a failed follow-up saved the answer as a version of the previous answer.** Retry resends the history (`sendMessage(undefined)`), so the request carries the last message's `messageId` with `trigger: "submit-message"`. The route treated any `messageId` as a regenerate, and the regenerate target lookup falls back to the last assistant message. Only `trigger === "regenerate-message"` now marks a regenerate. Web and mobile retries both benefit; no client change.

## 0.12.74

- **Shorter default answers.** Balanced style targets 80–150 words for ordinary questions, with essential source support and no automatic recap or takeaway. Explicit requests for detail or brevity override the selected style's default length; Scholar remains in depth by default. Related sources no longer imply a longer answer just because they were retrieved. Eval (8 Italian questions, `scripts/eval/answers.ts`): output tokens p50 626→500, total time p50 21.6→17.9 s, cost/turn −17%, blind judge 4–3 for the old prompt (within noise). The `reasoningEffort: "low"` option from the same draft is not included: the gateway accepts only none/high/max for DeepSeek, so `low` was ignored.

## 0.12.73

- **Clients send only the latest message to `/api/chat`.** The web transport sent the whole UI history on every request, and each message's `metadata` carried its full sources, versions and details: 80 KB p50 per conversation, 350 KB p90, 1.26 MB max. The server only reads `messages.at(-1)` and loads the history from the DB. `prepareSendMessagesRequest` now sends `messages.slice(-1)` with the SDK's default body otherwise unchanged (`id`, `trigger`, `messageId` and the request `body`). Submit, retry, regenerate and stream resume behave as before.
- Mobile app: the same change on `chatlds-mobile` branch `perf/send-last-message`. `docs/MOBILE.md` documents the contract. The server schema is unchanged, so older clients that send everything still work.

## 0.12.72

- **`citation_verifier` removed from the chat loop.** It ran on about half of the turns and roughly doubled their tokens: 46.8k input / 3.5k output vs 20.5k / 1.65k for retrieval turns without it. Its step alone took 12.6 s p50, because the model wrote the whole draft into the tool arguments and then rewrote it. With the claim audit off, it only regex-checked `[N]` ranges, and 0 out-of-range citations were found in 46 production answers. It also flagged valid markdown links like `[Alma 32:15-22](url)` as "malformed", forcing needless rewrites. After retrieval, `prepareStep` now turns every tool off (`activeTools: []`, `toolChoice: "none"`) and the model writes the answer.
  - Answer-level eval, 8 Italian questions, blind LLM judge: first answer text 12.8 s → 8.4 s, total 22.9 s → 16.7 s, cost per turn −46%, 0 out-of-range citations in all runs; the judge preferred the no-verifier answer on 5 of 7 questions.
- **Zero-token citation check.** `details.citations = { cited, outOfRange }` compares the answer's `[N]` markers with the source count (`src/lib/rag/citation-markers.ts`). It only monitors; the text is never changed.
- **Claim-support audit removed** (`RAG_CLAIM_SUPPORT_AUDIT`, `CITATION_AUDIT_MODEL`, the `ca` segment of the retrieval flags signature). Retrieval cache keys change once.
- **Cost and provider telemetry.** Assistant `details` also store `cachedInputTokens`, `costUsd` (AI Gateway `cost` summed over steps; excludes gateway surcharges), and the resolved `provider` / `resolvedModel` (the `model` field only holds the `CHAT_MODEL` alias).
- **The saved answer matches what streamed.** The progress sentence the model writes before calling a tool was shown live but dropped on reload, because only the final step's text was saved. Now all steps' text is saved, joined with a blank line.
- **Answer-level A/B eval harness** `scripts/eval/answers.ts`: `base` vs `nothink` (DeepSeek thinking disabled), with a blind pairwise judge. See `docs/PROJECT_INFO.md`.

## 0.12.71

- **Less work before the answer starts streaming** (measured `preStreamMs` p50 was 867 ms, with Redis ~96 ms per round trip from the functions):
  - **Session answer cache removed.** It had 0 hits in 30 days (its key included the full history signature) but cost a Redis GET before every stream and a ~60 KB write after it. Gone with it: `cached-replay.ts`, `historySignature`, the memory-brief signature, and the `answer-cache` latency path.
  - **Redis conversation-list and title caches removed**, with every `invalidateConversationCaches` / `invalidateConversationTitleCache` call (each one a sequential SCAN over the keyspace, awaited twice before the stream and once after). The list and titles now read straight from Postgres (Neon is ~31 ms away, Redis ~96 ms). The chat, stream, conversations and guest-claim routes no longer invalidate anything. Retrieval/tool caches, rate limits and resumable streams are unchanged.
  - **Plan from session claims on the hot path.** `POST /api/chat` and `GET /api/search` use the new `getSessionEntitlements(userId, has)`: guest, Pro when `has({ plan })` matches a configured Pro plan key, otherwise free. There's no Clerk Backend API call per request (the `entitlements` phase was ~153 ms p50). `getBillingEntitlements` (full subscription lookup) stays for the billing, settings and memory pages.
- **P1 eager retrieval removed.** `RAG_EAGER_RETRIEVAL` was never enabled, and it only fired for English prompts (60 of 61 recent turns were Italian). Removed: route section 5b, `eager-eligibility.ts`, `test:eager`, the eager variant of `buildUserMessage`, and its preloaded-context prompt rule. The fixed-chunks regenerate path is unchanged.
- Retrieval cache entries drop the dead `answer: ""` field.

## 0.12.70

- **Free and guest turns make one retrieval call.** The 10-source cap for free/guest (0.12.68) was filled first-come by whichever parallel retrieval call finished first, so the second call did full Voyage/Pinecone work for nothing and the sources depended on a race. Non-Pro turns now get a retrieval budget of 1; an over-budget call returns before any retrieval work with "Retrieval limit reached. Answer using the sources already returned." Pro keeps 2.
- **English-only namespaces are queried once.** Only `scriptures` has Italian vectors in `lds-rag-v1`; the other 10 namespaces were still queried in both languages, so half of those Pinecone queries returned nothing by construction. The semantic fan-out and the conference-talk candidates now query non-scripture namespaces in the index language only, and scriptures in the turn's scripture language. The cross-language collapse step (`collapseCrossLanguage`) is gone, since no English/Italian pair can reach the merge anymore; `test:cross-language` keeps the scripture-language guards.

## 0.12.67

- **Suggested questions use a small model of their own.** `FOLLOW_UP_MODEL` now defaults to `nvidia/nemotron-3.5-lightning-free` (small, fast, no reasoning step, multilingual, structured output), pinned in `src/lib/chat/follow-ups.ts` instead of following `CHAT_MODEL`, so switching the chat to a pricier model doesn't make suggestions pricier. Output ceiling 300 tokens (was 600). The model reads at most the first 2500 characters of the answer (was 4000) and the call gives up after 10 seconds, in which case no suggestions are shown. `FOLLOW_UP_MODEL` still overrides it.

## 0.12.66

- **Suggested next questions after each answer.** Once an answer is finished and saved, the chat asks `POST /api/conversations/[id]/follow-ups` for up to 3 short questions the user might send next (one small model call per answer, `FOLLOW_UP_MODEL`, default `CHAT_MODEL`, written in the question's language). They are stored in the answer's `details_json.followUps`, so reopening the conversation shows them without a new call. The answer itself is never delayed.
- **Phone / tablet:** a thin scrollable row of chips appears above the composer; tapping one fills the composer, so it can be edited before sending.
- **Desktop:** the first suggestion becomes the composer placeholder; Tab fills it and Tab again cycles to the next one (Shift+Tab, and Tab while typing, work as before). A small clickable `Tab` hint next to the send button says "to use the suggestion" until the user has pressed Tab 3 times, then shows only the key.
- Suggestions are hidden while an answer is generating, after a failed turn, and while the user is typing. They are shown only for the latest answer.
- Mobile app: no change needed. The endpoint and `details.followUps` are additive (documented in `docs/MOBILE.md`).
- New check `test:follow-ups` (cleaning of the model's suggestions).

## 0.12.65

- **Mobile drawer logo shows up right away.** The sidebar loaded the 2000×2000, 1.4 MB `logo-no-bg.png` lazily and recolored it with a CSS filter, so on mobile it was missing when the drawer opened. It now uses `public/icons/logo-mark-white.png`, a pre-rendered 96×96 white silhouette (2.6 KB), loaded eagerly without the filter.
- **No focus ring on the logo when the drawer opens.** The drawer (Base UI Dialog) focused its first focusable element, the logo link, and outlined it. Initial focus now moves inside only for keyboard opens (`initialFocus`), so keyboard users keep focus in the drawer.

## 0.12.64

- **Search page redesigned like the chat.** Before the first search `/search` is centered like an empty chat: title, the same composer-style card (Enter searches, Shift+Enter adds a line), and the examples as suggestion cards. The card's toolbar has a "Sources" dropdown (per-source checkboxes), the chat's `SearchScopeToggle` for Super, a results-count dropdown (6/10/20) and a round search button. Results get a one-line summary (count · detected language · sources · translated query when it differs) instead of four stat boxes, and restyled cards (rounded, neutral links, no score gradient).
- **Removed the old "retrieval console" look:** the purple source bar, the purple icon, the `/api/search` label, the Pinecone-namespaces notice. `SettingsPanel.tsx` (only used here) and 13 unused `search.*` copy keys in `ita`/`eng`/`spa` are gone. The search loading skeleton matches the new layout.

## 0.12.63

- **One logo everywhere.** The sidebar used a temporary purple book icon; it now shows the real ChatLDS mark (`logo-no-bg.png`) as a white silhouette, like the sign-in page.
- **"ChatLDS" wordmark in Fraunces.** Loaded with `next/font` (not preloaded) and exposed as the `font-brand` utility; used in the sidebar, the top bar and the sign-in page. The rest of the UI stays in Geist.
- **No double wordmark.** On desktop the top-bar "ChatLDS" (and the new-chat icon) hide while the sidebar is open. When the sidebar closes they fade and drift in just behind its 200ms width transition instead of popping (`TOP_BAR_ENTER`; off with reduced motion).
- **Loading skeletons match the real pages.** The chat skeleton lost a leftover settings bar (four blocks under the logo that vanished on load) and the divider above the composer. `/chat` now shows the empty-chat layout (greeting, centered composer, suggestions) and `/chat/[id]` the conversation with the composer docked at the bottom. Memory, Search and Billing each get their own skeleton in their `loading.tsx`; the generic `PageLoadingSkeleton` is removed.

## 0.12.61

- **The language menu only offers languages that are translated.** French, Portuguese and German were selectable but showed the app in English, which looked like a bug. The menu (and the language toggle) now lists English, Italian and Spanish only (`SELECTABLE_UI_LANGUAGES`, derived from `UI_TEXT`). Someone who had picked French/Portuguese/German gets their device language instead, as if they had never picked. The three languages stay valid in `UiLanguage` and the API schemas, so API clients (the mobile app) are unaffected. A language becomes selectable again as soon as it has a `UI_TEXT` entry.

## 0.12.60

- **Smaller chat screen component.** `ChatInterface.tsx` goes from 1184 to about 780 lines. It keeps the `useChat` wiring, conversation creation, submit / retry / regenerate, the new-chat reset and the layout. The rest moved to `src/components/chat/interface/`:
  - `useGenerationSync.ts`: `useGenerationState` (persisted generation status, live progress, and whether a sent request is still waiting for the server's claim) and `useGenerationSync` (status polling, stream resume, claim timeout). The claim state was three refs reset together in eight places; it is now one object with `beginClaim()` / `settleClaim()` / `markTransportError()`;
  - `useMessageVersions.ts`: answer versions and the selected one, and recording a regenerated answer;
  - `useResponseStyle.ts`, `useSearchScope.ts`;
  - `SearchScopeToggle.tsx`, `ChatUsageBanner.tsx`, `ChatErrorCard.tsx`.
  - Pure rules moved to `src/lib/chat/client-lifecycle.ts` with 9 new checks in `test:chat-lifecycle`: `chatErrorKind()` (which error card to show), `assistantVersionsByPosition()`, `withRegeneratedVersion()`.
- **3 fewer lint warnings.** Stored versions for messages whose client id differs from the row id (e.g. after a resumed stream) are now derived during render instead of being copied into state by an effect. Clearing the progress when `useChat` returns to `ready` happens during render instead of in an effect. Restoring the search scope from localStorage stays in an effect (after hydration), with an explained `eslint-disable` line.

## 0.12.59

- **Smaller sidebar.** `ChatSidebar.tsx` goes from 965 to about 360 lines. It keeps navigation, the active row, and rename/delete wiring. The rest moved out:
  - `src/components/chat/sidebar/useConversationList.ts`: the conversation list (memory + localStorage cache, paging and infinite scroll, `chat:conversations-changed` / `chat:conversation-updated` events, polling while a row is generating);
  - `ConversationRow.tsx`, `RenameConversationDialog.tsx` (owns its draft/error/saving state; remounted per opening so it starts from the conversation's title), `SidebarFooter.tsx`;
  - `src/lib/chat/conversation-list.ts`: the pure list rules (page merge, upsert, age groups), now covered by 6 new checks in `test:chat-lifecycle`.
- **3 fewer lint warnings (24 left).** Following `pathname` (current path + clearing the optimistic selection) is now done during render when the path changes, instead of in two effects, so it no longer costs an extra render. Loading the cached list from localStorage stays in an effect (it can only run after hydration), with an explained `eslint-disable` line.
- Small differences: the rename field keeps its text while the dialog closes (it used to clear first), and the list hook drops the `!cacheKey` checks, which could never be true (the key is always `chat:conversations:<user or guest>`).

## 0.12.58

- **UI copy split per language.** `src/components/chat/i18n.ts` went from 1096 lines to 64: the Italian, English and Spanish copy now lives in `src/components/chat/locales/ita.ts`, `eng.ts` and `spa.ts`, and `i18n.ts` builds `UI_TEXT` from them. Imports and types are unchanged, and the resulting `UI_TEXT` is identical (checked by comparing the old and new values). Adding a language is now a new file in `locales/` plus one line in `UI_TEXT`.

## 0.12.57

- **Smaller chat route.** `src/app/api/chat/route.ts` goes from 1204 to about 940 lines. The route still runs every step in the same order; the pieces it used to spell out inline now live in `src/lib/chat/`. No API or behavior change.
  - `turn-store.ts`: the conversation generation-state writes (release the pending first turn, stale recovery, claim, mark error, complete). The "this turn still owns the generation" condition (conversation + owner + `streaming` + `activeTurnId`) was written out 5 times; it is now `ownedActiveTurn()`.
  - `turn.ts`: pure helpers (tool names, source de-dup, regenerate target and the user turn before it, usage → details, retrieval-trace event).
  - `rate-limit.ts`: the plan limiter with the guest per-IP cap, and the 429 response.
  - `cached-replay.ts`: streaming a session-answer cache hit.
- **New test:** `pnpm run test:chat-turn` (19 checks) covers the pure helpers and the cached-replay chunking. It is part of `pnpm run test`.
- `docs:guard` now treats the new `src/lib/chat/` modules as core files.

## 0.12.56

- **Lint warnings down from 36 to 27.** Only the three downgraded rules (`react-hooks/set-state-in-effect`, `react-hooks/refs`, `@next/next/no-html-link-for-pages`) still warn. Fixed without behavior changes:
  - removed unused code: the `next/image` import in `AppShell` (its only use is commented out), the `RagToolContext` import in `src/lib/rag/tools/index.ts` (still re-exported), and `LegalNav`'s unused `activePage` prop and nav-link class strings in `LegalPageLayout` (`LegalPageLayoutProps.activePage` is kept, so `/privacy-policy` is unchanged);
  - `ChatInterface` reads `feedback.reset` (a stable `useCallback`) into `resetFeedback` before the new-conversation effect, so `exhaustive-deps` sees the real dependency;
  - `@typescript-eslint/no-unused-vars` now sets `ignoreRestSiblings`, so `const { id: _id, ...rest } = item`, the way the code drops fields, is not reported.

## 0.12.55

- **ESLint skips `.vercel/`.** The Vercel CLI writes local builds and builder dependencies there (gitignored). ESLint ignores only `.gitignore`d `.next/`-style paths it is told about, so `pnpm run lint` was linting those generated files, including the `.cjs` files that triggered the 0.12.54 crash. `.vercel/**` is now in `globalIgnores`.

## 0.12.54

- **`pnpm run lint` no longer crashes on `.cjs` files.** `eslint-config-next` registers the `react-hooks` and `@next/next` plugins only for `**/*.{js,jsx,mjs,ts,tsx,mts,cts}`, but the warning overrides in `eslint.config.mjs` applied to every linted file. Any `.cjs` file in the tree (for example an untracked local one) made ESLint exit with "could not find plugin react-hooks". The overrides now use the same `files` glob.

## 0.12.53

- **Automatic checks without GitHub Actions.** Vercel now runs `pnpm run check` (typecheck + lint + all tests) before `next build`, via `buildCommand` in `vercel.json`. A preview or production deployment fails instead of shipping when a check fails, at no extra cost. Locally, `pnpm install` sets `core.hooksPath` to `.githooks/`: `pre-commit` runs `docs:guard`, `pre-push` runs `check` (`git push --no-verify` skips it once).
- **One command for the tests.** `pnpm run test` runs all seven `test:*` suites in sequence.
- **ESLint.** Added ESLint 9 with `eslint-config-next` (core-web-vitals + typescript) in `eslint.config.mjs`, run with `pnpm run lint`. Next 16 removed `next lint`, so the project had no linter. The existing code has 36 warnings and no errors. Three rules are warnings for now because the current code breaks them: `react-hooks/set-state-in-effect` (14), `react-hooks/refs` (11), and `@next/next/no-html-link-for-pages` (the two plain `<a href="/sign-in">` Log in links). Fixing them changes UI behavior, so it is a separate change.

## 0.12.52

- **The sign-in/sign-up form no longer pops in late.** Clerk's form only renders once clerk-js loads in the browser, so it appeared after the rest of the page and pushed the guest link down. `AuthShell` now shows a form-shaped skeleton while Clerk loads (`<ClerkLoading>`) and fades the real form in (`<ClerkLoaded>`).
- **Guests see that Search, Memory and Billing need an account.** For signed-out visitors, the three sidebar buttons show a small lock. Tapping one no longer loads the page only to be sent to sign-in, which briefly showed the page's loading skeleton. Instead, a card opens with a one-line reason and a "Sign up free" button that goes to `/sign-up`. The card is a Base UI `Popover` (`FeatureGate` in `src/components/ui/feature-gate.tsx`; generic, so a Pro-only button can reuse it with `href="/billing"`), with copy in `UI_TEXT[lang].sidebar.guestLocked`. The chat's other links for guests already pointed at `/sign-up`.
- **Auth checks moved out of the proxy.** Clerk 7.9 deprecates `createRouteMatcher` (it logged a warning on every start) and recommends checking auth where the data is read. `src/proxy.ts` now does no auth checks. It still claims guest chats after sign-in, and it hands out the guest cookie on the guest routes, now using a plain path check (`GUEST_PATHS`). The API routes already checked auth themselves (`getViewer()`/`auth()`). The Search, Memory and Billing pages now call `auth.protect()`. Search had no check of its own before. Memory and Billing used to redirect to a bare `/sign-in`; now they keep the return URL. Behaviour changes for signed-out visitors: those pages redirect after streaming starts (Next inserts the redirect under the route's `loading.tsx`) instead of with an HTTP 307. `/api/memory` and `/api/search` return 401 instead of redirecting to sign-in, and unknown paths show the 404 page. `/` no longer sets the guest cookie; `next.config.ts` redirects it to `/chat`, which does.

## 0.12.51

- **The app's default language comes from the device too.** Until the user picks a language, `LanguageProvider` now uses the device language (`navigator.languages`) instead of always Italian, and so does the PWA install prompt. Detection is the same `pickLanguage()` (`src/components/chat/i18n.ts`) the auth pages use, so a device gets the same language before and after login. The auto-pick isn't saved, so it keeps following the device until the user chooses one, which is saved as before (`chat:language`). Leaving the app now restores `<html lang>` to its server-rendered value rather than a hardcoded `"it"`.
- **Sign-in and sign-up follow the device language.** There is no language picker before login, so the root layout now reads `Accept-Language` (`deviceLanguage()` in `AuthShell.tsx`). It takes the first language the app has copy for (Italian, English, Spanish), falling back to English, and uses it for all Clerk text (`@clerk/localizations`: `itIT`/`enUS`/`esES`, including labels, errors, and verification steps), our start-screen titles, the guest link, the privacy note, and D&C 88:118 (official wording per language). `<html lang>` gets the same language on SSR. The auth copy lives in `UI_TEXT[lang].auth` (`src/components/chat/i18n.ts`). `UI_LANGUAGE_BCP47` moved to `src/lib/types.ts` so server code can import it. Clerk is upgraded from `@clerk/nextjs` 7.4.1 to 7.9.5 (same major), so it shares one `@clerk/shared` (4.34) with `@clerk/localizations` 4.18.0. With mismatched `@clerk/shared` versions the localization types don't typecheck, so bump the two packages together. Side effects: the root layout reading headers makes the previously static routes (`/sign-in`, `/sign-up`, `/privacy-policy`) render per request, and the in-app Clerk `UserButton` menu also follows the device language.

## 0.12.50

- **ChatLDS sign-in and sign-up pages.** `/sign-in` and `/sign-up` no longer show Clerk's default card. The new layout is a full-height split: on the left, the logo in white over animated lines in the logo's teal-to-purple (adapted from 21st.dev's hirael login-03, in plain CSS) and D&C 88:118; on the right, the form. Below `lg`, only the form shows, with the logo on top. The form is still Clerk's `<SignIn/>`/`<SignUp/>`, so every flow keeps working (Google, password, email code, reset, sign-up verification, captcha). `appearance.elements` restyles each piece to match the app's Input and Button: serif step titles, and no Clerk card, logo, gradient, or grey footer. To make those classes win, `ClerkProvider` sets `cssLayerName: "clerk"` and `globals.css` declares `@layer theme, base, clerk, components, utilities`. This also applies to other Clerk components. New start-screen copy comes via `localization` ("Welcome back." / "Create your account."). Both pages add "Continue as a guest" (to `/chat`) and a Privacy Policy note. English only for now.
- **Sign-out lands on `/sign-in`.** `ClerkProvider` sets `afterSignOutUrl="/sign-in"`. Previously sign-out went to `/`, which could hang on a blank screen.
- **Privacy Policy is public.** `/privacy-policy` is now on the proxy's public routes. Signed-out visitors, including from the new auth pages' link, see it instead of being sent to `/sign-in`.
- **`/` is a config redirect.** Two pages (`src/app/page.tsx` and `src/app/(app)/page.tsx`) both claimed `/` and only called `redirect("/chat")`. Both are deleted. `next.config.ts` now redirects `/` → `/chat` (307) before anything renders.

## 0.12.49

- **More room for the answer on phones.** The disclaimer under the composer is now one line ("AI can make mistakes. Always check official LDS sources."), down from three. Below `sm`, the guest/usage banner collapses to one row (e.g. "Ancora 4 messaggi senza account"). For guests the banner's "Sign up free" is now the only Sign-up CTA. The top bar drops its Sign up button and shows only Log in, now on every viewport (it was hidden below `sm`). The sidebar footer swaps its Sign up button for Log in too. Desktop keeps the full two-line banner.
- **Bigger touch targets on mobile.** Below `md`: answer toolbar buttons grow from 28px to 36px, the send button from 32px to 36px, and the "N sources" toggle to 36px tall. Feedback follow-up buttons grow from 20px/10px text to 32px/12px text. The onboarding tour's close, skip, back, and next buttons get larger hit areas. Desktop sizes are unchanged.
- **No more hover-only info on touch.** Tapping the locked Super pill now opens its sign-up explanation instead of doing nothing. The scripture-coverage chip expands to the full book list on tap, replacing a hover tooltip. The source rail's scroll arrows are hidden on touch screens, where they covered card content and swiping already works. The ASCII `<- ->` hint is gone.
- **Clearer guest copy.** Guest banners and the quota error no longer say "free messages", which made signing up sound paid. They now say the messages are what you get *without an account*, and that a free account unlocks many more messages and saves chats (Italian, English, Spanish).
- **Mobile reading and first-visit polish.** Chat messages are 16px below `md` (14px on desktop). The first suggestion card no longer sits flush against the screen edge (`scroll-px-4`). The PWA install prompt moved from `bottom-20`, where it covered the composer, to just under the top bar, and its close button has a larger hit area. It is also localized (Italian, English, Spanish) from the stored UI language instead of hardcoded Italian.
- **Balanced answers are shorter; long study answers moved to In depth.** The `balanced` style now asks for a direct answer plus the two or three key points (about 2–4 short paragraphs), with no extended history, cross-source analysis, or open questions. `scholar` ("Approfondito" / "In depth" / "A fondo") now explicitly welcomes length and absorbs the scriptural-reasoning, historical-context, and cross-source guidance. Picker descriptions are updated (Italian, English, Spanish).
- **Guest banner disappears right after login.** `BillingProvider` fetched the plan only on mount, and Clerk signs in without a reload, so the "Registrati" banner stayed until a refresh. It now refetches whenever the Clerk `userId` changes (sign-in or sign-out).

## 0.12.48

- **Soft focus state is now the default for text fields.** `ui/input`, `ui/textarea`, `ui/select`, and `ui/input-group` swap the 3px `ring-ring/50` + `border-ring` focus treatment for a slightly lighter border (`border-foreground/20`) and a faint 3px halo (`ring-foreground/6`). The composer drops its one-off override. Buttons and badges keep the stronger keyboard-focus ring for accessibility.

## 0.12.47

- **Softer composer focus state.** The chat input no longer shows the input-group's thick 3px focus ring. On focus, the rounded card's border lightens slightly and a faint 3px halo appears, with a smooth border/shadow transition.

## 0.12.46

- **Retry without duplicate questions.** "Try again" on a failed answer no longer drops the question locally and resends it as a new message. It reads the conversation's tail. If the unanswered question is already stored, it resends with that row's `persistedUserMessageId` so `/api/chat` reuses the row, the same retry contract the mobile app uses. Otherwise it resubmits and the server stores it once. No API change.

## 0.12.45

- **Visible, friendly chat errors.** A failed answer no longer fails silently. An inline card under the last message says what happened in plain words: a temporary problem on our side, offline, a reply already in progress, or out of messages. It offers the matching action: "Try again", which resends the unanswered question, or Sign up / View Pro when the quota is used up. The card shows for transport and stream errors and for generations the server-claim check marks as failed. Italian, English, and Spanish copy.

## 0.12.44

- **ChatGPT-style chat layout and a clearer response-style picker.** A new chat now centers the composer, with the greeting above it and three suggestion cards below it (a swipeable row on mobile). The composer is a single rounded card. It holds the response-style pill, the Super pill (amber when active, locked with a sign-up tooltip for guests), and a round send button. The desktop sidebar starts collapsed each visit. A unified top bar on every viewport has a sidebar toggle, new chat, the wordmark, and language, plus Log in / Sign up for guests. The sidebar header has a collapse button, and its language toggle moved to the top bar. The response-style picker is rebuilt as an icon + label pill. It opens a titled menu that explains what the setting does, each style has an icon and a plain-language description, and an explicit "Use for new chats" checkbox replaces the per-row star. The onboarding tour opens the sidebar for its sidebar steps on desktop too.

## 0.12.43

- **Guest access without login.** Signed-out visitors can now chat at `/chat` instead of hitting the sign-in wall. The proxy issues a random httpOnly `chatlds_guest` cookie and guests are stored as `guest:<uuid>` owners, so the existing conversation, cache, and ownership code works unchanged. A new `guest` plan allows 5 chat requests per rolling 30 days (plus a 4× per-IP cap). The chat banner tracks "N of 5 free messages left" with a Sign-up CTA, and the sidebar shows Sign up in place of the account button. Guests can't use the Super search scope: the toggle is locked with a sign-up tooltip, and the chat route clamps guest sources to the standard set. Guests get no long-term memory. After sign-in/up, their guest conversations and feedback move to the real account. Search, Memory, Billing, and voice still require sign-in. The mobile app is unaffected (it always authenticates with a bearer token). New check: `pnpm run test:guest`.

## 0.12.42

- **Mobile app: commit to Expo / React Native and scaffold the M1 slice.** Rewrote `docs/MOBILE_APP_PLAN.md`, superseding the Capacitor/WebView draft. A native client feels like ChatGPT's app only if it *is* native, the WebView's "reuse the React UI" saving was illusory (the Next.js Server Components + Route Handlers can't lift into a static SPA), and Expo removes the draft's hardest gate (native `fetch` needs no CORS) while making Clerk auth turnkey. The backend is unchanged: the native client speaks the existing API over a Clerk **bearer** token (`POST /api/conversations` → `POST /api/chat`, AI SDK v6 UI Message Stream). The client lives in the sibling repo `chatlds-mobile/` (Expo SDK 54, pinned to match store Expo Go), scaffolded with a working vertical slice: email/password sign-in + one authenticated streamed chat turn. `PROJECT_INFO.md` mobile-direction notes updated to match.

## 0.12.41

- **Migrate the app from npm to pnpm without changing the Vercel build contract.** The repository now pins pnpm 10.34.5 through `packageManager`, commits a format-9 `pnpm-lock.yaml`, records the dependency build-script allowlist in `pnpm-workspace.yaml`, and removes `package-lock.json` so Vercel auto-detects pnpm 10. Local, agent, test, and runbook commands now use pnpm; CI-style installs use `--frozen-lockfile` to fail on dependency drift.

## 0.12.40

- **Clear response-style picker states.** Opening the response-style menu no longer makes its first programmatically focused row look hovered when it is not selected. Pointer hover now owns the hover surface and text treatment, keyboard navigation retains a separate visible focus ring, and the active style has a persistent indigo tint and inset border in addition to its check icon.

## 0.12.39

- **Spanish UI translations.** Selecting Español now localizes the complete interface, including chat, Search, Billing, Memory, source labels, loading feedback, and onboarding. Italian, English, and Spanish have authored UI copy; French, Portuguese, and German continue to fall back to English.

## 0.12.38

- **Responsive Search navigation.** Search now uses the same immediate app-shell loading overlay, hover/focus route prefetching, and App Router `loading.tsx` skeleton as Memory and Billing, so first-time navigation receives immediate visual feedback.

## 0.12.37

- **Responsive Memory and Billing navigation.** Sidebar navigation now acknowledges route changes immediately with a lightweight overlay, manually prefetches Memory and Billing on hover or focus, and uses dedicated App Router `loading.tsx` skeletons while their authenticated server data resolves. This also masks first-visit development compilation delays without changing the existing chat-history loading skeleton.

## 0.12.36

- **Billing refreshes only after real chat completions.** Opening or switching between saved chat histories no longer calls `/api/billing/subscription` merely because `ChatInterface` mounted in the ready state. The shared billing overview now refreshes from AI SDK's successful `onFinish` lifecycle callback, preserving up-to-date usage after generated responses without history-navigation traffic.

## 0.12.35

- **Visible Pro account badge.** The desktop and mobile sidebar account row now shows an Instagram-style plan flag beside the account avatar: a warm gold, checked `Pro` badge.The footer keeps the account, plan, language, memory, and billing controls on one line without displaying the user's name. The plan badge uses the shared app tooltip and has no visible border. A shared app-level billing context supplies the badge and existing chat usage warnings with one deduplicated, order-safe request. The badge opens `/billing`; Clerk's checkout-complete and subscription-cancel callbacks bypass the short-lived entitlement cache so a changed plan appears immediately without refreshing on ordinary window focus. While the plan is loading or Clerk billing is unavailable, a skeleton is shown instead

## 0.12.34

- **Composer focus waits for the new-chat screen.** Removed the serialized `autoFocus` attribute that could open the mobile keyboard while the route loading UI was still visible. Mount-driven new-chat focus now runs after `ChatInterface` has painted, while an explicit New Chat action closes the mobile drawer and synchronously commits the blank-chat state before focusing inside the initiating gesture. The keyboard therefore opens over the ready composer instead of the previous conversation or loading skeleton.

## 0.12.33

- **Context-aware mobile composer autofocus.** Empty new chats now autofocus the composer on touch devices as well as desktop, matching the composition-first behavior users expect from dedicated chat apps. Existing conversations still avoid opening the mobile keyboard on load, while fine-pointer devices retain desktop autofocus. Clicking a New Chat control also focuses synchronously inside the initiating gesture for mobile WebKit. A pending first-run onboarding tour suppresses new-chat autofocus so its callout is not covered by the keyboard. The condition is derived from request-stable props, keeping the serialized `autoFocus` attribute hydration-safe, and is covered by the chat lifecycle regression suite.

## 0.12.32

- **Next.js stable patch upgrade.** Upgraded Next.js and its platform SWC packages from the previously resolved `16.2.6` to stable `16.2.10`. React remains pinned at compatible `19.2.4`; Turbopack remains the default for both `next dev` and `next build`. This patch release required no codemod or configuration migration.

## 0.12.31

- **Mobile app architecture decision.** Capacitor 8 is the preferred path only for a packaged local mobile client that talks to the existing Next.js deployment as its authenticated backend; the current server-rendered app will not be shipped through Capacitor's development-only remote `server.url`. `docs/MOBILE_APP_PLAN.md` records the client/API/auth, streaming, billing, deep-link, native-value, and store-readiness gates before the native projects are scaffolded.
- **Mobile review corrections.** The UI-language effect now restores the root layout's Italian SSR default when the app layout unmounts, so client navigation to auth/public routes cannot inherit a stale language. The package lockfile version is also synchronized with `package.json`.

## 0.12.30

- **Billing reset date respects all six UI languages.** `BillingPageClient` derived its `Intl.DateTimeFormat` locale from `language === "ita" ? "it-IT" : "en-US"`, so French, Spanish, Portuguese, and German users saw the period-end date as `Jul 15` instead of `15 juil.` / `15 jul` / `15 de jul.` / `15. Juli` — the same two-language assumption behind the 0.12.29 `<html lang>` bug. It now reuses the `UI_LANGUAGE_BCP47` map added in 0.12.29 (exported from `language-context.tsx`), which is the single place UI languages map to ISO 639-1. No change for existing users: `Intl` resolves the bare `it` / `en` subtags to output identical to `it-IT` / `en-US` for this format. `locale` feeds only the short date here — no currency or number formatting was affected.

## 0.12.29

- **Mobile accessibility sweep.** Four WCAG fixes in the UI layer; no API, retrieval, or data-model change.
  - *Pinch-zoom restored* (`src/app/layout.tsx`). The viewport dropped `maximumScale: 1` / `userScalable: false`, which failed WCAG 1.4.4 (Resize Text, AA) — Android Chrome honors the lock, so anyone who needed to zoom could not. Unlocking zoom exposed a coupled bug: the composer's `text-[15px]` was overriding the codebase-wide `text-base md:text-sm` input convention (`ui/textarea.tsx`, reached via `PromptInputTextarea` → `InputGroupTextarea` → `Textarea`) down to 15px on mobile, and iOS Safari zooms the viewport when focusing any input under 16px. The lock had been masking it. The composer is now `text-base md:text-[15px]` — 16px on mobile, the intended 15px on desktop. It was the only override; the feedback, search, and sidebar-rename inputs already inherit the safe default.
  - *Screen readers announce the right language* (`src/components/chat/language-context.tsx`). `<html lang>` was hardcoded to `it` while the UI ships six languages, failing WCAG 3.1.1 (Language of Page, A) — VoiceOver/TalkBack read English, Spanish, and German answers with an Italian voice. `LanguageProvider` now syncs `document.documentElement.lang` from the stored preference through a new `UI_LANGUAGE_BCP47` map. The root layout keeps `lang="it"` as the SSR seed, matching the provider's default state.
  - *Orientation unlocked* (`src/app/manifest.ts`). Dropped `orientation: "portrait-primary"`, which failed WCAG 1.3.4 (Orientation, AA) for devices fixed in landscape on a mount.
  - *No keyboard on load* (`src/components/chat/ChatInterface.tsx`). The composer's unconditional `autoFocus` opened the on-screen keyboard on every mobile load, burying the conversation before it could be read. Focus is now driven by a mount effect gated on `(pointer: fine)` through a ref on `PromptInputTextarea`. Deliberately **not** a conditional `autoFocus` prop: React serializes `autoFocus` into SSR HTML (`renderToStaticMarkup` emits `autofocus=""`), so a client-only condition renders the attribute on the client but not the server — desyncing hydration and leaving desktop autofocus dependent on whether React re-fires focus during hydrate. The effect sidesteps both.

## 0.12.28

- **Monthly and annual Clerk Billing checkout.** The billing page now lets users choose the monthly or annual Pro billing period before opening Clerk Checkout. The existing Clerk plan ID and entitlement flow are unchanged.

## 0.12.27

- **Navigation-safe chat generation.** A new conversation is now created on the first non-empty submit — not when the sidebar or `/chat` opens — and `POST /api/conversations` atomically persists the conversation plus the first user message (`title`, `initialMessage`) before returning `initialMessageId`. The row is immediately visible as pending (`generation_status=streaming`, no active turn yet), so changing route in the pre-claim window still shows in-progress work. `POST /api/chat` accepts only that current tail user row, avoiding duplicate writes and preventing an old identical message id from being replayed.
- **Persisted generation ownership and recovery.** Migration `0010_sad_pestilence.sql` adds `generation_status`, `active_turn_id`, `active_stream_id`, and `generation_started_at`. The chat request atomically converts the pending first turn (or an idle existing conversation) into a uniquely owned generation before user/cache writes; concurrent generation is rejected, completion/error writes are turn-scoped, and stale recovery uses compare-and-set so it cannot clear a replacement turn. An unclaimed first turn is recovered after 30 seconds; a claimed generation after four minutes.
- **Resume or poll after navigation.** With Upstash REST configured, `resumable-stream/generic` stores the SSE producer and `GET /api/chat/[id]/stream` resumes it after returning to the conversation. Without Redis stream resume, the server still consumes the generation after the browser disconnects and the UI polls `GET /api/conversations/[id]?status=1`; the sidebar shows and polls a spinner while preserving already-loaded pagination. Client failures have bounded recovery, a failed pre-create restores the draft, multi-turn pending state stays visible, and the composer uses a non-interactive progress indicator instead of a false local Stop. Generation remains bounded by the 180-second route limit and is not a durable background job: a server crash or deployment can still interrupt it. Added the pure `test:chat-lifecycle` regression suite.

## 0.12.26

- **Decompose `ChatInterface` (no behavior change).** The 1350-line component is split along the seams the old `//TODO` flagged (now resolved and removed): the per-message render (toolbar, feedback panels, sources, version nav, pending indicators) moves to a new `ChatMessage` component; the feedback state machine (7 state atoms, the follow-up auto-dismiss timer, the submit handler, and the reset used on "new conversation") moves to a `useMessageFeedback` hook; shared pure helpers and the `ToolActivityIndicator`/`PendingIndicator` presentational components move to `chat-utils.tsx` so both the parent and `ChatMessage` import them without a cycle. `ChatInterface` keeps orchestration only (chat transport, conversation lifecycle, billing/usage, regeneration, composer). A dead commented-out "tools used" badge block is deleted. Sources/details panels were already separate components, so that half of the old TODO was already done.

## 0.12.25

- **Move chat search-scope and response-style controls into the composer; drop manual per-source selection.** The top `SettingsPanel` bar is gone from chat (it stays on the `/search` console as a debugging filter). `ChatInterface` replaces its `sources` state with a `searchScope: "standard" | "super"` toggle and derives the request `sources` from it — `Standard` → `ALL_SOURCES` (every normally-visible namespace, so the assistant can narrow within it), `Super` → `SUPER_SOURCES` (all namespaces). The API contract is unchanged (still `sources: SourceType[]`), and `semantic_search` already ceilings the model's `sources` override to what the UI sends, so no "agent picks sources" classifier was added. Scope persists to `localStorage` under `chat:search-scope` (the old `chat:sources` key is dropped, not migrated — an existing Super preference resets once). A new composer footer (`PromptInputFooter`) holds the reused `ResponseStylePicker`, an inline amber `Super` toggle (`ZapIcon`, Standard/Super tooltip), and the send button — language is out of scope for the composer. The desktop `LanguageToggle` (orphaned when the settings bar was removed) moves to the `ChatSidebar` footer beside the memory/billing icons as a new globe-only `iconOnly` variant (transparent native `<select>` over the icon); it's `hidden md:flex` so it doesn't duplicate the mobile top-bar one, and the footer's account label is trimmed to first name only (no surname). Onboarding drops the `source-toggles` step (id, `ONBOARDING_STEPS`, `REPLAY_READY_SELECTORS`, and IT/EN copy); `super-toggle` and `response-style` now anchor to the composer controls.

## 0.12.24

- **Bound RAG context, retrieval loops, and language overhead.** The default source cap drops from 120 to 50 and now applies when unique chunks enter the shared tool context. Duplicate chunks are not re-sent. A turn gets one retrieval round with at most two executions; `prepareStep` then disables retrieval tools, optionally permits citation verification, and forces the final answer, with `stepCountIs(4)` as an emergency ceiling. Final-only steps explicitly prohibit tool/XML/DSML output, and fixed-chunk regeneration starts with tools disabled. Language decisions move into the main model's existing step: it infers answer language from the original message, emits corpus-language semantic/conference arguments, and selects `"eng"` or `"ita"` for every scripture-producing tool. TinyLD no longer controls answer or scripture language. A request-scoped lock enforces one scripture language across all tools; semantic fan-out, related expansion, cache keys, and post-cache filtering preserve it, and production retrieval no longer falls back to the other scripture language. Scripture source cards therefore cannot mix English and Italian. Dedicated routing is off by default and remains available only via `RAG_LANGUAGE_ROUTING=true`. The nested claim-support audit is also opt-in (`RAG_CLAIM_SUPPORT_AUDIT=true`, `CITATION_AUDIT_MODEL` defaulting to `openai/gpt-5.4-mini`); deterministic citation-index validation stays on, structurally valid results no longer provoke another search when auditing is disabled, and expected AI SDK no-output failures no longer emit a full stack trace. Both behavior flags participate in cache signatures.

## 0.12.23

- **Collapse cross-language duplicate sources in topical retrieval.** The bilingual index holds every passage in each corpus language, and the topical fan-out (`retrieve`, `src/lib/rag/retriever.ts`) queries all `retrievalLanguages` and kept both copies — so a vague Italian prompt returned e.g. *Exodus 18* (eng) **and** *Esodo 18* (ita) as two separate cards. `mergeChunks` only dedupes by exact id, which never matches across languages, so every verse counted twice, doubling the source count and spending half the top-k budget on redundant translations. New `collapseCrossLanguage()` groups chunks by their language-invariant id (namespace + slug/chapter/verse, dropping the language segment) and keeps one per group — the answer-language copy, at the group's best score so its rank is preserved. Applied right after `mergeChunks`, before rerank/diversify/slice, so the returned top-k holds distinct content. Passages indexed in only one language, or chunked into different verse ranges across languages, have no partner and pass through unchanged. New `test:cross-language` regression (7 checks).

## 0.12.22

- **Manual memory refresh is now Pro-only.** `POST /api/memory` resolves Clerk billing entitlements and returns `403 { upgradeUrl: "/billing" }` for free users, stopping the "Aggiorna" spam at the source. Free-tier memory still updates automatically via the cron job — only the manual trigger is gated. On the Memory page the refresh button renders locked for free users: a `LockIcon`, reduced opacity, and a hover tooltip (`refreshLocked`, IT/EN) explaining it's a Pro feature; clicking routes to `/billing`. Groundwork for the future paid "edit/update memory manually" feature.

## 0.12.21

- **First-visit onboarding tutorial (issue #12).** A lightweight, anchored guided tour introduces the main features (ask & search, Super mode, response styles, sources/citations/tags, memory & personalization, conversation controls) to new authenticated users. Built on the already-present `@base-ui/react/popover` (no tour library) and `@vercel/analytics` for events — no new dependencies.
  - **Spotlight presentation:** each anchored step dims and blurs the rest of the interface, leaves a padded cutout around the exact interactive control, adds a high-contrast focus ring, and connects the callout to that control with an arrow. Desktop uses the already-visible persistent sidebar without changing its state. Mobile sidebar steps temporarily open the drawer, make it non-modal so the external tour controls remain interactive, and wait for its slide transition before measuring the target. The final conversation step highlights the New Chat/search controls together with the conversation-history region.
  - **Server-side, cross-device state** reuses `rag_user_settings`: two new columns, `onboarding_status` (`pending`|`completed`|`skipped`) and `onboarding_step` (resume point), read/written through the existing `GET/PUT /api/settings` (now accepts partial updates). A terminal status is never reset to `pending`, so a returning user is not re-interrupted (migration `0009_sticky_greymalkin.sql`).
  - **Auto-starts only for a `pending` user on a `/chat` route**; inert elsewhere. Anchors resolve to the **visible** `data-tour` element (the hidden desktop sidebar is skipped on mobile via `getClientRects` + viewport intersection, `scrollIntoView` when offscreen). Sidebar-only steps open the mobile drawer (`onboarding:set-sidebar` → `AppShell`) and resolve after a render frame; a missing anchor (e.g. sources on first visit) falls back to a centered callout rather than blocking chat.
  - **Controls** Skip / Back / Next / Finish + step counter; a permanent **Replay tutorial** action lives inside Clerk's `UserButton` menu. When invoked outside chat it navigates to `/chat` and waits until the composer, source controls, Super toggle, and response-style anchors are mounted before calculating the tour, preventing partial or misaligned replay during route hydration. Replay is local and non-destructive (never downgrades persisted status). Terminal writes are a single awaited atomic `PUT` (Skip → `{skipped, currentStep}`, Finish → `{completed, finalStep}`) with the debounce cancelled; a failed write keeps the callout open and surfaces an error instead of silently completing.
  - **Accessibility:** non-modal callouts with manual focus management (focus moves into the popup, `Esc` skips), and `prefers-reduced-motion` honored for transitions and scroll. Copy is authored in Italian and English; other UI languages inherit English via the existing `uiText()` fallback (full FR/ES/PT/DE translations out of scope).
  - **Tests:** pure tour logic extracted to `src/lib/onboarding/steps.ts` and covered by `test:onboarding` (auto-start gating, replay-from-zero, language fallback, anchor skip/fallback, drawer-gated sidebar resolution, step clamping, status coercion — 31 checks). DOM/focus behavior verified manually.

## 0.12.20

- **Answer-language detection: dominance fallback for clear multi-word prompts.** `detectPromptLanguage()` returned `und` for genuine but proper-noun/number-heavy prompts that tinyld scores below 0.9 — e.g. "can you help me understand better John 3?" (en@0.15) — which let an earlier Italian turn's history drive the model to answer in the wrong language. It now accepts the top language below 0.9 when a **conservative dominance fallback** holds: a calibrated **minimum top confidence** (`>= 0.08`) **and** ≥ 4 words **and** an insignificant 2nd-ranked language (`< 0.15`). The min-confidence floor is essential — word count + low secondary alone would also accept a string of foreign-looking proper names that tinyld classifies near-randomly with no rival (e.g. "Gideon Teancum Pahoran Moroni Lehi" → Latin@0.039); the floor keeps those `und` while preserving genuine prompts dragged down by proper nouns + numbers (en@0.145, German@0.100). This keeps all known holes closed — short greetings (≤ 3 words), mixed-language instructions ("Rispondi in italiano: <English>" → en@0.73 but 2nd it@0.27), and weak proper-name classifications all return `und`. The 0.9 high-confidence path is unchanged. Answer-language and retrieval-query translation remain independent (this only affects the answer-language hint + scripture-language preference). New `test:language-policy` regressions: English/German/Italian scripture questions, greetings, short references, mixed-language instructions, and proper-name negatives (Latin/Indonesian @0.039–0.073).

## 0.12.19

- **Multilingual scripture cross-references.** A direct Italian passage lookup now includes its related **Italian** scripture chunks instead of none. The cross-reference graph stores edges as English ids, so `expandRelatedContext` localizes each scripture ref to the passage language by rewriting the id's language segment (`localizeScriptureId`: `scriptures:eng:<slug>:… → scriptures:ita:…` — pure canonical-slug remap, no LLM) and fetching by id. A ref whose exact verse-range chunk doesn't exist in the target language (the two languages chunked the same verses differently) is recovered by `fetchLocalizedScriptureRefs` — list that book+chapter in the target language by id prefix, keep chunks whose verse range overlaps (canonical slug+chapter resolution, still no LLM). `filterRelatedToLanguage` then drops anything still cross-language (English-only study helps). The requested passage stays pinned first; the related set is re-capped to `RELATED_CONTEXT_CAP` (exact-id matches first). English lookups unchanged (localize eng→eng is a no-op, all exact ids resolve), as is `semantic_search`. The scripture tool expands/filters on the passage's actual language (matters in the fallback case where the requested language lacked the passage); cache shape `v3 → v5`. Eval `Giovanni 3` / `Giovanni 3:16` now return Italian passage + Italian cross-refs (n 3→27 / 1→15), all-Italian and passage-first; `giovanni-3-16` floor raised to `minResults: 2`. Follow-up to PR #9; `/api/search` migration remains separate.

## 0.12.18

- **Phase C corrections.** Two issues found in live tool testing of the Phase C lazy-translation work, plus permanent eval coverage.
  - **Aggregate `search_conference_talks` routing telemetry.** The tool can route two fields (free-text query + title) but recorded only the query's routing. New `aggregateRoutingTelemetry()` folds all resolutions into one event: `routingMs` summed, `translated` / `routingFallbackUsed` OR'd, distinct `routingModel`(s) comma-joined, and a new `routingCalls` count of model-invoking resolutions (0 = all local fast-path). `semantic_search` uses the same helper (single resolution). `RetrievalToolEvent` / `ChatProgressData` gain `routingCalls`.
  - **Single-language direct-passage contract.** Italian direct passage lookup returned the Italian passage but appended **English** graph cross-references (the graph's `related_ids` are projected onto English chunks only). `lookup_scripture_passage` now filters related context to the passage's actual language (`filterRelatedToLanguage`), so a direct lookup is never mixed-language; the requested passage stays pinned first. The passage itself still prefers the requested `scriptureLanguage` and falls back to the other indexed language only when that language lacks it (related then follows the fallback language). Cache shape version bumped `v2 → v3`. The eval scripture mirror applies the same filter so it reflects tool behavior.
  - **Permanent eval fixtures + first-result assertion.** Added `Giovanni 3` / `Giovanni 3:16` / `John 3` / `John 3:16` to the golden set with a new `expectFirstRefAnyOf` structural check (the requested book/passage must rank **first**) alongside `expectScriptureLanguage` (Giovanni → Italian, John → English). New `1st` column in the eval table. The eval scripture mirror now also replicates the tool's strict slug+chapter passage pin (the old skip-NOTE rationale — Italian `canonicalBook` — was outdated; the filter has always been slug-based), so the fixtures verify real tool behavior. Full eval: **98/98 structural checks pass**.
  - `typecheck` + `test:routing` (9/9) + `test:eager` (30/30) + `test:language-policy` (50 checks, incl. telemetry aggregation) clean.

## 0.12.17

- **Tool-specific language routing — Phase C (lazy per-tool translation + prompt-preferred scripture language).** Third step of `docs/TOOL_SPECIFIC_LANGUAGE_ROUTING_PLAN.md`. Translation now happens inside the English-corpus tools, only when a cross-language query is actually retrieved.
  - **`semantic_search` translates lazily.** It accepts the query in the model's natural language and resolves it to the corpus language inside `execute()` via the request-scoped `createRetrievalQueryResolver()` (created in the route, passed into the tools). The resolved English query drives the cache key, embeddings, Pinecone, rerank, and returned `query` metadata, so English semantic retrieval (local same-language fast path → no LLM call) is byte-identical to before; a cross-language query translates once and is memoized across repeats.
  - **`search_conference_talks` translates the searchable text only.** Free-text query + optional title are resolved to the corpus language before inference/matching; speaker and year are structured constraints and pass through untranslated. Deterministic full-talk completion and not-found behavior are unchanged.
  - **`lookup_scripture_passage` prefers the prompt's scripture language and never translates.** The tool now takes a `scriptureLanguage` (derived in the route from `detectPromptLanguage().scriptureLanguage`, falling back to the corpus language) independent of the semantic index language — fixing the contract mismatch where Italian scripture requests preferred English. References are matched by language-invariant slugs (no translation); the retriever queries the preferred language first and falls back to the other indexed language only if the passage is absent; the cache is keyed by reference + preferred language. So Italian `Giovanni 3:16` → Italian chunks first, English `John 3:16` → English chunks, with no routing-model call on the scripture path.
  - **Retrieval-cache ownership fixed.** The route no longer overwrites a retrieval-cache entry with the final answer. That write keyed on the original question and, now that the tool keys on the *translated* query, would have left two divergent entries; the `answer` field was never read anyway. Each tool is now the sole owner of its canonical retrieval key; repeat answers are still served by the separate session answer cache.
  - **Tool-local routing telemetry.** `RetrievalToolEvent` / `ChatProgressData` gain optional `routingMs` / `translated` / `inputLanguageCode` / `retrievalLanguage` / `routingModel` / `routingFallbackUsed`, emitted by the translating tools and folded into the persisted retrieval trace (absent for `lookup_scripture_passage`). The global `RetrievalTrace.searchQuery` is gone (translation is per-tool).
  - **Unchanged:** `citation_verifier` (no routing), `/api/search` (still global translation via `CHAT_MODEL` — its migration to `RAG_ROUTING_MODEL` + scripture-language preference is the Phase D follow-up, contract preserved), all gates, citations, source ordering, and payload shapes. `typecheck` + `test:routing` (9/9) + `test:eager` (30/30) + `test:language-policy` (42 checks) clean. Cross-language *chunk-content* assertions (Italian scripture chunks, ranking parity) are exercised by `npm run eval` against live Pinecone in Phase D.

## 0.12.16

- **Phase B correction: confidence-gate `detectPromptLanguage()`.** The local detector previously trusted `tinyld`'s top guess unconditionally, which produced **wrong** explicit answer-language instructions on short input — "Hello" → Italian (0.20), "Grazie" → Polish (0.17), "Ciao, come stai?" → Italian (0.09). It now asserts a concrete language only when `accuracy >= 0.9` and returns `und` otherwise (no name, no `scriptureLanguage`). `tinyld`'s accuracy is sharply bimodal on prompt-length text — confident single-language prompts score ~1.0 while greetings, wrong guesses, and **mixed-language instructions** ("Rispondi in italiano: <English>" → en@0.76) all sit ≤ ~0.76 — so 0.9 cleanly keeps only the confident cluster. `und` is safe: the generation model naturally matches the original prompt. Confident prompts (e.g. Italian `Giovanni 3:16` → `ita` scripture, English `What is faith?` → `en`) are unaffected; English `John 3:16` → `und` → English scripture fallback at the tool. New regression table in `test:language-policy` covers greetings, mixed-language instructions, and Italian/English scripture references.

## 0.12.15

- **Tool-specific language routing — Phase B (remove global chat translation; tools unchanged).** Second step of `docs/TOOL_SPECIFIC_LANGUAGE_ROUTING_PLAN.md`. `POST /api/chat` no longer issues a per-turn routing/translation LLM call.
  - **No global `routeQueryLanguage()` in the chat preamble.** The deferred-routing helper and the routing slot in the ownership-gated `Promise.all` are gone; the `routing` latency phase is no longer recorded for chat turns (it should be absent/zero, per the plan's telemetry contract). A no-tool turn (e.g. `Ciao, come stai?`) now makes **zero routing-model calls** — proven by `test:language-policy` static checks on the route source.
  - **Local prompt-language context drives answer + cache metadata.** The route now calls `detectPromptLanguage()` (pure, network-free) for the answer-language hint and indexed-scripture-language preference. The session answer-cache language metadata uses the locally detected `promptLanguage.code` (was the LLM-routed `inputLanguageCode`); the retrieval cache key is now keyed on the original question + `getIndexLanguage()` (was the translated `searchQuery`) — for the default flow the model passes the question to `semantic_search`, whose own `cacheKey` then matches, so the final-answer cache overwrite still lands on the same entry.
  - **Simplified `buildUserMessage()`.** Carries the original question + locally detected answer-language hint (`und` → "answer in the same language as the original prompt") + the UI-language warning, and instructs the model to pass tool queries in the user's own language (each tool translates internally). Dropped the globally translated "Search query" block. `CORE_RULES` updated to match. The model still answers in the user's original prompt language.
  - **Eager retrieval honors the new contract (still default-OFF).** Eager runs only when the prompt is **confidently English** (`detectPromptLanguage().code === "en"`) on the English index, classifying the original question — cross-language prompts are never translated in the preamble to become eager-eligible; they take the normal tool-first path.
  - **Unchanged in this phase:** the retrieval tools (translation moves into them in Phase C), `/api/search` (migrates separately after chat is verified — it still passes `CHAT_MODEL`; the follow-up will switch it to `RAG_ROUTING_MODEL` without changing its API contract), all auth/billing/rate-limit/ownership gates, history/memory, write ordering, citations, source ordering, and response payload shapes. `typecheck` + `test:routing` (9/9) + `test:eager` (30/30) + `test:language-policy` (23/23) clean.

## 0.12.14

- **Tool-specific language routing — Phase A (local context + lazy resolver; no route behavior change yet).** First implementation step of `docs/TOOL_SPECIFIC_LANGUAGE_ROUTING_PLAN.md`. Additive infrastructure only — the chat route still routes globally until Phase B.
  - **Local prompt-language context.** New pure, network-free `detectPromptLanguage()` (`src/lib/rag/language-routing.ts`) returns a `PromptLanguage` (`{ code, name, scriptureLanguage?, confidence? }`) using `tinyld`'s `detect()` — which yields `""` for short/ambiguous input, preserved as `und` instead of guessing. Indexed scripture languages map explicitly (`en -> eng`, `it -> ita`); other languages get a generic answer-language hint and no scripture preference. This is an answer-language hint, not a retrieval translation.
  - **Dedicated routing model, independent from `CHAT_MODEL`.** `routeQueryLanguage()` now defaults to `RAG_ROUTING_MODEL` (`openai/gpt-oss-120b`, `reasoningEffort: low`, 600-token ceiling) with a **one-shot** fallback to `RAG_ROUTING_FALLBACK_MODEL` (`openai/gpt-5.4-mini`) on a primary structured-output failure — no retry loops; both models failing keeps the existing fail-open behavior. The result now carries `routingMs`, `routingModel`, and `routingFallbackUsed` telemetry. The model call is behind an injectable seam so the logic is unit-testable without network.
  - **Request-scoped lazy resolver.** New `createRetrievalQueryResolver()` (`src/lib/rag/retrieval-query-resolver.ts`) wraps `routeQueryLanguage()` and memoizes by normalized `(query, target)` so repeated identical tool calls within a request share one translation (and one in-flight promise). Not yet wired into any tool — that is Phase C.
  - **Tests:** new `npm run test:language-policy` (`scripts/test/language-policy.test.ts`) — pure, network-free coverage of identity fast-path (zero model calls), cross-language translation through `RAG_ROUTING_MODEL` (not `CHAT_MODEL`) with low reasoning effort + 600-token budget, one-shot fallback firing exactly once, fail-open with no retry loop, and resolver memoization. Existing `npm run test:routing` regression and `npm run typecheck` stay clean.

## 0.12.13

- **Plan: tool-specific language routing.** Added `docs/TOOL_SPECIFIC_LANGUAGE_ROUTING_PLAN.md`, a data-backed implementation plan to remove the global chat translation LLM call, route semantic/conference queries lazily to English inside their tools, and make scripture lookup prefer the user's indexed scripture language. The plan separates translation from `CHAT_MODEL`: an AI Gateway benchmark selected `openai/gpt-oss-120b` with low reasoning effort as the configurable primary routing model (10/10 multilingual policy fixtures at 0.38–0.86s), with `openai/gpt-5.4-mini` as a one-shot fallback. GPT-OSS 20B and Gemma failed the structured-output contract; Gemini Flash Lite produced one mixed-language policy error. This is documentation only; runtime behavior is unchanged.

## 0.12.12

- **Eager/speculative retrieval (Phase 2 · P1, flag-gated, default OFF — opt-in).** For high-confidence topical questions, `POST /api/chat` can run the default `semantic_search` retrieval **during the preamble** (on an answer-cache miss) and seed the resulting chunks as the user message's `initialChunks`, so the model answers on **turn 1** instead of first spending an empty tool-decision model round-trip (the `firstToolCallMs − preStreamMs` gap the latency trace measures). New `eagerRetrieval` latency phase records the cost. Shipped **default-off**: enable with `RAG_EAGER_RETRIEVAL=true` only after latency traces and representative output/citation comparisons confirm a net win without quality drift.
  - **Preloaded-context prompt contract (so the round-trip is actually removed).** Injecting chunks alone is insufficient — the system prompt still mandated a retrieval call and "cite only chunks returned by your tool calls this turn", so the model would re-emit `semantic_search` and the latency goal would not be met. The eager user message now carries a labeled "Context (preloaded semantic search)" block with an explicit contract: treat it as the completed default retrieval, answer/cite directly without calling `semantic_search` again, and use tools only for refinement or a specialized lookup. The system-prompt grounding/citation rules were updated to count preloaded chunks as valid, tool-equivalent sources.
  - **Conservative positive allowlist (biased to false negatives).** Eager runs only when `isEagerRetrievalEnabled()` **and** the index is English (`indexLanguage === "eng"`) **and** not the fixed-chunks regenerate path **and** at least one source is selected **and** the query is genuinely topical — new `isEagerTopicalQuery()` (`src/lib/rag/eager-eligibility.ts`) skips chit-chat / greetings / acknowledgements, response-edit & conversational follow-ups ("make that shorter", "translate that", "continue"), specific conference-talk requests (→ `search_conference_talks`), and too-short prompts; scripture references are skipped via `parseScriptureSelection` (→ `lookup_scripture_passage`). It classifies the already-translated English `languageRouting.searchQuery` (the English-index restriction guarantees the query reaching it is English), so the heuristics are English-only — an Italian prompt arrives pre-translated ("Rendilo più breve" → "Make it shorter"), no multilingual regex lists. When uncertain it returns false (the turn falls back to the normal tool-first flow). Placed after the answer-cache lookup so cache-hit / regenerate turns never pay for it.
  - **No double-retrieval, no cache divergence.** Eager and lazy (`semantic_search` tool) paths share `runSemanticRetrieval()` (`src/lib/rag/tools/shared/semantic-retrieval.ts`) — the full `cacheKey → getFromCache → (retrieve + expandRelatedContext + warm setInCache) → graphRerank` pipeline, everything the tool did except `context.registerChunks`. Eager warms the **same** Upstash cacheKey, so a refinement `semantic_search` call is a cache hit rather than a re-retrieval. Citation indices stay identical because both paths produce the same ordered chunks and `createRagToolContext` seeds `initialChunks` in the order `formatContext` numbers them. Deliberately **excluded** from `retrievalFlagsSignature()` — it changes *when* retrieval runs, not the cached results.
  - **Tests/guards:** `npm run test:eager` (`scripts/test/eager-eligibility.test.ts`) — a pure, network-free regression covering every skip category (scripture en/it, chit-chat, follow-ups, conference-talk, too-short), the Italian-origin → English-search-query path, and the eager prompt contract (30 cases). `npm run typecheck` clean. End-to-end behavioral confirmation (the model answers on step 1 without a `semantic_search` call), output/citation parity, AND the latency win itself are part of the pre-enable trace-validation phase — explicit go/no-go: if topical p50 `serverFirstTextMs` does not improve by ≥ ~1s or ~20% without output/citation regressions, P1 is removed rather than expanded.

## 0.12.11

- **Short-circuit the language-routing LLM call for same-language prompts (Phase 2 · P0-A).** `routeQueryLanguage()` previously ran a full `generateText` (structured output, up to 600 tokens) on **every** turn — the `routing` latency phase — even when the prompt was already in the index language (default index = English), where the "translation" is identity. It now detects the prompt language **locally** first (via `tinyld`, a small profile-based detector) and, when the detected language matches the index language, returns the same `QueryLanguageRouting` result without calling the LLM (`searchQuery` = original, `translated: false`, `inputLanguageCode` = the detected 2-letter code). The `routing` phase drops to ~0 on the English path; `preStreamMs` / `serverFirstTextMs` fall correspondingly. Benefits both `POST /api/chat` and `GET /api/search`.
  - **Cross-language & mixed-language fidelity preserved.** The fast-path fires **only** when the prompt is *confidently, dominantly* in the index language — extracted into the pure `detectIndexLanguageMatch()` helper, which requires the top detected language to be the index language with accuracy ≥ 0.9 **and** no significant secondary language (≥ 0.15). Genuinely cross-language prompts (Italian → English index) and **mixed/quoted-language** prompts keep the LLM path. This closes a codex finding: `Rispondi in italiano: <English question>` (or a non-English question quoting a long English passage) is dominantly English by token count, so a naïve top-classification short-circuit would have wrongly answered in English with an untranslated query; the dominance gate routes those through the LLM (calibration: pure prompts classify at accuracy 1.0, any mixing drops to ≤ ~0.83). tinyld also returns nothing for too-short/ambiguous input (e.g. a bare `Alma 32:21`) → LLM fallback.
  - **Library choice — tinyld over franc (justification):** on realistic LDS prompts `franc` misclassifies common English (e.g. "What is the law of chastity…" → `sco` Scots), so a `=== eng` gate would under-fire and forfeit the win on most English queries. `tinyld` classifies en/it/es/fr correctly with high confidence and returns empty for too-short input. tinyld emits ISO 639-1; the index `CorpusLanguage` (`eng`/`ita`) is mapped to `en`/`it` for the comparison.
  - **Contract unchanged:** the `QueryLanguageRouting` shape is byte-identical; `translated` has no external consumers (it is now `false` on the same-language path, which is also more accurate). Redis-cached routing (the plan's optional step 4) was intentionally **not** added — kept minimal.
  - **Tests/guards:** new `npm run test:routing` (`scripts/test/language-routing.test.ts`) — a pure, network-free regression test asserting pure-language prompts short-circuit while mixed/quoted/cross-language prompts use the LLM (9 cases incl. the codex repro). `npm run eval` — recall/MRR unchanged and the `italian-*` cross-language cases still pass (they detect as `it` and keep the LLM translation path, so they are unaffected by construction).

## 0.12.10

- **Parallelize the chat pre-stream preamble (Phase 2 · P0-B).** `POST /api/chat` previously awaited a chain of mostly-independent preamble operations serially: conversation load → messages load → language routing → memory brief → user prefs, each in its own latency phase. The independent reads (messages load, language routing, memory brief, user prefs) now run concurrently in a single `Promise.all`, collapsing `preStreamMs` from roughly the **sum** of those phases toward their **max**. Individual `phases.*` durations are unchanged; only their overlap improved. No behavior change otherwise.
  - **Gate ordering preserved.** The `auth` (401), `ratelimit` (429), and conversation **ownership** (404) gates all resolve *before* the parallel batch, so a rejected request never speculatively pays for the language-routing LLM call or the memory/prefs reads — and a deleted/unowned `conversationId` still 404s promptly rather than waiting on (or being masked by a failure in) routing/memory/prefs (codex review). The ownership gate is a single indexed `convLoad`; the heavier `messagesLoad` runs inside the batch behind it. `entitlements` + `ratelimit` likewise stay sequential ahead of the batch to honor "don't burn LLM cost on a request you're about to reject" — the routing LLM call dominates the batch anyway, so the reads hide behind it.
  - **Routing for the deferred-question case.** Routing runs inside the batch for the common case (question known up front). For regenerate requests whose transport omits the question text (resolved from stored history), the single routing call is deferred until after the conversation loads and the fallback question is known — still exactly one `routeQueryLanguage` call per turn.
  - **Early returns and write-ordering intact:** 401 (auth), 429 (ratelimit), 404 (conversation not found / not owned), and 400 (empty question) all still fire, and no writes (user-message insert, conversation create, per-conversation style override) happen before validation/ownership passes. `prefs` is now fetched eagerly in the batch instead of lazily, so the `prefs` phase is recorded on every turn (previously only when no per-conversation style override existed).

## 0.12.9

- **Per-turn latency instrumentation (baseline for the chat-latency optimization work).** Assistant `details_json` now carries a versioned `latency` trace (`LatencyTrace` in `types.ts`) alongside the existing total `latencyMs`: independent pre-stream phase durations (`auth`, `entitlements`, `ratelimit`, `convLoad`, `messagesLoad`, `routing`, `memoryBrief`, `answerCacheLookup`, `userMsgInsert`, `prefs`), ordered milestones (`preStreamMs`, `firstModelChunkMs`, `firstToolCallMs`, `serverFirstTextMs`, `answerReadyMs` — generation/cache-resolved, before the trailing DB/cache writes), per-step **inclusive** wall time (`steps[].wallMs` = model + in-step tool execution), and per-tool `{name, durationMs, ok, cacheHit}`. The Grafana role is provisioned out-of-band (no credentials in tracked SQL); the dashboard measures the tool-decision turn as `firstToolCall − preStream`. A `path` tag (`generated` | `answer-cache` | `regenerate`) keeps the instant answer-cache returns out of cold-path percentiles, and `release` (`VERCEL_GIT_COMMIT_SHA`) enables before/after comparison. New `src/lib/observability/latency.ts` provides `createLatencyTrace` (independent `performance.now()` durations — not a cumulative mark) and a `withToolTiming` wrapper applied to the whole tool set. No schema migration — `details_json` is already JSONB. `serverFirstTextMs` is the server's first emitted text *after* `smoothStream`, not browser first paint. Trace is written on completed responses only — aborted/errored requests are absent, so derived percentiles are an optimization baseline, not an operational SLO.

## 0.12.8

- **Citation verifier no longer claims "all supported" when the audit didn't run.** When the claim-support audit returns null (the LLM failed, or no citable claims were extracted), the note previously still read "All citation markers are valid, in range, and supported by their cited sources." It now distinguishes three states: audit complete → "supported"; audit ran but partial → "did not cover every claim"; audit unavailable → "claim support was NOT verified — verify manually." (`isValid` was already correct; this is the human-readable note.)
- **Docs consistency:** `PROJECT_INFO.md`'s `RAG_RERANK` note no longer says the Italian regression was a raw-Italian-input artifact (contradicted by the 0.12.7 re-measure). It now matches the changelog: rerank applies uniformly and is net-positive on the gold set, with a narrow query-specific weakness (drops Alma 32 on faith queries even after production-style translation).

## 0.12.7

- **Removed the per-language rerank gate (`RAG_RERANK_LANGUAGES`); rerank now applies uniformly.** Code review (P1) showed the gate keyed off the *index* language (always `eng` on `lds-rag-v1`), never the user's `inputLanguageCode`, so it was a no-op for real chat/search traffic — Italian prompts are translated to the index language before retrieval. Removed `isRerankAllowedForLanguage` (`flags.ts`), dropped the `rl:` component from `retrievalFlagsSignature()`, simplified `useRerank` in `retriever.ts`, and removed the env var from `.env.example` / `.env.local` / `docs/PROJECT_INFO.md`.
- **Eval now mirrors production language routing for cross-language cases.** Added a `routeQuery` flag to `EvalCase`; when set, the harness translates the prompt via `routeQueryLanguage` before retrieving (resolved once so both rerank arms are identical). The two `italian-topic-*` cases use it, so the cross-encoder sees the same English query it does in production rather than a raw Italian string.
- **Re-measure (45 cases, translated cross-language, graph-rerank on, multi-query/diversity off):** uniform cross-encoder rerank is net-positive — recall **0.629 → 0.696** (+0.067), MRR **0.569 → 0.576** (+0.007), 8 cases improved / 7 worsened / 16 unchanged, structural 86/88 (the 2 fails are pre-existing Italian scripture-language leakage, unrelated to rerank). **Correction to 0.12.4/0.12.5:** the earlier "Italian regression" was *not* merely an artifact of feeding raw Italian to the reranker — with the production-representative translated query, rerank still drops Alma 32 from the faith case (`italian-topic-faith` recall 1.0 → 0.0; the English `topic-faith` finds Alma 32 in neither arm). So it is a narrow, query-specific cross-encoder weakness on faith→Alma 32, not language-bound — which is exactly why a per-language gate was the wrong tool. Net effect on the gold set is still positive; this one passage is the notable casualty. `RAG_RERANK` stays default-off pending a per-deployment decision.

## 0.12.6

- Review follow-ups (code-review findings):
  - **Conference talk completion now fails open.** `search_conference_talks` wraps the `fetchConferenceTalkChunks` call in try/catch, so a listing/fetch error (transient, or a non-serverless index where `listPaginated` is unsupported) falls back to the already-valid semantic results instead of failing the whole tool. Completion stays a best-effort upgrade over the semantic slice.
  - **Claim audit reports coverage honestly.** `auditClaimSupport` now de-dupes the model's per-claim verdicts and returns a `complete` flag that is true only when every cited claim was assessed exactly once (no claim dropped by the 20-claim cap, none omitted by the model). `citation_verifier` surfaces `audited` from that flag (plus a new `claimsFound` count) and the note no longer says "all supported" when the audit was partial — preventing an incomplete audit from reading as a clean bill of health. Unsupported claims are still flagged and still set `isValid: false`.
  - **Session-answer cache preserves the retrieval trace.** `SessionAnswerCacheEntry.details` now carries the `RetrievalTrace`; it is written on cache fill and replayed into the persisted assistant message on a cache hit, so cache-hit turns remain mineable into the eval gold set (previously the trace was dropped on hits).

## 0.12.5

- **Per-language rerank gate (`RAG_RERANK_LANGUAGES`).** The cross-encoder reranker can now be scoped to a configurable, comma-separated allowlist of retrieval languages (e.g. `eng`); empty/unset = all languages. Language-agnostic by design — nothing is hard-coded to a specific language; add codes as new languages are validated. Motivated by eval: Voyage rerank-2.5 lifted English recall (+7.8pts) but *hurt* Italian (dropped Alma 32). Gate lives in `isRerankAllowedForLanguage` (`flags.ts`), is applied in `retrieve()` (even over an explicit override, so the eval harness reflects the configured policy), and is folded into `retrievalFlagsSignature()` so changing it invalidates cached retrievals. Verified: with `RAG_RERANK_LANGUAGES=eng`, Italian cases skip rerank (recall 1.0→1.0, regression gone) while English cases still rerank (recall 0→0.25).
- Enabled locally (`.env.local`): `RAG_RERANK=true` + `RAG_RERANK_LANGUAGES=eng` — the validated English win without the Italian regression. Production env is unchanged (set the same two vars in the Vercel dashboard to roll out).

## 0.12.4

- **Retrieval trace persistence (#8).** Assistant `details_json` now carries a `retrieval` trace (`RetrievalTrace` in `types.ts`): input language, translated search query, index language, source filters, topK, the ranking-flag signature, and per-tool stats (sourceCount / cacheHit / elapsedMs, captured from the existing progress events). The retrieved chunks already live in `sources_json`; this records the *how* so real conversations can be mined into the eval gold set. No schema migration — `details_json` is already a JSON column.
- **Eval gold set: cross-language coverage (#8).** Added two Italian topical/semantic cases (`italian-topic-faith`, `italian-topic-repentance`) to `scripts/eval/dataset.ts` (45 cases total). These immediately surfaced a useful signal: the Voyage cross-encoder reranker *hurts* the Italian faith case (drops Alma 32 from rank 3), i.e. it has a cross-lingual weakness — reinforcing that `RAG_RERANK` should stay default-off and be weighed per-language before enabling.

## 0.12.3

- **Citation verifier now audits claim support (#5), not just index validity.** Added a bounded, fail-open LLM pass (`citation-verifier/claim-support.ts`) that checks each cited sentence is actually backed by the source it cites, returning `supported` / `partial` / `unsupported` per claim with a brief reason. `citation_verifier` now returns a `claimSupport` block and sets `isValid: false` when any claim is unsupported (in addition to invalid/malformed markers); `note` lists the offending claims. New `extractCitedClaims` pairs each cited sentence with its indices. The system prompt instructs the model to correct/re-cite/remove unsupported claims (and qualify partial ones) before sending. Fails open: if the audit LLM call errors it is reported as "not audited", never as "all supported". Verified: a fabricated "coffee and tea are forbidden [1]" citing a faith passage is correctly flagged unsupported while faithful claims pass.

## 0.12.2

- **Conference exact-title lookup → deterministic talk completion (#4).** When `search_conference_talks` confirms a requested title among the semantic results, it now identifies the talk by its chunk-id prefix (`conference:<lang>:<year>:<session>:<slug>`) and fetches the COMPLETE talk in reading order via Pinecone prefix listing (new `fetchConferenceTalkChunks` / `conferenceTalkKey` in `retriever.ts`), rather than returning whichever chunks semantic search happened to surface. The response carries `completedTalk: true` and an explicit note. Verified end-to-end: "Think Celestial" returned all 7 chunks in order where semantic search had surfaced only 5. (Chose the lighter Pinecone-only approach over a committed/DB talk catalog — an existing talk virtually always surfaces semantically given the title-enriched query candidates, so a catalog's marginal benefit didn't justify the sync/maintenance overhead.)
- **Source-permission fix (#6).** `semantic_search`'s model `sources` override is now ceilinged to exactly the sources the user enabled in the UI. Previously, selecting all five VISIBLE toggles (`ALL_SOURCES.length`) was mis-read as "Super" and silently unlocked the hidden namespaces the user never selected. "Super" remains explicit (it sends the full `SUPER_SOURCES` set).

## 0.12.1

- Reranker correctness fixes (follow-up to 0.12.0 review):
  - **Rerank the globally strongest candidates.** `rerankChunks` now sorts the merged pool by score before taking the top `MAX_RERANK_CANDIDATES` (100). Previously it sliced the first 100 in namespace/multi-query fan-out order (which is grouped, not globally score-sorted), so strong later-namespace / later-variant candidates could be excluded from reranking.
  - **Keep the unreranked tail below all reranked chunks.** Candidates beyond the cap (and any Voyage omits) kept raw cosine scores that were then sorted together with Voyage relevance scores — a different scale — so a tail chunk at cosine ~0.85 could outrank a reranked chunk at relevance ~0.5. They are now demoted just below the lowest relevance score, preserving order.
- **Retrieval cache keys now vary with the ranking flags.** Added `retrievalFlagsSignature()` (`flags.ts`); `cacheKey()` takes it and the chat route's session-answer key includes it. Previously, toggling `RAG_RERANK` / `RAG_MULTI_QUERY` / `RAG_MMR` left the cache key unchanged, so old behavior could be served until the TTL expired. (Graph rerank is excluded — it is applied after the cache read in the tools.)
- **Eval harness caveat corrected.** The off→on columns cleanly isolate the reranker only with multi-query OFF; with `RAG_MULTI_QUERY=on` the two arms generate independent (non-deterministic) variants, so the columns conflate reranking with pool differences. Documented; multi-query/diversity are still measured correctly by comparing the same arm's aggregate across two runs.
- Stripped pre-existing trailing whitespace in `AGENTS.md` (failed `git diff --check`).

## 0.12.0

- Added an optional, flag-gated **retrieval ranking stack** to `retrieve()` (semantic fan-out path only — the structured scripture verse/chapter short-circuits are untouched). Three independent stages, all default OFF, each A/B-able with `npm run eval`:
  - **Cross-encoder rerank** (`RAG_RERANK`, new `src/lib/rag/reranker.ts`): the merged candidate pool is scored against the query by Voyage `rerank-2.5`. A cross-encoder scores every candidate directly, so its relevance scores are comparable across namespaces/languages — dissolving the long-standing problem that raw Pinecone cosine isn't calibrated across namespaces (a 0.62 in `conference` ≠ a 0.62 in `gospel_study`). The relevance score becomes the primary sort key; the existing topic/entity boost and language tiebreak remain small secondary nudges. Fails open (keeps input order on any API error). Distinct from, and complementary to, the in-Pinecone graph rerank.
  - **Multi-query expansion** (`RAG_MULTI_QUERY`, new `src/lib/rag/query-expansion.ts`): an LLM generates up to 2 alternative phrasings (canonical LDS terminology + plainer wording), embedded alongside the original and fanned out across the namespaces, then merged/deduped to lift recall before reranking. Falls back to the single original query on any error.
  - **Diversity caps** (`RAG_MMR`): per-source (max 6) and per-title/talk (max 3) caps on the sorted top-k so one namespace or talk can't crowd out complementary evidence; over-cap chunks spill to the end and can still backfill.
- `retrieve()` now takes an optional `RetrieveOptions` (`{ rerank, diversity, multiQuery }`) so callers and the eval harness can force a stage independent of the env flag. All existing call sites are unchanged (options default to the env flags).
- Eval harness (`scripts/eval/run.ts`) now measures the cross-encoder reranker off→on directly (forces both arms itself, two retrieval calls per case), holding graph rerank constant across both arms; multi-query/diversity follow their env flags and apply to both arms. Prints the active flags and records them in the results JSON.
- New flags in `src/lib/rag/flags.ts`: `isRerankEnabled` (`RAG_RERANK`), `isDiversityEnabled` (`RAG_MMR`), `isMultiQueryEnabled` (`RAG_MULTI_QUERY`), all default OFF. Documented in `.env.example` and `docs/PROJECT_INFO.md`.

## 0.11.1

- Reduced the UI footprint of the response-style control. The four chips + label + star that took a full row in the settings bar are now a single compact dropdown pill (`ResponseStylePicker`) showing the active style's glyph + label, sitting inline after the Super toggle. The popover holds the four styles (each with a distinct glyph + description and a radio check). Each row carries a small "make this the default" star pinned to its bottom-right (below the active check); the current default is filled, the rest brighten on hover. On mobile the trigger collapses to just the glyph. No behavior or API change — purely presentational.
- Added a reusable `secondary-accent` theme color (`--secondary-accent: #415a77`, a slate-blue) to `globals.css`, exposed as `text-/bg-/fill-/border-secondary-accent`. Used for the default-style star so it matches the page's restrained, monochrome-plus-indigo palette instead of a bright accent. Defined once in `:root` and inherited by `.dark` (theme-independent), kept separate from the shadcn `secondary` token so secondary buttons are unaffected.

## 0.11.0

- Added a user-selectable **response style** so readers can choose how answers are written without ever relaxing source-grounding or citation rules. Four styles: `balanced` (default — scholar depth in plain words), `scholar` (deeper, adult, terms allowed), `simple` (Primary/child), `concise` (short and direct).
- Two-level persistence with override resolution **conversation override → user default → system default (`balanced`)**:
  - New `rag_user_settings` table (`default_response_style`) holds each user's persistent default, applied to new conversations. Kept separate from the memory-profile tables so background profiling can't clobber it. Read/written via `src/lib/db/user-settings.ts`.
  - New nullable `rag_conversations.response_style` column holds a per-conversation override (NULL = inherit the user default). Migration `0008_clean_sway.sql`.
- API: new `GET`/`PUT /api/settings` for the user default; `POST /api/conversations` and `PATCH /api/conversations/[id]` now accept `responseStyle` (PATCH also still renames); `POST /api/chat` accepts a per-turn `responseStyle`, persists it as the conversation override, resolves the effective style, and builds the system prompt with it.
- UI: the chat settings bar (`SettingsPanel`) now shows the four styles with description tooltips plus a star "set as default" action (`PUT /api/settings`); mid-conversation changes persist immediately via `PATCH /api/conversations/[id]`. Italian + English labels added; other UI languages fall back to English. The search console reuses `SettingsPanel` for source filtering only (style controls are optional and hidden there).
- The chat route now composes the system prompt via `buildSystemPrompt(effectiveStyle)` instead of the static `SYSTEM_PROMPT` constant.

## 0.10.0

- Restructured the chat system prompt (`src/lib/rag/system-prompt.ts`) into a constant CORE (identity, retrieval, grounding, citation, and memory rules) plus a swappable **response-style** block that controls only the *voice and altitude* of the answer. Depth, source-grounding, and citation rules are now style-independent and never relax.
- Sharpened the default "Balanced" style from a vague "scholar-care + teacher-clarity" aspiration into an operational readability contract: it separates DEPTH (kept in the substance — close reading, context, cross-references) from SIMPLICITY (applied only to the wording), requires a plain one-sentence lead, define-on-first-use for doctrinal/technical terms, a concrete analogy for hard ideas, and a dual self-check ("could a child follow the main thread, and would a scholar find nothing oversimplified into error?").
- Added scaffolding for a user-selectable response type: exported `ResponseStyleId`, `RESPONSE_STYLES` (`balanced` | `scholar` | `simple` | `concise`), `DEFAULT_RESPONSE_STYLE`, and `buildSystemPrompt(styleId)`. `SYSTEM_PROMPT` is retained as `buildSystemPrompt(DEFAULT_RESPONSE_STYLE)`, so the chat route is unchanged and behavior defaults to Balanced. Wiring a `styleId` through the client → chat route is a follow-up.

## 0.9.3

- Fixed a cache-correctness issue in `lookup_scripture_passage`: it previously cached the *post-rerank* result while the cache key omitted `RAG_GRAPH_RERANK`, so flipping the flag wouldn't take effect on cache hits until TTL expiry (stale plain order after enabling, stale reranked order after disabling). It now caches the neutral, pre-rerank `{ passage, related }` split and applies the graph rerank *after* the cache read — matching `semantic_search`'s pattern. The cache-shape version (`v`) was bumped so old flat-array entries are ignored rather than mis-parsed.

## 0.9.2

- Enabled graph-aware reranking by default (`RAG_GRAPH_RERANK` now defaults to on). The eval harness consistently shows it improving ranking with zero regressions, so it is on for everyone. The flag is retained only as a kill-switch (`RAG_GRAPH_RERANK=false`).

## 0.9.1

- Fixed scripture-reference retrieval, which was broken by a stale `parseScriptureSelection` table: `canonicalBook` values are Italian (legacy index), and the retriever used them in Pinecone `book: { $eq }` filters. After the English migration these never matched the English `book` metadata, so structured verse/chapter retrieval returned nothing and fell back to Italian (leak) or to unfiltered semantic search (wrong chapter — e.g. "Alma 32" returning Alma 30/33).
- The retriever now constrains structured scripture queries by language-invariant signals (`language` + `chapter`) and enforces the book via the slug (chunk id 3rd segment / URL path) in `isRequestedScriptureChunk`, instead of the language-specific book name.
- Chapter-level references (e.g. "Alma 32", with no verse) now always trigger structured chapter retrieval, so the exact chapter is returned instead of semantically-near chapters, and only in the answer language.
- `lookup_scripture_passage`'s strict post-filter now matches on the book slug too (was comparing the Italian `canonicalBook`).
- Verified by the eval harness: scripture cases go from "Alma 32 not found / 4 language failures" to all five at rank 1 with correct language; structural checks 16/20 → 20/20; baseline MRR 0.35 → 0.51.

## 0.9.0

- Added graph-aware reranking over the cross-reference graph already projected into Pinecone metadata. A retrieved chunk that is cross-referenced by several others in the result neighborhood is central to the topic, so it gets a small, capped score boost (a principled tiebreaker among semantically-close candidates, like the topic/entity boost). `semantic_search` reranks the whole result set; `lookup_scripture_passage` keeps the requested passage pinned and reranks only the supporting cross-references/study-helps. Shared helper: `tools/shared/graph-rerank.ts`.
- This is genuinely multi-hop (expanded chunks carry their own `related_ids`, so hop-2 connectivity is observed) and needs no sidecar: the 60MB `cross_references.jsonl` graph is never shipped to the runtime — only the per-vector forward edges already in Pinecone metadata are used. (Full-graph authority signals, e.g. TG-hub co-citation, remain a future offline/scraper-side metadata enhancement.)
- Graph-aware reranking is gated behind the `RAG_GRAPH_RERANK` flag (`src/lib/rag/flags.ts`), **default off**, so it can be A/B-measured before it is trusted unconditionally.
- Added a retrieval eval harness (`npm run eval`, `scripts/eval/`): runs a golden set through the real retrieval pipeline and reports relevance metrics (MRR, recall, structural checks) with graph-rerank off vs on. First run: rerank improves MRR ~0.35 → ~0.44 with 0 cases worsened. The harness also surfaced two pre-existing issues to fix next: Italian scripture chunks leaking into English results, and `parseScriptureSelection` still returning Italian `canonicalBook` values (so `lookup_scripture_passage`'s strict book/chapter filter is dead post-English-migration and falls back to unfiltered semantic results).

## 0.8.0

- Updated the chat system prompt so the agent automatically considers retrieved cross-references, study-help entries, enrichment metadata, and related chunks as supporting context when they improve the answer, even if the user does not explicitly ask for cross-references.
- Tuned the answer style toward religious-scholar depth with plain, age-accessible explanations, warm tone, and clear practical takeaways.
- Clarified retrieval tool descriptions so `lookup_scripture_passage` and `semantic_search` advertise their related-context payloads to the model.

## 0.7.0

- `semantic_search` now expands its results with the cross-reference graph, the same way `lookup_scripture_passage` already did. After the topical search, it pulls a bounded slice of each top hit's `related_ids` (cited passages + Bible Dictionary / Guide to the Scriptures entries) and attaches them as supporting context. Expansion is deliberately conservative — only the strongest hits (`fromTopN`) seed it and the total is capped — so it adds scholar-grade depth without diluting or bloating the payload. Related context respects the user's selected source filters, including cached retrieval results.
- Extracted the passage-expansion logic into a shared `expandRelatedContext` helper (`tools/shared/related-context.ts`) used by both retrieval tools.

## 0.6.0

- Started consuming enrichment metadata (previously stored but unused). The retriever now maps `summary`, `topics`, `entities` (people/places/doctrines), and `references` into each source chunk.
- Feed enrichment to the model: `toToolChunk` now includes summary, topics, entities, and references so the LLM has structured thematic context per source (system prompt explains they are context, not citable sources).
- Source cards now display topics/entities as tags and the passage's cited references as chips.
- Light topic/entity rerank: query terms overlapping a chunk's enriched topics/entities apply a small, capped score boost to refine ordering among semantically-close candidates.

## 0.5.0

- `lookup_scripture_passage` now expands a passage with its cross-reference graph: it fetches each chunk's `related_ids` (cited passages + Bible Dictionary / Guide to the Scriptures entries) by id and attaches them as supporting context for fuller, scholar-grade answers.
- Scripture verse/chapter retrieval now prefers the answer language (queries it first, falls back to the other indexed language only if empty), so English questions return English scripture instead of Italian.
- Consumed the graph `related_ids` projection for the first time (retriever maps `related_ids`; added `fetchRelatedChunks`).

## 0.4.0

- Migrated retrieval to the `lds-rag-v1` Pinecone index (English-main corpus, 72,882 vectors) as the new default.
- Switched default retrieval language to English (`RAG_INDEX_LANGUAGE=eng`); scriptures still retrieve in English + Italian.
- Added the `study_helps` source (Bible Dictionary, Guide to the Scriptures, JST) as an individual filter, on by default. Topical Guide is graph-only and intentionally not retrievable.
- Retired legacy namespaces `liahona`, `gospel_family`, `gospel_videos`, and `gospel_handbook` (gospel_handbook content now lives under `handbook`); kept `gospel_music` as a planned-but-empty namespace.

## 0.3.28

- Reduced chat token usage by injecting only a compact personalization memory brief into each request.
- Added an on-demand `read_personal_memory` tool so the model can load full saved memory only when relevant.
- Changed answer cache invalidation to use a compact memory version signature instead of the full memory prompt.

## 0.3.27

- Replaced the memory sidebar modal with a dedicated `/memory` page matching the billing page layout pattern.
- Updated sidebar memory navigation to open the memory page directly.

## 0.3.26

- Localized the `/search` frontend through the shared UI language system.
- Added Italian and English copy for search controls, examples, result metrics, empty states, and errors.

## 0.3.25

- Added a dedicated `/search` frontend for authenticated semantic source search.
- Added sidebar navigation for direct source search alongside chat history.
- Reused shared source filters, language context, and source dialogs for search results.
- Added a polished retrieval-console UI with result metrics, topK controls, examples, loading states, and empty/error states.

## 0.3.24

- Localized and polished the billing page with plan status, usage meters, plan comparison, and upgrade calls to action.
- Added Redis-backed chat/search usage snapshots for billing visibility.
- Added a Free-plan chat banner when users approach their chat request limit.
- Made Clerk subscription detail loading best-effort and silenced the expected `billing_not_enabled` fallback.
- Switched Pro detection to prefer Clerk `auth().has({ plan })` checks.
- Moved billing usage writes to Next `after()` so they remain non-blocking.
- Stored usage snapshots from the actual Upstash rate-limit result so billing usage reflects enforced limits.
- Disabled checkout with explicit Clerk Billing enablement copy when the active Clerk instance reports billing disabled.

## 0.3.23

- Added Clerk Billing entitlement detection for Free and Pro subscription plans.
- Added plan-aware rate limits for chat and semantic search requests.
- Added `/api/billing/subscription` and a first `/billing` page with Clerk checkout/subscription actions.
- Added subscription environment variables for Clerk plan IDs, plan slugs, limits, and retrieval caps.
- Set the default Pro Clerk Billing plan key/slug to `pro_user`.
- Pinned `@clerk/nextjs` because Clerk Billing APIs are beta/experimental.

## 0.3.22

- Added streamed chat progress events so new chats can show queued, searching, tool, and drafting states while the assistant is working.
- Moved first-message conversation creation into the chat request path to avoid an extra client-side preflight request before sending.
- Added discreet waiting copy and tool activity indicators for retrieval/tool phases.
- Updated retrieval tools to report live progress details including tool name, source count, cache hit, and elapsed time.
- Made retrieval tool cache writes non-blocking so Redis writes do not delay the model after a tool finishes.
- Batched Voyage embeddings for conference talk query candidates to reduce repeated embedding calls during `search_conference_talks`.
- Updated PWA service worker handling to avoid caching `/_next/*` runtime chunks and unregister service workers in development, preventing stale module factory errors.

## 0.3.12

- Decoupled UI language selection from retrieval and answer-language routing.
- Added query language detection and translation into the configured Pinecone index language before search.
- Added a scalable UI language selector with additional interface language options and English fallback copy.
