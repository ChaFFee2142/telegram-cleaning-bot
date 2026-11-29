import { colorMap, roomColor } from "./room-colors.js";
import { dateNumber } from "./schedule.js";
import { UserError } from "./user-error.js";
const DAY = 86400000;
// Backward-compatible read: existing stored versions keep their weeks field untouched.
export const intervalDays = version => version.intervalDays ?? version.weeks * 7;
export const splitWeek = v => v.weekSplit === 3 || v.weekSplit === 4;
export const frequencyLabel = v => splitWeek(v) ? (v.weekSplit === 4 ? "Mon–Thu / Fri–Sun" : "Mon–Wed / Thu–Sun") : `every ${intervalDays(v)} calendar day(s)`;
const weekPosition = day => ((day + 3) % 7 + 7) % 7;
const slotNumber = (day, split) => Math.floor((day + 3) / 7) * 2 + (weekPosition(day) >= split ? 1 : 0);
export function alignSplitStart(v) {
  if (splitWeek(v)) {
    const day = dateNumber(v.startDate), pos = weekPosition(day);
    v.startDate = dateString(day - pos + (pos >= v.weekSplit ? v.weekSplit : 0));
  }
  return v;
}
export function dateAtOffset(v, offset) {
  if (!splitWeek(v)) return dateString(dateNumber(v.startDate) + offset * intervalDays(v));
  const slot = slotNumber(dateNumber(v.startDate), v.weekSplit) + offset;
  return dateString(Math.floor(slot / 2) * 7 - 3 + (slot % 2 ? v.weekSplit : 0));
}
// The selected destination is immediate; saved message records retain their original chat.
export const deliveryTarget = model => model.versions.at(-1).chatId;
export const dateString = day => new Date(day * DAY).toISOString().slice(0, 10);
const localFormatter = new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/Warsaw", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
function localWall(ms) {
  const p = Object.fromEntries(localFormatter.formatToParts(new Date(ms)).map(x => [x.type, x.value]));
  return Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute);
}

// At a spring gap move forward by the gap; at an autumn fold choose the first occurrence.
export function warsawInstant(date, hour, minute) {
  const wall = dateNumber(date) * DAY + (hour * 60 + minute) * 60000;
  const offsets = [...new Set([-12, 12].map(h => {
    const t = wall + h * 3600000;
    return localWall(t) - t;
  }))];
  const candidates = offsets.map(offset => wall - offset);
  const exact = candidates.filter(t => localWall(t) === wall);
  if (exact.length) return Math.min(...exact);
  return candidates.filter(t => localWall(t) >= wall).sort((a, b) => localWall(a) - localWall(b))[0];
}

export function assignment(model, index) {
  const v = model.versions.findLast(v => index >= v.baseIndex && (v.endIndex == null || index <= v.endIndex));
  if (!v) throw new UserError("Assignment is outside this rotation.");
  const offset = index - v.baseIndex;
  const eligible = v.rooms.filter(r => !v.excludedIds?.includes(r.id));
  if (!eligible.length) throw new UserError("Keep at least one available room.");
  const roomId = model.overrides[index] ?? eligible[offset % eligible.length].id;
  const room = v.rooms.find(r => r.id === roomId);
  if (!room) throw new UserError("Invalid saved room assignment.");
  const dueDate = dateAtOffset(v, offset);
  const following = model.versions.find(n => n.baseIndex === index + 1);
  const endDate = following?.startDate ?? dateAtOffset(v, offset + 1);
  const endAt = warsawInstant(endDate, following?.hour ?? v.hour, following?.minute ?? v.minute);
  return { index, roomId, room: room.name, color: roomColor(model, room), dueDate, endDate, endAt, chatId: v.chatId, version: v.id, frequencyWeeks: splitWeek(v) ? (dateNumber(endDate) - dateNumber(dueDate)) / 7 : intervalDays(v) / 7,
    dueAt: warsawInstant(dueDate, v.hour, v.minute) };
}

export function current(model, now) {
  const time = now.getTime();
  const v = model.versions.findLast(v => warsawInstant(v.startDate, v.hour, v.minute) <= time);
  if (!v) return null;
  const localDay = Math.floor(localWall(time) / DAY);
  let offset = splitWeek(v) ? slotNumber(localDay,v.weekSplit)-slotNumber(dateNumber(v.startDate),v.weekSplit) : Math.floor((localDay - dateNumber(v.startDate)) / intervalDays(v));
  let index = v.baseIndex + Math.max(0, offset);
  if (v.endIndex != null) index = Math.min(index, v.endIndex);
  if (assignment(model, index).dueAt > time) index--;
  return index < v.baseIndex ? null : { ...assignment(model, index), chatId: deliveryTarget(model) };
}

export function nextIndex(model, now) { return (current(model, now)?.index ?? -1) + 1; }

export function validateVersion(v) {
  if (!Array.isArray(v.rooms) || v.rooms.length < 1 || v.rooms.length > 12 ||
      v.rooms.some(r => !/^[a-zA-Z0-9_-]{1,32}$/.test(r.id) || typeof r.name !== "string" || !r.name.trim() || r.name.length > 80 || /[\r\n\u0000-\u001f]/.test(r.name)) ||
      new Set(v.rooms.map(r => r.id)).size !== v.rooms.length) throw new UserError("Use 1–12 rooms with unique IDs and names of 1–80 characters.");
  if (v.weekSplit != null && !splitWeek(v)) throw new UserError("Choose a supported split-week schedule.");
  if (splitWeek(v) && ![0,v.weekSplit].includes(weekPosition(dateNumber(v.startDate)))) throw new UserError("Split-week starts must be Monday or the second block’s first day.");
  if (!splitWeek(v) && (!Number.isInteger(intervalDays(v)) || intervalDays(v) < 1 || intervalDays(v) > 365)) throw new UserError("Frequency must be 1–365 calendar days.");
  if (!Number.isInteger(v.hour) || v.hour < 0 || v.hour > 23 || !Number.isInteger(v.minute) || v.minute < 0 || v.minute > 59) throw new UserError("Enter a valid 24-hour time, such as 10:00.");
  if (!/^-?[1-9]\d{0,15}$/.test(v.chatId ?? "")) throw new UserError("Choose a registered target chat first.");
  if (v.excludedIds && (!Array.isArray(v.excludedIds) || v.excludedIds.some(id => !v.rooms.some(r => r.id === id)) || v.rooms.every(r => v.excludedIds.includes(r.id)))) throw new UserError("Keep at least one available room and valid room IDs.");
  dateNumber(v.startDate);
}

export class RuntimeRotation {
  constructor(engine, initialEnabled) { this.engine = engine; this.storage = engine.storage; this.initialEnabled = initialEnabled; }
  async read() {
    const stored = await this.storage.get("runtime:v1");
    if (stored) {
      if (stored.schema !== 1) throw new UserError("RUNTIME_SCHEMA_UNSUPPORTED");
      return stored;
    }
    const config = await this.engine.savedConfig();
    const rooms = config.rooms.map((name, i) => ({ id: `room${i}`, name }));
    const overrides = {};
    for (const [i, name] of Object.entries(await this.storage.get("overrides") ?? {})) {
      const room = rooms.find(r => r.name === name);
      if (!room) throw new UserError("LEGACY_OVERRIDE_UNKNOWN_ROOM");
      overrides[i] = room.id;
    }
    return { schema: 1, revision: 0, enabled: this.initialEnabled && !await this.storage.get("remindersPaused"), overrides,
      versions: [{ id: "legacy", baseIndex: 0, startDate: config.startDate, hour: config.hour, minute: config.minute,
        weeks: 1, chatId: String(config.chatId ?? this.engine.chatId ?? ""), rooms }] };
  }

  async assertFuture(model, indexes) {
    const first = nextIndex(model, this.engine.now());
    for (const index of indexes) {
      if (!Number.isSafeInteger(index) || index < first || index > 99999999) throw new UserError("Only upcoming, unstarted turns can change.");
      if (await this.storage.get(`turn:${index}`)) throw new UserError("A turn with a saved delivery record cannot change.");
    }
  }

  async swap(model, a, b) {
    await this.assertFuture(model, [a, b]);
    if (a === b) throw new UserError("Choose two different turns.");
    const left = assignment(model, a), right = assignment(model, b);
    if (left.version !== right.version) throw new UserError("Choose turns in the same schedule version.");
    if (left.roomId === right.roomId) throw new UserError("These turns already belong to the same room.");
    const copy = structuredClone(model);
    copy.overrides[a] = right.roomId;
    copy.overrides[b] = left.roomId;
    return copy;
  }

  async draft(model) {
    const index = nextIndex(model, this.engine.now());
    await this.assertFuture(model, [index]);
    const turn = assignment(model, index);
    const version = model.versions.find(v => v.id === turn.version);
    // Rotate the list so an unchanged draft preserves the next room rather than restarting at room 1.
    const eligible = version.rooms.filter(r => !version.excludedIds?.includes(r.id));
    const nextRoom = eligible[(index - version.baseIndex) % eligible.length];
    const offset = version.rooms.findIndex(r => r.id === nextRoom.id);
    return { ...structuredClone(version), baseIndex: index, endIndex: undefined, startDate: turn.dueDate,
      rooms: [...version.rooms.slice(offset), ...version.rooms.slice(0, offset)] };
  }

  async spliceTurn(model, index, roomId, skipCurrent = false) {
    if (skipCurrent) {
      if (roomId || current(model, this.engine.now())?.index !== index) throw new UserError("The current duty changed. Open a fresh menu.");
      const record = await this.storage.get(`turn:${index}`);
      if (record?.status === "uncertain") throw new UserError("Resolve uncertain reminder delivery first.");
    } else await this.assertFuture(model, [index]);
    const turn = assignment(model, index), version = model.versions.at(-1);
    for (const [, record] of await this.storage.list({ prefix: "turn:" })) if (record.index > index || (!skipCurrent && record.index === index)) throw new UserError("A later turn has a delivery record; resolve it first.");
    if (skipCurrent) return this.shiftCurrent(model, index);
    if (turn.version !== version.id) {
      if (roomId) throw new UserError("Choose an insertion after the pending settings change takes effect.");
      // Shift the room sequence across a pending boundary without shifting its calendar settings.
      const activeVersion = model.versions.find(v => v.id === turn.version);
      const end = activeVersion.endIndex;
      const incoming = assignment(model,end+1);
      const copy = await this.spliceTurn(model,end+1);
      const eligible = activeVersion.rooms.filter(r => !activeVersion.excludedIds?.includes(r.id));
      const offset = (index-activeVersion.baseIndex+1)%eligible.length;
      const start = activeVersion.rooms.findIndex(r=>r.id===eligible[offset].id);
      const segment = { ...structuredClone(activeVersion), id:`v${model.revision+1}-bridge-${index}`, baseIndex:index, startDate:turn.dueDate,
        rooms:[...activeVersion.rooms.slice(start),...activeVersion.rooms.slice(0,start)] };
      if (!segment.rooms.some(r=>r.id===incoming.roomId)) {
        segment.rooms.push({id:incoming.roomId,name:incoming.room});
        segment.excludedIds=[...(segment.excludedIds??[]),incoming.roomId];
      }
      copy.versions = copy.versions.filter(v=>v.id!==activeVersion.id);
      if(activeVersion.baseIndex<index) copy.versions.push({...structuredClone(activeVersion),endIndex:index-1});
      copy.versions.push(segment);copy.versions.sort((a,b)=>a.baseIndex-b.baseIndex);
      for(const key of Object.keys(copy.overrides)) if(+key>=index && +key<=end) delete copy.overrides[key];
      for(const [key,value] of Object.entries(model.overrides)) if(+key>index && +key<=end) copy.overrides[+key-1]=value;
      copy.overrides[end]=incoming.roomId;
      return copy;
    }
    const eligible = version.rooms.filter(r => !version.excludedIds?.includes(r.id));
    if (roomId && !eligible.some(r => r.id === roomId)) throw new UserError("Choose an available room.");
    const offset = (index - version.baseIndex + (roomId ? 0 : 1)) % eligible.length;
    const start = version.rooms.findIndex(r => r.id === eligible[offset].id);
    const rooms = [...version.rooms.slice(start), ...version.rooms.slice(0, start)];
    const copy = structuredClone(model); copy.roomColors = colorMap(model); copy.colorPaletteVersion = 2;
    copy.versions = copy.versions.filter(v => v.baseIndex < index);
    if (copy.versions.length) copy.versions.at(-1).endIndex = index - 1;
    const suffix = { ...structuredClone(version), rooms, baseIndex: index, endIndex: undefined, startDate: turn.dueDate, id: `v${model.revision + 1}-shift` };
    const overrides = {};
    for (const [key, value] of Object.entries(copy.overrides)) {
      const i = +key;
      if (i < index) overrides[i] = value;
      else if (roomId) overrides[i + 1] = value;
      else if (i > index) overrides[i - 1] = value;
    }
    if (roomId) {
      copy.versions.push({ ...suffix, id: `v${model.revision + 1}-insert`, endIndex: index });
      overrides[index] = roomId;
      suffix.baseIndex = index + 1;
      suffix.startDate = dateAtOffset(version, index - version.baseIndex + 1);
    }
    copy.versions.push(suffix); copy.overrides = overrides;
    return copy;
  }

  shiftCurrent(model, index) {
    const copy = structuredClone(model);
    copy.roomColors = colorMap(model); copy.colorPaletteVersion = 2;
    copy.versions = copy.versions.filter(v => v.baseIndex < index);
    if (copy.versions.length) copy.versions.at(-1).endIndex = index - 1;
    // Dates stay in their original slots. Room sequences move one slot earlier.
    // Split at both timing boundaries and shifted room-list boundaries so changes
    // in frequency, membership and availability remain representable indefinitely.
    const starts = [...new Set([index, ...model.versions.flatMap(v => [v.baseIndex - 1, v.baseIndex])])]
      .filter(i => i >= index).sort((a, b) => a - b);
    for (const [n, start] of starts.entries()) {
      const slot = assignment(model, start), source = assignment(model, start + 1);
      const timing = model.versions.find(v => v.id === slot.version);
      const roster = model.versions.find(v => v.id === source.version);
      const eligible = roster.rooms.filter(r => !roster.excludedIds?.includes(r.id));
      const first = eligible[(start + 1 - roster.baseIndex) % eligible.length].id;
      const offset = roster.rooms.findIndex(r => r.id === first);
      copy.versions.push({ ...structuredClone(timing),
        id: `v${model.revision + 1}-shift-${n}`, baseIndex: start,
        endIndex: starts[n + 1] == null ? undefined : starts[n + 1] - 1,
        startDate: slot.dueDate,
        rooms: structuredClone([...roster.rooms.slice(offset), ...roster.rooms.slice(0, offset)]),
        excludedIds: structuredClone(roster.excludedIds),
      });
    }
    copy.overrides = {};
    for (const [key, room] of Object.entries(model.overrides)) {
      const i = Number(key);
      if (i < index) copy.overrides[i] = room;
      else if (i > index) copy.overrides[i - 1] = room;
    }
    return copy;
  }

  async migrate(model, draft, reset = false) {
    validateVersion(draft);
    const index = nextIndex(model, this.engine.now());
    if (draft.baseIndex !== index) throw new UserError("A turn started while this menu was open. Open Settings again.");
    await this.assertFuture(model, [index]);
    const now = this.engine.now();
    const start = warsawInstant(draft.startDate, draft.hour, draft.minute);
    const active = current(model, now);
    if (!reset && active && start <= active.dueAt) {
      throw new UserError("The new start must be after the current turn's start. Existing turns cannot be rewritten.");
    }
    const followingDate = dateAtOffset(draft, 1);
    if (warsawInstant(followingDate, draft.hour, draft.minute) <= now.getTime()) {
      throw new UserError("Choose a start in the current period or the future, not an already-ended period.");
    }
    // Any unexpected future delivery locks migration instead of rewriting its assignment.
    for (const [, record] of await this.storage.list({ prefix: "turn:" })) {
      if (record.index >= index) throw new UserError("A future turn already has a delivery record; resolve it before changing settings.");
    }
    const copy = structuredClone(model);
    copy.roomColors = colorMap(model);
    copy.colorPaletteVersion = 2;
    if (reset) copy.enabled = false;
    copy.versions = copy.versions.filter(v => v.baseIndex < index);
    if (copy.versions.length) copy.versions.at(-1).endIndex = index - 1;
    copy.versions.push({ ...structuredClone(draft), id: `v${model.revision + 1}`, baseIndex: index });
    for (const key of Object.keys(copy.overrides)) if (+key >= index) delete copy.overrides[key];
    return copy;
  }
}
