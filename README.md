# Telegram cleaning rotation

Weekly reminders for **@boiko_n8n_test_bot**, using GitHub Actions and a Cloudflare Worker. No n8n, Docker, server, or always-on PC.

**Deployment:** GitHub `main` is the source of truth for code and configuration. Cloudflare Workers Builds deploys that branch automatically. Reminders remain disabled during private-chat testing.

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

Telegram's command suggestions list `/schedule`, and the private-chat Menu button opens the command list. Registration happens during `npm run admin -- webhook`. For an existing deployment, update it and register the menu separately:

```powershell
# Push the updated code to main and wait for the Cloudflare build to succeed.
npm run admin -- commands
npm run admin -- commands-info
```

Reopen the Telegram chat if its command suggestions have not refreshed. `/setup` remains a manual setup command rather than a household menu item. Existing language-specific or chat-specific command overrides set elsewhere can take precedence over this default menu. See [Telegram's command documentation](https://core.telegram.org/bots/features#commands).

Send `/schedule` in the configured group (or `/schedule@boiko_n8n_test_bot` to address this bot explicitly). It posts the current room, its date range and completion status, followed by the next three turns. Before the first week, it lists the first four turns instead. It uses the same Monday 10:00 calendar as reminders and does not advance the rotation or create a Done button.

The command works after `CHAT_ID` is configured, including while reminders are paused; the response labels the paused state. Other chats and commands addressed to other bots are ignored. In forum groups the reply stays in the command's topic. Repeated delivery of the same command is deduplicated persistently. If a network failure makes response delivery uncertain, send a fresh `/schedule` rather than waiting for an automatic resend. Once enabled checks have saved the rotation, schedule replies use that saved configuration.

## Architecture and timing

```text
GitHub Actions: hourly check ───────┐
                                  ├─> Worker ─> Durable Object ─> Telegram
Cloudflare Cron: 10-minute backup ─┘                    ↑
Telegram button ─> authenticated webhook ───────────────┘
```

Cloudflare stores delivery and completion records persistently in a SQLite-backed Durable Object. Both schedulers use the same object and serialize operations. GitHub receives only a scheduling key; **the Telegram token lives in Cloudflare Secrets**.

Calendar weeks determine rotation across month/year boundaries and daylight-saving changes. GitHub's UTC heartbeat runs hourly; the Worker interprets Warsaw time. Cloudflare checks at minutes 00, 10, 20, 30, 40 and 50.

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

There is deliberately no public reply. While disabled, the bot saves the chat ID for your private setup check.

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

## 6. Enable reminders

Confirm names, date and time in `src/config.js` and the target `CHAT_ID`. Change `BOT_ENABLED` to `"true"` in `wrangler.jsonc`, commit and push that change, then wait for the Cloudflare build to succeed. Afterwards:

```powershell
npm run admin -- tick
npm run admin -- status
```

Before 9 November at 10:00 Warsaw, `tick` returns `not_started`. After that it sends the current week's reminder unless already sent. A repeated check returns `already_sent`. Do not backdate the configuration just to test: the start date defines all future assignments.

When the first reminder arrives, press Done and verify that the original message changes and the button disappears. Check completion with `npm run admin -- status`. This live Telegram check is still required after deployment; automated tests simulate Telegram.

The successful build deploys the enabled configuration from GitHub. Do not run a separate local deployment.

## Reliability and recovery

* **Persistence:** restarts and normal redeploys retain records. Do not delete the Worker, Durable Object namespace, migration entry, or change `household-v1`; this risks losing duplicate prevention.
* **Config guard:** after the first enabled check, changes to room order, start date, timezone, time or chat ID are rejected. Plan a state migration for a live schedule change.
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

To pause reminders, set `BOT_ENABLED` to `"false"`, commit and push to `main`, then wait for the successful build. Existing Done buttons keep working. Scheduled retries of failed edits pause too.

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
