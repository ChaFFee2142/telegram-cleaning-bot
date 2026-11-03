import test from "node:test";
import assert from "node:assert/strict";
import { rotation } from "../src/config.js";
import { currentTurn, scheduleText, validateConfig } from "../src/schedule.js";
import { RotationEngine } from "../src/engine.js";
import { telegramClient, TelegramError } from "../src/telegram.js";
import worker, { RotationStore } from "../src/worker.js";

class MemoryStorage {
  data = new Map();
  async get(key) { return structuredClone(this.data.get(key)); }
  async put(key, value) {
    if (typeof key === "object") {
      for (const [k, v] of Object.entries(key)) this.data.set(k, structuredClone(v));
    } else this.data.set(key, structuredClone(value));
  }
  async delete(key) { this.data.delete(key); }
  async list({ prefix, limit = Infinity }) {
    return new Map([...this.data].filter(([key]) => key.startsWith(prefix)).slice(0, limit).map(([k, v]) => [k, structuredClone(v)]));
  }
}
function fixture() {
  const storage = new MemoryStorage();
  const calls = [];
  const api = async (method, payload) => { calls.push({ method, payload }); return { message_id: 42 }; };
  const engine = new RotationEngine(storage, rotation, "-100123", api,
    () => new Date("2026-11-09T09:00:00Z"), () => "a".repeat(32));
  const query = (overrides = {}) => ({
    id: "callback-1", data: `done:0:${"a".repeat(32)}`,
    message: { message_id: 42, chat: { id: -100123 } },
    from: { id: 17, first_name: "Roman" }, ...overrides,
  });
  return { engine, storage, calls, query, api };
}

test("first Monday, exact cutover, next Monday, four-week wrap", () => {
  assert.equal(currentTurn(rotation, new Date("2026-11-09T08:59:59Z")), null);
  assert.equal(currentTurn(rotation, new Date("2026-11-09T09:00:00Z")).room, "Vladimir");
  assert.equal(currentTurn(rotation, new Date("2026-11-16T08:59:59Z")).room, "Vladimir");
  assert.equal(currentTurn(rotation, new Date("2026-11-16T09:00:00Z")).room, "Kristina & Nazar");
  assert.equal(currentTurn(rotation, new Date("2026-11-23T09:00:00Z")).room, "Keith");
  assert.equal(currentTurn(rotation, new Date("2026-11-30T09:00:00Z")).room, "Roman");
  assert.equal(currentTurn(rotation, new Date("2026-12-07T09:00:00Z")).room, "Vladimir");
});

test("calendar weeks keep 10:00 Warsaw across both DST changes and year boundary", () => {
  const spring = { ...rotation, startDate: "2027-03-22" };
  assert.equal(currentTurn(spring, new Date("2027-03-29T07:59:59Z")).index, 0);
  assert.equal(currentTurn(spring, new Date("2027-03-29T08:00:00Z")).index, 1);
  const autumn = { ...rotation, startDate: "2026-10-19" };
  assert.equal(currentTurn(autumn, new Date("2026-10-26T08:59:59Z")).index, 0);
  assert.equal(currentTurn(autumn, new Date("2026-10-26T09:00:00Z")).index, 1);
  assert.equal(currentTurn({ ...rotation, startDate: "2026-12-28" }, new Date("2027-01-04T09:00:00Z")).index, 1);
});

test("invalid dates and non-Monday anchors fail", () => {
  assert.throws(() => validateConfig({ ...rotation, startDate: "2026-02-30" }));
  assert.throws(() => validateConfig({ ...rotation, startDate: "2026-11-10" }));
});

test("repeated checks and object restarts send only once", async () => {
  const { engine, storage, calls, api } = fixture();
  await engine.tick();
  await engine.tick();
  const restarted = new RotationEngine(storage, rotation, "-100123", api, engine.now);
  await restarted.tick();
  assert.equal(calls.filter(c => c.method === "sendMessage").length, 1);
});

test("delayed checks select the current week without flooding missed reminders", async () => {
  const { engine, calls } = fixture();
  engine.now = () => new Date("2026-11-26T20:00:00Z");
  assert.equal((await engine.tick()).turn.room, "Keith");
  assert.equal(calls.length, 1);
});

test("duplicate clicks keep first completion and edit original message", async () => {
  const { engine, calls, storage, query } = fixture();
  await engine.tick();
  await engine.callback(query());
  await engine.callback(query({ id: "callback-2", from: { id: 99, first_name: "Keith" } }));
  const record = await storage.get("turn:0");
  assert.equal(record.completed.name, "Roman");
  const edits = calls.filter(c => c.method === "editMessageText");
  assert.equal(edits.length, 2);
  assert.equal(edits[0].payload.message_id, 42);
  assert.equal(edits[0].payload.reply_markup.inline_keyboard[0][0].text, "↩️ Undo Done");
  assert.equal(calls.filter(c => c.method === "sendMessage").length, 1);
});

test("wrong chat, message, nonce and malformed callbacks do not complete duties", async () => {
  const { engine, storage, query } = fixture();
  await engine.tick();
  for (const change of [
    { message: { message_id: 42, chat: { id: 123 } } },
    { message: { message_id: 43, chat: { id: -100123 } } },
    { data: `done:0:${"b".repeat(32)}` }, { data: "nonsense" }, { message: undefined },
  ]) assert.equal((await engine.callback(query(change))).status, "ignored");
  assert.equal((await storage.get("turn:0")).completed, undefined);
});

test("late completion does not change rotation or the current week's message", async () => {
  const { engine, storage, query } = fixture();
  await engine.tick();
  engine.now = () => new Date("2026-11-16T09:00:00Z");
  await engine.tick();
  await engine.callback(query());
  assert.ok((await storage.get("turn:0")).completed);
  assert.equal((await storage.get("turn:1")).completed, undefined);
  assert.equal((await engine.tick()).turn.room, "Kristina & Nazar");
});

test("edit failure preserves completion and a later tick repairs it", async () => {
  const { engine, storage, api, query } = fixture();
  await engine.tick();
  engine.telegram = async (method, data) => {
    if (method === "editMessageText") throw new TelegramError("TELEGRAM_500");
    return api(method, data);
  };
  await assert.rejects(engine.callback(query()));
  assert.ok((await storage.get("turn:0")).completed);
  assert.equal(await storage.get("dirty:0"), 0);
  engine.telegram = api;
  await engine.tick();
  assert.equal(await storage.get("dirty:0"), undefined);
});

test("ambiguous sends are held across restarts instead of automatically duplicated", async () => {
  const { engine, storage, api, calls } = fixture();
  engine.telegram = async () => { throw new TelegramError("TELEGRAM_DELIVERY_UNKNOWN"); };
  await assert.rejects(engine.tick());
  assert.equal((await storage.get("turn:0")).status, "uncertain");
  const restarted = new RotationEngine(storage, rotation, "-100123", api, engine.now);
  await assert.rejects(restarted.tick(), /DELIVERY_UNKNOWN/);
  assert.equal(calls.length, 0);
  await restarted.resolve({ index: 0, action: "adopt", messageId: 42 });
  assert.equal((await restarted.tick()).status, "already_sent");
});

test("a valid callback recovers an uncertain send", async () => {
  const { engine, storage, api, query } = fixture();
  engine.telegram = async () => { throw new TelegramError("TELEGRAM_DELIVERY_UNKNOWN"); };
  await assert.rejects(engine.tick());
  engine.telegram = api;
  await engine.callback(query());
  assert.equal((await storage.get("turn:0")).status, "sent");
  assert.ok((await storage.get("turn:0")).completed);
});

test("explicit rate limits respect retry_after and then retry", async () => {
  const { engine, api } = fixture();
  engine.telegram = async () => { throw new TelegramError("TELEGRAM_429", { definitive: true, retryAfter: 120 }); };
  await assert.rejects(engine.tick());
  engine.telegram = api;
  await assert.rejects(engine.tick(), /RETRY_LATER/);
  engine.now = () => new Date("2026-11-09T09:02:00Z");
  assert.equal((await engine.tick()).status, "sent");
});

test("changing the anchor after starting is rejected", async () => {
  const { engine } = fixture();
  await engine.tick();
  engine.config = { ...rotation, startDate: "2026-11-02" };
  await assert.rejects(engine.tick(), /CONFIG_CHANGED/);
});

test("Worker rejects unauthenticated requests before reaching storage", async () => {
  for (const path of ["/tick", "/telegram", "/admin/status"]) {
    const result = await worker.fetch(new Request(`https://example.com${path}`, { method: "POST" }), {});
    assert.equal(result.status, 401);
  }
});

test("disabled bot never sends; authenticated malformed JSON is rejected", async () => {
  const store = new RotationStore({ storage: new MemoryStorage() }, { BOT_ENABLED: "false" });
  const response = await store.fetch(new Request("https://internal/tick", { method: "POST", body: '{"payload":{}}' }));
  assert.deepEqual(await response.json(), { status: "disabled" });
  const response2 = await worker.fetch(new Request("https://example.com/tick", {
    method: "POST", body: "{", headers: { authorization: `Bearer ${"x".repeat(32)}` },
  }), { CRON_SECRET: "x".repeat(32) });
  assert.equal(response2.status, 400);
});

test("Durable Object serializes concurrent scheduler calls across network awaits", async () => {
  const f = fixture();
  const store = new RotationStore({ storage: f.storage }, { BOT_ENABLED: "true" });
  store.engine = f.engine;
  store.engine.telegram = async (method, payload) => {
    await new Promise(resolve => setTimeout(resolve, 10));
    return f.api(method, payload);
  };
  const requests = Array.from({ length: 5 }, () => store.fetch(new Request("https://internal/tick", {
    method: "POST", body: '{"payload":{}}',
  })));
  const responses = await Promise.all(requests);
  assert.ok(responses.every(r => r.status === 200));
  assert.equal(f.calls.filter(c => c.method === "sendMessage").length, 1);
});

test("Telegram errors are sanitized; unchanged edit is a successful retry", async () => {
  const token = "DO_NOT_EXPOSE";
  const bad = telegramClient(token, async () => { throw new Error(`https://example/${token}`); });
  await assert.rejects(bad("sendMessage", {}), error => !error.message.includes(token));
  const unchanged = telegramClient(token, async () => Response.json({
    ok: false, error_code: 400, description: "Bad Request: message is not modified",
  }, { status: 400 }));
  assert.equal(await unchanged("editMessageText", {}), true);
});

test("schedule preview lists the first four turns without assigning a current room", () => {
  const text = scheduleText(rotation, new Date("2026-11-09T08:59:59Z"), null, false);
  assert.match(text, /Rotation starts 9 Nov 2026 at 10:00/);
  assert.match(text, /9 Nov 2026 — Vladimir/);
  assert.match(text, /30 Nov 2026 — Roman/);
  assert.match(text, /paused/);
  assert.doesNotMatch(text, /Current:/);
});

test("schedule changes at Monday cutover and retains local dates across DST", () => {
  const config = { ...rotation, startDate: "2027-03-22" };
  const before = scheduleText(config, new Date("2027-03-29T07:59:59Z"), null, true);
  const after = scheduleText(config, new Date("2027-03-29T08:00:00Z"), {}, true);
  assert.match(before, /Current: Vladimir/);
  assert.match(after, /Current: Kristina & Nazar/);
  assert.match(after, /29 Mar 2027 → 5 Apr 2027/);
  assert.match(after, /5 Apr 2027 — Keith/);
  assert.match(after, /19 Apr 2027 — Vladimir/);
  assert.match(after, /✅ Done/);
});

test("schedule command posts completion status, preserves topic, and deduplicates after restart", async () => {
  const f = fixture();
  await f.engine.tick();
  await f.engine.callback(f.query());
  const before = await f.storage.get("turn:0");
  const message = { chat: { id: -100123 }, message_id: 91, message_thread_id: 12 };
  assert.equal((await f.engine.postSchedule(message, true)).status, "schedule_posted");
  const post = f.calls.at(-1);
  assert.equal(post.method, "sendMessage");
  assert.equal(post.payload.message_thread_id, 12);
  assert.equal(post.payload.reply_markup, undefined);
  assert.match(post.payload.text, /Current: Vladimir/);
  assert.match(post.payload.text, /✅ Done/);
  assert.match(post.payload.text, /16 Nov 2026 — Kristina & Nazar/);
  const count = f.calls.length;
  const restarted = new RotationEngine(f.storage, rotation, "-100123", f.api, f.engine.now);
  assert.equal((await restarted.postSchedule(message, true)).status, "already_handled");
  assert.equal(f.calls.length, count);
  assert.deepEqual(await f.storage.get("turn:0"), before);
});

test("webhook routes both schedule spellings while rejecting other chats and bot mentions", async () => {
  const f = fixture();
  const store = new RotationStore({ storage: f.storage }, { CHAT_ID: "-100123", BOT_ENABLED: "false" });
  store.engine = f.engine;
  let id = 100;
  async function command(text, chat = -100123) {
    return store.fetch(new Request("https://internal/telegram", {
      method: "POST", body: JSON.stringify({ payload: {
        message: { message_id: id++, text, chat: { id: chat }, from: { id: 17 } },
      } }),
    }));
  }
  await command("/schedule");
  await command("/schedule@boiko_n8n_test_bot");
  await command("/schedule@another_bot");
  await command("/scheduleExtra");
  await command("/schedule", 123);
  assert.equal(f.calls.length, 2);
  assert.ok(f.calls.every(c => c.payload.text.includes("paused")));
  assert.equal(await f.storage.get("config"), undefined);
  assert.equal(await f.storage.get("turn:0"), undefined);
});

test("schedule explicit rejection permits retry; unknown delivery requires a fresh command", async () => {
  const f = fixture();
  const message = { chat: { id: -100123 }, message_id: 21 };
  f.engine.telegram = async () => { throw new TelegramError("TELEGRAM_429", { definitive: true }); };
  await assert.rejects(f.engine.postSchedule(message, true));
  assert.equal(await f.storage.get("schedule:21"), undefined);
  f.engine.telegram = async () => { throw new TelegramError("TELEGRAM_DELIVERY_UNKNOWN"); };
  assert.equal((await f.engine.postSchedule(message, true)).status, "delivery_unknown");
  f.engine.telegram = f.api;
  assert.equal((await f.engine.postSchedule(message, true)).status, "already_handled");
  assert.equal((await f.engine.postSchedule({ ...message, message_id: 22 }, true)).status, "schedule_posted");
});

test("schedule displays saved rotation after an accidental configuration change", async () => {
  const f = fixture();
  await f.engine.tick();
  f.engine.config = { ...rotation, rooms: ["Other", "Names", "Not", "Active"] };
  await f.engine.postSchedule({ chat: { id: -100123 }, message_id: 20 }, true);
  assert.match(f.calls.at(-1).payload.text, /Current: Vladimir/);
  assert.doesNotMatch(f.calls.at(-1).payload.text, /Other/);
});


test("undo is available to other housemates, persistent, replay-safe and never resends a reminder", async () => {
  const { engine, storage, calls, query, api } = fixture();
  await engine.tick(); await engine.callback(query());
  const undo = calls.at(-1).payload.reply_markup.inline_keyboard[0][0].callback_data;
  assert.ok((await storage.get("turn:0")).completed);
  engine.telegram = async (method, payload) => { if (method === "editMessageText") throw new Error("NETWORK"); return api(method, payload); };
  await assert.rejects(engine.callback(query({ data: undo, from: { id: 99 } })));
  assert.equal((await storage.get("turn:0")).completed, undefined);
  assert.equal((await storage.list({ prefix: "completionUndo:" })).size, 1);
  const restarted = new RotationEngine(storage, rotation, "-100123", api, engine.now);
  await restarted.tick();
  const done = calls.filter(c => c.method === "editMessageText").at(-1).payload.reply_markup.inline_keyboard[0][0];
  assert.equal(done.text, "✅ Done");
  assert.equal((await restarted.callback(query())).status, "ignored");
  await restarted.callback(query({ data: done.callback_data }));
  assert.ok((await storage.get("turn:0")).completed);
  assert.equal((await restarted.callback(query({ data: undo }))).status, "ignored");
  assert.ok((await storage.get("turn:0")).completed);
  assert.equal(calls.filter(c => c.method === "sendMessage").length, 1);
});


test("message formatting highlights headings and date ranges and escapes room input safely", async () => {
  const sent = [];
  const client = telegramClient("test", async (_url, request) => { sent.push(JSON.parse(request.body)); return Response.json({ ok: true, result: true }); });
  const text = "Schedule\n🏠 Kristina & <Nazar>\n📅 From: 9 Nov\n   To: 16 Nov";
  await client("sendMessage", { chat_id: 1, text });
  await client("editMessageText", { chat_id: 1, message_id: 2, text });
  assert.equal(sent[0].text, sent[1].text);
  assert.equal(sent[0].parse_mode, "HTML");
  assert.match(sent[0].text, /<b>🏠 Kristina &amp; &lt;Nazar&gt;<\/b>/);
  assert.match(sent[0].text, /<b>   To: 16 Nov<\/b>/);
  await client("answerCallbackQuery", { callback_query_id: "x", text: "Done" });
  assert.equal(sent[2].parse_mode, undefined);
});
