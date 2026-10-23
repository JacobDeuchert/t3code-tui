import assert from "node:assert/strict";
import { test } from "node:test";
import { parsePanelBindings } from "./config.js";

test("panel bindings default placement and label to the manifest/entrypoint", () => {
  const [panel] = parsePanelBindings(
    `[[panels]]\nkey = "ctrl+g"\nplugin = "local.t3t-panels"\nentrypoint = "lazygit"\n`,
    "test.toml",
  );
  assert.deepEqual(panel, {
    key: "ctrl+g",
    pluginId: "local.t3t-panels",
    entrypoint: "lazygit",
    label: "lazygit",
  });
});

test("panel bindings carry placement and both size forms", () => {
  const [panel] = parsePanelBindings(
    `[[panels]]
key = "alt+f1"
plugin = "p"
entrypoint = "e"
placement = "popup"
width = "90%"
height = 20
label = "editor"
`,
    "test.toml",
  );
  assert.equal(panel?.placement, "popup");
  assert.equal(panel?.width, "90%");
  assert.equal(panel?.height, 20);
  assert.equal(panel?.label, "editor");
});

test("no [[panels]] table yields no bindings", () => {
  assert.deepEqual(parsePanelBindings(`schema = 1\n`, "test.toml"), []);
});

test("unmodified and misspelled keys are rejected, not silently dead", () => {
  for (const key of ["g", "ctrl+nope", "meta+g", ""]) {
    assert.throws(
      () => parsePanelBindings(`[[panels]]\nkey = "${key}"\nplugin = "p"\nentrypoint = "e"\n`, "t"),
      /is not a modifier chord/,
      `expected "${key}" to be rejected`,
    );
  }
});

test("invalid placement is rejected", () => {
  assert.throws(
    () =>
      parsePanelBindings(
        `[[panels]]\nkey = "ctrl+g"\nplugin = "p"\nentrypoint = "e"\nplacement = "float"\n`,
        "t",
      ),
    /placement/,
  );
});
