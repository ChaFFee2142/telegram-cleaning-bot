const DAY = 86400000;

export function dateNumber(date) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new Error("Invalid start date");
  const timestamp = Date.parse(`${date}T00:00:00Z`);
  if (!Number.isFinite(timestamp) || new Date(timestamp).toISOString().slice(0, 10) !== date) {
    throw new Error("Invalid start date");
  }
  return timestamp / DAY;
}

export function validateConfig(config) {
  const start = dateNumber(config.startDate);
  if (new Date(start * DAY).getUTCDay() !== 1) throw new Error("Start date must be Monday");
  if (!Array.isArray(config.rooms) || config.rooms.length !== 4 ||
      config.rooms.some(room => typeof room !== "string" || !room.trim() || room.length > 100)) {
    throw new Error("Exactly four room names are required");
  }
  if (!Number.isInteger(config.hour) || config.hour < 0 || config.hour > 23 ||
      !Number.isInteger(config.minute) || config.minute < 0 || config.minute > 59) {
    throw new Error("Invalid reminder time");
  }
  new Intl.DateTimeFormat("en", { timeZone: config.timeZone }).format();
}

export function currentTurn(config, now = new Date()) {
  validateConfig(config);
  const parts = Object.fromEntries(new Intl.DateTimeFormat("en-GB", {
    timeZone: config.timeZone, year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", hourCycle: "h23",
  }).formatToParts(now).map(p => [p.type, p.value]));
  const date = `${parts.year}-${parts.month}-${parts.day}`;
  // Before the local cutover time, the previous calendar day still owns the turn.
  const effectiveDay = dateNumber(date) -
    (Number(parts.hour) * 60 + Number(parts.minute) < config.hour * 60 + config.minute ? 1 : 0);
  const index = Math.floor((effectiveDay - dateNumber(config.startDate)) / 7);
  if (index < 0) return null;
  const dueDate = new Date((dateNumber(config.startDate) + index * 7) * DAY).toISOString().slice(0, 10);
  return { index, room: config.rooms[index % 4], dueDate };
}

export function dutyRange(record) {
  const fmt = value => new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/Warsaw", day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" }).format(new Date(value));
  if (record.dueAt && record.endAt) return `📅 From: ${fmt(record.dueAt)}\n   To: ${fmt(record.endAt)}`;
  const end = record.endDate ?? new Date((dateNumber(record.dueDate) + (record.frequencyWeeks ?? 1) * 7) * DAY).toISOString().slice(0, 10);
  return `📅 From: ${record.dueDate}\n   To: ${end}`;
}

export function messageText(record) {
  const heading = record.frequencyWeeks && record.frequencyWeeks !== 1 ? "Cleaning duty" : "Weekly cleaning duty";
  const opening = `🧹 ${heading}\n\n${record.color ?? "🏠"} ${record.room}\n${dutyRange(record)}\n\nPlease clean the shared areas, then tap ✅ Done.`;
  if (!record.completed) return opening;
  return `${opening}\n\n✅ Done — ${record.completed.name}\nRecorded: ${record.completed.at}`;
}

// One renderer for both production and private tests, including completed edits.
export function reminderContent(record, callbackData) {
  if (record.superseded) return {
    text: `🗂 Replaced reminder\n\n${record.color ?? "🏠"} ${record.room}\n${dutyRange(record)}\n\nA fresh rotation replaced this duty. Use the current reminder.${record.completed ? `\n\nPreviously completed by ${record.completed.name} at ${record.completed.at}.` : ""}`,
    reply_markup: { inline_keyboard: [] },
  };
  const revision = record.completionRevision ?? 0;
  const action = record.completed ? "undo" : "done";
  callbackData ??= record.testId ? `test${action}:${record.testId}:${revision}` : `${action}:${record.index}:${record.nonce}:${revision}`;
  return {
    text: messageText(record),
    reply_markup: { inline_keyboard: [[{ text: record.completed ? "↩️ Undo Done" : "✅ Done", callback_data: callbackData }]] },
  };
}

export function turnAt(config, index, overrides = {}) {
  return {
    index, room: overrides[index] ?? config.rooms[index % 4],
    dueDate: new Date((dateNumber(config.startDate) + index * 7) * DAY).toISOString().slice(0, 10),
  };
}

export function indexForDate(config, date) {
  const index = (dateNumber(date) - dateNumber(config.startDate)) / 7;
  if (!Number.isSafeInteger(index) || index < 0 || index > 99999999) throw new Error("INVALID_WEEK");
  return index;
}

export function scheduleText(config, now, completed, enabled, overrides = {}, currentRoom) {
  const current = currentTurn(config, now);
  const formatDate = index => new Intl.DateTimeFormat("en-GB", {
    timeZone: "UTC", day: "numeric", month: "short", year: "numeric",
  }).format(new Date((dateNumber(config.startDate) + index * 7) * DAY));
  const time = `${String(config.hour).padStart(2, "0")}:${String(config.minute).padStart(2, "0")}`;
  const lines = ["🧹 Cleaning schedule", `Changes every Monday at ${time} (${config.timeZone}).`];
  if (!enabled) lines.push("⏸ Automatic reminders are paused.");
  if (current) {
    lines.push("", `🏠 Current: ${currentRoom ?? turnAt(config, current.index, overrides).room}`, `${formatDate(current.index)} → ${formatDate(current.index + 1)}`,
      completed ? "✅ Done" : "⏳ Not marked done", "", "Upcoming turns:");
  } else {
    lines.push("", `Rotation starts ${formatDate(0)} at ${time}.`, "", "Upcoming turns:");
  }
  const first = current ? current.index + 1 : 0;
  const count = current ? 3 : 4;
  for (let index = first; index < first + count; index++) {
    lines.push(`${formatDate(index)} — ${turnAt(config, index, overrides).room}`);
  }
  lines.push("", "The base four-room rotation repeats; approved swaps apply only to their dates.");
  return lines.join("\n");
}
