import { randomBytes } from "node:crypto";
import { writeFileSync } from "node:fs";
const secret = () => randomBytes(32).toString("hex");
try {
  writeFileSync(".env", [
    "# Private local setup file. Ignored by Git. Never upload or paste into chat.",
    "WORKER_URL=https://telegram-cleaning-bot.YOUR-SUBDOMAIN.workers.dev",
    `ADMIN_SECRET=${secret()}`, `CRON_SECRET=${secret()}`, `WEBHOOK_SECRET=${secret()}`, "",
  ].join("\n"), { flag: "wx", mode: 0o600 });
  console.log("Created .env with three different random secrets. Open it locally to finish setup.");
} catch (error) {
  if (error.code === "EEXIST") console.error(".env already exists; left it unchanged.");
  else console.error("Could not create .env. Check folder permissions.");
  process.exitCode = 1;
}
