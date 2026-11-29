import { randomBytes } from "node:crypto";
import { writeFileSync } from "node:fs";
const dev = process.argv.includes("--dev");
const file = dev ? ".env.dev" : ".env";
const secret = () => randomBytes(32).toString("hex");
try {
  writeFileSync(file, [
    "# Private local setup file. Ignored by Git. Never upload or paste into chat.",
    `WORKER_URL=https://telegram-cleaning-bot${dev ? "-dev" : ""}.YOUR-SUBDOMAIN.workers.dev`,
    `ADMIN_SECRET=${secret()}`, `CRON_SECRET=${secret()}`, `WEBHOOK_SECRET=${secret()}`, "",
  ].join("\n"), { flag: "wx", mode: 0o600 });
  console.log(`Created ${file} with three different random secrets. Open it locally to finish setup.`);
} catch (error) {
  if (error.code === "EEXIST") console.error(`${file} already exists; left it unchanged.`);
  else console.error("Could not create .env. Check folder permissions.");
  process.exitCode = 1;
}
