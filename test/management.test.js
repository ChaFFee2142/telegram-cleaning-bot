import { ROOM_COLORS, colorMap, roomLabel } from "../src/room-colors.js";
import test from "node:test";
import assert from "node:assert/strict";
import { rotation } from "../src/config.js";
import { ManagedEngine } from "../src/managed-engine.js";
import { ManagementMenu, parseAdminIds } from "../src/menu.js";
import { assignment, current, warsawInstant } from "../src/runtime.js";
import { reminderContent } from "../src/schedule.js";
import { RotationStore } from "../src/worker.js";

class Storage {
  data = new Map();
  async get(k) { return structuredClone(this.data.get(k)); }
  async put(k, v) { for (const [key, value] of typeof k === "string" ? [[k, v]] : Object.entries(k)) this.data.set(key, structuredClone(value)); }
  async delete(k) { return this.data.delete(k); }
  async list({ prefix, limit = Infinity }) { return new Map([...this.data].filter(([k]) => k.startsWith(prefix)).slice(0, limit).map(([k, v]) => [k, structuredClone(v)])); }
}
function setup(enabled = false) {
  const storage = new Storage(), calls = [];
  let counter = 0, messageId = 100, inputId = 200, time = new Date("2026-11-03T12:00:00Z");
  const api = async (method, payload) => { calls.push({ method, payload }); return method === "sendMessage" ? { message_id: messageId++ } : true; };
  const engine = new ManagedEngine(storage, rotation, "-100123", api, enabled, () => time, () => (++counter).toString(16).padStart(32, "0"));
  // Session IDs use the leading half of UUIDs, so fixtures need uniqueness there too.
  engine.uuid = () => (++counter).toString(16).padStart(16, "0") + "a".repeat(16);
  const menu = new ManagementMenu(engine, "17,18");
  const group = { id: -100123, type: "supergroup" }, privateChat = { id: 17, type: "private" };
  async function open(admin = true, chat = group, actor = 17) {
    await menu.open({ message_id: inputId++, chat, from: { id: actor } }, admin);
    return [...storage.data.keys()].filter(k => k.startsWith("menu:")).at(-1).slice(5);
  }
  async function click(id, action, arg, actor = 17, rev) {
    const s = await storage.get(`menu:${id}`);
    const query = { id: `q${counter++}`, from: { id: actor, first_name: "Tester" }, message: { message_id: s.messageId,
      chat: { id: Number(s.chatId), type: s.private ? "private" : "supergroup" } }, data: menu.button({ ...s, rev: rev ?? s.rev }, "", action, arg).callback_data };
    await menu.callback(query);
    return query;
  }
  return { storage, calls, api, engine, menu, group, privateChat, open, click,
    setTime: t => { time = new Date(t); }, input: async (id, text, reply = true) => {
      const s = await storage.get(`menu:${id}`);
      return menu.input({ message_id: inputId++, from: { id: 17 }, chat: s.private ? privateChat : group, text,
        ...(reply ? { reply_to_message: { message_id: s.messageId } } : {}) });
    } };
}

test("setup registers a new group, acknowledges in its topic, and never changes the rotation", async () => {
  const f = setup(true);
  const store = new RotationStore({ storage: f.storage }, { ADMIN_USER_IDS: "17", BOT_ENABLED: "true" });
  store.engine = f.engine; store.telegram = f.api;
  const before = await f.engine.runtime.read();
  const message = { message_id: 42, from: { id: 17 }, chat: { id: -999, title: "Home", type: "supergroup" }, message_thread_id: 12, text: "/setup@boiko_n8n_test_bot" };
  const send = msg => store.fetch(new Request("https://internal/telegram", { method: "POST", body: JSON.stringify({ payload: { message: msg } }) }));
  await send({ ...message, from: { id: 99 } });
  await send({ ...message, text: "/setup@another_bot" });
  assert.equal(await f.storage.get("discoveredChats"), undefined);
  assert.equal(f.calls.length, 0);
  await send(message); await send(message);
  assert.deepEqual(await f.storage.get("discoveredChats"), [{ id: "-999", title: "Home", type: "supergroup" }]);
  assert.equal(f.calls.length, 1);
  assert.equal(f.calls[0].payload.message_thread_id, 12);
  assert.equal(f.calls[0].payload.chat_id, "-999");
  assert.match(f.calls[0].payload.text, /Chat registered/);
  assert.deepEqual(await f.engine.runtime.read(), before);
  assert.equal(await f.storage.get("runtime:v1"), undefined);
  await store.registerCommands();
  assert.ok(f.calls.filter(c => c.method === "setMyCommands").every(c => c.payload.commands.some(cmd => cmd.command === "setup")));
});

test("setup preserves silent disabled bootstrap and rejects bots", async () => {
  const f = setup();
  const store = new RotationStore({ storage: f.storage }, { BOT_ENABLED: "false" });
  store.engine = f.engine; store.telegram = f.api;
  const send = from => store.fetch(new Request("https://internal/telegram", { method: "POST", body: JSON.stringify({ payload: { message: { message_id: 1, from, chat: f.privateChat, text: "/setup" } } }) }));
  await send({ id: 17, is_bot: true });
  assert.equal(await f.storage.get("discoveredChats"), undefined);
  await send({ id: 17 });
  assert.equal((await f.storage.get("discoveredChats")).length, 1);
  assert.equal(f.calls.length, 0);
});

test("admin IDs fail closed and usernames never grant privileges", async () => {
  assert.deepEqual([...parseAdminIds("17, 18")], ["17", "18"]);
  assert.equal(parseAdminIds("17,username").size, 0);
  const f = setup();
  assert.equal(f.menu.isAdmin({ id: 99, username: "admin" }), false);
  assert.equal(f.menu.isAdmin({ id: 17, is_bot: true }), false);
  await f.menu.open({ message_id: 1, chat: f.group, from: { id: 99 } }, true);
  assert.equal(f.calls.length, 0);
});

test("group Menu → Admin is authorized per user and bound to its owner", async () => {
  const f = setup();
  const id = await f.open(false);
  await f.click(id, "admin", undefined, 99);
  assert.equal((await f.storage.get(`menu:${id}`)).screen, "menu");
  await f.click(id, "admin");
  assert.equal((await f.storage.get(`menu:${id}`)).owner, "17");
  await f.click(id, "toggle", undefined, 18);
  assert.equal((await f.storage.get(`menu:${id}`)).screen, "admin");
  assert.equal(await f.storage.get("runtime:v1"), undefined);
});

test("admin menus refuse unrelated groups, expired screens and foreign messages", async () => {
  const f = setup();
  assert.equal((await f.menu.open({ message_id: 1, chat: { id: -999, type: "group" }, from: { id: 17 } }, true)).status, "ignored");
  const id = await f.open();
  const s = await f.storage.get(`menu:${id}`);
  const result = await f.menu.callback({ id: "x", from: { id: 17 }, message: { message_id: s.messageId + 1, chat: f.group }, data: f.menu.button(s, "", "toggle").callback_data });
  assert.equal(result.status, "ignored");
  f.setTime("2026-11-03T13:00:00Z");
  await f.click(id, "toggle");
  assert.equal(await f.storage.get(`menu:${id}`), undefined);
  assert.ok(f.calls.some(c => c.method === "deleteMessage" && c.payload.message_id === s.messageId));
});

test("test from group reuses production renderer, posts privately and isolates completions", async () => {
  const f = setup();
  const id = await f.open();
  const before = await f.engine.runtime.read();
  const oldRev = (await f.storage.get(`menu:${id}`)).rev;
  await f.click(id, "test");
  await f.click(id, "test", undefined, 17, oldRev);
  const tests = [...(await f.storage.list({ prefix: "test:" })).values()];
  assert.equal(tests.length, 1);
  const record = tests[0];
  const send = f.calls.find(c => c.method === "sendMessage" && c.payload.reply_markup?.inline_keyboard[0]?.[0]?.text === "✅ Done");
  assert.equal(send.payload.chat_id, "17");
  const production = reminderContent(record, `testdone:${record.testId}`);
  assert.deepEqual({ ...send.payload, text: send.payload.text.replace("🧪 TEST — private preview\n\n", ""), chat_id: undefined }, { ...production, chat_id: undefined });
  const query = { id: "done", from: { id: 17, first_name: "Tester" }, message: { message_id: record.messageId, chat: f.privateChat } };
  await f.menu.testCallback(query, record.testId);
  await f.menu.testCallback(query, record.testId);
  assert.equal((await f.storage.list({ prefix: "turn:" })).size, 0);
  assert.equal(await f.storage.get("config"), undefined);
  assert.deepEqual(await f.engine.runtime.read(), before);
  assert.match(f.calls.at(-1).payload.text, /✅ Done — Tester/);
  assert.equal(f.calls.at(-1).payload.reply_markup.inline_keyboard[0][0].text, "↩️ Undo Done");
  await f.click(id, "admin"); await f.click(id, "test");
  assert.equal((await f.storage.list({ prefix: "test:" })).size, 2);
});

test("tests select next upcoming room, reject other users and cannot complete a live message", async () => {
  const f = setup(true);
  f.setTime("2026-11-09T09:00:00Z"); await f.engine.tick();
  const live = await f.storage.get("turn:0");
  await f.menu.sendTest("17", await f.engine.runtime.read());
  const record = [...(await f.storage.list({ prefix: "test:" })).values()][0];
  assert.equal(record.room, "Kristina & Nazar");
  assert.equal((await f.menu.testCallback({ id: "x", from: { id: 18 }, message: { message_id: record.messageId, chat: f.privateChat } }, record.testId)).status, "ignored");
  assert.equal((await f.menu.testCallback({ id: "x", from: { id: 17 }, message: { message_id: live.messageId, chat: f.group } }, record.testId)).status, "ignored");
  await f.engine.callback({ id: "x", from: { id: 17 }, data: `testdone:${record.testId}`, message: { message_id: live.messageId, chat: f.group } });
  assert.deepEqual(await f.storage.get("turn:0"), live);
});

test("test edit failures retry privately even while rotation is paused", async () => {
  const f = setup();
  await f.menu.sendTest("17", await f.engine.runtime.read());
  const record = [...(await f.storage.list({ prefix: "test:" })).values()][0];
  f.engine.telegram = async (method, body) => { if (method === "editMessageText") throw new Error("NETWORK"); return f.api(method, body); };
  await assert.rejects(f.menu.testCallback({ id: "x", from: { id: 17 }, message: { message_id: record.messageId, chat: f.privateChat } }, record.testId));
  f.engine.telegram = f.api; await f.menu.repairTests();
  assert.equal((await f.storage.list({ prefix: "testdirty:" })).size, 0);
  assert.equal(f.calls.at(-1).payload.chat_id, "17");
});

test("confirmed swap affects two assignments only, persists and reverses safely", async () => {
  const f = setup(); const id = await f.open();
  await f.click(id, "swap"); await f.click(id, "pick", 0); await f.click(id, "pick", 2);
  assert.equal((await f.engine.runtime.read()).overrides[0], undefined);
  const rev = (await f.storage.get(`menu:${id}`)).rev;
  await f.click(id, "confirm"); await f.click(id, "confirm", undefined, 17, rev);
  let model = await f.engine.runtime.read();
  assert.equal(assignment(model, 0).room, "Keith"); assert.equal(assignment(model, 2).room, "Vladimir");
  assert.equal(assignment(model, 1).room, "Kristina & Nazar"); assert.equal(assignment(model, 4).room, "Vladimir");
  assert.equal((await f.storage.list({ prefix: "audit:" })).size, 1);
  const restarted = new ManagedEngine(f.storage, rotation, "-100123", f.api, false, f.engine.now);
  assert.match(await restarted.scheduleView(), /Keith\n📅 From: 9 Nov 2026, 10:00/);
  await f.click(id, "changes"); await f.click(id, "undo", 0); await f.click(id, "confirm");
  model = await f.engine.runtime.read(); assert.equal(assignment(model, 0).room, "Vladimir");
});

test("cancel and stale or expired confirmations never apply swaps", async () => {
  const f = setup(); const a = await f.open(), b = await f.open(true, f.group, 18);
  await f.click(a, "swap"); await f.click(a, "pick", 0); await f.click(a, "pick", 1);
  await f.click(b, "toggle", undefined, 18); await f.click(b, "confirm", undefined, 18);
  await f.click(a, "confirm");
  assert.equal(Object.keys((await f.engine.runtime.read()).overrides).length, 0);
  await f.click(a, "swap"); await f.click(a, "pick", 0); await f.click(a, "pick", 2); await f.click(a, "cancel");
  await f.click(a, "confirm");
  assert.equal(Object.keys((await f.engine.runtime.read()).overrides).length, 0);
});

test("confirmation rechecks cutover and refuses current, past, or delivered turns", async () => {
  const f = setup(); const id = await f.open();
  f.setTime("2026-11-09T08:59:00Z");
  // Fresh session just before cutover.
  const fresh = await f.open();
  await f.click(fresh, "swap"); await f.click(fresh, "pick", 0); await f.click(fresh, "pick", 1);
  f.setTime("2026-11-09T09:00:00Z"); await f.click(fresh, "confirm");
  assert.equal(Object.keys((await f.engine.runtime.read()).overrides).length, 0);
  await f.storage.put("turn:2", { index: 2, status: "uncertain" });
  await assert.rejects(f.engine.runtime.swap(await f.engine.runtime.read(), 1, 2), /delivery/);
});

test("pause/resume persists immediately and resumes only current missing turn", async () => {
  const f = setup(false); const id = await f.open();
  await f.click(id, "toggle"); await f.click(id, "confirm");
  assert.equal((await f.engine.runtime.read()).enabled, true);
  f.setTime("2026-11-09T09:00:00Z"); await f.engine.tick();
  const second = await f.open(); await f.click(second, "toggle"); await f.click(second, "confirm");
  assert.equal((await f.engine.tick()).status, "paused");
  const record = await f.storage.get("turn:0");
  await f.engine.callback({ id: "x", from: { id: 99, first_name: "Roommate" }, message: { message_id: record.messageId, chat: f.group }, data: `done:0:${record.nonce}` });
  assert.ok((await f.storage.get("turn:0")).completed);
  f.setTime("2026-11-25T12:00:00Z");
  const third = await f.open(); await f.click(third, "toggle"); await f.click(third, "confirm");
  assert.equal((await f.engine.tick()).turn.index, 2);
  assert.equal(await f.storage.get("turn:1"), undefined);
  assert.equal((await f.engine.tick()).status, "already_sent");
});

test("legacy assignments, completion and guard survive lazy runtime adoption", async () => {
  const f = setup(true); f.setTime("2026-11-09T09:00:00Z"); await f.engine.tick();
  const old = await f.storage.get("turn:0"), signature = await f.storage.get("config");
  const id = await f.open(); await f.click(id, "rooms"); await f.click(id, "room", 0); await f.click(id, "rename");
  await f.input(id, "New occupants"); await f.click(id, "preview"); await f.click(id, "confirm");
  const model = await f.engine.runtime.read();
  assert.equal(model.versions.length, 2); assert.equal(model.versions[1].baseIndex, 1);
  assert.equal(assignment(model, 1).room, "New occupants");
  assert.equal(assignment(model, 1).roomId, "room1");
  assert.deepEqual(await f.storage.get("turn:0"), old); assert.equal(await f.storage.get("config"), signature);
  await f.engine.callback({ id: "x", from: { id: 99, first_name: "Roommate" }, message: { message_id: old.messageId, chat: f.group }, data: `done:0:${old.nonce}` });
  assert.ok((await f.storage.get("turn:0")).completed);
});

test("add, reorder and remove rooms are drafts until a versioned confirmation", async () => {
  const f = setup(); const id = await f.open();
  await f.click(id, "rooms"); await f.click(id, "add"); await f.input(id, "Fifth room");
  await f.click(id, "room", 4); await f.click(id, "up"); await f.click(id, "roomlist");
  await f.click(id, "room", 0); await f.click(id, "remove");
  assert.equal((await f.engine.runtime.read()).versions[0].rooms[0].name, "Vladimir");
  await f.click(id, "preview"); assert.match((await f.storage.get(`menu:${id}`)).preview, /Removed from future rotation: 🔴 Vladimir/);
  await f.click(id, "confirm");
  assert.deepEqual((await f.engine.runtime.read()).versions[0].rooms.map(r => r.name), ["Kristina & Nazar", "Keith", "Fifth room", "Roman"]);
});

test("settings preview clears future swaps explicitly and keeps historical records", async () => {
  const f = setup(); let model = await f.engine.runtime.read(); model = await f.engine.runtime.swap(model, 0, 2);
  await f.storage.put("runtime:v1", model);
  const id = await f.open(); await f.click(id, "settings"); await f.click(id, "frequency"); await f.click(id, "period", 14);
  await f.click(id, "weekday"); await f.click(id, "day", 3); await f.click(id, "time"); await f.input(id, "11:30");
  await f.click(id, "preview"); assert.match((await f.storage.get(`menu:${id}`)).preview, /2 future swapped assignments will be cleared/);
  await f.click(id, "confirm"); model = await f.engine.runtime.read();
  assert.equal(assignment(model, 0).dueDate, "2026-11-04"); assert.equal(assignment(model, 1).dueDate, "2026-11-18");
  assert.equal(model.versions[0].hour, 11); assert.equal(Object.keys(model.overrides).length, 0);
});

test("group text input requires a reply to that menu and validates settings", async () => {
  const f = setup(); const id = await f.open(); await f.click(id, "settings"); await f.click(id, "time");
  assert.equal(await f.input(id, "12:30", false), false);
  assert.equal((await f.storage.get(`menu:${id}`)).screen, "input");
  await f.input(id, "25:99"); assert.match((await f.storage.get(`menu:${id}`)).error, /HH:MM/);
  await f.input(id, "12:30"); assert.equal((await f.storage.get(`menu:${id}`)).draft.hour, 12);
  await f.click(id, "preview"); await f.click(id, "cancel");
  assert.equal(await f.storage.get("runtime:v1"), undefined);
});

test("target changes affect future delivery; old callbacks remain bound to old chat", async () => {
  const f = setup(true); f.setTime("2026-11-09T09:00:00Z"); await f.engine.tick();
  const original = await f.storage.get("turn:0");
  await f.storage.put("discoveredChats", [{ id: "-200", title: "New home", type: "group" }]);
  const id = await f.open(true, f.privateChat); await f.click(id, "settings"); await f.click(id, "target"); await f.click(id, "chat", 0);
  await f.click(id, "preview"); await f.click(id, "confirm");
  f.setTime("2026-11-16T09:00:00Z"); await f.engine.tick();
  assert.equal((await f.storage.get("turn:1")).chatId, "-200");
  assert.deepEqual(await f.storage.get("turn:0"), original);
});

test("calendar handles DST gap/fold and multiweek boundary exactly once", async () => {
  assert.equal(new Date(warsawInstant("2027-03-28", 2, 30)).toISOString(), "2027-03-28T01:30:00.000Z");
  assert.equal(new Date(warsawInstant("2026-10-25", 2, 30)).toISOString(), "2026-10-25T00:30:00.000Z");
  const f = setup(); const model = await f.engine.runtime.read();
  model.versions[0].startDate = "2027-03-28"; model.versions[0].hour = 2; model.versions[0].minute = 30; model.versions[0].weeks = 2;
  assert.equal(current(model, new Date("2027-03-28T01:29:59Z")), null);
  assert.equal(current(model, new Date("2027-03-28T01:30:00Z")).index, 0);
  assert.equal(current(model, new Date("2027-04-11T00:30:00Z")).index, 1);
});

test("no historical resend when a new start is delayed; current turn spans the gap", async () => {
  const f = setup(true); f.setTime("2026-11-09T09:00:00Z"); await f.engine.tick();
  const model = await f.engine.runtime.read(), draft = await f.engine.runtime.draft(model);
  draft.startDate = "2026-12-01";
  const next = await f.engine.runtime.migrate(model, draft); await f.storage.put("runtime:v1", next);
  f.setTime("2026-11-25T12:00:00Z"); assert.equal((await f.engine.tick()).status, "already_sent");
  f.setTime("2026-12-01T09:00:00Z"); assert.equal((await f.engine.tick()).turn.index, 1);
});

test("serialized concurrent confirmations apply once and reject stale admin drafts", async () => {
  const f = setup(); const id = await f.open(); await f.click(id, "toggle");
  const s = await f.storage.get(`menu:${id}`);
  const store = new RotationStore({ storage: f.storage }, { CHAT_ID: "-100123", ADMIN_USER_IDS: "17,18", BOT_ENABLED: "false" });
  store.engine = f.engine;
  const payload = { callback_query: { id: "q", data: f.menu.button(s, "", "confirm").callback_data,
    from: { id: 17 }, message: { message_id: s.messageId, chat: f.group } } };
  const request = () => new Request("https://internal/telegram", { method: "POST", body: JSON.stringify({ payload }) });
  const results = await Promise.all([store.fetch(request()), store.fetch(request())]);
  assert.ok(results.every(r => r.ok)); assert.equal((await f.storage.list({ prefix: "audit:" })).size, 1);
  assert.equal((await f.engine.runtime.read()).revision, 1);
  for (const call of f.calls) for (const row of call.payload.reply_markup?.inline_keyboard ?? []) for (const button of row) assert.ok(Buffer.byteLength(button.callback_data) <= 64);
});

test("failed atomic confirmation stays retryable without claiming success", async () => {
  const f = setup(); const id = await f.open(); await f.click(id, "toggle");
  const pending = await f.storage.get(`menu:${id}`);
  const originalPut = f.storage.put.bind(f.storage);
  f.storage.put = async (key, value) => {
    if (typeof key === "object" && key["runtime:v1"]) throw new Error("Simulated storage failure");
    return originalPut(key, value);
  };
  await assert.rejects(f.click(id, "confirm"), /storage failure/);
  assert.equal(await f.storage.get("runtime:v1"), undefined);
  assert.deepEqual(await f.storage.get(`menu:${id}`), pending);
  f.storage.put = originalPut; await f.click(id, "confirm");
  assert.equal((await f.engine.runtime.read()).enabled, true);
});

test("failed confirmation edit does not reapply a saved mutation", async () => {
  const f = setup(); const id = await f.open(); await f.click(id, "toggle");
  const revision = (await f.storage.get(`menu:${id}`)).rev;
  f.engine.telegram = async (method, body) => { if (method === "editMessageText") throw new Error("NETWORK"); return f.api(method, body); };
  await assert.rejects(f.click(id, "confirm"));
  assert.equal((await f.engine.runtime.read()).revision, 1);
  f.engine.telegram = f.api; await f.click(id, "confirm", undefined, 17, revision);
  assert.equal((await f.engine.runtime.read()).revision, 1);
  assert.equal((await f.storage.list({ prefix: "audit:" })).size, 1);
});

test("migration can move a handover earlier but cannot overwrite future delivery", async () => {
  const f = setup(); const model = await f.engine.runtime.read(), draft = await f.engine.runtime.draft(model);
  draft.hour = 9;
  assert.equal((await f.engine.runtime.migrate(model, draft)).versions.at(-1).hour, 9);
  draft.hour = 10;
  await f.storage.put("turn:3", { index: 3, status: "sent", messageId: 999 });
  await assert.rejects(f.engine.runtime.migrate(model, draft), /future turn/);
  assert.equal(await f.storage.get("runtime:v1"), undefined);
});

test("pending future start can return to this week and sends only once after confirmation", async () => {
  const f = setup(true);
  let id = await f.open(); await f.click(id, "settings"); await f.click(id, "date");
  await f.input(id, "2026-11-23"); await f.click(id, "preview"); await f.click(id, "confirm");
  id = await f.open(); await f.click(id, "settings"); await f.click(id, "date");
  await f.input(id, "2026-11-02"); await f.click(id, "preview");
  assert.match((await f.storage.get(`menu:${id}`)).preview, /already due/);
  assert.equal(current(await f.engine.runtime.read(), f.engine.now()), null);
  await f.click(id, "confirm");
  assert.equal(current(await f.engine.runtime.read(), f.engine.now()).dueDate, "2026-11-02");
  await f.engine.tick();
  assert.equal((await f.engine.tick()).status, "already_sent");
  assert.equal((await f.storage.list({ prefix: "turn:" })).size, 1);
});

test("backdating preserves pause and refuses ended periods or rewriting active turns", async () => {
  const f = setup(); let model = await f.engine.runtime.read();
  let draft = await f.engine.runtime.draft(model);
  draft.startDate = "2026-10-26";
  await assert.rejects(f.engine.runtime.migrate(model, draft), /already-ended/);
  draft.startDate = "2026-11-02";
  model = await f.engine.runtime.migrate(model, draft);
  await f.storage.put("runtime:v1", model);
  await f.engine.tick();
  assert.equal((await f.storage.list({ prefix: "turn:" })).size, 0);
  draft = await f.engine.runtime.draft(model); draft.startDate = "2026-11-02";
  await assert.rejects(f.engine.runtime.migrate(model, draft), /current turn's start/);
});

test("advancing a delayed handover preserves delivered history", async () => {
  const f = setup(true); f.setTime("2026-11-09T09:00:00Z"); await f.engine.tick();
  const before = await f.storage.get("turn:0");
  let model = await f.engine.runtime.read(), draft = await f.engine.runtime.draft(model);
  draft.startDate = "2026-12-01";
  model = await f.engine.runtime.migrate(model, draft); await f.storage.put("runtime:v1", model);
  f.setTime("2026-11-18T12:00:00Z");
  draft = await f.engine.runtime.draft(model); draft.startDate = "2026-11-16";
  model = await f.engine.runtime.migrate(model, draft); await f.storage.put("runtime:v1", model);
  await f.engine.tick();
  assert.deepEqual(await f.storage.get("turn:0"), before);
  assert.equal(current(model, f.engine.now()).index, 1);
  assert.equal((await f.engine.tick()).status, "already_sent");
});

test("undo leaves the original audit immutable and rejects changed assignments", async () => {
  const f = setup(); const id = await f.open();
  await f.click(id, "swap"); await f.click(id, "pick", 0); await f.click(id, "pick", 2); await f.click(id, "confirm");
  const [key, entry] = [...await f.storage.list({ prefix: "audit:" })][0];
  await f.click(id, "changes"); await f.click(id, "undo", 0); await f.click(id, "confirm");
  assert.deepEqual(await f.storage.get(key), entry);
  await assert.rejects(f.menu.validateUndo(await f.engine.runtime.read(), entry, key), /cannot be reversed/);
});

test("two admin confirmations in the same queue cannot overwrite each other", async () => {
  const f = setup(); const a = await f.open(), b = await f.open(true, f.group, 18);
  for (const [id, actor] of [[a, 17], [b, 18]]) {
    await f.click(id, "swap", undefined, actor); await f.click(id, "pick", 0, actor); await f.click(id, "pick", 1, actor);
  }
  const store = new RotationStore({ storage: f.storage }, { ADMIN_USER_IDS: "17,18", BOT_ENABLED: "false", CHAT_ID: "-100123" });
  store.engine = f.engine;
  const requests = [];
  for (const [id, actor] of [[a, 17], [b, 18]]) {
    const s = await f.storage.get(`menu:${id}`);
    requests.push(new Request("https://internal/telegram", { method: "POST", body: JSON.stringify({ payload: { callback_query: {
      id: `confirm${actor}`, from: { id: actor }, message: { chat: f.group, message_id: s.messageId }, data: f.menu.button(s, "", "confirm").callback_data,
    } } }) }));
  }
  const responses = await Promise.all(requests.map(r => store.fetch(r)));
  assert.ok(responses.every(r => r.ok));
  assert.equal((await f.engine.runtime.read()).revision, 1);
  assert.equal((await f.storage.list({ prefix: "audit:" })).size, 1);
  assert.equal(assignment(await f.engine.runtime.read(), 0).room, "Kristina & Nazar");
});

test("DST repeated hour does not send twice and start-date changes need confirmation", async () => {
  const f = setup(true), model = await f.engine.runtime.read();
  model.versions[0].startDate = "2026-10-25"; model.versions[0].hour = 2; model.versions[0].minute = 30;
  await f.storage.put("runtime:v1", model);
  f.setTime("2026-10-25T00:30:00Z"); await f.engine.tick();
  f.setTime("2026-10-25T01:30:00Z"); assert.equal((await f.engine.tick()).status, "already_sent");
  const id = await f.open(); await f.click(id, "settings"); await f.click(id, "date"); await f.input(id, "2026-12-02");
  assert.equal((await f.engine.runtime.read()).versions[0].startDate, "2026-10-25");
  await f.click(id, "preview"); await f.click(id, "confirm");
  assert.equal((await f.engine.runtime.read()).versions.at(-1).startDate, "2026-12-02");
});

test("custom days are previewed and confirmed without changing existing weekly state", async () => {
  const f = setup(); const id = await f.open();
  const original = await f.engine.runtime.read();
  await f.click(id, "settings"); await f.click(id, "frequency"); await f.click(id, "days");
  for (const invalid of ["0", "366", "1.5", "-3", "weekly"]) {
    await f.input(id, invalid);
    assert.equal((await f.storage.get(`menu:${id}`)).screen, "input");
  }
  await f.input(id, "3"); await f.click(id, "preview");
  assert.match((await f.storage.get(`menu:${id}`)).preview, /2026-11-09, 2026-11-12, 2026-11-15, 2026-11-18/);
  assert.deepEqual(await f.engine.runtime.read(), original);
  await f.click(id, "confirm");
  const model = await f.engine.runtime.read();
  assert.equal(model.versions[0].intervalDays, 3);
  assert.equal(assignment(model, 1).dueDate, "2026-11-12");
  assert.equal(assignment(model, 4).room, "Vladimir");
});

test("existing week versions retain dates and daily preset uses one calendar day", async () => {
  const f = setup(); const old = await f.engine.runtime.read();
  old.versions[0].weeks = 2; await f.storage.put("runtime:v1", old);
  assert.equal(assignment(await f.engine.runtime.read(), 1).dueDate, "2026-11-23");
  const id = await f.open(); await f.click(id, "settings"); await f.click(id, "frequency"); await f.click(id, "period", 1);
  await f.click(id, "preview"); await f.click(id, "confirm");
  assert.equal(assignment(await f.engine.runtime.read(), 1).dueDate, "2026-11-10");
});

test("three-day periods cross months and DST at constant Warsaw time", async () => {
  const f = setup(true); const model = await f.engine.runtime.read();
  model.versions[0].startDate = "2027-03-26"; model.versions[0].intervalDays = 3;
  await f.storage.put("runtime:v1", model);
  assert.equal(new Date(assignment(model, 0).dueAt).toISOString(), "2027-03-26T09:00:00.000Z");
  assert.equal(new Date(assignment(model, 1).dueAt).toISOString(), "2027-03-29T08:00:00.000Z");
  assert.equal(assignment(model, 2).dueDate, "2027-04-01");
  f.setTime("2027-03-29T07:59:59Z"); assert.equal((await f.engine.currentAssignment()).index, 0);
  f.setTime("2027-03-29T08:00:00Z"); assert.equal((await f.engine.tick()).turn.index, 1);
  assert.equal((await f.engine.tick()).status, "already_sent");
  assert.match(await f.engine.scheduleView(), /1 Apr 2027, 10:00/);
});


test("private test undo routes correctly, restores Done and stays isolated", async () => {
  const f = setup(); const id = await f.open(); await f.click(id, "test");
  const record = [...(await f.storage.list({ prefix: "test:" })).values()][0];
  const store = new RotationStore({ storage: f.storage }, { ADMIN_USER_IDS: "17" });
  store.engine = f.engine; store.telegram = f.api;
  const click = data => store.fetch(new Request("https://internal/telegram", { method: "POST", body: JSON.stringify({ payload: { callback_query: {
    id: "testcallback", from: { id: 17 }, message: { message_id: record.messageId, chat: f.privateChat }, data,
  } } }) }));
  await click("testdone:" + record.testId);
  const undo = f.calls.at(-1).payload.reply_markup.inline_keyboard[0][0].callback_data;
  await click(undo);
  assert.equal((await f.storage.get("test:" + record.testId)).completed, undefined);
  const done = f.calls.at(-1).payload.reply_markup.inline_keyboard[0][0];
  assert.equal(done.text, "✅ Done");
  await click("testdone:" + record.testId);
  assert.equal((await f.storage.get("test:" + record.testId)).completed, undefined);
  await click(done.callback_data); await click(undo);
  assert.ok((await f.storage.get("test:" + record.testId)).completed);
  assert.equal((await f.storage.list({ prefix: "turn:" })).size, 0);
  assert.equal(await f.storage.get("runtime:v1"), undefined);
});


test("admin can reopen a legacy completed reminder while paused, with confirmation and edit retry", async () => {
  const f = setup(true); f.setTime("2026-11-09T12:00:00Z"); await f.engine.tick();
  const record = await f.storage.get("turn:0");
  record.completed = { userId: "99", name: "Other", at: f.engine.now().toISOString() };
  await f.storage.put("turn:0", record);
  const model = await f.engine.runtime.read(); model.enabled = false; await f.storage.put("runtime:v1", model);
  const id = await f.open(); await f.click(id, "reopen", undefined, 99);
  assert.equal((await f.storage.get("menu:" + id)).screen, "admin");
  await f.click(id, "reopen"); await f.click(id, "cancel");
  assert.ok((await f.storage.get("turn:0")).completed);
  await f.click(id, "reopen");
  f.engine.telegram = async (method, body) => { if (method === "editMessageText" && body.message_id === record.messageId) throw new Error("NETWORK"); return f.api(method, body); };
  await f.click(id, "confirm");
  assert.equal((await f.storage.get("turn:0")).completed, undefined);
  assert.equal(await f.storage.get("dirty:0"), 0);
  f.engine.telegram = f.api;
  await f.click(id, "admin"); await f.click(id, "reopen");
  assert.equal(await f.storage.get("dirty:0"), undefined);
  assert.equal((await f.engine.runtime.read()).enabled, false);
  assert.ok(f.calls.some(c => c.method === "editMessageText" && c.payload.message_id === record.messageId && c.payload.reply_markup.inline_keyboard[0][0].text === "✅ Done"));
});

test("start fresh requires confirmation, preserves history, pauses and uses new turn identities", async () => {
  const f = setup(true); f.setTime("2026-11-09T12:00:00Z"); await f.engine.tick();
  const old = await f.storage.get("turn:0"); old.completed = { userId: "17", name: "Tester", at: f.engine.now().toISOString() };
  await f.storage.put("turn:0", old);
  const before = await f.engine.runtime.read();
  const id = await f.open(); await f.click(id, "reset", undefined, 99);
  assert.equal((await f.storage.get("menu:" + id)).screen, "admin");
  await f.click(id, "reset"); await f.click(id, "preview");
  assert.match((await f.storage.get("menu:" + id)).preview, /Reminders will PAUSE/);
  await f.click(id, "cancel"); assert.deepEqual(await f.engine.runtime.read(), before);
  await f.click(id, "reset"); await f.click(id, "preview"); await f.click(id, "confirm");
  const model = await f.engine.runtime.read();
  assert.equal(model.enabled, false);
  assert.equal(current(model, f.engine.now()).index, 1);
  assert.equal(current(model, f.engine.now()).room, "Vladimir");
  assert.deepEqual(await f.storage.get("turn:0"), { ...old, replacedBy: { index: 1, at: current(model, f.engine.now()).dueAt } });
  await f.engine.tick(); assert.equal(await f.storage.get("turn:1"), undefined);
  await f.click(id, "admin"); await f.click(id, "toggle"); await f.click(id, "confirm");
  await f.engine.tick(); assert.ok((await f.storage.get("turn:1")).messageId);
  assert.equal((await f.engine.tick()).status, "already_sent");
  assert.deepEqual(await f.storage.get("turn:0"), { ...old, replacedBy: { index: 1, at: current(model, f.engine.now()).dueAt } });
});


test("current reassignment edits a completed reminder while paused and preserves future turns and audit", async () => {
  const f = setup(true); f.setTime("2026-11-09T12:00:00Z"); await f.engine.tick();
  const old = await f.storage.get("turn:0");
  const oldButton = "done:0:" + old.nonce;
  await f.engine.callback({ id: "done", data: oldButton, from: { id: 17 }, message: { message_id: old.messageId, chat: f.group } });
  let model = await f.engine.runtime.read(); model.enabled = false; await f.storage.put("runtime:v1", model);
  const future = [1,2,3,4].map(i => assignment(model, i));
  const id = await f.open(); await f.click(id, "currentroom", undefined, 99);
  assert.equal((await f.storage.get("menu:" + id)).screen, "admin");
  await f.click(id, "currentroom"); await f.click(id, "assigncurrent", 1);
  assert.match((await f.storage.get("menu:" + id)).preview, /Done status will be cleared/);
  await f.click(id, "cancel"); assert.equal((await f.storage.get("turn:0")).room, "Vladimir");
  await f.click(id, "currentroom"); await f.click(id, "assigncurrent", 1); await f.click(id, "confirm");
  model = await f.engine.runtime.read();
  assert.equal(current(model, f.engine.now()).room, "Keith");
  assert.equal(assignment(model, 2).room, "Vladimir");
  assert.deepEqual([1,3,4].map(i => assignment(model, i)), [future[0],future[2],future[3]]);
  assert.equal(model.enabled, false);
  const saved = await f.storage.get("turn:0");
  assert.equal(saved.messageId, old.messageId); assert.equal(saved.completed, undefined);
  const audit = [...(await f.storage.list({ prefix: "audit:" })).values()].at(-1);
  assert.equal(audit.previousRecord.room, "Vladimir"); assert.ok(audit.previousRecord.completed);
  assert.equal((await f.engine.callback({ id: "stale", data: oldButton, from: { id: 17 }, message: { message_id: old.messageId, chat: f.group } })).status, "ignored");
  assert.equal(f.calls.filter(c => c.method === "sendMessage" && c.payload.reply_markup?.inline_keyboard[0]?.[0]?.text === "✅ Done").length, 1);
  assert.match(await f.engine.scheduleView(), /Current: 🟡 Keith/);
});

test("current room confirmation rejects cutover, new completion and uncertain delivery", async () => {
  for (const change of ["cutover", "completion", "uncertain"]) {
    const f = setup(true); f.setTime("2026-11-09T12:00:00Z"); await f.engine.tick();
    const id = await f.open(); await f.click(id, "currentroom"); await f.click(id, "assigncurrent", 1);
    const record = await f.storage.get("turn:0");
    if (change === "cutover") f.setTime("2026-11-16T09:00:00Z");
    if (change === "completion") record.completed = { userId: "17", name: "Tester", at: f.engine.now().toISOString() };
    if (change === "uncertain") record.status = "uncertain";
    await f.storage.put("turn:0", record);
    await f.click(id, "confirm");
    assert.equal((await f.storage.get("turn:0")).room, "Vladimir");
    assert.equal((await f.storage.list({ prefix: "audit:" })).size, 0);
  }
});

test("an unsent current duty uses the reassigned room on its normal scheduled send", async () => {
  const f = setup(); f.setTime("2026-11-09T12:00:00Z");
  const id = await f.open(); await f.click(id, "currentroom"); await f.click(id, "assigncurrent", 2); await f.click(id, "confirm");
  assert.equal(await f.storage.get("turn:0"), undefined);
  await f.click(id, "admin"); await f.click(id, "toggle"); await f.click(id, "confirm");
  await f.engine.tick();
  assert.equal((await f.storage.get("turn:0")).room, "Roman");
});


test("a pending future target applies to today's unsent reminder and group commands immediately", async () => {
  const f = setup(true); f.setTime("2026-11-09T12:00:00Z");
  await f.storage.put("discoveredChats", [{ id: "-200", title: "Home", type: "group" }]);
  const id = await f.open(true, f.privateChat); await f.click(id, "settings"); await f.click(id, "target"); await f.click(id, "chat", 0);
  assert.equal((await f.engine.currentAssignment()).chatId, "-100123");
  await f.click(id, "preview"); await f.click(id, "confirm");
  assert.equal((await f.engine.currentAssignment()).dueDate, "2026-11-09");
  assert.equal((await f.engine.currentAssignment()).chatId, "-200");
  await f.engine.tick();
  assert.equal((await f.storage.get("turn:0")).chatId, "-200");
  assert.equal(await f.menu.allowedChat({ id: -200, type: "group" }, { id: 99 }), true);
  assert.equal(await f.menu.allowedChat(f.group, { id: 99 }), false);
  assert.equal((await f.engine.postSchedule({ message_id: 900, chat: { id: -200 }, from: { id: 99 } })).status, "schedule_posted");
});

test("existing saved future targets take effect without moving or resending delivered reminders", async () => {
  const f = setup(true); f.setTime("2026-11-09T12:00:00Z"); await f.engine.tick();
  const original = await f.storage.get("turn:0");
  const model = await f.engine.runtime.read(), draft = await f.engine.runtime.draft(model);
  draft.chatId = "-200";
  await f.storage.put("runtime:v1", await f.engine.runtime.migrate(model, draft));
  assert.equal((await f.engine.currentAssignment()).chatId, "-200");
  assert.equal((await f.engine.tick()).status, "already_sent");
  assert.deepEqual(await f.storage.get("turn:0"), original);
  assert.doesNotMatch(await f.engine.scheduleView(), /previous chat|destination|Reminders|Europe\/Warsaw/);
  assert.equal(f.calls.filter(c => c.method === "sendMessage").length, 1);
});


test("household members swap upcoming and current turns but cannot access admin changes", async () => {
  const f = setup(true); f.setTime("2026-11-09T12:00:00Z"); await f.engine.tick();
  let id = await f.open(false, f.group, 99);
  await f.click(id, "edit", undefined, 99);
  assert.equal((await f.storage.get("menu:" + id)).screen, "edit");
  for (const action of ["admin", "toggle", "reset", "settings", "rooms", "reopen", "test"]) {
    await f.click(id, action, undefined, 99);
    assert.equal((await f.storage.get("menu:" + id)).screen, "edit");
  }
  await f.click(id, "swap", undefined, 99); await f.click(id, "pick", 1, 99); await f.click(id, "pick", 2, 99);
  await f.click(id, "confirm", undefined, 98);
  assert.equal((await f.engine.runtime.read()).revision, 0);
  await f.click(id, "confirm", undefined, 99);
  let model = await f.engine.runtime.read();
  assert.equal(assignment(model, 1).room, "Keith"); assert.equal(assignment(model, 2).room, "Kristina & Nazar");
  id = await f.open(false, f.group, 98); await f.click(id, "edit", undefined, 98);
  await f.click(id, "currentroom", undefined, 98); await f.click(id, "assigncurrent", 0, 98); await f.click(id, "confirm", undefined, 98);
  model = await f.engine.runtime.read();
  assert.equal(current(model, f.engine.now()).room, "Keith"); assert.equal(assignment(model, 1).room, "Vladimir");
  assert.equal(assignment(model, 2).room, "Kristina & Nazar");
  assert.equal((await f.storage.get("turn:0")).room, "Keith");
  assert.equal(await f.menu.allowedChat({ id: -999, type: "group" }, { id: 98 }), false);
});

test("public schedule has ranges without operational details; menu retains reminder status", async () => {
  const f = setup(); f.setTime("2026-11-09T12:00:00Z");
  const text = await f.engine.scheduleView();
  assert.match(text, /From: 9 Nov 2026, 10:00\n   To: 16 Nov 2026, 10:00/);
  assert.doesNotMatch(text, /destination|Reminders|paused|Europe\/Warsaw|Swaps apply/);
  const id = await f.open(false);
  assert.match((await f.menu.screen(await f.storage.get("menu:" + id))).text, /Reminders paused/);
  let model = await f.engine.runtime.read(), draft = await f.engine.runtime.draft(model);
  draft.startDate = "2026-12-01";
  model = await f.engine.runtime.migrate(model, draft);
  assert.equal(current(model, f.engine.now()).endDate, "2026-12-01");
});


test("household Set fixes a duplicate without exchanging any upcoming turn", async () => {
  const f = setup(true); f.setTime("2026-11-09T12:00:00Z");
  const original = await f.engine.runtime.read(); original.overrides[0] = "room3"; original.overrides[1] = "room3";
  await f.storage.put("runtime:v1", original); await f.engine.tick();
  const record = await f.storage.get("turn:0"); record.completed = { userId: "17", name: "Tester", at: f.engine.now().toISOString() }; await f.storage.put("turn:0", record);
  const before = [1,2,3,4,5].map(i => assignment(original, i));
  const id = await f.open(false, f.group, 99); await f.click(id, "edit", undefined, 99);
  await f.click(id, "setcurrent", undefined, 99); await f.click(id, "assigncurrent", 0, 99);
  assert.match((await f.storage.get("menu:" + id)).preview, /Upcoming turns stay unchanged/);
  await f.click(id, "cancel", undefined, 99); assert.equal((await f.storage.get("turn:0")).room, "Roman");
  await f.click(id, "setcurrent", undefined, 99); await f.click(id, "assigncurrent", 0, 99);
  const revision = (await f.storage.get("menu:" + id)).rev;
  await f.click(id, "confirm", undefined, 98); assert.equal((await f.storage.get("turn:0")).room, "Roman");
  await f.click(id, "confirm", undefined, 99); await f.click(id, "confirm", undefined, 99, revision);
  const after = await f.engine.runtime.read();
  assert.equal(current(after, f.engine.now()).room, "Vladimir");
  assert.deepEqual([1,2,3,4,5].map(i => assignment(after, i)), before);
  const updated = await f.storage.get("turn:0"); assert.equal(updated.room, "Vladimir"); assert.equal(updated.completed, undefined); assert.equal(updated.messageId, record.messageId);
  assert.equal((await f.storage.list({ prefix: "audit:" })).size, 1);
  assert.ok([...(await f.storage.list({ prefix: "audit:" })).values()][0].previousRecord.completed);
});


test("colors have stable room identities through names, order, and schedule migrations", async () => {
  const f = setup(); const model = await f.engine.runtime.read();
  assert.equal(ROOM_COLORS.length, 9);
  assert.deepEqual([0,1,2,3].map(i => assignment(model, i).color), ["🔴", "🟣", "🟡", "🟢"]);
  assert.equal(await f.storage.get("runtime:v1"), undefined);
  const draft = await f.engine.runtime.draft(model);
  draft.rooms.reverse(); draft.rooms[0].name = "Renamed Roman";
  const changed = await f.engine.runtime.migrate(model, draft);
  assert.equal(assignment(changed, 0).color, "🟢");
  assert.equal(assignment(changed, 0).room, "Renamed Roman");
  assert.equal(roomLabel(changed, draft.rooms[0]), "🟢 Renamed Roman");
});

test("household color swap is confirmed, persistent, and does not change duties or completion", async () => {
  const f = setup(true); f.setTime("2026-11-09T12:00:00Z"); await f.engine.tick();
  const record = await f.storage.get("turn:0"); record.completed = { userId: "17", name: "Tester", at: f.engine.now().toISOString() }; await f.storage.put("turn:0", record);
  const before = await f.engine.runtime.read();
  const id = await f.open(false, f.group, 99); await f.click(id, "edit", undefined, 99); await f.click(id, "colors", undefined, 99);
  await f.click(id, "pickcolor", 0, 99); await f.click(id, "pickcolor", 2, 99);
  await f.click(id, "cancel", undefined, 99); assert.deepEqual(await f.engine.runtime.read(), before);
  await f.click(id, "colors", undefined, 99); await f.click(id, "pickcolor", 0, 99); await f.click(id, "pickcolor", 2, 99);
  await f.click(id, "confirm", undefined, 98); assert.deepEqual(await f.engine.runtime.read(), before);
  const revision = (await f.storage.get("menu:" + id)).rev;
  await f.click(id, "confirm", undefined, 99); await f.click(id, "confirm", undefined, 99, revision);
  const after = await f.engine.runtime.read();
  assert.equal(colorMap(after).room0, "🟡"); assert.equal(colorMap(after).room2, "🔴");
  assert.deepEqual(after.versions, before.versions); assert.deepEqual(after.overrides, before.overrides);
  assert.deepEqual(await f.storage.get("turn:0"), record);
  assert.equal((await f.storage.list({ prefix: "audit:" })).size, 1);
  assert.match(await f.engine.scheduleView(), /🟡 Vladimir/);
  const edit = f.calls.filter(c => c.method === "editMessageText" && c.payload.message_id === record.messageId).at(-1);
  assert.match(edit.payload.text, /🟡 Vladimir/); assert.match(edit.payload.text, /Done — Tester/);
  const restarted = new ManagedEngine(f.storage, rotation, "-100123", f.api, false, f.engine.now);
  assert.match(await restarted.scheduleView(), /🟡 Vladimir/);
});

test("stale color confirmations cannot overwrite another user's change", async () => {
  const f = setup();
  const ids = [await f.open(false, f.group, 99), await f.open(false, f.group, 98)];
  for (let i=0;i<2;i++) { await f.click(ids[i], "edit", undefined, 99-i); await f.click(ids[i], "colors", undefined, 99-i); await f.click(ids[i], "pickcolor", 0, 99-i); await f.click(ids[i], "pickcolor", i+1, 99-i); }
  await f.click(ids[0], "confirm", undefined, 99); const before = await f.engine.runtime.read();
  await f.click(ids[1], "confirm", undefined, 98);
  assert.deepEqual(await f.engine.runtime.read(), before);
});


test("household Set color offers unused colors, rejects taken colors and persists once", async () => {
  const f = setup(); const id = await f.open(false, f.group, 99);
  await f.click(id, "edit", undefined, 99); await f.click(id, "setcolor", undefined, 99); await f.click(id, "pickcolor", 1, 99);
  const palette = await f.storage.get("menu:" + id);
  assert.ok(palette.availableColors.includes("🔵")); assert.ok(!palette.availableColors.includes("🔴")); assert.ok(!palette.availableColors.includes("🟣"));
  await f.click(id, "choosecolor", 0, 99);
  assert.equal(await f.storage.get("runtime:v1"), undefined);
  await f.click(id, "choosecolor", 4, 99); await f.click(id, "confirm", undefined, 99);
  const model = await f.engine.runtime.read();
  assert.equal(colorMap(model).room1, "🔵"); assert.equal(colorMap(model).room0, "🔴");
  assert.deepEqual(model.overrides, {});
  assert.equal(model.colorPaletteVersion, 2);
});

test("original stored orange/violet palette upgrades without duplicates or repeated changes", () => {
  const model = { versions: [{ rooms: [{id:"a",name:"A"},{id:"b",name:"B"}] }], roomColors: { a:"🟠", b:"🟣" } };
  const upgraded = colorMap(model);
  assert.deepEqual(upgraded, { a:"🟣", b:"🟠" });
  assert.deepEqual(colorMap({ ...model, roomColors: upgraded, colorPaletteVersion: 2 }), upgraded);
});


test("completion Back returns household editors to Edit and admin actions to Admin", async () => {
  for (const actor of [17,99]) {
    for (const kind of ["swap", "set", "color"]) {
      const f = setup(true); f.setTime("2026-11-09T12:00:00Z");
      const id = await f.open(false, f.group, actor); await f.click(id, "edit", undefined, actor);
      if (kind === "swap") { await f.click(id, "swap", undefined, actor); await f.click(id, "pick", 1, actor); await f.click(id, "pick", 2, actor); }
      if (kind === "set") { await f.click(id, "setcurrent", undefined, actor); await f.click(id, "assigncurrent", 0, actor); }
      if (kind === "color") { await f.click(id, "colors", undefined, actor); await f.click(id, "pickcolor", 0, actor); await f.click(id, "pickcolor", 1, actor); }
      await f.click(id, "confirm", undefined, actor);
      const session = await f.storage.get("menu:" + id);
      const content = await f.menu.screen(session);
      const action = content.reply_markup.inline_keyboard[0][0].callback_data.split(":")[3];
      assert.equal(action, "edit");
      await f.click(id, action, undefined, actor);
      assert.equal((await f.storage.get("menu:" + id)).screen, "edit");
    }
  }
  const f = setup(); const id = await f.open(); await f.click(id, "toggle"); await f.click(id, "confirm");
  const content = await f.menu.screen(await f.storage.get("menu:" + id));
  assert.equal(content.reply_markup.inline_keyboard[0][0].callback_data.split(":")[3], "admin");
});


test("skip and insert shift upcoming duties with swaps while protecting delivered history", async () => {
  for (const insert of [false,true]) {
    const f=setup(true); f.setTime("2026-11-09T12:00:00Z"); await f.engine.tick();
    const history=await f.storage.get("turn:0"); let model=await f.engine.runtime.read();
    model=await f.engine.runtime.swap(model,2,3);
    const before=Array.from({length:8},(_,i)=>assignment(model,i));
    const changed=await f.engine.runtime.spliceTurn(model,2,insert?"room0":undefined);
    assert.deepEqual(assignment(changed,1),before[1]);
    for(let i=2;i<7;i++) {
      assert.equal(assignment(changed,i).dueDate,before[i].dueDate);
      assert.equal(assignment(changed,i).roomId, insert?(i===2?"room0":before[i-1].roomId):before[i+1].roomId);
    }
    assert.deepEqual(await f.storage.get("turn:0"),history);
    await assert.rejects(f.engine.runtime.spliceTurn(model,0),/upcoming/);
    await f.storage.put("turn:5",{index:5,status:"uncertain"});
    await assert.rejects(f.engine.runtime.spliceTurn(model,2),/delivery record/);
  }
});

test("household skip and insert require confirmation and reject another member's button", async () => {
  for(const insert of [false,true]) {
    const f=setup(); const id=await f.open(false,f.group,99);
    await f.click(id,"edit",undefined,99); await f.click(id,insert?"insertturn":"skipturn",undefined,99); await f.click(id,"shiftpick",0,99);
    if(insert) await f.click(id,"insertpick",2,99);
    assert.equal(await f.storage.get("runtime:v1"),undefined);
    await f.click(id,"confirm",undefined,98); assert.equal(await f.storage.get("runtime:v1"),undefined);
    const rev=(await f.storage.get("menu:"+id)).rev;
    await f.click(id,"confirm",undefined,99); await f.click(id,"confirm",undefined,99,rev);
    const model=await f.engine.runtime.read();
    assert.equal(assignment(model,0).room,insert?"Keith":"Kristina & Nazar");
    assert.equal(assignment(model,1).room,insert?"Vladimir":"Keith");
    assert.equal((await f.storage.list({prefix:"audit:"})).size,1);
  }
});

test("room availability excludes future duties and restores a room without changing current history", async () => {
  const f=setup(true); f.setTime("2026-11-09T12:00:00Z"); await f.engine.tick();
  const record=await f.storage.get("turn:0");
  const id=await f.open(false,f.group,99); await f.click(id,"edit",undefined,99); await f.click(id,"availability",undefined,99); await f.click(id,"away",1,99);
  await f.click(id,"confirm",undefined,99);
  let model=await f.engine.runtime.read();
  assert.equal(current(model,f.engine.now()).room,"Vladimir");
  assert.ok(Array.from({length:8},(_,i)=>assignment(model,i+1)).every(t=>t.room!=="Kristina & Nazar"));
  assert.deepEqual(await f.storage.get("turn:0"),record);
  await f.click(id,"edit",undefined,99); await f.click(id,"availability",undefined,99);
  const rooms=(await f.storage.get("menu:"+id)).availabilityRooms;
  await f.click(id,"away",rooms.findIndex(r=>r.name==="Kristina & Nazar"),99); await f.click(id,"confirm",undefined,99);
  model=await f.engine.runtime.read();
  assert.ok(Array.from({length:4},(_,i)=>assignment(model,i+1)).some(t=>t.room==="Kristina & Nazar"));
  assert.deepEqual(await f.storage.get("turn:0"),record);
  const draft=await f.engine.runtime.draft(model);draft.excludedIds=draft.rooms.map(r=>r.id);
  await assert.rejects(f.engine.runtime.migrate(model,draft),/at least one/);
});

test("skipping across a DST boundary keeps calendar dates and room availability", async () => {
  const f=setup(); const model=await f.engine.runtime.read();
  model.versions[0].startDate="2027-03-26";model.versions[0].intervalDays=3;model.versions[0].excludedIds=["room1"];
  const changed=await f.engine.runtime.spliceTurn(model,1);
  assert.equal(assignment(changed,1).dueDate,"2027-03-29");
  assert.equal(assignment(changed,1).room,"Roman");
  assert.equal(assignment(changed,2).dueDate,"2027-04-01");
  assert.equal(assignment(changed,2).room,"Vladimir");
  assert.equal(new Date(assignment(changed,1).dueAt).toISOString(),"2027-03-29T08:00:00.000Z");
});


test("schedule Back always returns to the main menu regardless of previous editor", async () => {
  for (const source of ["menu", "edit", "admin"]) {
    const f = setup(); const id = await f.open(source === "admin");
    if (source === "edit") await f.click(id, "edit");
    await f.click(id, "schedule");
    const content = await f.menu.screen(await f.storage.get("menu:" + id));
    const action = content.reply_markup.inline_keyboard[0][0].callback_data.split(":")[3];
    assert.equal(action, "menu");
    await f.click(id, action);
    assert.equal((await f.storage.get("menu:" + id)).screen, "menu");
  }
});


test("Settings backdating into the current duty offers a confirmed restart instead of blocking", async () => {
  const f=setup(true);f.setTime("2026-11-09T12:00:00Z");await f.engine.tick();
  const record=await f.storage.get("turn:0"), before=await f.engine.runtime.read();
  const id=await f.open();await f.click(id,"settings");await f.click(id,"date");await f.input(id,"2026-11-08");await f.click(id,"preview");
  let session=await f.storage.get("menu:"+id);
  assert.equal(session.screen,"confirm");assert.equal(session.pending.reset,true);
  assert.match(session.preview,/overlaps the current duty/);assert.match(session.preview,/Reminders will PAUSE/);
  assert.deepEqual(await f.engine.runtime.read(),before);
  await f.click(id,"cancel");assert.deepEqual(await f.engine.runtime.read(),before);
  await f.click(id,"settings");await f.click(id,"date");await f.input(id,"2026-11-08");await f.click(id,"preview");await f.click(id,"confirm");
  const after=await f.engine.runtime.read();
  assert.equal(after.enabled,false);assert.equal(current(after,f.engine.now()).dueDate,"2026-11-08");assert.equal(current(after,f.engine.now()).index,1);
  assert.deepEqual(await f.storage.get("turn:0"), { ...record, replacedBy: { index: 1, at: current(after, f.engine.now()).dueAt } });
  await f.engine.tick();assert.equal(await f.storage.get("turn:1"),undefined);
});


test("fresh reset restores Vladimir first even after the underlying rotation was shifted", async () => {
  const f=setup();let model=await f.engine.runtime.read();
  model=await f.engine.runtime.spliceTurn(model,0);await f.storage.put("runtime:v1",model);
  assert.equal(assignment(model,0).room,"Kristina & Nazar");
  const id=await f.open();await f.click(id,"reset");
  assert.deepEqual((await f.storage.get("menu:"+id)).draft.rooms.map(r=>r.name),["Vladimir","Kristina & Nazar","Keith","Roman"]);
  await f.click(id,"preview");await f.click(id,"confirm");
  model=await f.engine.runtime.read();
  assert.equal(current(model,f.engine.now()).room,"Vladimir");
  assert.equal(model.enabled,false);
});

test("household skip current advances the whole order and edits in place with replay protection", async () => {
  const f=setup(true);f.setTime("2026-11-09T12:00:00Z");await f.engine.tick();
  const old=await f.storage.get("turn:0");old.completed={userId:"17",name:"Tester",at:f.engine.now().toISOString()};await f.storage.put("turn:0",old);
  const id=await f.open(false,f.group,99);await f.click(id,"edit",undefined,99);await f.click(id,"skipcurrent",undefined,99);
  await f.click(id,"cancel",undefined,99);assert.deepEqual(await f.storage.get("turn:0"),old);
  await f.click(id,"skipcurrent",undefined,99);
  const rev=(await f.storage.get("menu:"+id)).rev;
  await f.click(id,"confirm",undefined,98);assert.deepEqual(await f.storage.get("turn:0"),old);
  await f.click(id,"confirm",undefined,99);await f.click(id,"confirm",undefined,99,rev);
  const model=await f.engine.runtime.read();
  assert.deepEqual([0,1,2,3,4].map(i=>assignment(model,i).room),["Kristina & Nazar","Keith","Roman","Vladimir","Kristina & Nazar"]);
  const updated=await f.storage.get("turn:0");assert.equal(updated.messageId,old.messageId);assert.equal(updated.completed,undefined);assert.equal(updated.dueDate,old.dueDate);
  assert.deepEqual([...(await f.storage.list({prefix:"audit:"})).values()][0].previousRecord,old);
  assert.equal((await f.engine.callback({id:"old",data:"done:0:"+old.nonce,from:{id:17},message:{message_id:old.messageId,chat:f.group}})).status,"ignored");
  assert.equal((await f.engine.tick()).status,"already_sent");
  assert.equal((await f.storage.list({prefix:"audit:"})).size,1);
});

test("skip current rejects uncertain sends, later delivered turns and changed completion", async () => {
  const f=setup(true);f.setTime("2026-11-09T12:00:00Z");await f.engine.tick();
  const id=await f.open(false,f.group,99);await f.click(id,"edit",undefined,99);await f.click(id,"skipcurrent",undefined,99);
  const record=await f.storage.get("turn:0");record.completed={userId:"17",name:"Tester",at:f.engine.now().toISOString()};await f.storage.put("turn:0",record);
  await f.click(id,"confirm",undefined,99);assert.equal((await f.storage.list({prefix:"audit:"})).size,0);
  record.status="uncertain";await f.storage.put("turn:0",record);
  let model=await f.engine.runtime.read();await assert.rejects(f.engine.runtime.spliceTurn(model,0,undefined,true),/uncertain/);
  record.status="sent";await f.storage.put("turn:0",record);await f.storage.put("turn:2",{index:2,status:"sent"});
  await assert.rejects(f.engine.runtime.spliceTurn(model,0,undefined,true),/later turn/);
});


test("fresh reset starting-room selection rotates the draft only until confirmed", async () => {
  const f=setup();const original=await f.engine.runtime.read();const id=await f.open();
  await f.click(id,"reset");await f.click(id,"startroom");await f.click(id,"startpick",2);
  assert.deepEqual((await f.storage.get("menu:"+id)).draft.rooms.map(r=>r.name),["Keith","Roman","Vladimir","Kristina & Nazar"]);
  assert.deepEqual(await f.engine.runtime.read(),original);
  await f.click(id,"preview");assert.match((await f.storage.get("menu:"+id)).preview,/Order: 🟡 Keith → 🟢 Roman → 🔴 Vladimir → 🟣 Kristina & Nazar/);
  await f.click(id,"confirm");const model=await f.engine.runtime.read();const now=current(model,f.engine.now());
  assert.equal(now.room,"Keith");assert.equal(model.enabled,false);
  assert.deepEqual(Array.from({length:4},(_,i)=>assignment(model,now.index+i).room),["Keith","Roman","Vladimir","Kristina & Nazar"]);
});

test("starting-room selector excludes away rooms and remains admin-only", async () => {
  const f=setup();const model=await f.engine.runtime.read();model.versions[0].excludedIds=["room2"];await f.storage.put("runtime:v1",model);
  const id=await f.open();await f.click(id,"reset");await f.click(id,"startroom");
  assert.ok(!(await f.storage.get("menu:"+id)).startRooms.some(r=>r.id==="room2"));
  const publicId=await f.open(false,f.group,99);await f.click(publicId,"edit",undefined,99);await f.click(publicId,"startroom",undefined,99);
  assert.equal((await f.storage.get("menu:"+publicId)).screen,"edit");
});


test("fresh reset offers seven previous Warsaw dates and Thursday can select Monday", async () => {
  const f=setup(); f.setTime("2026-11-05T12:00:00Z"); const id=await f.open(); await f.click(id,"reset");
  const session=await f.storage.get("menu:"+id);
  assert.deepEqual(session.recentDates,["2026-10-29","2026-10-30","2026-10-31","2026-11-01","2026-11-02","2026-11-03","2026-11-04"]);
  const content=await f.menu.screen(session); const buttons=content.reply_markup.inline_keyboard.flat().filter(b=>b.callback_data.includes(":recentdate:"));
  assert.equal(buttons.length,7);assert.ok(buttons.some(b=>b.text==="Mon 2 Nov"));
  await f.click(id,"recentdate","2026-11-02");assert.equal((await f.storage.get("menu:"+id)).draft.startDate,"2026-11-02");
  assert.equal(await f.storage.get("runtime:v1"),undefined);
  await f.click(id,"preview");await f.click(id,"confirm");
  assert.equal(current(await f.engine.runtime.read(),f.engine.now()).dueDate,"2026-11-02");
});

test("quick dates refresh across local midnight and keep the date encoded in existing buttons", async () => {
  const f=setup();f.setTime("2026-11-05T22:55:00Z");const id=await f.open();await f.click(id,"reset");
  assert.equal((await f.storage.get("menu:"+id)).recentDates.at(-1),"2026-11-04");
  f.setTime("2026-11-05T23:05:00Z");await f.click(id,"recentdate","2026-11-02");
  const s=await f.storage.get("menu:"+id);assert.equal(s.draft.startDate,"2026-11-02");assert.equal(s.recentDates.at(-1),"2026-11-05");
  await f.click(id,"recentdate","2026-01-01");assert.equal((await f.storage.get("menu:"+id)).draft.startDate,"2026-11-02");
  await f.click(id,"refreshdates");assert.equal((await f.storage.get("menu:"+id)).recentDates.length,7);
});


test("weekday picker uses the current Warsaw Monday-Sunday week, not the draft date", async () => {
  for (const [now, chosen, expected] of [
    ["2026-11-05T12:00:00Z",1,"2026-11-02"],
    ["2026-11-08T12:00:00Z",1,"2026-11-02"],
    ["2026-11-02T12:00:00Z",1,"2026-11-02"],
    ["2026-11-05T12:00:00Z",0,"2026-11-08"],
    ["2026-11-08T23:05:00Z",1,"2026-11-09"],
    ["2027-01-01T12:00:00Z",1,"2026-12-28"],
  ]) {
    const f=setup();f.setTime(now);const id=await f.open();await f.click(id,"reset");await f.click(id,"date");await f.input(id,"2027-05-20");await f.click(id,"weekday");
    const content=await f.menu.screen(await f.storage.get("menu:"+id));
    assert.equal(content.reply_markup.inline_keyboard[0][0].text,"Monday");
    await f.click(id,"day",chosen);
    assert.equal((await f.storage.get("menu:"+id)).draft.startDate,expected);
    assert.equal(await f.storage.get("runtime:v1"),undefined);
  }
});

test("menu activity renews idle timeout and paused ticks clean expired messages", async () => {
  const f = setup(false), id = await f.open();
  f.setTime("2026-11-03T12:25:00Z");
  await f.click(id, "schedule");
  f.setTime("2026-11-03T12:40:00Z");
  await f.menu.cleanupExpired();
  assert.ok(await f.storage.get(`menu:${id}`));
  const store = new RotationStore({ storage: f.storage }, { ADMIN_USER_IDS: "17", BOT_ENABLED: "false" });
  store.engine = f.engine;
  f.setTime("2026-11-03T12:55:00Z");
  const response = await store.fetch(new Request("https://internal/tick", { method: "POST", body: JSON.stringify({ payload: {} }) }));
  assert.equal((await response.json()).status, "disabled");
  assert.equal(await f.storage.get(`menu:${id}`), undefined);
  assert.equal(f.calls.filter(c => c.method === "deleteMessage").length, 1);
});

test("cleanup retries failures and removes dead buttons when deletion is unavailable", async () => {
  const f = setup(), id = await f.open();
  const s = await f.storage.get(`menu:${id}`);
  await f.storage.put(`input:${s.chatId}:${s.owner}`, id);
  f.setTime("2026-11-03T13:00:00Z");
  f.engine.telegram = async () => { throw new Error("TELEGRAM_429"); };
  await f.menu.cleanupExpired();
  assert.ok(await f.storage.get(`menu:${id}`));
  f.engine.telegram = async (method, payload) => {
    if (method === "deleteMessage") throw new Error("TELEGRAM_MESSAGE_CANNOT_DELETE");
    return f.api(method, payload);
  };
  await f.menu.cleanupExpired();
  assert.deepEqual(f.calls.at(-1).payload.reply_markup.inline_keyboard, []);
  assert.equal(await f.storage.get(`menu:${id}`), undefined);
  assert.equal(await f.storage.get(`input:${s.chatId}:${s.owner}`), undefined);
});

test("opening a replacement cleans expired menus without touching active ones", async () => {
  const f = setup(), old = await f.open();
  f.setTime("2026-11-03T12:31:00Z");
  const fresh = await f.open();
  assert.equal(await f.storage.get(`menu:${old}`), undefined);
  assert.ok(await f.storage.get(`menu:${fresh}`));
  await f.menu.cleanupExpired();
  assert.equal(f.calls.filter(c => c.method === "deleteMessage").length, 1);
});

test("skip current crosses pending settings and roster changes while dates and swaps stay intact", async () => {
  for (const nextStart of [1, 3]) {
    const f = setup(true);
    f.setTime("2026-11-09T12:00:00Z");
    let model = await f.engine.runtime.read();
    const original = structuredClone(model.versions[0]);
    model.versions[0].endIndex = nextStart - 1;
    model.versions.push({ ...original, id: "pending", baseIndex: nextStart,
      startDate: nextStart === 1 ? "2026-11-12" : "2026-11-30",
      hour: 18, minute: 30, intervalDays: 3,
      rooms: [original.rooms[2], { id: "new", name: "New housemate" }, original.rooms[1]],
      excludedIds: [original.rooms[1].id],
    });
    model.overrides[nextStart] = "new";
    model.overrides[nextStart + 1] = original.rooms[2].id;
    await f.storage.put("runtime:v1", model);
    await f.engine.tick();
    const oldRecord = await f.storage.get("turn:0");
    const id = await f.open(false, f.group, 99);
    for (let repeat = 0; repeat < 3; repeat++) {
      const before = await f.engine.runtime.read();
      await f.click(id, "edit", undefined, 99);
      await f.click(id, "skipcurrent", undefined, 99);
      assert.equal((await f.storage.get(`menu:${id}`)).screen, "confirm");
      await f.click(id, "confirm", undefined, 99);
      const after = await f.engine.runtime.read();
      for (let i = 0; i < 100; i++) {
        const actual = assignment(after, i), slot = assignment(before, i), source = assignment(before, i + 1);
        assert.equal(actual.roomId, source.roomId, `room at ${i}`);
        assert.equal(actual.room, source.room);
        for (const field of ["dueAt", "dueDate", "endAt", "endDate", "chatId"]) assert.equal(actual[field], slot[field], `${field} at ${i}`);
      }
      assert.equal(current(after, f.engine.now()).index, 0);
      assert.equal((await f.storage.get("turn:0")).messageId, oldRecord.messageId);
    }
  }
});

test("skip current keeps past assignments and dates through a DST change", async () => {
  const f = setup(); f.setTime("2027-03-22T12:00:00Z");
  const model = await f.engine.runtime.read(), index = current(model, f.engine.now()).index;
  const beforePast = assignment(model, index - 1);
  const draft = await f.engine.runtime.draft(model);
  draft.intervalDays = 3; draft.hour = 2; draft.minute = 30;
  const pending = await f.engine.runtime.migrate(model, draft);
  const shifted = await f.engine.runtime.spliceTurn(pending, index, undefined, true);
  assert.deepEqual(assignment(shifted, index - 1), beforePast);
  for (let i = index; i < index + 40; i++) {
    assert.equal(assignment(shifted, i).roomId, assignment(pending, i + 1).roomId);
    assert.equal(assignment(shifted, i).dueAt, assignment(pending, i).dueAt);
    assert.equal(assignment(shifted, i).endAt, assignment(pending, i).endAt);
  }
});

test("dev bot accepts its addressed commands and ignores the production username", async () => {
  const f = setup();
  const store = new RotationStore({ storage: f.storage }, { ADMIN_USER_IDS: "17", BOT_USERNAME: "cleaning_dev_bot" });
  store.engine = f.engine;
  const send = (text, message_id) => store.fetch(new Request("https://internal/telegram", { method: "POST", body: JSON.stringify({ payload: { message: { text, message_id, from: { id: 17 }, chat: f.privateChat } } }) }));
  await send("/menu@boiko_n8n_test_bot", 1);
  assert.equal(f.calls.length, 0);
  await send("/menu@cleaning_dev_bot", 2);
  assert.equal(f.calls.filter(c => c.method === "sendMessage").length, 1);
});

test("send now confirms once, works paused, and refreshes without losing Done or posting duplicates", async () => {
  const f = setup(false); f.setTime("2026-11-09T12:00:00Z");
  const id = await f.open(), before = await f.engine.runtime.read();
  await f.click(id, "sendnow", undefined, 99);
  assert.equal((await f.storage.get(`menu:${id}`)).screen, "admin");
  await f.click(id, "sendnow");
  assert.match((await f.storage.get(`menu:${id}`)).preview, /Destination: -100123/);
  assert.equal(await f.storage.get("turn:0"), undefined);
  await f.click(id, "cancel");
  assert.equal(await f.storage.get("turn:0"), undefined);
  await f.click(id, "sendnow");
  const rev = (await f.storage.get(`menu:${id}`)).rev;
  await f.click(id, "confirm"); await f.click(id, "confirm", undefined, 17, rev);
  let record = await f.storage.get("turn:0");
  assert.ok(record.messageId);
  assert.deepEqual(await f.engine.runtime.read(), before);
  await f.engine.callback({ id: "done", data: `done:0:${record.nonce}`, from: { id: 17, first_name: "Tester" }, message: { chat: f.group, message_id: record.messageId } });
  record = await f.storage.get("turn:0");
  const sends = f.calls.filter(c => c.method === "sendMessage").length;
  await f.click(id, "admin"); await f.click(id, "sendnow"); await f.click(id, "confirm");
  assert.deepEqual(await f.storage.get("turn:0"), record);
  assert.equal(f.calls.filter(c => c.method === "sendMessage").length, sends);
  assert.equal((await f.engine.runtime.read()).enabled, false);
  assert.ok(f.calls.some(c => c.method === "editMessageText" && c.payload.message_id === record.messageId && c.payload.reply_markup.inline_keyboard[0][0].text === "↩️ Undo Done"));
});

test("send now refuses future duties, changed completions and cutovers", async () => {
  const f = setup(false), early = await f.open();
  await f.click(early, "sendnow");
  assert.match((await f.storage.get(`menu:${early}`)).error, /not started/);
  f.setTime("2026-11-09T12:00:00Z");
  const id = await f.open(); await f.click(id, "sendnow");
  await f.engine.deliverCurrent();
  const record = await f.storage.get("turn:0");
  record.completed = { userId: "17", name: "Tester", at: f.engine.now().toISOString() };
  await f.storage.put("turn:0", record);
  await f.click(id, "confirm");
  assert.match((await f.storage.get(`menu:${id}`)).error, /Completion changed/);
  f.setTime("2026-11-16T08:59:00Z");
  const cutover = await f.open(); await f.click(cutover, "sendnow");
  f.setTime("2026-11-16T09:00:00Z"); await f.click(cutover, "confirm");
  assert.match((await f.storage.get(`menu:${cutover}`)).error, /current duty changed/);
  assert.equal(await f.storage.get("turn:1"), undefined);
});

test("uncertain manual send is not repeated by another confirmation or scheduler", async () => {
  const f = setup(true); f.setTime("2026-11-09T12:00:00Z");
  const a = await f.open(), b = await f.open();
  await f.click(a, "sendnow"); await f.click(b, "sendnow");
  let attempts = 0;
  f.engine.telegram = async (method, payload) => {
    if (method === "sendMessage") { attempts++; throw new Error("TELEGRAM_DELIVERY_UNKNOWN"); }
    return f.api(method, payload);
  };
  await f.click(a, "confirm"); await f.click(b, "confirm");
  assert.equal((await f.storage.get("turn:0")).status, "uncertain");
  assert.match((await f.storage.get(`menu:${a}`)).notice, /Check Telegram first/);
  await assert.rejects(f.engine.tick(), /DELIVERY_UNKNOWN/);
  assert.equal(attempts, 1);
});

test("fresh start retires old reminder immediately while paused and preserves its completion", async () => {
  const f = setup(true); f.setTime("2026-11-09T12:00:00Z"); await f.engine.tick();
  const old = await f.storage.get("turn:0");
  old.completed = { userId: "17", name: "Tester", at: f.engine.now().toISOString() };
  await f.storage.put("turn:0", old);
  const id = await f.open(); await f.click(id, "reset"); await f.click(id, "preview"); await f.click(id, "confirm");
  const edit = f.calls.find(c => c.method === "editMessageText" && c.payload.message_id === old.messageId && c.payload.text.includes("Replaced reminder"));
  assert.ok(edit); assert.deepEqual(edit.payload.reply_markup.inline_keyboard, []);
  const result = await f.engine.callback({ id: "old", data: `undo:0:${old.nonce}:0`, from: { id: 17 }, message: { chat: f.group, message_id: old.messageId } });
  assert.equal(result.status, "replaced");
  assert.deepEqual((await f.storage.get("turn:0")).completed, old.completed);
  await f.click(id, "admin"); await f.click(id, "sendnow"); await f.click(id, "confirm");
  assert.ok((await f.storage.get("turn:1")).messageId);
  assert.equal((await f.engine.runtime.read()).enabled, false);
});

test("future reset retires buttons only when effective and retries failed edits while paused", async () => {
  const f = setup(true); f.setTime("2026-11-09T12:00:00Z"); await f.engine.tick();
  const old = await f.storage.get("turn:0"), id = await f.open();
  await f.click(id, "reset"); await f.click(id, "date"); await f.input(id, "2026-11-10");
  await f.click(id, "preview"); await f.click(id, "confirm");
  assert.equal(f.calls.some(c => c.payload.text?.includes("Replaced reminder")), false);
  f.setTime("2026-11-10T09:00:00Z");
  f.engine.telegram = async (method, payload) => {
    if (method === "editMessageText" && payload.message_id === old.messageId) throw new Error("TELEGRAM_429");
    return f.api(method, payload);
  };
  const store = new RotationStore({ storage: f.storage }, { ADMIN_USER_IDS: "17", BOT_ENABLED: "false" }); store.engine = f.engine;
  const tick = () => store.fetch(new Request("https://internal/tick", { method: "POST", body: JSON.stringify({ payload: {} }) }));
  await tick(); assert.ok(await f.storage.get("retire:0"));
  f.engine.telegram = f.api;
  const result = await tick(); assert.equal((await result.json()).status, "disabled");
  assert.equal(await f.storage.get("retire:0"), undefined);
  assert.ok(f.calls.some(c => c.payload.message_id === old.messageId && c.payload.text?.includes("Replaced reminder")));
});

test("scheduler delivery between preview and confirmation refreshes the one existing message", async () => {
  const f = setup(true); f.setTime("2026-11-09T12:00:00Z");
  const id = await f.open(); await f.click(id, "sendnow");
  await f.engine.tick();
  const record = await f.storage.get("turn:0"), sends = f.calls.filter(c => c.method === "sendMessage").length;
  await f.click(id, "confirm");
  assert.equal(f.calls.filter(c => c.method === "sendMessage").length, sends);
  assert.equal((await f.storage.get("turn:0")).messageId, record.messageId);
});

test("rejected manual delivery respects retry delay and a failed refresh can be retried", async () => {
  const f = setup(false); f.setTime("2026-11-09T12:00:00Z");
  const id = await f.open(); await f.click(id, "sendnow");
  f.engine.telegram = async (method, payload) => {
    if (method === "sendMessage") throw Object.assign(new Error("TELEGRAM_429"), { definitive: true, retryAfter: 120 });
    return f.api(method, payload);
  };
  await f.click(id, "confirm");
  assert.equal((await f.storage.get("turn:0")).status, "rejected");
  await f.click(id, "admin"); await f.click(id, "sendnow"); await f.click(id, "confirm");
  assert.match((await f.storage.get(`menu:${id}`)).error, /delay/);
  f.setTime("2026-11-09T12:03:00Z"); f.engine.telegram = f.api;
  await f.click(id, "sendnow"); await f.click(id, "confirm");
  const record = await f.storage.get("turn:0"), sends = f.calls.filter(c => c.method === "sendMessage").length;
  f.engine.telegram = async (method, payload) => {
    if (method === "editMessageText" && payload.message_id === record.messageId) throw new Error("TELEGRAM_500");
    return f.api(method, payload);
  };
  await f.click(id, "admin"); await f.click(id, "sendnow"); await f.click(id, "confirm");
  assert.equal(await f.storage.get("dirty:0"), 0);
  f.engine.telegram = f.api;
  await f.click(id, "admin"); await f.click(id, "sendnow"); await f.click(id, "confirm");
  assert.equal(await f.storage.get("dirty:0"), undefined);
  assert.equal(f.calls.filter(c => c.method === "sendMessage").length, sends);
});

test("replacing a pending fresh start with normal settings keeps the existing duty active", async () => {
  const f = setup(true); f.setTime("2026-11-09T12:00:00Z"); await f.engine.tick();
  const id = await f.open(); await f.click(id, "reset"); await f.click(id, "date"); await f.input(id, "2026-11-10");
  await f.click(id, "preview"); await f.click(id, "confirm");
  await f.click(id, "admin"); await f.click(id, "settings"); await f.click(id, "date"); await f.input(id, "2026-11-11");
  await f.click(id, "preview"); await f.click(id, "confirm");
  assert.equal((await f.storage.get("turn:0")).replacedBy, undefined);
  f.setTime("2026-11-10T12:00:00Z"); await f.engine.repairReplaced();
  assert.equal(f.calls.some(c => c.payload.text?.includes("Replaced reminder")), false);
  assert.equal(await f.storage.get("retire:0"), undefined);
});
