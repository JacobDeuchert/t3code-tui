import assert from "node:assert/strict";
import test from "node:test";
import { parseSlashCommand } from "./commands.js";

test("parseSlashCommand only matches a lone known command", () => {
  assert.equal(parseSlashCommand("/resume"), "resume");
  assert.equal(parseSlashCommand("  /new "), "new");
  assert.equal(parseSlashCommand("/status"), "status");
  assert.equal(parseSlashCommand("/model"), "model");
  assert.equal(parseSlashCommand("/compact"), undefined);
  assert.equal(parseSlashCommand("/resume please"), undefined);
  assert.equal(parseSlashCommand("/home/dev/file.ts is broken"), undefined);
});
