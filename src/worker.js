import { rotation } from "./config.js";
import { ManagedEngine } from "./managed-engine.js";
import { telegramClient } from "./telegram.js";
import { ManagementMenu, commands } from "./menu.js";

const json = (body, status = 200) => Response.json(body, { status });
const secretMatches = (actual, expected) => typeof expected === "string" && expected.length >= 32 && actual === expected;

export default {
  async fetch(request, env) {
    const path = new URL(request.url).pathname;
    if (request.method === "GET" && path === "/health") return json({ ok: true });
    const admin = path.startsWith("/admin/");
    if (!["/tick", "/telegram"].includes(path) && !admin) return json({ error: "not_found" }, 404);
    if (request.method !== "POST") return json({ error: "method_not_allowed" }, 405);
    const authorized = path === "/telegram"
      ? secretMatches(request.headers.get("X-Telegram-Bot-Api-Secret-Token"), env.WEBHOOK_SECRET)
      : secretMatches(request.headers.get("Authorization"), `Bearer ${admin ? env.ADMIN_SECRET ?? "" : env.CRON_SECRET ?? ""}`) &&
        (admin ? env.ADMIN_SECRET?.length : env.CRON_SECRET?.length) >= 32;
    if (!authorized) return json({ error: "unauthorized" }, 401);
    if (Number(request.headers.get("content-length") || 0) > 65536) return json({ error: "too_large" }, 413);
    const body = await request.text();
    if (body.length > 65536) return json({ error: "too_large" }, 413);
    let payload;
    try { payload = body ? JSON.parse(body) : {}; }
    catch { return json({ error: "invalid_json" }, 400); }
    if (!payload || typeof payload !== "object" || Array.isArray(payload)) return json({ error: "invalid_json" }, 400);
    if (path === "/telegram" && payload.callback_query?.id) {
      // Stop Telegram's spinner before waiting behind serialized storage/network work.
      try { await telegramClient(env.BOT_TOKEN)("answerCallbackQuery", { callback_query_id: payload.callback_query.id }); }
      catch { /* Durable handling still proceeds if the callback acknowledgement expires. */ }
    }
    const stub = env.ROTATION.get(env.ROTATION.idFromName("household-v1"));
    return stub.fetch(new Request(`https://internal${path}`, {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ payload, origin: new URL(request.url).origin }),
    }));
  },
  async scheduled(_event, env) {
    const stub = env.ROTATION.get(env.ROTATION.idFromName("household-v1"));
    const response = await stub.fetch(new Request("https://internal/tick", {
      method: "POST", body: JSON.stringify({ payload: {} }),
    }));
    if (!response.ok) throw new Error("Scheduled rotation check failed; inspect admin status.");
  },
};

export class RotationStore {
  constructor(state, env) {
    this.state = state;
    this.env = env;
    this.telegram = telegramClient(env.BOT_TOKEN);
    this.engine = new ManagedEngine(state.storage, rotation, env.CHAT_ID, this.telegram, env.BOT_ENABLED === "true");
    // DO requests can interleave across fetch awaits. Serialize the whole operation.
    this.queue = Promise.resolve();
  }

  fetch(request) {
    const result = this.queue.then(() => this.handle(request));
    this.queue = result.catch(() => {});
    return result.catch(error => {
      // Only our own stable error codes, never raw network URLs or credentials.
      const code = /^[A-Z0-9_]+$/.test(error.message ?? "") ? error.message : "INTERNAL_ERROR";
      console.error(code);
      return json({ error: code }, 503);
    });
  }

  async handle(request) {
    const { payload, origin } = await request.json();
    const path = new URL(request.url).pathname;
    const admin = new ManagementMenu(this.engine, this.env.ADMIN_USER_IDS);
    if (path === "/admin/status") return json({ enabled: this.env.BOT_ENABLED === "true", telegramAdminConfigured: admin.ids.size > 0, ...await this.engine.status() });
    if (path === "/admin/resolve") return json(await this.engine.resolve(payload));
    if (path === "/admin/commands") {
      await this.registerCommands();
      return json({ status: "commands_registered" });
    }
    if (path === "/admin/commands-info") {
      return json({
        commands: await this.telegram("getMyCommands", { scope: { type: "default" }, language_code: "" }),
        menu: await this.telegram("getChatMenuButton", {}),
      });
    }
    if (path === "/admin/webhook") {
      if (!this.env.WEBHOOK_SECRET || this.env.WEBHOOK_SECRET.length < 32 ||
          !/^[a-zA-Z0-9_-]+$/.test(this.env.WEBHOOK_SECRET)) throw new Error("INVALID_WEBHOOK_SECRET");
      await this.telegram("setWebhook", {
        url: `${origin}/telegram`, secret_token: this.env.WEBHOOK_SECRET,
        allowed_updates: ["message", "callback_query"], max_connections: 1,
        drop_pending_updates: false,
      });
      await this.registerCommands();
      return json({ status: "webhook_registered" });
    }
    if (path === "/admin/webhook-info") {
      const info = await this.telegram("getWebhookInfo", {});
      return json({ url: info.url, pending_update_count: info.pending_update_count,
        last_error_date: info.last_error_date, last_error_message: info.last_error_message });
    }
    if (path === "/tick") {
      await admin.repairTests();
      if (this.engine.runtime ? !(await this.engine.runtime.read()).enabled : this.env.BOT_ENABLED !== "true") return json({ status: "disabled" });
      return json(await this.engine.tick());
    }
    if (path === "/telegram") {
      if (payload.callback_query) {
        const query = payload.callback_query;
        const test = /^testdone:([a-f0-9]{32})$/.exec(query.data ?? "");
        if (test) return json(await admin.testCallback(query, test[1]));
        if ((query.data ?? "").startsWith("m:")) return json(await admin.callback(query));
        return json(await this.engine.callback(query));
      }
      const message = payload.message;
      const command = /^\/(admin|menu)(?:@boiko_n8n_test_bot)?\s*$/i.exec(message?.text ?? "");
      if (command) return json(await admin.open(message, command[1].toLowerCase() === "admin"));
      if (message && /^\/schedule(?:@boiko_n8n_test_bot)?(?:\s|$)/i.test(message.text ?? "")) {
        if (admin.isAdmin(message.from) && message.chat?.type === "private" && this.engine.runtime) {
          // Admins can inspect the household rotation in their own private menu.
          return json(await admin.open(message, true, "schedule"));
        }
        return json(await this.engine.postSchedule(message, this.env.BOT_ENABLED === "true"));
      }
      if (message?.text && this.engine.runtime && await admin.input(message)) return json({ status: "input_handled" });
      // During setup only: discover the group without sharing the token with another bot.
      if ((admin.isAdmin(message?.from) || (!admin.ids.size && this.env.BOT_ENABLED !== "true")) && message?.chat &&
          /^\/setup(?:@boiko_n8n_test_bot)?(?:\s|$)/i.test(message.text ?? "")) {
        const chats = await this.state.storage.get("discoveredChats") ?? [];
        const chat = { id: String(message.chat.id), title: message.chat.title || "Private chat", type: message.chat.type };
        await this.state.storage.put("discoveredChats", [chat, ...chats.filter(c => c.id !== chat.id)].slice(0, 10));
      }
      return json({ ok: true });
    }
    return json({ error: "not_found" }, 404);
  }

  async registerCommands() {
    await this.telegram("setMyCommands", {
      commands,
      scope: { type: "default" }, language_code: "",
    });
    await this.telegram("setChatMenuButton", { menu_button: { type: "commands" } });
    const admin = new ManagementMenu(this.engine, this.env.ADMIN_USER_IDS);
    for (const id of admin.ids) {
      await this.telegram("setMyCommands", {
        commands, scope: { type: "chat", chat_id: id }, language_code: "",
      });
    }
  }
}
