import assert from "node:assert/strict";
import test from "node:test";
import { parseSlashCommand } from "./commands.js";

test("parseSlashCommand only matches a lone known command", () => {
  assert.deepEqual(parseSlashCommand("/resume"), { name: "resume" });
  assert.deepEqual(parseSlashCommand("  /new "), { name: "new" });
  assert.deepEqual(parseSlashCommand("/status"), { name: "status" });
  assert.deepEqual(parseSlashCommand("/model"), { name: "model" });
  assert.deepEqual(parseSlashCommand("/copy-id"), { name: "copy-id" });
  assert.deepEqual(parseSlashCommand("/compact"), undefined);
  assert.deepEqual(parseSlashCommand("/resume please"), undefined);
  assert.deepEqual(parseSlashCommand("/snooze 2h"), { name: "snooze", arg: "2h" });
  assert.deepEqual(parseSlashCommand("/settle now"), undefined);
  assert.deepEqual(parseSlashCommand("/permission"), { name: "permission" });
  assert.deepEqual(parseSlashCommand("/permission full"), { name: "permission", arg: "full" });
  assert.deepEqual(parseSlashCommand("/new-settle"), { name: "new-settle" });
  assert.deepEqual(parseSlashCommand("/new-settle topic"), undefined);
  assert.deepEqual(parseSlashCommand("/home/dev/file.ts is broken"), undefined);
  assert.deepEqual(parseSlashCommand("/side why is CI red?"), { name: "side", arg: "why is CI red?" });
  assert.deepEqual(parseSlashCommand("/btw what does foo do"), { name: "btw", arg: "what does foo do" });
  assert.deepEqual(parseSlashCommand("/side"), { name: "side" });
  assert.deepEqual(parseSlashCommand("/side-resume"), { name: "side-resume" });
});
