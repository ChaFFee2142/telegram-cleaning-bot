const commands = {
  status: "/admin/status", webhook: "/admin/webhook", "webhook-info": "/admin/webhook-info",
  tick: "/tick", resolve: "/admin/resolve",
  commands: "/admin/commands", "commands-info": "/admin/commands-info",
};
const command = process.argv[2] || "status";
try {
  if (!commands[command]) throw new Error("Use status, webhook, webhook-info, commands, commands-info, tick, or resolve.");
  const url = new URL(process.env.WORKER_URL);
  if (url.protocol !== "https:" || url.username || url.password) throw new Error("WORKER_URL must be an HTTPS URL.");
  if (/your-subdomain|replace-with|example\./i.test(url.hostname)) {
    throw new Error("WORKER_URL still contains an example address. In .env, replace it with the HTTPS Worker URL printed by npm run deploy.");
  }
  if (url.hostname === "dash.cloudflare.com" || url.pathname !== "/" || url.search || url.hash) {
    throw new Error("WORKER_URL must be the deployed Worker's base URL, without a dashboard path, /telegram, query, or fragment.");
  }
  const secret = command === "tick" ? process.env.CRON_SECRET : process.env.ADMIN_SECRET;
  if (!secret || secret.length < 32) throw new Error("Set the required secret in your ignored .env file.");
  const payload = command === "resolve" ? {
    index: Number(process.argv[3]), action: process.argv[4],
    ...(process.argv[5] ? { messageId: Number(process.argv[5]) } : {}),
  } : {};
  const response = await fetch(new URL(commands[command], url), {
    method: "POST", redirect: "error", headers: {
      authorization: `Bearer ${secret}`, "content-type": "application/json",
    }, body: JSON.stringify(payload), signal: AbortSignal.timeout(60000),
  });
  const body = await response.text();
  let result;
  try { result = JSON.parse(body); }
  catch {
    throw new Error(`Worker returned HTTP ${response.status} with a non-JSON response. Check WORKER_URL in .env and open its /health address; it should show {"ok":true}. An HTML page can mean a wrong address, an access/login page, or a Cloudflare error.`);
  }
  console.log(JSON.stringify(result, null, 2));
  if (!response.ok) process.exitCode = 1;
} catch (error) {
  console.error(error instanceof TypeError ? "Check WORKER_URL and the network connection." : error.message);
  process.exitCode = 1;
}
