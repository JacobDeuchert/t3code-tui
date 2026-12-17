import assert from "node:assert/strict";
import { test } from "node:test";
import {
  parseDefaultModel,
  parseFavorites,
  parsePanelBindings,
  parsePromptCacheTtls,
  formatDefaultModel,
} from "./config.js";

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

test("prompt cache TTLs resolve model, then instance, then driver", () => {
  const lookup = parsePromptCacheTtls(
    `[promptCache]\n"gpt-5.5" = "10m"\ncodex-work = "1h"\ncodex = 90\n`,
    "test.toml",
  );
  assert.equal(lookup({ model: "gpt-5.5", instanceId: "codex-work", driver: "codex" }), 600_000);
  assert.equal(lookup({ model: "gpt-5", instanceId: "codex-work", driver: "codex" }), 3_600_000);
  assert.equal(lookup({ model: undefined, instanceId: "codex-home", driver: "codex" }), 90_000);
  assert.equal(lookup({ model: "x", instanceId: "y", driver: "opencode" }), undefined);
});

test("no [promptCache] table configures nothing", () => {
  assert.equal(parsePromptCacheTtls(`schema = 1\n`, "t")({ model: "m", instanceId: "i", driver: "d" }), undefined);
});

test("invalid prompt cache durations are rejected", () => {
  for (const value of [`"5 minutes"`, `0`, `"0m"`, `1.5`, `true`]) {
    assert.throws(() => parsePromptCacheTtls(`[promptCache]\ncodex = ${value}\n`, "t"), /promptCache/);
  }
});

test("favorites keep config order and optional effort/label", () => {
  const favorites = parseFavorites(
    `[[favorites]]\ninstance = "claude"\nmodel = "opus"\neffort = "high"\nlabel = "Opus high"\n` +
      `[[favorites]]\ninstance = "codex"\nmodel = "gpt-5.5"\n`,
    "test.toml",
  );
  assert.deepEqual(favorites, [
    { instanceId: "claude", model: "opus", effort: "high", label: "Opus high" },
    { instanceId: "codex", model: "gpt-5.5" },
  ]);
  assert.deepEqual(parseFavorites(`schema = 1\n`, "test.toml"), []);
});

test("favorites without instance or model are rejected", () => {
  assert.throws(() => parseFavorites(`[[favorites]]\nmodel = "opus"\n`, "test.toml"), /"instance"/);
  assert.throws(() => parseFavorites(`[[favorites]]\ninstance = "claude"\n`, "test.toml"), /"model"/);
  assert.throws(() => parseFavorites(`[favorites]\ninstance = "claude"\n`, "test.toml"), /\[\[favorites\]\]/);
});

test("default model comes from [defaultModel], else the first favorite", () => {
  const favorites =
    `[[favorites]]\ninstance = "claude"\nmodel = "opus"\neffort = "high"\n` +
    `[[favorites]]\ninstance = "codex"\nmodel = "gpt-5.5"\n`;
  assert.deepEqual(
    parseDefaultModel(`[defaultModel]\ninstance = "codex"\nmodel = "gpt-5.5"\n` + favorites, "t"),
    { instanceId: "codex", model: "gpt-5.5", label: "codex / gpt-5.5" },
  );
  assert.deepEqual(parseDefaultModel(favorites, "t"), {
    instanceId: "claude",
    model: "opus",
    label: "claude / opus",
    effort: "high",
  });
  assert.equal(parseDefaultModel(`schema = 1\n`, "t"), undefined);
});

test("a saved default model reads back with its effort and label", () => {
  const entry = { instanceId: "codex", model: "gpt-5.5", label: 'Codex "fast"', effort: "high" };
  assert.deepEqual(parseDefaultModel(formatDefaultModel(entry), "t"), entry);
  const { effort: _, ...noEffort } = entry;
  assert.deepEqual(parseDefaultModel(formatDefaultModel(noEffort), "t"), noEffort);
});
