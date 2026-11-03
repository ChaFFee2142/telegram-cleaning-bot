// Registration discovers a destination; selecting it still needs an admin's confirmation.
export async function registerChat(store, admin, message) {
  if (!message?.chat || !message.from || message.from.is_bot || !Number.isSafeInteger(message.message_id)) return;
  const authorized = admin.isAdmin(message.from);
  const bootstrap = !admin.ids.size && store.env.BOT_ENABLED !== "true";
  if (!authorized && !bootstrap) return;
  const storage = store.state.storage;
  const key = `setup:${message.chat.id}:${message.message_id}`;
  if (await storage.get(key)) return;
  const chats = await storage.get("discoveredChats") ?? [];
  const chat = { id: String(message.chat.id), title: message.chat.title || "Private chat", type: message.chat.type };
  await storage.put({ discoveredChats: [chat, ...chats.filter(c => c.id !== chat.id)].slice(0, 10), [key]: true });
  // Keep legacy unauthenticated bootstrap discovery silent.
  if (!authorized) return;
  try {
    await store.telegram("sendMessage", {
      chat_id: chat.id,
      ...(message.message_thread_id ? { message_thread_id: message.message_thread_id } : {}),
      text: "✅ Chat registered. In your private chat with the bot, open /admin → Settings → Target chat, select this chat, then Preview changes → Confirm. Registration alone does not move or enable reminders.",
    });
  } catch (error) {
    if (error.definitive) await storage.delete(key);
    throw error;
  }
}
