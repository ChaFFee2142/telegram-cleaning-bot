export class TelegramError extends Error {
  constructor(code, { definitive = false, retryAfter = 0 } = {}) {
    super(code);
    this.definitive = definitive;
    this.retryAfter = retryAfter;
  }
}

export function telegramClient(token, fetcher = fetch) {
  return async (method, payload) => {
    if (!token) throw new TelegramError("BOT_TOKEN_MISSING", { definitive: true });
    if (["sendMessage", "editMessageText"].includes(method) && typeof payload.text === "string" && !payload.parse_mode && !payload.entities) {
      const escape = text => text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
      const text = payload.text.split("\n").map((line, i) => {
        const safe = escape(line);
        return line && (i === 0 || /^(🔴|🟠|🟡|🟢|🔵|🟣|🟤|⚫|⚪|🏠|📅 From:|\s*To:|Upcoming turns:)/u.test(line)) ? `<b>${safe}</b>` : safe;
      }).join("\n");
      payload = { ...payload, text, parse_mode: "HTML" };
    }
    let response, body;
    try {
      response = await fetcher(`https://api.telegram.org/bot${token}/${method}`, {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify(payload), signal: AbortSignal.timeout(method === "answerCallbackQuery" ? 2500 : 12000),
      });
      body = await response.json();
    } catch {
      // Never expose the URL, which contains the bot token.
      throw new TelegramError("TELEGRAM_DELIVERY_UNKNOWN");
    }
    if (body.ok === true && response.ok) return body.result;
    if (method === "editMessageText" && body.error_code === 400 &&
        /message is not modified/i.test(body.description ?? "")) return true;
    if (body.error_code === 400 && ["deleteMessage", "editMessageText"].includes(method)) {
      if (/message to (?:delete|edit) not found/i.test(body.description ?? ""))
        throw new TelegramError("TELEGRAM_MESSAGE_NOT_FOUND", { definitive: true });
      if (method === "deleteMessage" && /message can't be deleted/i.test(body.description ?? ""))
        throw new TelegramError("TELEGRAM_MESSAGE_CANNOT_DELETE", { definitive: true });
    }
    // An explicit 4xx rejection is safe to retry; a timeout or server error isn't.
    const definitive = body.ok === false && body.error_code >= 400 && body.error_code < 500;
    throw new TelegramError(`TELEGRAM_${Number(body.error_code) || response.status}`, {
      definitive, retryAfter: Math.min(86400, Math.max(0, Number(body.parameters?.retry_after) || 0)),
    });
  };
}
