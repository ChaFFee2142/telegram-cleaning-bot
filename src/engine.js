import { currentTurn, reminderContent, scheduleText, turnAt, validateConfig } from "./schedule.js";

export class RotationEngine {
  constructor(storage, config, chatId, telegram, now = () => new Date(), uuid = () => crypto.randomUUID()) {
    Object.assign(this, { storage, config, chatId, telegram, now, uuid });
  }

  async bindConfig() {
    validateConfig(this.config);
    if (!/^-?\d+$/.test(this.chatId ?? "")) throw new Error("CHAT_ID_MISSING_OR_INVALID");
    const signature = JSON.stringify({ ...this.config, chatId: String(this.chatId) });
    const saved = await this.storage.get("config");
    if (saved && saved !== signature) throw new Error("CONFIG_CHANGED_AFTER_START");
    if (!saved) await this.storage.put("config", signature);
  }

  async tick() {
    if (await this.isPaused()) return { status: "paused" };
    await this.bindConfig();
    // Failed edits are safe to replay, unlike sends. Limit work per invocation.
    const dirty = await this.storage.list({ prefix: "dirty:", limit: 10 });
    let failedEdits = 0;
    for (const [, index] of dirty) {
      try { await this.edit(await this.storage.get(`turn:${index}`)); }
      catch { failedEdits++; }
    }
    return this.deliverCurrent({ failedEdits });
  }

  async deliverCurrent({ failedEdits = 0, refresh = false, expectedIndex } = {}) {
    const turn = await this.currentAssignment();
    if (expectedIndex !== undefined && turn?.index !== expectedIndex) throw new Error("CURRENT_DUTY_CHANGED");
    if (!turn) return { status: "not_started", failedEdits };
    let record = await this.storage.get(`turn:${turn.index}`);
    if (record?.status === "uncertain") throw new Error(`DELIVERY_UNKNOWN_TURN_${turn.index}`);
    if (record?.messageId) {
      if (refresh) {
        // Preserve destination, completion and callback identity of an existing message.
        record = { ...record, dueDate: turn.dueDate, endDate: turn.endDate,
          dueAt: turn.dueAt, endAt: turn.endAt, frequencyWeeks: turn.frequencyWeeks };
        await this.storage.put({ [`turn:${turn.index}`]: record, [`dirty:${turn.index}`]: turn.index });
        await this.edit(record);
        return { status: "updated", turn };
      }
      if (failedEdits) throw new Error("MESSAGE_EDIT_PENDING");
      return { status: "already_sent", turn, failedEdits };
    }
    if (record?.retryAt > this.now().getTime()) throw new Error("TELEGRAM_RETRY_LATER");
    record = {
      ...turn, chatId: String(turn.chatId ?? this.chatId), nonce: this.uuid().replaceAll("-", ""),
      status: "uncertain", attemptedAt: this.now().toISOString(),
    };
    // Persist intent BEFORE the external side effect. A crash cannot cause an automatic resend.
    await this.storage.put(`turn:${turn.index}`, record);
    let message;
    try {
      message = await this.telegram("sendMessage", {
        chat_id: record.chatId, ...reminderContent(record, `done:${turn.index}:${record.nonce}`),
      });
    } catch (error) {
      if (error.definitive) {
        await this.storage.put(`turn:${turn.index}`, {
          ...record, status: "rejected", retryAt: this.now().getTime() + (error.retryAfter || 60) * 1000,
        });
      }
      throw error;
    }
    if (!Number.isSafeInteger(message?.message_id)) throw new Error("TELEGRAM_DELIVERY_UNKNOWN");
    await this.storage.put(`turn:${turn.index}`, { ...record, status: "sent", messageId: message.message_id });
    if (failedEdits) throw new Error("MESSAGE_EDIT_PENDING");
    return { status: "sent", turn };
  }

  async isPaused() { return !!await this.storage.get("remindersPaused"); }

  async currentAssignment() {
    const turn = currentTurn(this.config, this.now());
    return turn ? turnAt(this.config, turn.index, await this.storage.get("overrides") ?? {}) : null;
  }

  async postSchedule(message, enabled) {
    if (!this.chatId || String(message.chat?.id) !== String(this.chatId) ||
        !Number.isSafeInteger(message.message_id) || message.from?.is_bot) return { status: "ignored" };
    const key = `schedule:${this.chatId}:${message.message_id}`;
    if (await this.storage.get(key)) return { status: "already_handled" };
    const text = await this.scheduleView(enabled);
    // Telegram can redeliver a command. Persist intent before posting the response.
    await this.storage.put(key, true);
    try {
      await this.telegram("sendMessage", {
        chat_id: String(this.chatId), text,
        ...(message.message_thread_id ? { message_thread_id: message.message_thread_id } : {}),
      });
    } catch (error) {
      if (error.definitive) {
        await this.storage.delete(key);
        throw error;
      }
      // Unknown delivery: acknowledge the update rather than risk duplicate posts.
      // A housemate can issue a fresh /schedule if no response arrived.
      console.error("SCHEDULE_DELIVERY_UNKNOWN");
      return { status: "delivery_unknown" };
    }
    return { status: "schedule_posted" };
  }

  async savedConfig() {
    const saved = await this.storage.get("config");
    return saved ? JSON.parse(saved) : this.config;
  }

  async scheduleView(enabled) {
    const config = await this.savedConfig();
    const now = this.now();
    const turn = currentTurn(config, now);
    const record = turn ? await this.storage.get(`turn:${turn.index}`) : null;
    return scheduleText(config, now, record?.completed,
      enabled && !await this.storage.get("remindersPaused"),
      await this.storage.get("overrides") ?? {}, record?.room);
  }

  async answer(query, text) {
    try { await this.telegram("answerCallbackQuery", { callback_query_id: query.id, text }); }
    catch { /* Expired callback IDs must not prevent durable completion or message repair. */ }
  }

  async callback(query) {
    const match = /^(done|undo):(\d{1,8}):([a-f0-9]{32})(?::(\d{1,10}))?$/.exec(query.data ?? "");
    if (!match || !query.message || !query.from || query.from.is_bot) {
      await this.answer(query, "This button is not available.");
      return { status: "ignored" };
    }
    const index = Number(match[2]);
    const record = await this.storage.get(`turn:${index}`);
    if (!record || record.nonce !== match[3] || (record.completionRevision ?? 0) !== Number(match[4] ?? 0) || String(query.message.chat?.id) !== record.chatId ||
        (record.messageId && record.messageId !== query.message.message_id) ||
        !["sent", "uncertain"].includes(record.status)) {
      await this.answer(query, "This button does not match a saved duty.");
      return { status: "ignored" };
    }
    if (record.replacedBy && record.replacedBy.at <= this.now().getTime()) {
      if (!record.messageId) {
        record.messageId = query.message.message_id; record.status = "sent";
        await this.storage.put({ [`turn:${index}`]: record, [`retire:${index}`]: record.replacedBy.at });
      }
      await this.answer(query, "This reminder was replaced by a fresh rotation.");
      await this.edit(record);
      return { status: "replaced" };
    }
    if (match[1] === "undo") {
      if (!record.completed) {
        await this.answer(query, "This duty is already pending.");
        return { status: "ignored" };
      }
      const previous = record.completed;
      delete record.completed;
      record.completionRevision = (record.completionRevision ?? 0) + 1;
      await this.storage.put({ [`turn:${index}`]: record, [`dirty:${index}`]: index,
        [`completionUndo:${index}:${record.completionRevision}`]: { previous, userId: String(query.from.id), at: this.now().toISOString() } });
      await this.answer(query, "Completion undone. Tap Done after cleaning.");
      await this.edit(record);
      return { status: "undone" };
    }
    if (!record.completed) {
      record.completed = {
        userId: String(query.from.id),
        name: String(query.from.first_name || "Housemate").replace(/[\r\n\u0000-\u001f]/g, " ").slice(0, 80),
        at: this.now().toISOString(),
      };
      // A valid click also recovers a send whose response was lost.
      record.messageId = query.message.message_id;
      record.status = "sent";
      await this.storage.put({ [`turn:${index}`]: record, [`dirty:${index}`]: index });
    }
    await this.answer(query, "Cleaning recorded. Thank you!");
    await this.edit(record);
    return { status: "completed" };
  }

  async edit(record) {
    if (!record?.messageId) return;
    await this.telegram("editMessageText", {
      chat_id: record.chatId, message_id: record.messageId, ...reminderContent({ ...record, superseded: !!record.replacedBy && record.replacedBy.at <= this.now().getTime() }),
    });
    await this.storage.delete(`dirty:${record.index}`);
    if (record.replacedBy && record.replacedBy.at <= this.now().getTime()) await this.storage.delete(`retire:${record.index}`);
  }

  async repairReplaced() {
    for (const [key, at] of await this.storage.list({ prefix: "retire:" })) {
      if (at > this.now().getTime()) continue;
      const record = await this.storage.get(`turn:${key.slice(7)}`);
      if (!record?.replacedBy || !record.messageId) { await this.storage.delete(key); continue; }
      try { await this.edit(record); }
      catch (error) {
        if (error.message === "TELEGRAM_MESSAGE_NOT_FOUND") {
          await this.storage.delete(key);
          await this.storage.delete(`dirty:${record.index}`);
        }
        // Other failures remain queued for the next check, even while paused.
      }
    }
  }

  async status() {
    const baseTurn = currentTurn(this.config, this.now());
    const overrides = await this.storage.get("overrides") ?? {};
    const turn = baseTurn ? turnAt(this.config, baseTurn.index, overrides) : null;
    const recent = await this.storage.list({ prefix: "turn:" });
    const records = [...recent.values()].sort((a, b) => b.index - a.index);
    return {
      schedule: this.config, currentTurn: turn,
      remindersPaused: !!await this.storage.get("remindersPaused"), overrides,
      currentRecord: turn ? await this.storage.get(`turn:${turn.index}`) ?? null : null,
      // Don't lose old unknown deliveries when a new week starts.
      uncertain: records.filter(r => r.status === "uncertain"),
      recent: records.slice(0, 8),
      pendingEdits: [...(await this.storage.list({ prefix: "dirty:" })).values()],
      discoveredChats: await this.storage.get("discoveredChats") ?? [],
    };
  }

  async resolve({ index, action, messageId }) {
    if (!Number.isSafeInteger(index) || index < 0) throw new Error("INVALID_TURN");
    const record = await this.storage.get(`turn:${index}`);
    if (record?.status !== "uncertain") throw new Error("TURN_NOT_UNCERTAIN");
    if (action === "adopt" && Number.isSafeInteger(messageId) && messageId > 0) {
      await this.storage.put(`turn:${index}`, { ...record, status: "sent", messageId });
    } else if (action === "retry") {
      // Operator must visually check Telegram first; otherwise this can duplicate a message.
      await this.storage.delete(`turn:${index}`);
    } else throw new Error("INVALID_RESOLUTION");
    return { status: "resolved", action, index };
  }
}
