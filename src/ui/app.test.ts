import assert from "node:assert/strict";
import test from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import type { Terminal } from "@earendil-works/pi-tui";
import { App, type AppHandlers } from "./app.js";

/** Longer than pi-tui's 16 ms render throttle. */
const RENDERED_MS = 60;

/** A terminal that records what is written and takes keys from the test. */
function fakeTerminal() {
  let output = "";
  let onInput: (data: string) => void = () => {};
  const terminal: Terminal = {
    start: (input) => { onInput = input; },
    stop: () => {},
    drainInput: async () => {},
    write: (data) => { output += data; },
    columns: 80,
    rows: 24,
    kittyProtocolActive: false,
    moveBy: () => {},
    hideCursor: () => {},
    showCursor: () => {},
    clearLine: () => {},
    clearFromCursor: () => {},
    clearScreen: () => {},
    setTitle: () => {},
    setProgress: () => {},
  };
  return {
    terminal,
    press: (data: string) => onInput(data),
    /** What was written since the last call. */
    take: () => {
      const taken = output;
      output = "";
      return taken;
    },
  };
}

for (const [name, key] of [["Tab", "\t"], ["→", "\x1b[C"]] as const) {
  test(`${name} redraws the prompt with the accepted suggestion`, async () => {
    const { terminal, press, take } = fakeTerminal();
    const app = new App({} as AppHandlers, terminal);
    app.start();
    try {
      app.setPromptSuggestion("run the tests");
      await sleep(RENDERED_MS);
      assert.ok(take().includes("\x1b[2mrun the tests"), "suggestion is shown dimmed");

      press(key);
      await sleep(RENDERED_MS);
      const redrawn = take();
      assert.ok(redrawn.includes("run the tests"), "accepted text is drawn without another event");
      assert.ok(!redrawn.includes("\x1b[2mrun the tests"), "accepted text is no longer dimmed");
    } finally {
      app.stop();
    }
  });
}
