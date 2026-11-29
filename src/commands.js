// Bare commands work in private chats. Addressed commands must name this bot.
export function parseCommand(text, username = "boiko_n8n_test_bot") {
  const match = /^\/([a-z]+)(?:@([a-z0-9_]+))?(?:\s+([\s\S]*))?$/i.exec(text ?? "");
  if (!match || (match[2] && match[2].toLowerCase() !== username.toLowerCase())) return null;
  return { name: match[1].toLowerCase(), args: (match[3] ?? "").trim() };
}
