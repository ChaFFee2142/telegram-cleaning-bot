# Telegram cleaning rotation

Weekly reminders for **@boiko_n8n_test_bot**, using GitHub Actions and a Cloudflare Worker. No n8n, Docker, server, or always-on PC.

**Deployment:** GitHub `main` is the source of truth for code and configuration. Cloudflare Workers Builds deploys that branch automatically. Reminders remain disabled during private-chat testing.

**Routine operations now use Telegram:** application code belongs in GitHub, while the active schedule, room list, swaps and pause state live in the existing Durable Object. Code deployments do not reset those settings.

## Telegram Menu → Admin

Send `/menu` in the target group or privately to the bot, then select **Admin**. Authorized users can also open `/admin` directly. The panel edits the same message as you navigate.

| Button | Operation |
| --- | --- |
| 📅 Schedule | View current completion and the next four assignments |
| 🧪 Test Reminder | Send a production-format reminder to **your private chat only** |
| 📨 Send current reminder now | Confirm an immediate send or refresh of the current reminder, even while paused |
| 🔄 Swap Turns | Select two of the next eight turns, preview, then confirm |
| 👥 Manage Rooms | Rename, move up/down, add or remove future rooms |
| ⚙️ Settings | Change start weekday, Warsaw time, 1–365 day frequency, start date and target chat |
| ⏸ Pause / ▶️ Resume | Confirm an immediate persisted enabled-state change |
| 📜 Changes / Undo | Review recent changes and safely reverse an upcoming swap |

Back and Cancel discard unconfirmed drafts. Room removal happens only in a draft until you preview and confirm. For names, times and dates, the panel asks for text: **reply to the menu message in a group**; in private chat you can type normally. `/cancel` cancels pending text input. Each admin operates their own panel; another admin should open `/admin` instead of using someone else's panel. Panels expire after 30 minutes. Repeated/stale buttons refresh safely without replaying changes.

Members can still use `/schedule` and live **✅ Done** without admin access. Group panels are visible to members, but only authorized user IDs can manage them. Private chat is preferable when you do not want settings visible to the household.

### Register admins once

1. Open a private conversation with the bot and press **Start**. This also allows the bot to deliver private test reminders.
2. Use your numeric Telegram **user ID**, not a username or a negative group ID. During the original disabled setup, `/setup` in your private chat followed by `npm run admin -- status` shows its private chat ID, which equals your user ID. Verify the entry is `type: private`. Never use an ID supplied by an untrusted person.
3. Store authorized IDs securely:

```powershell
npx wrangler secret put ADMIN_USER_IDS
```

At the prompt paste one numeric ID, or comma-separated IDs for multiple admins. Do not put this configuration in source code. Missing or malformed lists disable all admin privileges. The existing `BOT_TOKEN`, `ADMIN_SECRET`, `CRON_SECRET`, `WEBHOOK_SECRET` and `CHAT_ID` stay unchanged. No usernames are trusted for authorization.

4. After the code is deployed by GitHub → Workers Builds, refresh suggestions:

```powershell
npm run admin -- commands
npm run admin -- commands-info
```

5. Open `/admin` privately, try **Test Reminder**, and press its Done button. Repeat from **group `/menu` → Admin → Test Reminder**: the test must still arrive only in your private chat.

### Private tests

Tests use the **next upcoming assignment**, including approved swaps. The exact production renderer supplies the body, Done button and completed edit; a small `🧪 TEST — private preview` prefix identifies it. Test records, callbacks and edit retries are separate from household delivery/completion records. Tests do not bind or migrate live configuration, advance the rotation, or mark a scheduled reminder delivered. You can run repeated tests; redelivery of the same button does not create a second one. If a send times out, check the private chat before trying again. A group test failure normally means the administrator has not started the bot privately.

### Swaps and historical safety

Swaps change only the two selected future assignments within the same schedule version. Current/past turns and any turn with a delivery record are locked. Preview confirmation rechecks both dates and the runtime revision. Future regular order is unchanged. **Changes / Undo** can reverse a swap only while both turns are still future and have not been changed again. Every confirmed change records the numeric admin ID, time and before/after data; reversals do not erase the original audit entry.

### Room and timing changes

The original configuration guard is preserved for legacy state. Confirmed Telegram edits adopt a **versioned runtime schedule** using stable internal room IDs and name snapshots. Existing `turn:` records, messages and completions are never rewritten. Existing Done buttons continue referring to their original messages and rooms.

Changes normally start at the next unstarted assignment. The draft order begins with the next regular room, so renaming alone does not restart the rotation. You can move a pending start earlier or later, including to an already-started current period (for example Monday of this week). The first new period must not have ended, and its start must be after any existing current turn’s start. Existing turn records and completion buttons remain unchanged. A backdated first turn becomes due on the next automatic check if reminders are enabled; paused reminders remain paused. The confirmation explicitly warns about this. A later start extends the current duty until that date, without generating extra reminders in the gap. A new draft replaces any not-yet-started future schedule only after confirmation.

The preview explicitly lists removed rooms and the number of future swapped assignments that will be cleared by a room/timing migration. Confirm only if that effect is intended. Historical swaps remain recorded. Active rooms can number 1–12; frequency is 1–365 calendar days. Warsaw DST gaps move forward by the missing hour; repeated autumn times use the first occurrence.

**Custom day intervals:** open **Admin → Settings → Frequency**. Choose a preset (daily, 3 days, 5 days, weekly, 2 weeks or 4 weeks), or **Custom days…** and enter a whole number. Then **Preview changes → Confirm**. The preview lists the next four dates. Weekly remains 7 days; old saved weekly schedules remain compatible. For intervals not divisible by 7, the weekday naturally changes each turn. “Start weekday” only sets the first date; every turn keeps the selected Warsaw clock time. Three calendar days can therefore span 71 or 73 hours across DST, rather than always exactly 72 hours.

No GitHub or Cloudflare cron changes are needed: both already check regularly, while the persisted calendar decides whether a reminder is due. Changing the interval never sends past turns or rewrites completions.

To change the target group, add the bot there and have an authorized admin send `/setup@boiko_n8n_test_bot` in that group. Select the discovered chat under **Settings → Target chat**, preview and confirm. After confirmation, the latest selected target applies immediately to new automatic sends and group commands, independently of the schedule start date. Already-sent reminders are not reposted or moved; old Done buttons still update the old chat. If you intentionally need a new current reminder in the group, use Start fresh and confirm its preview, then Resume. Private-chat targets remain available for initial testing. For this one-time setup, secret `CHAT_ID` is the bootstrap value; after adoption, the confirmed runtime target is authoritative.

### Pause and resume

Pause takes effect immediately after confirmation and survives restarts/redeploys. It stops automatic reminders, not the calendar or Done buttons. Resume sends no backlog: if the current assignment was already delivered, nothing is resent; if it is missing, the next normal scheduler check sends it once. Entirely missed older assignments are skipped. Test edit retries remain available while paused.

`BOT_ENABLED` only sets the **initial** enabled state before runtime adoption. Once an admin confirms a runtime change, the persisted setting is authoritative and **Resume works without redeployment**, even if the original deployment still contains `BOT_ENABLED=false`.

See [the compatibility audit and migration design](docs/management-design.md) for storage keys, atomicity, DST policies and rollback constraints. Deploying this update does not automatically migrate or remove rooms, change destinations, or enable reminders. Do not roll back to legacy-only code after adopting runtime settings without reviewing the persisted state; prefer a forward fix.

## Updating the running bot

Edit locally, test, commit, and push to `main`. Cloudflare pulls that exact commit and deploys it to the existing `telegram-cleaning-bot` Worker. Do not edit production code in the Cloudflare dashboard or use local deployments for normal updates.

The existing Worker's **Settings → Builds** should use:

| Setting | Value |
| --- | --- |
| Repository | `ChaFFee2142/telegram-cleaning-bot` |
| Production branch | `main` |
| Root directory | Repository root (`/`) |
| Build command | Leave empty; Wrangler runs `npm test` from the checked-in build configuration |
| Deploy command | `npx wrangler deploy` |
| Automatic builds | Enabled |
| Non-production branch builds | Disabled for now; this project has one live state store |

The committed lockfile pins dependencies. Wrangler's build command runs the tests before any deployment; failed tests stop that deployment. Keep deployment enabled (`wrangler deploy`, not `wrangler versions upload`). Check the build's commit and successful deployment in Cloudflare after a push. See [Workers Builds configuration](https://developers.cloudflare.com/workers/ci-cd/builds/configuration/).

GitHub stores source and history. Cloudflare stores the running application, secrets, and saved rotation/completion records. Existing Worker secrets and the Durable Object remain in place during code deployments. No Telegram token or admin key is needed in GitHub for this native build connection. The optional GitHub reminder workflow is separate from deployment.

```powershell
npm test
git add <changed-project-files>
git commit -m "Describe the change"
git push origin main
```

For rollback, revert the unwanted commit on `main` and push the revert so the repository and runtime remain aligned. Secret changes still happen through Cloudflare Secrets. Do not delete/recreate the Worker or its Durable Object when updating code.

## Schedule

Every **Monday at 10:00 Europe/Warsaw**:

| Week starting | Responsible room |
| --- | --- |
| 9 November 2026 | Vladimir |
| 16 November 2026 | Kristina & Nazar |
| 23 November 2026 | Keith |
| 30 November 2026 | Roman |
| 7 December 2026 | Vladimir, then repeat |

The first date is an assumed starting point; edit `src/config.js` before enabling if needed. Rotation advances weekly whether or not someone presses Done. Anyone who can press the button in the configured chat can complete that duty. This is household trust, not room-specific authorization.

**✅ Done** edits the original message, records the first person's name and a UTC completion timestamp, and removes the button. A late click completes its own old week, never the current week.

### Show the schedule on demand

Telegram's suggestions list `/menu`, `/schedule`, `/admin` and `/cancel`; the private-chat Menu button opens the command list. Registration happens during `npm run admin -- webhook`. For an existing deployment, update it and register suggestions separately:

```powershell
# Push the updated code to main and wait for the Cloudflare build to succeed.
npm run admin -- commands
npm run admin -- commands-info
```

Reopen the Telegram chat if its command suggestions have not refreshed. `/setup` is included in command suggestions and registers the current chat for an authorized bot admin. Existing language-specific or chat-specific command overrides set elsewhere can take precedence over this default menu. See [Telegram's command documentation](https://core.telegram.org/bots/features#commands).

Send `/schedule` in the configured group (or `/schedule@boiko_n8n_test_bot` to address this bot explicitly). It shows the current room, completion status and next four turns, using the active persisted calendar and swaps. It does not advance the rotation or create a Done button. Admins can also view it privately through the menu.

The command works after `CHAT_ID` is configured, including while reminders are paused; the response labels the paused state. Other chats and commands addressed to other bots are ignored. In forum groups the reply stays in the command's topic. Repeated delivery of the same command is deduplicated persistently. If a network failure makes response delivery uncertain, send a fresh `/schedule` rather than waiting for an automatic resend. Once enabled checks have saved the rotation, schedule replies use that saved configuration.

## Architecture and timing

```text
GitHub Actions: hourly check ───────┐
                                  ├─> Worker ─> Durable Object ─> Telegram
Cloudflare Cron: 10-minute backup ─┘                    ↑
Telegram button ─> authenticated webhook ───────────────┘
```

Cloudflare stores delivery and completion records persistently in a SQLite-backed Durable Object. Both schedulers use the same object and serialize operations. GitHub receives only a scheduling key; **the Telegram token lives in Cloudflare Secrets**.

Calendar days determine rotation across month/year boundaries and daylight-saving changes (7 days by default). GitHub's UTC heartbeat runs hourly; the Worker interprets Warsaw time. Cloudflare checks at minutes 00, 10, 20, 30, 40 and 50.

10:00 is the due time, not a guaranteed delivery second. Hosted schedules are best effort. After a delay, the next check sends the current week's reminder once. After a multiweek outage, old reminders are skipped to avoid flooding; room assignments stay tied to the calendar.

## 1. Open the project

Use a terminal **inside this repository folder**. Install Node.js 22 or newer if needed.

```powershell
npm ci
npm test
npm run check
```

`check` builds without uploading. Tests do not contact Telegram. Keep the repository private if you prefer not to publish household names.

## 2. First-time bootstrap only

Create or sign into a [Cloudflare account](https://dash.cloudflare.com/). Select **Workers Free**. No custom domain or paid plan is needed.

```powershell
npx wrangler login
npm run deploy
```

This manual bootstrap has already been completed for the existing bot. For a new installation, approve login in the browser, create a `workers.dev` subdomain if prompted, then connect the repository using the settings above. Copy the deployed HTTPS address. `BOT_ENABLED` stays `"false"` during setup. Use GitHub pushes for subsequent code deployments.

## 3. Generate and upload secrets

```powershell
npm run init-secrets
```

Open the generated `.env` locally and replace `WORKER_URL` with your deployed URL. It contains three different random secrets. Git ignores this file. Never paste it into chat, commit it, or screenshot its contents.

Run these commands and paste each value at its prompt:

```powershell
npx wrangler secret put BOT_TOKEN
npx wrangler secret put ADMIN_SECRET
npx wrangler secret put CRON_SECRET
npx wrangler secret put WEBHOOK_SECRET
```

| Secret | Value |
| --- | --- |
| `BOT_TOKEN` | Existing BotFather token for `@boiko_n8n_test_bot` |
| `ADMIN_SECRET` | Value from `.env` |
| `CRON_SECRET` | Value from `.env` |
| `WEBHOOK_SECRET` | Value from `.env` |

Paste only values, without the name, `=` or quotes. The Telegram token is not needed in GitHub or `.env`. If it was publicly exposed, revoke it in BotFather and use its replacement.

The admin key controls setup/status/recovery. The cron key only checks the schedule; it cannot force an early turn. The webhook key authenticates Telegram. Keep these keys different.

## 4. Switch from n8n and identify the group

1. Disable the old n8n workflow and any polling process for this bot. Telegram supports one webhook per bot.
2. Add `@boiko_n8n_test_bot` to the cleaning group and allow it to send messages. Admin privileges and disabled privacy mode are not normally needed.
3. Register the webhook:

```powershell
npm run admin -- webhook
npm run admin -- webhook-info
```

The registered URL should end in `/telegram`. This replaces the previous webhook; pending updates are not deliberately discarded.

4. Send this command **in your Telegram group**:

```text
/setup@boiko_n8n_test_bot
```

An authorized bot admin receives a registration confirmation in the same chat/topic. Registration does not change the reminder destination or enable reminders: select the chat through private **Admin → Settings → Target chat → Preview changes → Confirm**. Legacy bootstrap discovery (before admin IDs are configured, while disabled) remains silent.

5. Retrieve the ID:

```powershell
npm run admin -- status
```

Under `discoveredChats`, find your group title and copy its `id`, including the minus sign. No third-party ID bot is needed.

6. Save it:

```powershell
npx wrangler secret put CHAT_ID
```

Paste the group ID at the prompt, not the bot's ID or username. If the group later migrates into a supergroup, its ID may change; pause and investigate rather than blindly changing live rotation identity.

## 5. Set up GitHub Actions

In [your repository](https://github.com/ChaFFee2142/telegram-cleaning-bot), open **Settings → Secrets and variables → Actions**:

* **Secrets:** add `CRON_SECRET`, matching Cloudflare and `.env`.
* **Variables:** add `WORKER_URL`, the deployed HTTPS address.
* Do not add the Telegram token to GitHub.

Review and push the project:

```powershell
git status --short
git add .gitignore .env.example .github package.json package-lock.json wrangler.jsonc README.md src scripts test
git diff --cached --stat
git commit -m "Build weekly Telegram cleaning rotation bot"
git push -u origin main
```

If Git asks for identity, set your preferred Git name and email locally. Enter the SSH passphrase in the terminal if requested.

The workflow must be on the repository's **default branch**. Enable Actions if prompted. Open **Actions → Check cleaning rotation → Run workflow**. It should return `disabled`, confirming GitHub can authenticate to the Worker.

## 6. Enable reminders through Telegram

Review **Admin → Schedule** and **Settings**, confirm the target group, then select **Resume** and confirm. No code edit or redeployment is required. Afterwards, optional terminal checks are:

```powershell
npm run admin -- tick
npm run admin -- status
```

Before 9 November at 10:00 Warsaw, `tick` returns `not_started`. After that it sends the current week's reminder unless already sent. A repeated check returns `already_sent`. Do not backdate the configuration just to test: the start date defines all future assignments.

When the first reminder arrives, press Done and verify that the original message changes and the button disappears. Check completion with `npm run admin -- status`. This live Telegram check is still required after deployment; automated tests simulate Telegram.

The enabled state is persisted in the Durable Object. Do not run a separate local deployment for routine schedule changes.

## Reliability and recovery

* **Persistence:** restarts and normal redeploys retain records. Do not delete the Worker, Durable Object namespace, migration entry, or change `household-v1`; this risks losing duplicate prevention.
* **Config guard:** direct legacy configuration changes remain guarded. Use the authenticated, confirmed Telegram migration for future room/timing/target changes instead of editing the original anchor in code.
* **Repeated clicks:** first completion wins. Retries reapply the same edit; Telegram's “message is not modified” counts as success.
* **Failed edits:** completion stays saved. Later checks retry pending edits. Deleted messages or lost bot permissions need operator attention. Inspect `pendingEdits` and Worker logs.
* **Send rejections:** explicit Telegram 4xx errors retry on later checks, respecting `retry_after`. Fix credentials/permissions if rejections persist.
* **Unknown delivery:** Telegram `sendMessage` has no client idempotency key. If the send succeeds but its response is lost, exactly-once delivery cannot be guaranteed. We save intent first and stop automatic resends for that week. GitHub checks fail; status shows `uncertain`. A valid Done click also recovers that message automatically.

For an uncertain send, **inspect Telegram first**, then choose one:

```powershell
# Turn 0 was delivered as message 123: adopt it.
npm run admin -- resolve 0 adopt 123

# OR, you confirmed NO message was delivered for turn 0: allow retry.
npm run admin -- resolve 0 retry
npm run admin -- tick
```

Use the `index` from status, not a room number. Retrying can duplicate a message if it actually arrived. It only resends if that turn is still the current week; old weeks are not backfilled. When message links are available, the final number is the message ID. Otherwise, pressing Done when cleaning is complete is the simplest way to recover a delivered message.

To pause reminders, use **Admin → Pause → Confirm**. Existing Done buttons keep working. Scheduled retries of failed live edits pause too; isolated private test edits can still be repaired.

```powershell
npm run admin -- status
npm run admin -- webhook-info
npx wrangler tail
```

`/health` means the Worker is reachable, not that credentials or schedules work. Watch failed GitHub runs and Cloudflare errors. Public repository workflows can be disabled for inactivity; re-enable them when needed. The Cloudflare backup is independent.

## Free-tier limits

This household bot is designed to fit free allowances, not an unlimited or guaranteed service. SQLite-backed Durable Objects work on Workers Free. Cloudflare performs about 4,320 short backup checks in 30 days. GitHub runs about 720 brief Linux jobs plus manual checks; private repository runs consume your shared allowance. Keep paid overages disabled or configure a zero-spend stopping budget where supported, and check account-wide usage. This workflow uploads no artifacts or caches.

Official references:

* [Durable Objects pricing](https://developers.cloudflare.com/durable-objects/platform/pricing/)
* [Workers pricing](https://developers.cloudflare.com/workers/platform/pricing/)
* [GitHub schedule delays, default branch and inactivity rules](https://docs.github.com/en/actions/reference/workflows-and-actions/events-that-trigger-workflows#schedule)
* [GitHub Actions billing](https://docs.github.com/en/billing/concepts/product-billing/github-actions)
* [Telegram Bot API](https://core.telegram.org/bots/api)

## Files

`src/config.js` defines the schedule; `schedule.js` calculates calendar turns; `engine.js` stores delivery/completion state; `worker.js` handles routes and serialization; `telegram.js` calls Telegram without logging token-bearing URLs. `.github/workflows/reminder.yml` runs schedule checks. `scripts/` contains setup/admin tools and `test/` holds offline regression tests.

No credentials are included. `.env`, `.dev.vars`, dependencies, local runtime data and IDE settings are excluded from Git.

### Undo an accidental completion

After pressing **✅ Done**, the same reminder shows **↩️ Undo Done**. Anyone in the original reminder chat can undo it. Private test reminders remain restricted to their owner. Undo restores the original pending reminder and Done button without sending another message or changing the rotation. Live reversals retain the previous completion in a separate history record. Old button deliveries cannot reverse a newer completion. Private test reminders support the same flow and remain isolated. For a previously completed message without buttons, an admin can use **Admin → Reopen current duty → Confirm** to restore Done on the original message. This also works while paused.

**Admin → Start fresh** opens a new schedule draft with the saved rooms, frequency and destination. Edit its date, time, interval and room order, then preview and confirm. This supersedes the current rotation at the chosen start, clears future swaps, and pauses reminders. Historical records and completion details are retained. When the fresh rotation starts, the previous reminder is labeled replaced and its buttons are disabled. Resume when ready. A new current duty receives its own reminder, so starting fresh can intentionally create a new reminder for the same calendar period. Cancellation leaves everything unchanged.

### Change the current room

Use **Menu → Edit → Swap current turn → choose an upcoming turn → Confirm**. The two rooms exchange these duties; other turns and all dates stay unchanged. Anyone in the configured household group can do this or swap two upcoming turns. Each edit panel belongs to the member who opened it; others must open their own /menu. A delivered reminder is edited in place, including while paused. A completed duty is reopened for the new room, with its previous assignment and completion retained in the admin audit. Old buttons cannot complete the reassigned duty. Confirmation refuses a changed completion or a turn that ended while the menu was open. Uncertain delivery must be resolved first. If no reminder has been sent, the normal scheduler sends it when enabled.

Public schedules show current/upcoming rooms, completion and From/To ranges (To is the next handover time). Destination, pause status and technical notes are omitted. Reminder status remains in the main and admin menus. Admin access is restricted to numeric ADMIN_USER_IDS; group membership only grants the household swapping actions, not destination, pause, reset, room-management or private-test controls.

**Menu → Edit → Set current turn** changes only the active duty to the selected room, leaving every upcoming assignment unchanged. **Swap current turn** exchanges the current room with a selected upcoming duty. Both are available to household members, require confirmation, and preserve the previous assignment/completion in the audit. Set reopens a completed duty for the new room.

### Room colors

The shared `ROOM_COLORS` array in `src/room-colors.js` contains 🔴 🟣 🟡 🟢 🔵 🟠 🟤 ⚫ ⚪. Existing rooms initially receive colors in their saved order. Stable room IDs retain their colors through renames, reordering and duty swaps. Added rooms receive an unused color when available (colors repeat beyond nine room identities).

Anyone in the household group can use **Menu → Edit → Swap colors → select two rooms → Confirm**. Colors change in schedules, room editors, Set/Swap choices, previews and new reminders. The current delivered reminder is refreshed, preserving its Done status. Historical messages and private tests are not bulk-edited. Color changes are persisted and audited, and stale confirmations are rejected. No duties or dates change.

**Edit → Set color** lets household members select a room and an unused palette color, then confirm. Used colors are hidden and availability is rechecked on confirmation. Use Swap colors for occupied colors. Violet replaces orange in the default order; the original saved orange/violet assignments are exchanged once during palette upgrade, preserving uniqueness. Explicit new color choices persist unchanged.

### Vacations and extra duties

Household members can use **Edit → Skip turn** to remove an upcoming duty: later rooms move one period earlier. **Insert turn** adds a selected available room before an upcoming duty and moves later duties one period later. Both show a five-turn preview and require confirmation; duties already started or recorded cannot shift. Pending timing changes form a boundary: choose a turn after those settings take effect. Existing future assignment overrides move with their duties.

**Edit → Room availability** lets members mark a room Away or Available again. This rebuilds the rotation from the next duty, excluding away rooms until someone restores them. The confirmation lists the next rooms and warns that future swaps are cleared. At least one room must stay available. Current/completed duties, dates already started, and history remain intact. Use Set/Swap current turn if the person leaving owns the current duty. Reminders remain in their existing enabled/paused state. These exceptions can create unequal workloads; the bot does not silently compensate later.

When **Settings → Start date** selects a date at or before the current duty’s start, Preview explicitly offers a fresh rotation instead of blocking. Confirmation preserves old records, supersedes the current duty, clears future swaps and pauses reminders. Review the displayed room order before confirming, then Resume when ready. The chosen first period must still include today or be in the future; an already-ended period is rejected. Cancel changes nothing.

**Edit → Skip current turn** immediately advances the next room into the current period and shifts subsequent duties one period earlier. Dates stay fixed. Confirmation shows the next five duties. The current reminder is edited in place, Done is cleared, old buttons expire, and the previous assignment/completion is retained in the audit. Uncertain delivery and later delivered records still block the operation. Pending schedule changes do not: people and existing swaps shift one slot earlier across schedule boundaries, while each slot keeps its original dates and timing.

Fresh reset defaults now restore the original household order: Vladimir → Kristina & Nazar → Keith → Roman, using stable room IDs even after renaming. Added rooms follow those four. Away rooms remain excluded. A backdated Settings restart also restores this order in its explicit preview. Reset pauses reminders as before; review the preview, confirm, then Resume.

In **Admin → Start fresh → Starting room**, choose where the fresh cycle begins. Vladimir is the default when available; selecting Keith rotates the draft to Keith → Roman → Vladimir → Kristina & Nazar. Away rooms cannot be selected. The change stays in the draft until Preview → Confirm; Cancel leaves the live schedule untouched.

Fresh reset includes seven quick-date buttons for the previous seven calendar days (yesterday back through seven days ago), labeled with weekday and date. They recalculate in Warsaw time whenever the settings screen renders; **Refresh dates** refreshes them explicitly. Selecting one only changes the draft; Preview and Confirm are still required. Existing period validation still applies.

**Start weekday** selects that day in the current Warsaw calendar week, Monday through Sunday, independent of the existing draft date. Choosing Monday on Thursday or Sunday selects the preceding Monday; choosing Monday on Monday selects today. Sunday selects the end of the current week. The result remains a draft until confirmation.

Menus expire after 30 minutes of inactivity; valid button interactions and text input extend this timeout. Scheduled checks remove expired menu messages even while reminders are paused (normally on the next 10-minute check). Opening a new menu also cleans expired sessions. Expired confirmations never apply changes. Failed cleanup is retried on later checks; messages Telegram no longer permits deleting are edited to remove their buttons instead.


## Isolated development bot

`main` remains production. Develop and test on `dev`, then merge to `main` only when ready to update the household bot.

The dev Worker is available at https://telegram-cleaning-bot-dev.spboiko.workers.dev.

The `dev` Wrangler environment deploys `telegram-cleaning-bot-dev`, with its own Durable Object storage and secrets. Never bind it to the production Worker or reuse the live Telegram bot token: Telegram permits only one webhook per bot. Use a separate BotFather bot and a private chat or dedicated test group.

```sh
git switch dev
npm ci
npm run check:dev
npm run deploy:dev
node scripts/init-secrets.js --dev
```

Set `.env.dev`'s `WORKER_URL` to the dev URL. Upload its generated `ADMIN_SECRET`, `CRON_SECRET`, and `WEBHOOK_SECRET` using `npx wrangler secret put NAME --env dev`. Set the separate `BOT_TOKEN`, your `ADMIN_USER_IDS`, and a test-only `CHAT_ID` with the same `--env dev` flag. Set `env.dev.vars.BOT_USERNAME` in `wrangler.jsonc` to your test bot username without `@`, then redeploy. Without a username, bare commands work; addressed commands are ignored.

```sh
npm run admin:dev -- webhook
npm run admin:dev -- status
```

Start the test bot privately, then use `/admin`. Reminders initially remain paused; configure and resume the test schedule when ready. The dev cron checks every 10 minutes, including menu cleanup. The GitHub reminder workflow runs only from `main`, so manually dispatching it from `dev` cannot tick production.

For automatic dev deployments, connect the separate `telegram-cleaning-bot-dev` Worker to this repository in Cloudflare Workers Builds. Select production branch `dev`, deploy command `npm run deploy:dev`, and disable builds from other branches. Keep the existing live Worker's production branch at `main` with other-branch builds disabled. Until that separate build connection is configured, deploy dev explicitly with `npm run deploy:dev`.

Local commands `npm run dev`, `npm run check:dev`, and `npm run admin:dev` use the dev environment. The existing `npm run deploy` and `npm run admin` still target production.


### Send the current reminder immediately

Use **Admin → Send current reminder now → Confirm**. The preview shows the person, date range, destination, and Done status. An unsent current duty is posted immediately; an already-posted reminder is refreshed in place, retaining its destination, completion and buttons. This does not change turn order or enable automatic reminders. A future rotation must start before its reminder can be sent. A deleted existing message is not silently reposted.

After **Start fresh**, you can use this button without Resume or waiting for cron. The superseded reminder is labeled **Replaced reminder** and its Done/Undo buttons are removed when the new rotation takes effect. Completion history stays saved. Failed retirement edits retry on scheduled checks even while reminders are paused; old callbacks are rejected immediately once the replacement is effective.

Confirmations recheck the current turn, schedule revision and completion. Repeated clicks and scheduler overlap reuse the same saved delivery record. If Telegram may have accepted a send but its response is lost, the bot blocks further sends until that uncertain delivery is resolved; explicit rejections can be retried after Telegram's delay. Refreshing an existing message does not bump it to the bottom of the chat or send a new notification.
