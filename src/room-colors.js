// Shared palette. Colors identify rooms, never assignments or permissions.
export const ROOM_COLORS = ["🔴", "🟠", "🟡", "🟢", "🔵", "🟣", "🟤", "⚫", "⚪"];
export function colorMap(model) {
  const colors = { ...model.roomColors };
  for (const version of model.versions) for (const room of version.rooms) {
    if (!ROOM_COLORS.includes(colors[room.id])) {
      colors[room.id] = ROOM_COLORS.find(c => !Object.values(colors).includes(c)) ?? ROOM_COLORS[Object.keys(colors).length % ROOM_COLORS.length];
    }
  }
  return colors;
}
export function roomColor(model, room) {
  const id = room.roomId ?? room.id ?? model.versions.flatMap(v => v.rooms).find(r => r.name === room.room)?.id;
  return colorMap(model)[id] ?? "⚪";
}
export function roomLabel(model, room) { return `${roomColor(model, room)} ${room.name ?? room.room}`; }
