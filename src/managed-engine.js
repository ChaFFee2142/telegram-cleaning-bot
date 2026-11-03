import { roomColor, roomLabel } from "./room-colors.js";
import { dutyRange } from "./schedule.js";
import { RotationEngine } from "./engine.js";
import { RuntimeRotation, assignment, current, nextIndex, deliveryTarget } from "./runtime.js";

export class ManagedEngine extends RotationEngine {
  constructor(storage, config, chatId, telegram, enabled, now, uuid) {
    super(storage, config, chatId, telegram, now, uuid);
    this.runtime = new RuntimeRotation(this, enabled);
  }
  async bindConfig() {
    // The legacy guard remains until an authorized, audited runtime migration is confirmed.
    if (!await this.storage.get("runtime:v1")) return super.bindConfig();
  }
  async isPaused() { return !(await this.runtime.read()).enabled; }
  async currentAssignment() { return current(await this.runtime.read(), this.now()); }
  async edit(record) {
    if (!record) return;
    return super.edit({ ...record, color: roomColor(await this.runtime.read(), record) });
  }
  async scheduleView() {
    const model = await this.runtime.read();
    const turn = current(model, this.now());
    const lines = ["🧹 CLEANING SCHEDULE"];
    if (turn) {
      const record = await this.storage.get(`turn:${turn.index}`);
      lines.push("", `🏠 Current: ${roomLabel(model, { ...turn, room: record?.room ?? turn.room })}`, dutyRange(turn), record?.completed ? "✅ Done" : "⏳ Not marked done");
    } else lines.push("", "The rotation has not started yet.");
    lines.push("", "Upcoming turns:");
    const first = nextIndex(model, this.now());
    for (let index = first; index < first + 4; index++) {
      const t = assignment(model, index);
      const v = model.versions.find(v => v.id === t.version);
      lines.push("", roomLabel(model, t), dutyRange(t));
    }
    return lines.join("\n");
  }
  async postSchedule(message) {
    const model = await this.runtime.read();
    const target = deliveryTarget(model);
    // Retain duplicate prevention in the original handler, but scope it to the actual destination.
    const originalChat = this.chatId;
    this.chatId = target;
    try { return await super.postSchedule(message, model.enabled); }
    finally { this.chatId = originalChat; }
  }
  async status() {
    const previous = await super.status();
    const model = await this.runtime.read();
    const turn = current(model, this.now());
    return { ...previous, enabled: model.enabled, schedule: model.versions.at(-1), remindersPaused: !model.enabled, runtimeRevision: model.revision, runtime: model,
      currentTurn: turn, currentRecord: turn ? await this.storage.get(`turn:${turn.index}`) ?? null : null };
  }
}
