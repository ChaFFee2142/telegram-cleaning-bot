import { parseCommand } from "./commands.js";
import { colorMap, roomLabel, ROOM_COLORS, availableColors } from "./room-colors.js";
import { assignment, current, nextIndex, dateString, intervalDays, validateVersion, deliveryTarget, warsawInstant } from "./runtime.js";
import { dateNumber, reminderContent, dutyRange } from "./schedule.js";
import { UserError } from "./user-error.js";

export const commands = [
  { command: "menu", description: "Open the cleaning menu" },
  { command: "schedule", description: "Show cleaning duty and upcoming turns" },
  { command: "admin", description: "Open management (authorized users only)" },
  { command: "setup", description: "Register this chat (authorized users only)" },
  { command: "cancel", description: "Cancel your pending menu input" },
];
export function parseAdminIds(value) {
  if (!value) return new Set();
  const parts = String(value).split(/[\s,]+/).filter(Boolean);
  if (!parts.length || parts.some(id => !/^[1-9]\d{0,15}$/.test(id))) return new Set();
  return new Set(parts);
}
const MENU_IDLE_MS = 30 * 60 * 1000;
const DAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const timeText = v => `${String(v.hour).padStart(2, "0")}:${String(v.minute).padStart(2, "0")}`;
// Reset uses the original household order, not the phase of the last schedule version.
const freshOrder = rooms => [...rooms].sort((a,b) => {
  const rank = r => /^room[0-3]$/.test(r.id) ? Number(r.id.slice(4)) : 4;
  return rank(a)-rank(b);
});
const cleanName = name => String(name || "Housemate").replace(/[\r\n\u0000-\u001f]/g, " ").slice(0, 80);

export class ManagementMenu {
  constructor(engine, ids, username) { this.username = username; this.engine = engine; this.storage = engine.storage; this.ids = parseAdminIds(ids); }
  now() { return this.engine.now(); }
  id() { return this.engine.uuid().replaceAll("-", ""); }
  api(method, payload) { return this.engine.telegram(method, payload); }
  isAdmin(from) { return !from?.is_bot && this.ids.has(String(from?.id)); }
  async allowedChat(chat, from) {
    if (!chat) return false;
    if (chat.type === "private" && String(chat.id) === String(from?.id) && this.isAdmin(from)) return true;
    const model = await this.engine.runtime.read();
    return String(chat.id) === deliveryTarget(model);
  }
  button(s, text, action, arg = "") {
    const data = `m:${s.id}:${s.rev}:${action}${arg === "" ? "" : `:${arg}`}`;
    if (new TextEncoder().encode(data).length > 64) throw new UserError("CALLBACK_TOO_LONG");
    return { text, callback_data: data };
  }
  async screen(s) {
    const model = await this.engine.runtime.read();
    const label = room => roomLabel(s.draft ? { ...model, versions: [...model.versions, s.draft] } : model, room);
    const b = (text, action, arg) => this.button(s, text, action, arg);
    let text, rows = [];
    if (s.screen === "menu") {
      text = `🧹 CLEANING MENU\n${model.enabled ? "▶️ Reminders enabled" : "⏸ Reminders paused"}`;
      rows = [[b("📅 Schedule", "schedule")], [b("✏️ Edit", "edit")], [b("🔧 Admin", "admin")]];
    } else if (s.screen === "edit") {
      text = "✏️ EDIT\nSet the current room directly, or swap duties between two turns.";
      rows = [[b("🔄 Swap upcoming turns", "swap")], [b("🏠 Set current turn", "setcurrent"), b("🔄 Swap current turn", "currentroom")], [b("⏭ Skip current turn", "skipcurrent")], [b("⏭ Skip upcoming turn", "skipturn"), b("➕ Insert turn", "insertturn")], [b("🏖 Room availability", "availability")], [b("🎨 Set color", "setcolor"), b("🔄 Swap colors", "colors")], [b("Back", "menu")]];
    } else if (s.screen === "turnshift") {
      text = s.shiftMode === "skip" ? "⏭ SKIP A TURN\nChoose an upcoming duty to remove. Later duties move one period earlier." : "➕ INSERT A TURN\nChoose where to insert a duty. This and later duties move one period later.";
      const first = nextIndex(model, this.now());
      rows = Array.from({length:8}, (_,i) => { const t = assignment(model, first+i); return [b(`${t.dueDate} — ${label(t)}`, "shiftpick", t.index)]; });
      rows.push([b("Back", "edit"), b("Cancel", "cancel")]);
    } else if (s.screen === "insertroom") {
      text = "➕ INSERT A TURN\nChoose the room for the extra duty.";
      s.insertRooms = model.versions.at(-1).rooms.filter(r => !model.versions.at(-1).excludedIds?.includes(r.id));
      rows = s.insertRooms.map((r,i) => [b(label(r), "insertpick", i)]);
      rows.push([b("Back", "insertturn"), b("Cancel", "cancel")]);
    } else if (s.screen === "availability") {
      const v = model.versions.at(-1); s.availabilityRooms = v.rooms;
      text = "🏖 ROOM AVAILABILITY\nTap a room to mark it away or available. Changes apply from the next duty; the current duty stays unchanged.";
      rows = v.rooms.map((r,i) => [b(`${v.excludedIds?.includes(r.id) ? "🏖 Away" : "✅ Available"} — ${label(r)}`, "away", i)]);
      rows.push([b("Back", "edit"), b("Cancel", "cancel")]);
    } else if (s.screen === "colors") {
      s.colorRooms = [...new Map(model.versions.filter(v => v.endIndex == null || v.endIndex >= (current(model, this.now())?.index ?? 0)).flatMap(v => v.rooms).map(r => [r.id, r])).values()];
      text = s.colorFirst == null ? "🎨 SWAP ROOM COLORS\nChoose the first room." : "🎨 SWAP ROOM COLORS\nChoose the other room. Duties stay unchanged.";
      if (s.settingColor) text = "🎨 SET ROOM COLOR\nChoose a room.";
      rows = s.colorRooms.map((r, i) => r.id === s.colorFirst ? null : [b(label(r), "pickcolor", i)]).filter(Boolean);
      rows.push([b("Back", "edit"), b("Cancel", "cancel")]);
    } else if (s.screen === "palette") {
      s.availableColors = availableColors(model);
      text = "🎨 CHOOSE AN UNUSED COLOR\n" + (s.availableColors.length ? "Only unassigned colors are shown." : "All colors are assigned. Use Swap colors instead.");
      rows = s.availableColors.map(c => [b(c, "choosecolor", ROOM_COLORS.indexOf(c))]);
      rows.push([b("Back", "setcolor"), b("Cancel", "cancel")]);
    } else if (s.screen === "admin") {
      text = `🧹 Cleaning Management\n${model.enabled ? "▶️ Reminders enabled" : "⏸ Reminders paused"}`;
      rows = [[b("📅 Schedule", "schedule"), b("🧪 Test Reminder", "test")], [b("📨 Send current reminder now", "sendnow")],
        [b("🔄 Swap Turns", "swap"), b("👥 Manage Rooms", "rooms")],
        [b("🏠 Set current turn", "setcurrent"), b("🔄 Swap current turn", "currentroom")],
        [b("⚙️ Settings", "settings"), b(model.enabled ? "⏸ Pause" : "▶️ Resume", "toggle")],
        [b("↩️ Reopen current duty", "reopen"), b("🆕 Start fresh", "reset")], [b("📜 Changes / Undo", "changes")], [b("Back", "menu")]];
    } else if (s.screen === "schedule") {
      text = await this.engine.scheduleView();
      rows = [[b("Back", "menu")]];
    } else if (s.screen === "currentroom") {
      const turn = current(model, this.now());
      if (!turn) throw new UserError("The rotation has not started yet.");
      s.currentIndex = turn.index; s.currentRevision = model.revision;
      s.currentRooms = [];
      text = `🏠 SWAP CURRENT DUTY\n${label(turn)} — ${turn.dueDate}\nChoose an upcoming turn to exchange with.`;
      for (let i = turn.index + 1; i <= turn.index + 8; i++) {
        const other = assignment(model, i);
        if (other.version === turn.version && other.roomId !== turn.roomId) {
          s.currentRooms.push(other);
          rows.push([b(`${other.dueDate} — ${label(other)}`, "assigncurrent", s.currentRooms.length - 1)]);
        }
      }
      if (s.setCurrent) {
        text = `🏠 SET CURRENT DUTY\n${label(turn)} — ${turn.dueDate}\nChoose a room. Upcoming turns stay unchanged.`;
        s.currentRooms = model.versions.find(v => v.id === turn.version).rooms.filter(r => r.id !== turn.roomId).map(r => ({ roomId: r.id, room: r.name }));
        rows = s.currentRooms.map((r, i) => [b(label(r), "assigncurrent", i)]);
      }
      rows.push([b("Back", s.household ? "edit" : "admin"), b("Cancel", "cancel")]);
    } else if (s.screen === "swap") {
      const first = nextIndex(model, this.now());
      text = s.first == null ? "🔄 Select the first upcoming turn." : "🔄 Select the other turn.";
      for (let i = first; i < first + 8; i++) {
        const t = assignment(model, i);
        if (i !== s.first) rows.push([b(`${t.dueDate} — ${label(t)}`, "pick", i)]);
      }
      rows.push([b("Back", s.household ? "edit" : "admin"), b("Cancel", "cancel")]);
    } else if (s.screen === "confirm") {
      text = s.preview;
      rows = [[b("✅ Confirm", "confirm"), b("Cancel", "cancel")]];
    } else if (s.screen === "rooms") {
      text = "👥 Future rotation\n" + s.draft.rooms.map((r, i) => `${i + 1}. ${label(r)}`).join("\n") +
        `\n\nChanges start ${s.draft.startDate} at ${timeText(s.draft)}. Existing turns stay unchanged.`;
      rows = s.draft.rooms.map((r, i) => [b(label(r), "room", i)]);
      rows.push([b("➕ Add room", "add")], [b("Preview changes", "preview")], [b("Back", "admin"), b("Cancel", "cancel")]);
    } else if (s.screen === "room") {
      const i = s.roomIndex, room = s.draft.rooms[i];
      text = `👥 ${label(room)}\nPosition ${i + 1} of ${s.draft.rooms.length}`;
      rows = [[b("✏️ Rename", "rename")], [b("↑ Move up", "up"), b("↓ Move down", "down")],
        [b("Remove room", "remove")], [b("Back", "roomlist"), b("Cancel", "cancel")]];
    } else if (s.screen === "settings") {
      const v = s.draft;
      text = `${s.reset ? "🆕 Start fresh (reminders will pause)" : "⚙️ Schedule settings"}${s.reset ? "\nStarting room: " + label(v.rooms.find(r => !v.excludedIds?.includes(r.id))) : ""}\nStart: ${v.startDate} (${DAYS[new Date(v.startDate + "T00:00:00Z").getUTCDay()]})\nTime: ${timeText(v)} Europe/Warsaw\nFrequency: every ${intervalDays(v)} calendar day(s)${intervalDays(v) === 7 ? " (weekly)" : ""}\nTarget: ${v.chatId || "not set"}\nReminders: ${model.enabled ? "enabled" : "paused"}${intervalDays(v) % 7 ? "\nThe weekday changes each turn; the Warsaw time stays the same." : ""}`;
      rows = [[b("Start weekday", "weekday"), b("Time", "time")], [b("Frequency", "frequency"), b("Start date", "date")],
        [b("Target chat", "target"), b("Edit draft rooms", "roomlist")], [b("Preview changes", "preview")], [b("Back", "admin"), b("Cancel", "cancel")]];
      if (s.reset) {
        const today = new Intl.DateTimeFormat("en-CA", { timeZone:"Europe/Warsaw", year:"numeric", month:"2-digit", day:"2-digit" }).format(this.now());
        s.recentDates = Array.from({length:7}, (_,i) => dateString(dateNumber(today) - 7 + i));
        const dateButtons = s.recentDates.map(date => {
          const caption = new Intl.DateTimeFormat("en-GB", { timeZone:"UTC", weekday:"short", day:"numeric", month:"short" }).format(new Date(date+"T12:00:00Z"));
          return b(caption, "recentdate", date);
        });
        text += "\n\nQuick start date — previous 7 days:";
        rows.unshift(dateButtons.slice(0,3), dateButtons.slice(3), [b("🏁 Starting room", "startroom"), b("↻ Refresh dates", "refreshdates")]);
      }
    } else if (s.screen === "startroom") {
      text = "🏁 CHOOSE STARTING ROOM\nThe rotation continues in order from this room. Away rooms are excluded.";
      s.startRooms = s.draft.rooms.filter(r => !s.draft.excludedIds?.includes(r.id));
      rows = s.startRooms.map((r,i) => [b(label(r), "startpick", i)]);
      rows.push([b("Back", "settinglist"), b("Cancel", "cancel")]);
    } else if (s.screen === "frequency") {
      text = "How often should cleaning duty change?\nCalendar days keep the same Warsaw time, including daylight-saving changes.";
      rows = [[b("Daily", "period", 1), b("Every 3 days", "period", 3)],
        [b("Every 5 days", "period", 5), b("Weekly (7 days)", "period", 7)],
        [b("Every 2 weeks", "period", 14), b("Every 4 weeks", "period", 28)],
        [b("Custom days…", "days")], [b("Back", "settinglist"), b("Cancel", "cancel")]];
    } else if (s.screen === "weekday") {
      text = "Choose a day in the current week (Monday–Sunday). Monday selects this week’s Monday. Later turns follow the selected days interval.";
      rows = [1,2,3,4,5,6,0].map(i => [b(DAYS[i], "day", i)]);
      rows.push([b("Back", "settinglist"), b("Cancel", "cancel")]);
    } else if (s.screen === "target") {
      text = "Choose a registered target chat. To register a new group, add the bot and send /setup there from an authorized admin account.";
      const chats = await this.storage.get("discoveredChats") ?? [];
      s.targets = chats.filter(c => ["private", "group", "supergroup"].includes(c.type)).slice(0, 10);
      rows = s.targets.map((c, i) => [b(`${c.title} (${c.id})`.slice(0, 90), "chat", i)]);
      rows.push([b("Back", "settinglist"), b("Cancel", "cancel")]);
    } else if (s.screen === "input") {
      text = s.prompt + "\n\nReply to THIS menu message with the value. In private chat you can also send the value normally.";
      rows = [[b("Back", s.input === "rename" || s.input === "add" ? "roomlist" : "settinglist"), b("Cancel", "cancel")]];
    } else if (s.screen === "changes") {
      const entries = [...(await this.storage.list({ prefix: "audit:" })).entries()].sort((a, b) => b[1].at.localeCompare(a[1].at)).slice(0, 8);
      text = "📜 Recent changes\n" + (entries.length ? entries.map(([, e]) => `${e.at}\n${e.description}`).join("\n\n") : "No changes yet.");
      s.undoIds = [];
      for (const [key, entry] of entries) if (entry.type === "swap" && !await this.storage.get(`undone:${key}`)) s.undoIds.push(key);
      rows = s.undoIds.map((key, i) => [b(`Reverse swap ${i + 1}`, "undo", i)]);
      rows.push([b("Back", "admin")]);
    } else {
      text = s.notice || "Done.";
      rows = [[b("Back", s.household ? "edit" : s.owner ? "admin" : "menu"), b("Cancel", "cancel")]];
    }
    if (s.error) text = `${s.error}\n\n${text}`;
    return { text, reply_markup: { inline_keyboard: rows } };
  }

  async cleanupExpired() {
    for (const [, s] of await this.storage.list({ prefix: "menu:" })) {
      if (this.now().getTime() < s.expires) continue;
      try { await this.removeExpired(s); }
      catch { /* Keep the session so the next scheduled check retries cleanup. */ }
    }
  }

  async removeExpired(s) {
    if (s.messageId) {
      const target = { chat_id: s.chatId, message_id: s.messageId };
      try { await this.api("deleteMessage", target); }
      catch (error) {
        if (error.message !== "TELEGRAM_MESSAGE_NOT_FOUND") {
          if (error.message !== "TELEGRAM_MESSAGE_CANNOT_DELETE") throw error;
          // Telegram cannot delete older messages; at least remove dead buttons.
          try {
            await this.api("editMessageText", { ...target, text: "Menu expired. Send /menu to open a new one.", reply_markup: { inline_keyboard: [] } });
          } catch (editError) {
            if (editError.message !== "TELEGRAM_MESSAGE_NOT_FOUND") throw editError;
          }
        }
      }
    }
    const inputKey = `input:${s.chatId}:${s.owner}`;
    if (await this.storage.get(inputKey) === s.id) await this.storage.delete(inputKey);
    await this.storage.delete(`menu:${s.id}`);
  }

  async open(message, admin = false, screen) {
    if (!message?.from || message.from.is_bot || !Number.isSafeInteger(message.message_id)) return { status: "ignored" };
    if (admin && !this.isAdmin(message.from)) return { status: "unauthorized" };
    if (!await this.allowedChat(message.chat, message.from)) return { status: "ignored" };
    const dedup = `menucmd:${message.chat.id}:${message.message_id}`;
    const oldId = await this.storage.get(dedup);
    if (oldId) return { status: "already_handled" };
    await this.cleanupExpired();
    const s = { id: this.id().slice(0, 16), rev: 0, owner: admin ? String(message.from.id) : null,
      chatId: String(message.chat.id), private: message.chat.type === "private", threadId: message.message_thread_id,
      screen: screen ?? (admin ? "admin" : "menu"), expires: this.now().getTime() + MENU_IDLE_MS };
    const content = await this.screen(s);
    await this.storage.put({ [dedup]: s.id, [`menu:${s.id}`]: s });
    let result;
    try { result = await this.api("sendMessage", { chat_id: s.chatId, ...content, ...(s.threadId ? { message_thread_id: s.threadId } : {}) }); }
    catch (error) { if (error.definitive) await this.storage.delete(dedup); throw error; }
    if (result?.message_id) await this.storage.put(`menu:${s.id}`, { ...s, messageId: result.message_id });
    return { status: "menu_opened" };
  }

  async render(s) {
    const content = await this.screen(s);
    // Save screen choices (e.g. target chat IDs) before they are exposed as buttons.
    await this.storage.put(`menu:${s.id}`, s);
    await this.api("editMessageText", { chat_id: s.chatId, message_id: s.messageId, ...content });
  }

  async callback(query) {
    const match = /^m:([a-f0-9]{16}):(\d+):([a-z]+)(?::([a-zA-Z0-9_-]+))?$/.exec(query.data ?? "");
    if (!match) return { status: "ignored" };
    const [, id, revision, action, arg] = match;
    const s = await this.storage.get(`menu:${id}`);
    const publicAction = ["menu", "schedule"].includes(action);
    const householdAction = ["edit", "skipcurrent", "skipturn", "insertturn", "shiftpick", "insertpick", "availability", "away", "colors", "setcolor", "choosecolor", "pickcolor", "swap", "pick", "setcurrent", "currentroom", "assigncurrent", "cancel"].includes(action) || (action === "confirm" && ["swap", "currentroom", "colors", "shift", "availability"].includes(s?.pending?.type));
    if (!s || !query.from || !query.message || String(query.message.chat?.id) !== s.chatId ||
        (s.messageId && s.messageId !== query.message.message_id) || query.from?.is_bot) {
      await this.engine.answer(query, "This menu is not available. Send /menu again."); return { status: "ignored" };
    }
    if ((s.owner && s.owner !== String(query.from?.id)) || (!publicAction && !householdAction && !this.isAdmin(query.from))) {
      await this.engine.answer(query, "Only the authorized menu owner can manage this rotation. Use your own /admin."); return { status: "unauthorized" };
    }
    if (this.now().getTime() >= s.expires || !await this.allowedChat(query.message.chat, query.from)) {
      await this.engine.answer(query, "This menu expired. Open /menu again.");
      if (this.now().getTime() >= s.expires) await this.removeExpired({ ...s, messageId: query.message.message_id });
      return { status: "expired" };
    }
    await this.engine.answer(query, +revision === s.rev ? "" : "Menu refreshed. Please choose again.");
    s.expires = this.now().getTime() + MENU_IDLE_MS;
    s.messageId ??= query.message.message_id;
    if (+revision !== s.rev) { await this.render(s); return { status: "stale" }; }
    s.rev++;
    s.error = undefined;
    if (!publicAction) s.owner ??= String(query.from.id);
    const model = await this.engine.runtime.read();
    try { await this.act(s, action, arg, model, query); }
    catch (error) {
      if (!(error instanceof UserError) || /^[A-Z0-9_]+$/.test(error.message ?? "")) throw error;
      s.error = error.message;
      if (s.screen === "confirm") { s.screen = s.household ? "edit" : "admin"; s.pending = undefined; }
    }
    await this.render(s);
    return { status: "menu_updated" };
  }

  async act(s, action, arg, model, query) {
    const label = room => roomLabel(s.draft ? { ...model, versions: [...model.versions, s.draft] } : model, room);
    const back = () => { s.screen = s.household ? "edit" : "admin"; s.pending = s.draft = s.input = s.first = undefined; s.reset = false; s.colorFirst = undefined; };
    if (action === "menu") { back(); s.owner = null; s.screen = "menu"; }
    else if (action === "admin") { s.household = false; back(); }
    else if (action === "edit") { s.household = true; back(); }
    else if (action === "cancel") back();
    else if (action === "schedule") s.screen = "schedule";
    else if (action === "skipcurrent") {
      if (!["edit", "admin"].includes(s.screen)) throw new UserError("Open Edit first.");
      const turn = current(model,this.now());
      if (!turn) throw new UserError("The rotation has not started yet.");
      const proposed = await this.engine.runtime.spliceTurn(model,turn.index,undefined,true);
      const record = await this.storage.get(`turn:${turn.index}`);
      s.pending = { type:"shift", revision:model.revision, index:turn.index, skipCurrent:true,
        completionRevision:record?.completionRevision ?? 0, completion:JSON.stringify(record?.completed ?? null) };
      s.preview = `Skip the current duty for ${label(turn)}?\nThe next room takes over now, with the same handover dates. Later duties move one period earlier. The existing reminder is updated and Done is cleared; previous completion stays in history.\n\nAfter change:\n${Array.from({length:5},(_,i)=>{const t=assignment(proposed,turn.index+i);return t.dueDate+" — "+roomLabel(proposed,t);}).join("\n")}`;
      s.screen = "confirm";
    }
    else if (action === "skipturn" || action === "insertturn") { s.shiftMode = action === "skipturn" ? "skip" : "insert"; s.screen = "turnshift"; }
    else if (action === "availability") s.screen = "availability";
    else if (action === "away") {
      if (s.screen !== "availability" || !s.availabilityRooms?.[+arg]) throw new UserError("Choose a displayed room.");
      const room = s.availabilityRooms[+arg], draft = await this.engine.runtime.draft(model);
      const excluded = new Set(draft.excludedIds ?? []);
      const away = !excluded.has(room.id); if (away) excluded.add(room.id); else excluded.delete(room.id);
      draft.excludedIds = [...excluded];
      const proposed = await this.engine.runtime.migrate(model, draft);
      s.pending = { type: "availability", revision: model.revision, draft };
      s.preview = `Mark ${label(room)} ${away ? "away" : "available"}?\nFrom ${draft.startDate}. Current duty and history stay unchanged. Future swaps are cleared when the rotation is rebuilt.\nNext rooms: ${Array.from({length:4},(_,i)=>roomLabel(proposed,assignment(proposed,draft.baseIndex+i))).join(" → ")}`;
      s.screen = "confirm";
    }
    else if (action === "shiftpick" || action === "insertpick") {
      let index, roomId;
      if (action === "shiftpick") {
        const first = nextIndex(model, this.now()); index = Number(arg);
        if (s.screen !== "turnshift" || index < first || index >= first+8) throw new UserError("Choose a displayed upcoming turn.");
        if (s.shiftMode === "insert") { s.shiftIndex = index; s.screen = "insertroom"; return; }
      } else {
        if (s.screen !== "insertroom" || !s.insertRooms?.[+arg]) throw new UserError("Choose a displayed room.");
        index = s.shiftIndex; roomId = s.insertRooms[+arg].id;
      }
      const proposed = await this.engine.runtime.spliceTurn(model,index,roomId);
      const turn = assignment(model,index);
      s.pending = { type: "shift", revision: model.revision, index, roomId };
      s.preview = `${roomId ? "Insert an extra duty" : "Skip " + label(turn)} on ${turn.dueDate}?\nLater duties move one period ${roomId ? "later" : "earlier"}. This can make the workload uneven.\n\nAfter change:\n${Array.from({length:5},(_,i)=>{const t=assignment(proposed,index+i);return t.dueDate+" — "+roomLabel(proposed,t);}).join("\n")}`;
      s.screen = "confirm";
    }
    else if (action === "colors" || action === "setcolor") { s.colorFirst = undefined; s.settingColor = action === "setcolor"; s.screen = "colors"; }
    else if (action === "pickcolor") {
      if (s.screen !== "colors" || !s.colorRooms?.[+arg]) throw new UserError("Choose a displayed room.");
      const room = s.colorRooms[+arg];
      if (s.settingColor) { s.colorFirst = room.id; s.screen = "palette"; }
      else if (s.colorFirst == null) s.colorFirst = room.id;
      else {
        const first = s.colorRooms.find(r => r.id === s.colorFirst);
        if (!first || first.id === room.id) throw new UserError("Choose two different rooms.");
        s.pending = { type: "colors", revision: model.revision, a: first.id, b: room.id };
        s.preview = `Swap colors?\n${label(first)} ↔ ${label(room)}\n\nRoom names, duties, dates and completion stay unchanged.`;
        s.screen = "confirm";
      }
    }
    else if (action === "choosecolor") {
      const color = ROOM_COLORS[+arg];
      if (s.screen !== "palette" || !s.availableColors?.includes(color) || !availableColors(model).includes(color)) throw new UserError("Choose an available color.");
      const room = s.colorRooms.find(r => r.id === s.colorFirst);
      if (!room) throw new UserError("Choose a room first.");
      s.pending = { type: "colors", revision: model.revision, a: room.id, color };
      s.preview = `Set room color?\n${label(room)} → ${color} ${room.name}\n\nDuties and completion stay unchanged.`;
      s.screen = "confirm";
    }
    else if (action === "test") {
      if (s.screen !== "admin") throw new UserError("Open the Admin menu first.");
      // Consume the button before the external send; duplicates cannot create a second test.
      s.screen = "notice"; s.notice = "🧪 Test reminder sent to your private chat. Its Done button never changes household duties.";
      await this.storage.put(`menu:${s.id}`, s);
      try { await this.sendTest(s.owner, model); }
      catch { s.notice = "Could not confirm test delivery. Open the bot privately and press Start, then try Test Reminder again. Check your private chat first to avoid duplicate tests."; }
    } else if (action === "currentroom" || action === "setcurrent") {
      if (!["admin", "edit"].includes(s.screen)) throw new UserError("Open Edit first.");
      if (!current(model, this.now())) throw new UserError("The rotation has not started yet.");
      s.setCurrent = action === "setcurrent"; s.screen = "currentroom";
    } else if (action === "assigncurrent") {
      if (s.screen !== "currentroom" || s.currentRevision !== model.revision || current(model, this.now())?.index !== s.currentIndex) throw new UserError("The rotation changed. Open a fresh menu.");
      const room = s.currentRooms[+arg];
      if (!room) throw new UserError("Choose a displayed room.");
      const turn = current(model, this.now());
      if (!s.setCurrent) await this.engine.runtime.assertFuture(model, [room.index]);
      const record = await this.storage.get(`turn:${turn.index}`);
      if (record?.status === "uncertain") throw new UserError("Resolve the uncertain reminder delivery before changing its room.");
      s.pending = { type: "currentroom", setOnly: !!s.setCurrent, revision: model.revision, index: turn.index, otherIndex: room.index, roomId: room.roomId,
        completionRevision: record?.completionRevision ?? 0, completion: JSON.stringify(record?.completed ?? null) };
      s.preview = `Swap current duty?\nNow: ${label(turn)} → ${label(room)}\n${room.dueDate}: ${label(room)} → ${label(turn)}\nStart: ${turn.dueDate}\nOnly these two turns change. The existing reminder will be edited.${record?.completed ? " Its Done status will be cleared, with the previous completion retained in history." : ""}`;
      if (s.setCurrent) s.preview = `Set current duty?\n${label(turn)} → ${label(room)}\nStart: ${turn.dueDate}\nOnly this turn changes. Upcoming turns stay unchanged. The original reminder will be updated.${record?.completed ? " Its Done status will be cleared; the previous completion stays in history." : ""}`;
      s.screen = "confirm";
    } else if (action === "sendnow") {
      if (s.screen !== "admin") throw new UserError("Open the Admin menu first.");
      const turn = current(model, this.now());
      if (!turn) throw new UserError("The rotation has not started yet. Set its start date first.");
      const record = await this.storage.get(`turn:${turn.index}`);
      if (record?.status === "uncertain") throw new UserError("The last send may already have arrived. Resolve uncertain delivery before sending again.");
      const target = record?.messageId ? record.chatId : deliveryTarget(model);
      if (!/^-?[1-9]\d*$/.test(target ?? "")) throw new UserError("Set a target chat in Settings first.");
      s.pending = { type: "sendnow", revision: model.revision, index: turn.index,
        completionRevision: record?.completionRevision ?? 0, completion: JSON.stringify(record?.completed ?? null) };
      s.preview = `${record?.messageId ? "Refresh the current reminder?" : "Send the current reminder now?"}\n${label(turn)}\n${dutyRange(turn)}\nDestination: ${target}\nStatus: ${record?.completed ? "Done" : "Not marked done"}\n\n${record?.messageId ? "Updates the existing message without posting a duplicate." : "Posts one reminder immediately."} Completion and turn order stay unchanged. Automatic reminders stay ${model.enabled ? "enabled" : "paused"}.`;
      s.screen = "confirm";
    } else if (action === "reopen") {
      if (s.screen !== "admin") throw new UserError("Open the Admin menu first.");
      const turn = current(model, this.now());
      const record = turn && await this.storage.get(`turn:${turn.index}`);
      if (record?.messageId && !record.completed && await this.storage.get(`dirty:${turn.index}`) != null) {
        await this.engine.edit(record); s.screen = "notice"; s.notice = "✅ Pending reminder restored."; return;
      }
      if (!record?.completed || !record.messageId) throw new UserError("The current duty has no completed reminder to reopen.");
      s.pending = { type: "reopen", revision: model.revision, index: turn.index, completionRevision: record.completionRevision ?? 0 };
      s.preview = `Reopen ${label(record)}'s duty from ${record.dueDate}? This restores Done on the original reminder without changing the schedule.`;
      s.screen = "confirm";
    } else if (action === "reset") {
      if (s.screen !== "admin") throw new UserError("Open the Admin menu first.");
      s.draft = await this.engine.runtime.draft(model);
      s.draft.rooms = freshOrder(structuredClone(model.versions.at(-1).rooms));
      s.draft.startDate = new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Warsaw", year: "numeric", month: "2-digit", day: "2-digit" }).format(this.now());
      s.reset = true; s.draftRevision = model.revision; s.screen = "settings";
    } else if (action === "toggle") {
      if (s.screen !== "admin") throw new UserError("Open the Admin menu first.");
      s.pending = { type: "enabled", revision: model.revision, enabled: !model.enabled };
      s.preview = model.enabled ? "Pause automatic reminders now? Dates and Done buttons stay unchanged." :
        "Resume reminders now? The next check sends only the current turn if it has not been delivered. No backlog is sent.";
      s.screen = "confirm";
    } else if (action === "swap") { s.first = undefined; s.screen = "swap"; }
    else if (action === "pick") {
      if (s.screen !== "swap") throw new UserError("Open Swap Turns first.");
      const index = Number(arg), first = nextIndex(model, this.now());
      if (index < first || index >= first + 8) throw new UserError("Choose a displayed upcoming turn.");
      await this.engine.runtime.assertFuture(model, [index]);
      if (s.first == null) s.first = index;
      else {
        await this.engine.runtime.swap(model, s.first, index);
        const a = assignment(model, s.first), b = assignment(model, index);
        s.pending = { type: "swap", revision: model.revision, a: a.index, b: b.index };
        s.preview = `Confirm swap?\n${a.dueDate}: ${label(a)} → ${label(b)}\n${b.dueDate}: ${label(b)} → ${label(a)}\n\nOnly these two turns change.`;
        s.screen = "confirm";
      }
    } else if (action === "rooms" || action === "settings") {
      s.reset = false; s.draft = await this.engine.runtime.draft(model); s.draftRevision = model.revision; s.screen = action;
    } else if (action === "roomlist" || action === "settinglist") { if (!s.draft) throw new UserError("Open settings again."); s.screen = action === "roomlist" ? "rooms" : "settings"; s.input = undefined; }
    else if (action === "room") {
      if (s.screen !== "rooms" || !s.draft?.rooms[+arg]) throw new UserError("Choose a displayed room.");
      s.roomIndex = +arg; s.screen = "room";
    } else if (["up", "down", "remove", "rename"].includes(action)) {
      if (s.screen !== "room" || !s.draft?.rooms[s.roomIndex]) throw new UserError("Choose a room first.");
      const i = s.roomIndex;
      if (action === "rename") return this.ask(s, "rename", "Reply with the new room name (1–80 characters).");
      if (action === "remove") {
        if (s.draft.rooms.length <= 1) throw new UserError("Keep at least one room.");
        const [removed] = s.draft.rooms.splice(i, 1);
        s.draft.excludedIds = s.draft.excludedIds?.filter(id => id !== removed.id); s.screen = "rooms";
        s.error = "Room removed from the DRAFT only. Preview and confirm to apply it.";
      } else {
        const j = i + (action === "up" ? -1 : 1);
        if (j >= 0 && j < s.draft.rooms.length) { [s.draft.rooms[i], s.draft.rooms[j]] = [s.draft.rooms[j], s.draft.rooms[i]]; s.roomIndex = j; }
      }
    } else if (action === "add") {
      if (s.screen !== "rooms" || s.draft.rooms.length >= 12) throw new UserError("Use at most 12 rooms.");
      await this.ask(s, "add", "Reply with the new room name (1–80 characters).");
    } else if (["weekday", "target"].includes(action)) {
      if (s.screen !== "settings") throw new UserError("Open Settings first."); s.screen = action;
    } else if (action === "day") {
      if (s.screen !== "weekday" || !/^[0-6]$/.test(arg)) throw new UserError("Choose a weekday.");
      const today = new Intl.DateTimeFormat("en-CA", { timeZone:"Europe/Warsaw", year:"numeric", month:"2-digit", day:"2-digit" }).format(this.now());
      const day = dateNumber(today), weekday = new Date(day * 86400000).getUTCDay();
      const monday = day - ((weekday + 6) % 7);
      s.draft.startDate = dateString(monday + ((+arg + 6) % 7)); s.screen = "settings";
    } else if (action === "recentdate" || action === "refreshdates") {
      if (!s.reset || s.screen !== "settings" || !s.draft) throw new UserError("Open Start fresh first.");
      if (action === "recentdate") {
        if (!s.recentDates?.includes(arg)) throw new UserError("Choose one of the displayed dates.");
        dateNumber(arg); s.draft.startDate = arg;
      }
    } else if (action === "startroom") {
      if (!s.reset || s.screen !== "settings" || !s.draft) throw new UserError("Open Start fresh first.");
      s.screen = "startroom";
    } else if (action === "startpick") {
      if (!s.reset || s.screen !== "startroom" || !s.startRooms?.[+arg]) throw new UserError("Choose a displayed starting room.");
      const id = s.startRooms[+arg].id;
      const i = s.draft.rooms.findIndex(r => r.id === id);
      if (i < 0 || s.draft.excludedIds?.includes(id)) throw new UserError("Choose an available room.");
      s.draft.rooms = [...s.draft.rooms.slice(i), ...s.draft.rooms.slice(0,i)];
      s.screen = "settings";
    } else if (action === "frequency") {
      if (s.screen !== "settings") throw new UserError("Open Settings first.");
      s.screen = "frequency";
    } else if (action === "period") {
      if (s.screen !== "frequency" || ![1, 3, 5, 7, 14, 28].includes(+arg)) throw new UserError("Choose a displayed interval.");
      s.draft.intervalDays = Number(arg); delete s.draft.weeks; s.screen = "settings";
    } else if (action === "days") {
      if (s.screen !== "frequency") throw new UserError("Open Frequency first.");
      await this.ask(s, "days", "Reply with the number of calendar days between turns (1–365), for example 3 or 10.");
    } else if (["time", "date"].includes(action)) {
      if (s.screen !== "settings") throw new UserError("Open Settings first.");
      await this.ask(s, action, { time: "Reply with the reminder time: HH:MM (24-hour Warsaw time).", date: "Reply with the start date: YYYY-MM-DD. Choose the current period or a future date; existing turns stay protected." }[action]);
    } else if (action === "chat") {
      if (s.screen !== "target" || !s.targets?.[+arg]) throw new UserError("Choose a registered chat.");
      const target = s.targets[+arg];
      const chats = await this.storage.get("discoveredChats") ?? [];
      if (!chats.some(c => c.id === target.id)) throw new UserError("Register that chat again with /setup.");
      s.draft.chatId = target.id; s.screen = "settings";
    } else if (action === "preview") {
      if (!["rooms", "settings"].includes(s.screen) || !s.draft) throw new UserError("Open Rooms or Settings first.");
      if (model.revision !== s.draftRevision) throw new UserError("Another admin changed the rotation. Open a fresh menu.");
      validateVersion(s.draft);
      const active = current(model, this.now());
      const restartForDate = !!active && warsawInstant(s.draft.startDate, s.draft.hour, s.draft.minute) <= active.dueAt;
      const reset = !!s.reset || restartForDate;
      if (restartForDate && !s.reset) s.draft.rooms = freshOrder(s.draft.rooms);
      const proposed = await this.engine.runtime.migrate(model, s.draft, reset);
      const removed = model.versions.at(-1).rooms.filter(r => !s.draft.rooms.some(n => n.id === r.id));
      const swaps = Object.keys(model.overrides).filter(i => +i >= s.draft.baseIndex).length;
      s.pending = { type: "migration", reset, revision: model.revision, draft: structuredClone(s.draft) };
      const nextDates = Array.from({ length: 4 }, (_, i) => assignment(proposed, s.draft.baseIndex + i).dueDate).join(", ");
      s.preview = `Confirm schedule change?\nStart: ${s.draft.startDate} ${timeText(s.draft)} Europe/Warsaw\nEvery ${intervalDays(s.draft)} calendar day(s)\nNext dates: ${nextDates}\nTarget (new sends, immediately): ${s.draft.chatId}\nAlready-sent reminders stay in their original chat.\nOrder: ${s.draft.rooms.map(r => label(r)).join(" → ")}\n\n${removed.length ? `Removed from future rotation: ${removed.map(r => label(r)).join(", ")}\n` : ""}${swaps ? `${swaps} future swapped assignments will be cleared.\n` : ""}Existing turn records stay unchanged. This replaces any pending future schedule.${current(proposed, this.now())?.version === proposed.versions.at(-1).id ? " The new first turn is already due. If reminders are enabled, the next automatic check will send it; otherwise it waits until you resume." : " The current turn lasts until this new start."}`;
      if (reset) s.preview = `${restartForDate && !s.reset ? "This date overlaps the current duty. Applying it starts a new rotation without rewriting old records.\n\n" : ""}Start a fresh rotation?\nStart: ${s.draft.startDate} ${timeText(s.draft)} Warsaw\nEvery ${intervalDays(s.draft)} days\nTarget: ${s.draft.chatId}\nOrder: ${s.draft.rooms.map(r => label(r)).join(" → ")}\nDates: ${nextDates}\n\nReminders will PAUSE. The new rotation supersedes the current duty at the selected start and clears future swaps. Old reminders are marked replaced when the fresh rotation starts; completion history is retained. Use Send current reminder now, or Resume when ready; a new reminder may be sent even if the old duty was already delivered.`;
      s.screen = "confirm";
    } else if (action === "changes") s.screen = "changes";
    else if (action === "undo") {
      if (s.screen !== "changes" || !s.undoIds?.[+arg]) throw new UserError("Choose a displayed swap.");
      const key = s.undoIds[+arg], entry = await this.storage.get(key);
      await this.validateUndo(model, entry, key);
      s.pending = { type: "undo", revision: model.revision, key };
      s.preview = `Reverse this swap?\n${entry.description}\nBoth turns must still be upcoming and unchanged.`; s.screen = "confirm";
    } else if (action === "confirm") {
      if (s.screen !== "confirm" || !s.pending) throw new UserError("There is no pending change.");
      if (s.pending.revision !== model.revision) throw new UserError("The rotation changed after this preview. Open a fresh menu.");
      let next = structuredClone(model), audit, extra = {};
      const p = s.pending;
      if (p.type === "sendnow") {
        if (current(model, this.now())?.index !== p.index) throw new UserError("The current duty changed. Preview the reminder again.");
        const record = await this.storage.get(`turn:${p.index}`);
        if ((record?.completionRevision ?? 0) !== p.completionRevision || JSON.stringify(record?.completed ?? null) !== p.completion)
          throw new UserError("Completion changed. Preview the reminder again.");
        if (record?.status === "uncertain") throw new UserError("The last send may already have arrived. Resolve uncertain delivery first.");
        if (record?.retryAt > this.now().getTime()) throw new UserError("Telegram requested a delay. Please try again shortly.");
        // Consume confirmation before the network call; the delivery record also
        // protects against other menus, scheduler races and uncertain responses.
        s.screen = "notice"; s.pending = undefined;
        s.notice = "Reminder request saved. Open Send current reminder now to check or retry.";
        await this.storage.put({ [`menu:${s.id}`]: s, [`audit:${this.id()}`]: {
          type: "reminder", description: "Requested current reminder", actor: s.owner,
          at: this.now().toISOString(), revision: model.revision, index: p.index,
        } });
        try {
          await this.engine.bindConfig();
          const result = await this.engine.deliverCurrent({ refresh: true, expectedIndex: p.index });
          s.notice = result.status === "updated" ? "✅ Current reminder refreshed. No duplicate was posted." : "✅ Current reminder sent.";
          await this.engine.repairReplaced();
        } catch {
          const saved = await this.storage.get(`turn:${p.index}`);
          s.notice = saved?.status === "uncertain"
            ? "Could not confirm delivery. Check Telegram first; automatic resending is blocked to avoid duplicates. Resolve the uncertain delivery before retrying."
            : "Could not send or refresh the reminder. Completion and schedule are unchanged. Open Send current reminder now to retry.";
        }
        return;
      }
      if (p.type === "enabled") {
        if (p.enabled) validateVersion(model.versions.at(-1));
        next.enabled = p.enabled; audit = { type: "enabled", description: p.enabled ? "Resumed reminders" : "Paused reminders" };
      } else if (p.type === "shift") {
        next = await this.engine.runtime.spliceTurn(model,p.index,p.roomId,p.skipCurrent);
        const previousRecord = p.skipCurrent ? await this.storage.get(`turn:${p.index}`) : null;
        if (p.skipCurrent && ((previousRecord?.completionRevision ?? 0) !== p.completionRevision || JSON.stringify(previousRecord?.completed ?? null) !== p.completion)) throw new UserError("Completion changed. Open a fresh menu.");
        if (previousRecord) {
          const replacement = assignment(next,p.index);
          const updated = { ...previousRecord, room:replacement.room, roomId:replacement.roomId, color:replacement.color, version:replacement.version,
            completionRevision:(previousRecord.completionRevision ?? 0)+1 };
          delete updated.completed;
          extra[`turn:${p.index}`] = updated;
          if (updated.messageId) extra[`dirty:${p.index}`] = p.index;
        }
        audit = { type:"shift", previousRecord, description:p.skipCurrent ? "Skipped current duty" : p.roomId ? "Inserted an upcoming duty" : "Skipped an upcoming duty", previousVersions:model.versions, previousOverrides:model.overrides, index:p.index, roomId:p.roomId ?? null };
      } else if (p.type === "availability") {
        next = await this.engine.runtime.migrate(model,p.draft);
        audit = { type:"availability", description:"Updated room availability", previousVersions:model.versions, previousOverrides:model.overrides, excludedIds:p.draft.excludedIds };
      } else if (p.type === "colors") {
        const rooms = model.versions.flatMap(v => v.rooms);
        if (!rooms.some(r => r.id === p.a)) throw new UserError("Room list changed. Open a fresh menu.");
        next.roomColors = colorMap(model); next.colorPaletteVersion = 2;
        if (p.color) {
          if (!availableColors(model).includes(p.color)) throw new UserError("That color is no longer available.");
          audit = { type: "colors", description: "Set room color", room: p.a, before: next.roomColors[p.a], after: p.color };
          next.roomColors[p.a] = p.color;
        } else {
          if (p.a === p.b || !rooms.some(r => r.id === p.b)) throw new UserError("Choose two different rooms.");
          const before = { [p.a]: next.roomColors[p.a], [p.b]: next.roomColors[p.b] };
          [next.roomColors[p.a], next.roomColors[p.b]] = [next.roomColors[p.b], next.roomColors[p.a]];
          audit = { type: "colors", description: "Swapped room colors", rooms: [p.a, p.b], before, after: { [p.a]: next.roomColors[p.a], [p.b]: next.roomColors[p.b] } };
        }
        const turn = current(model, this.now());
        const record = turn && await this.storage.get(`turn:${turn.index}`);
        if (record?.messageId) extra[`dirty:${turn.index}`] = turn.index;
      } else if (p.type === "swap") {
        const before = [assignment(model, p.a), assignment(model, p.b)];
        next = await this.engine.runtime.swap(model, p.a, p.b);
        audit = { type: "swap", indexes: [p.a, p.b], before, after: [assignment(next, p.a), assignment(next, p.b)], description: `Swapped ${before[0].dueDate} (${before[0].room}) and ${before[1].dueDate} (${before[1].room})` };
      } else if (p.type === "undo") {
        const entry = await this.storage.get(p.key);
        await this.validateUndo(model, entry, p.key);
        next = await this.engine.runtime.swap(model, ...entry.indexes);
        extra[`undone:${p.key}`] = { actor: s.owner, at: this.now().toISOString() };
        audit = { type: "undo", description: `Reversed: ${entry.description}`, original: p.key };
      } else if (p.type === "currentroom") {
        const turn = current(model, this.now());
        if (!turn || turn.index !== p.index) throw new UserError("The current duty changed. Open a fresh menu.");
        if (!p.setOnly) await this.engine.runtime.assertFuture(model, [p.otherIndex]);
        const other = p.setOnly ? null : assignment(model, p.otherIndex);
        if (other && (other.version !== turn.version || other.roomId !== p.roomId)) throw new UserError("The upcoming turn changed. Open a fresh menu.");
        const room = model.versions.find(v => v.id === turn.version).rooms.find(r => r.id === p.roomId);
        if (!room || room.id === turn.roomId) throw new UserError("Choose a different current room.");
        const record = await this.storage.get(`turn:${p.index}`);
        if (record?.status === "uncertain") throw new UserError("Resolve the uncertain reminder delivery first.");
        if ((record?.completionRevision ?? 0) !== p.completionRevision || JSON.stringify(record?.completed ?? null) !== p.completion) throw new UserError("Completion changed after preview. Open a fresh menu.");
        next.overrides[p.index] = room.id;
        if (!p.setOnly) next.overrides[p.otherIndex] = turn.roomId;
        audit = { type: "currentroom", description: p.setOnly ? `Set current duty: ${label(turn)} → ${label(room)}` : `Swapped current duty (${label(turn)}) with ${other.dueDate} (${label(room)})`, before: turn, otherBefore: other, previousRecord: record ? structuredClone(record) : null, roomId: room.id };
        if (record) {
          record.roomId = room.id; record.room = room.name; delete record.completed;
          record.completionRevision = (record.completionRevision ?? 0) + 1;
          extra[`turn:${p.index}`] = record;
          if (record.messageId) extra[`dirty:${p.index}`] = p.index;
        }
      } else if (p.type === "reopen") {
        if (current(model, this.now())?.index !== p.index) throw new UserError("The current duty changed. Open a fresh menu.");
        const record = await this.storage.get(`turn:${p.index}`);
        if (!record?.completed || (record.completionRevision ?? 0) !== p.completionRevision) throw new UserError("Completion changed. Open a fresh menu.");
        const previous = record.completed; delete record.completed;
        record.completionRevision = (record.completionRevision ?? 0) + 1;
        extra[`turn:${p.index}`] = record; extra[`dirty:${p.index}`] = p.index;
        audit = { type: "reopen", description: "Reopened current cleaning duty", index: p.index, previous };
      } else if (p.type === "migration") {
        next = await this.engine.runtime.migrate(model, p.draft, p.reset);
        const previous = current(model, this.now());
        const previousRecord = previous && await this.storage.get(`turn:${previous.index}`);
        if (previousRecord && (p.reset || previousRecord.replacedBy?.at > this.now().getTime())) {
          const changed = structuredClone(previousRecord);
          if (p.reset) {
            changed.replacedBy = { index: p.draft.baseIndex, at: warsawInstant(p.draft.startDate, p.draft.hour, p.draft.minute) };
            extra[`retire:${previous.index}`] = changed.replacedBy.at;
          } else delete changed.replacedBy;
          extra[`turn:${previous.index}`] = changed;
        }
        audit = { type: "migration", description: `${p.reset ? "Started fresh rotation (paused)" : "Future schedule revised"} from ${p.draft.startDate} ${timeText(p.draft)}`, previousVersions: model.versions, previousOverrides: model.overrides, nextVersions: next.versions };
      } else throw new UserError("Unknown change. Open a fresh menu.");
      next.revision++;
      s.screen = "notice"; s.notice = `✅ ${audit.description}.`; s.pending = s.draft = undefined;
      // One atomic Durable Object storage write: state, audit and consumed confirmation.
      await this.storage.put({ "runtime:v1": next, [`audit:${this.id()}`]: { ...audit, actor: s.owner, at: this.now().toISOString(), revision: next.revision }, [`menu:${s.id}`]: s, ...extra });
      if (p.type === "migration") await this.engine.repairReplaced();
      if (p.type === "colors") {
        const turn = current(next, this.now());
        const record = turn && await this.storage.get(`turn:${turn.index}`);
        try { if (record?.messageId) await this.engine.edit(record); }
        catch { s.notice += " Reminder color update pending; it will retry when reminders run."; }
      }
      if (p.type === "reopen" || (["currentroom", "shift"].includes(p.type) && extra[`turn:${p.index}`]?.messageId)) {
        try { await this.engine.edit(extra[`turn:${p.index}`]); }
        catch { s.notice += " Message update pending; use Reopen current duty again to retry the edit."; }
      }
    } else throw new UserError("This button is no longer available. Open /admin again.");
  }

  async validateUndo(model, entry, key) {
    if (!entry || entry.type !== "swap" || await this.storage.get(`undone:${key}`)) throw new UserError("This swap cannot be reversed again.");
    await this.engine.runtime.assertFuture(model, entry.indexes);
    if (entry.after.some(t => { const a = assignment(model, t.index); return a.roomId !== t.roomId || a.version !== t.version; })) throw new UserError("Assignments changed after that swap. Make a new swap instead.");
  }

  async ask(s, input, prompt) {
    s.screen = "input"; s.input = input; s.prompt = prompt;
    await this.storage.put(`input:${s.chatId}:${s.owner}`, s.id);
  }

  async input(message) {
    if (!this.isAdmin(message.from) || !await this.allowedChat(message.chat, message.from)) return false;
    const id = await this.storage.get(`input:${message.chat.id}:${message.from.id}`);
    if (!id) return false;
    const s = await this.storage.get(`menu:${id}`);
    if (!s || s.owner !== String(message.from.id) || s.screen !== "input" || this.now().getTime() >= s.expires) return false;
    const command = parseCommand(message.text, this.username);
    const cancelling = command?.name === "cancel" && !command.args;
    if (!s.private && message.reply_to_message?.message_id !== s.messageId && !cancelling) return false;
    const dedup = `inputmsg:${message.chat.id}:${message.message_id}`;
    if (await this.storage.get(dedup)) return true;
    const text = message.text?.trim();
    if (!text) return false;
    s.expires = this.now().getTime() + MENU_IDLE_MS;
    s.rev++; s.error = undefined;
    try {
      if (cancelling) { s.screen = "admin"; s.input = s.draft = undefined; }
      else if (["rename", "add"].includes(s.input)) {
        if (text.length > 80 || /[\r\n\u0000-\u001f]/.test(text)) throw new UserError("Use a single line with 1–80 characters.");
        if (s.input === "rename") s.draft.rooms[s.roomIndex].name = text;
        else s.draft.rooms.push({ id: this.id().slice(0, 16), name: text });
        s.screen = "rooms";
      } else if (s.input === "time") {
        if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(text)) throw new UserError("Use HH:MM, for example 10:00.");
        [s.draft.hour, s.draft.minute] = text.split(":").map(Number); s.screen = "settings";
      } else if (s.input === "date") { dateNumber(text); s.draft.startDate = text; s.screen = "settings"; }
      else if (s.input === "frequency") {
        // Retain the meaning of a weeks prompt opened before this release.
        if (!/^(?:[1-9]|1[0-2])$/.test(text)) throw new UserError("Enter a whole number from 1 to 12.");
        s.draft.weeks = Number(text); s.screen = "settings";
      } else if (s.input === "days") {
        if (!/^\d{1,3}$/.test(text) || Number(text) < 1 || Number(text) > 365) throw new UserError("Enter a whole number from 1 to 365 days.");
        s.draft.intervalDays = Number(text); delete s.draft.weeks; s.screen = "settings";
      }
    } catch (error) {
      if (!(error instanceof UserError) && error.message !== "Invalid start date") throw error;
      s.error = error.message === "Invalid start date" ? "Use a real date in YYYY-MM-DD format." : error.message;
    }
    await this.storage.put({ [dedup]: true, [`menu:${id}`]: s });
    await this.render(s);
    return true;
  }

  async sendTest(actor, model) {
    if (!this.ids.has(actor)) throw new UserError("UNAUTHORIZED");
    const turn = assignment(model, nextIndex(model, this.now()));
    const id = this.id();
    const record = { ...turn, testId: id, chatId: actor, actor, status: "uncertain" };
    await this.storage.put(`test:${id}`, record);
    // Prefix is the only visible test-specific wrapper; renderer and Done behavior are shared.
    const content = reminderContent(record, `testdone:${id}`);
    const result = await this.api("sendMessage", { chat_id: actor, ...content, text: `🧪 TEST — private preview\n\n${content.text}` });
    if (!Number.isSafeInteger(result?.message_id)) throw new UserError("TELEGRAM_DELIVERY_UNKNOWN");
    await this.storage.put(`test:${id}`, { ...record, status: "sent", messageId: result.message_id });
  }
  async testCallback(query, id, action = "done", revision = 0) {
    const record = await this.storage.get(`test:${id}`);
    if (!record || (record.completionRevision ?? 0) !== Number(revision) || !this.isAdmin(query.from) || record.actor !== String(query.from.id) ||
        query.message?.chat?.type !== "private" || String(query.message.chat.id) !== record.actor ||
        (record.messageId && query.message.message_id !== record.messageId)) {
      await this.engine.answer(query, "This test belongs to its administrator's private chat."); return { status: "ignored" };
    }
    if (action === "undo") {
      if (!record.completed) return { status: "ignored" };
      delete record.completed;
      record.completionRevision = (record.completionRevision ?? 0) + 1;
      await this.storage.put({ [`test:${id}`]: record, [`testdirty:${id}`]: id });
      await this.engine.answer(query, "Test completion undone. Household duties are unchanged.");
      await this.editTest(record);
      return { status: "test_undone" };
    }
    await this.engine.answer(query, "Test completed. Household duties are unchanged.");
    if (!record.completed) {
      record.completed = { userId: record.actor, name: cleanName(query.from.first_name), at: this.now().toISOString() };
      record.messageId = query.message.message_id; record.status = "sent";
      await this.storage.put({ [`test:${id}`]: record, [`testdirty:${id}`]: id });
    }
    await this.editTest(record);
    return { status: "test_completed" };
  }
  async editTest(record) {
    if (!record?.messageId || record.chatId !== record.actor || !this.ids.has(record.actor)) return;
    const content = reminderContent(record);
    await this.api("editMessageText", { chat_id: record.actor, message_id: record.messageId, ...content, text: `🧪 TEST — private preview\n\n${content.text}` });
    await this.storage.delete(`testdirty:${record.testId}`);
  }
  async repairTests() {
    for (const [, id] of await this.storage.list({ prefix: "testdirty:", limit: 10 })) {
      try { await this.editTest(await this.storage.get(`test:${id}`)); } catch { console.error("TEST_EDIT_PENDING"); }
    }
  }
}
