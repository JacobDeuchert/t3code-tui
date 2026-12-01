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

test("SlashCommandProvider completes skills after / and $", async () => {
  const { SlashCommandProvider } = await import("./commands.js");
  const provider = new SlashCommandProvider();
  provider.setSkills([{ name: "deploy", description: "Ship it" }, { name: "review" }]);
  const signal = new AbortController().signal;

  const slash = await provider.getSuggestions(["/depl"], 0, 5, { signal });
  assert.deepEqual(slash?.items[0], { value: "$deploy", label: "$deploy", description: "Ship it" });
  assert.equal(slash?.prefix, "/depl");
  const commands = await provider.getSuggestions(["/resu"], 0, 5, { signal });
  assert.equal(commands?.items[0]?.value, "resume");

  const dollar = await provider.getSuggestions(["please $rev"], 0, 11, { signal });
  assert.deepEqual(dollar, { items: [{ value: "$review", label: "$review" }], prefix: "$rev" });
  assert.equal(await provider.getSuggestions(["costs$rev"], 0, 9, { signal }), null);

  const applied = provider.applyCompletion(["please $rev later"], 0, 11, dollar!.items[0]!, "$rev");
  assert.deepEqual(applied, { lines: ["please $review later"], cursorLine: 0, cursorCol: 15 });
  const fromSlash = provider.applyCompletion(["/depl"], 0, 5, slash!.items[0]!, "/depl");
  assert.deepEqual(fromSlash, { lines: ["$deploy "], cursorLine: 0, cursorCol: 8 });
});
