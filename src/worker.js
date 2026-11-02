import { rotation } from "./config.js";
import { RotationEngine } from "./engine.js";
import { telegramClient } from "./telegram.js";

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
    this.engine = new RotationEngine(state.storage, rotation, env.CHAT_ID, this.telegram);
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
    if (path === "/admin/status") return json({ enabled: this.env.BOT_ENABLED === "true", ...await this.engine.status() });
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
      if (this.env.BOT_ENABLED !== "true") return json({ status: "disabled" });
      return json(await this.engine.tick());
    }
    if (path === "/telegram") {
      if (payload.callback_query) return json(await this.engine.callback(payload.callback_query));
      const message = payload.message;
      if (message && /^\/schedule(?:@boiko_n8n_test_bot)?(?:\s|$)/i.test(message.text ?? "")) {
        return json(await this.engine.postSchedule(message, this.env.BOT_ENABLED === "true"));
      }
      // During setup only: discover the group without sharing the token with another bot.
      if (this.env.BOT_ENABLED !== "true" && message?.chat &&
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
      commands: [{ command: "schedule", description: "Show current cleaning duty and upcoming turns" }],
      scope: { type: "default" }, language_code: "",
    });
    await this.telegram("setChatMenuButton", { menu_button: { type: "commands" } });
  }
}
