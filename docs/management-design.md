# Compatibility audit and runtime migration design

## Baseline and risks

The existing singleton Durable Object (`household-v1`, class `RotationStore`) serializes whole operations, including network awaits. It owns `config`, `turn:<index>`, `dirty:<index>`, discovered chat IDs and command deduplication. `config` guards the original four-room Monday rotation; delivery intent is saved before calling Telegram. Published `done:<index>:<nonce>` buttons refer to saved messages, not today's computed turn.

Risks identified before extending it:

1. Changing the original anchor/order would reinterpret historical turn numbers and could resend messages.
2. A test using the household destination or `turn:` records could complete real duty.
3. Two admins or a repeated confirmation could overwrite one another or swap twice.
4. A username or a visible button is not authorization, particularly in group chats.
5. Runtime pause cannot depend solely on a deployment variable if Telegram must resume immediately.
6. Moving a handover to a DST transition needs a precise gap/fold policy.

## Compatibility contract

No Worker, namespace, class, singleton name, migration tag, secret or existing record is deleted or renamed. Existing `done:` callbacks and completion edits continue using their saved original chat and message IDs. The same `reminderContent` renderer handles live and test bodies, buttons and completed edits. Tests add a visible prefix and use a different callback namespace.

`ManagedEngine` extends the original engine. The original delivery, ambiguous-send recovery, completion and edit-retry paths remain shared. It changes only how the current assignment, target and enabled state are obtained. The default calendar is unchanged.

`runtime:v1` is created lazily by an authenticated, confirmed management change. Until then the read-only projection uses saved legacy `config` (or initial code config), existing overrides, `CHAT_ID` and `BOT_ENABLED`. Read-only menus and tests never create runtime state or bind the legacy config. The original code-config guard still applies to the legacy scheduler. After adoption, persisted version snapshots become the schedule authority; code config is no longer silently applied.

## Versioned schedule semantics

Each version has a unique ID, a globally monotonic `baseIndex`, optional `endIndex`, first due date/time, interval in calendar days, target chat and ordered stable room IDs with display-name snapshots. New interval edits store `intervalDays`; existing `weeks` versions are read as `weeks * 7`, without rewriting historical versions or records. Confirmed changes retain all active/historical version prefixes and all `turn:` and completion records. Versions that have not started can be replaced; the audit entry preserves the previous version configuration and overrides.

Room order in a draft starts with the next regular room, so renaming alone does not restart the rotation. Add/remove/reorder/rename applies at the next unstarted global index. A room removal never deletes its historical name or duty. At most 12 active rooms are supported. Frequency is 1–365 calendar days; selecting a weekday changes the first date only. Nonmultiples of seven move through weekdays while keeping the same Warsaw local time. Legacy input sessions still interpret their weeks prompt as weeks, not days.

The new first due instant must be at or after the existing next handover and strictly after now. If moved later, the current assignment remains current until the new start; no extra old-calendar turns are generated in that gap. Moving a time earlier may require choosing a later start date. No confirmed change can affect an already-started turn or any turn with a delivery record, even a rejected/uncertain one. Migration refuses unexpected future delivery records.

Future overrides are cleared only as part of the explicitly labelled migration confirmation. Its preview states how many overrides will be cleared. This avoids dangling IDs after room removal and makes the effect visible. A pure swap changes just two upcoming indexes in the same schedule version. A safe reversal checks both still-future assignments against the saved post-swap identities and version; the original audit entry stays immutable and a separate reversal record is added.

Warsaw local-date arithmetic handles month/year boundaries. For a missing DST spring time, shift forward by the gap (02:30 becomes 03:30). For a repeated autumn time, use the first occurrence. Persistent turn IDs and delivery intent prevent another reminder at the repeated clock time.

## Authorization, concurrency and menus

`ADMIN_USER_IDS` is a Cloudflare secret containing comma/space-separated numeric Telegram user IDs. Invalid lists fail closed. Server-side checks use `from.id`, never usernames. Administrative panels are allowed in an admin's private chat or the current target chat. `/setup` from an authorized admin can register another group for later selection. Public Menu and Schedule remain available in the target chat. Group members can see admin panel text, but cannot operate it without permission.

Menus bind a random token to an owner, chat, message and 30-minute expiry. Each screen has a revision; stale buttons refresh rather than replaying actions. Another authorized admin must open their own panel. Every state-changing preview carries a runtime revision checked again at confirmation, including time-boundary and delivery-record validation. Runtime state, consumed confirmation and immutable audit record are saved in one multi-key atomic Durable Object write. Existing serialization prevents request interleaving across network awaits.

Callbacks are acknowledged at the authenticated webhook before queuing work. Group text input is accepted only from the owner replying to the exact menu message. Private inputs use the latest active input prompt. Public command suggestions are convenience, never an access boundary.

## Test isolation and pausing

Tests target the requesting authorized user's positive private ID, never `CHAT_ID` or a caller-supplied destination. `test:` and `testdirty:` are separate from `turn:` and `dirty:`. The next upcoming assignment is copied for rendering; no live send marker, assignment, completion or configuration is written. Every new Test button action creates a new random test ID; repeated delivery of the same button does not. Test Done requires both that user ID and that private chat. Failed test edits retry privately even when automatic live reminders are paused.

Enabled state is stored in `runtime:v1`; Pause/Resume takes effect immediately after confirmation. `BOT_ENABLED` is an initialization default only after adoption, not a continuing veto on Telegram Resume. Paused menus do not freeze calendar progression. Existing Done buttons remain active. On resume, a previously sent current turn is not resent; an unsent current turn is sent at the next normal check. Entirely missed older turns are not backfilled.

## Deployment and rollout

Only GitHub main → Cloudflare Workers Builds deploys production code. No eager migration or auto-enabling occurs on deployment. Existing credentials stay in Cloudflare; `ADMIN_USER_IDS` is the sole new credential/config secret. Register it once, refresh command suggestions, verify a private test, then use explicit Telegram confirmations for runtime changes. Destructive future-room changes are never auto-applied by deployment.

Rollback code must understand `runtime:v1`: reverting to the original legacy-only scheduler after runtime adoption could ignore approved changes. Prefer a forward fix, or pause and export/review runtime state before deploying older code. Do not erase the Durable Object to roll back. No generic reset endpoint is introduced.
