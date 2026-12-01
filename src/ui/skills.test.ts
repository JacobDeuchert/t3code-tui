import assert from "node:assert/strict";
import test from "node:test";
import { highlightSkills } from "./skills.js";
import { SKILL_COLOR } from "./theme.js";

const skills = new Set(["deploy", "commit-by-convention"]);
const on = SKILL_COLOR;
const off = "\x1b[39m";

test("highlightSkills colors known mentions only", () => {
  assert.equal(highlightSkills("run $deploy now", skills), `run ${on}$deploy${off} now`);
  assert.equal(highlightSkills("$commit-by-convention", skills), `${on}$commit-by-convention${off}`);
  assert.equal(highlightSkills("run $unknown", skills), "run $unknown");
  assert.equal(highlightSkills("costs $5 or $2k", skills), "costs $5 or $2k");
  assert.equal(highlightSkills("a$deploy", skills), "a$deploy");
  assert.equal(highlightSkills("$deploy.", skills), "$deploy.");
});

test("highlightSkills keeps the color across the cursor inside a mention", () => {
  const cursor = "\x1b_pi:c\x07\x1b[7mp\x1b[0m";
  const line = `x $de${cursor}loy y`;
  assert.equal(
    highlightSkills(line, skills),
    `x ${on}$de\x1b_pi:c\x07${on}\x1b[7m${on}p\x1b[0m${on}loy${off} y`,
  );
});

test("highlightSkills sees a mention ending at the cursor", () => {
  const line = `$deploy\x1b_pi:c\x07\x1b[7m \x1b[0m`;
  assert.equal(highlightSkills(line, skills), `${on}$deploy${off}\x1b_pi:c\x07\x1b[7m \x1b[0m`);
});
