import assert from "node:assert/strict";
import { test } from "node:test";
import { formatLocation } from "./location.js";

test("formatLocation joins project and branch, or shows the project alone", () => {
  assert.equal(formatLocation({ project: "t3code-tui", branch: "main" }), "t3code-tui:main");
  assert.equal(formatLocation({ project: "notes", branch: undefined }), "notes");
});

test("formatLocation caps project and branch separately", () => {
  assert.equal(
    formatLocation({ project: "p".repeat(40), branch: "b".repeat(40) }),
    `${"p".repeat(23)}…:${"b".repeat(31)}…`,
  );
});
