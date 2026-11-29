import test from "node:test";
import assert from "node:assert/strict";
import { parseCommand } from "../src/commands.js";

test("command addressing isolates dev and production bots", () => {
  for (const name of ["menu", "admin", "setup", "schedule", "cancel"]) {
    assert.deepEqual(parseCommand(`/${name}`), { name, args: "" });
    assert.deepEqual(parseCommand(`/${name}@DEV_bot`, "dev_bot"), { name, args: "" });
    assert.equal(parseCommand(`/${name}@dev_bot`), null);
    assert.equal(parseCommand(`/${name}@boiko_n8n_test_bot`, "dev_bot"), null);
    assert.equal(parseCommand(`/${name}@boiko_n8n_test_bot`, ""), null);
  }
  assert.equal(parseCommand("/menu@dev_bot.extra", "dev_bot"), null);
  assert.deepEqual(parseCommand("/schedule details"), { name: "schedule", args: "details" });
});
