import assert from "node:assert/strict";
import test from "node:test";
import { trackBrowserTabs } from "./browserTabs.js";
import type { PreviewSessionSnapshot } from "../../vendor/t3code/contracts/preview.js";

test("tab discovery reconciles events arriving before the list, without resurrecting closed tabs", () => {
  const snapshot: PreviewSessionSnapshot = {
    tabId: "first", threadId: "main", runtime: "server", updatedAt: "",
    navStatus: { _tag: "Idle" }, canGoBack: false, canGoForward: false,
  };
  const event = { threadId: "main", serverEpoch: "a", createdAt: "", tabId: "first" };
  const publications: string[][] = [];
  const tracker = trackBrowserTabs("main", (tabs) => publications.push(tabs.map((tab) => tab.tabId)));
  tracker.receive({ ...event, type: "opened", revision: 1, snapshot });
  tracker.receive({ ...event, type: "closed", revision: 3 });
  tracker.receive({
    ...event, type: "opened", revision: 4, tabId: "second",
    snapshot: { ...snapshot, tabId: "second" },
  });
  tracker.initialize({
    serverEpoch: "a", revision: 2,
    sessions: [snapshot, { ...snapshot, tabId: "local", runtime: "desktop" }],
  });
  const close = { ...event, type: "closed", tabId: "second", revision: 5 } as const;
  tracker.receive({ ...close, threadId: "other" });
  tracker.receive({ ...close, serverEpoch: "old" });
  tracker.receive({ ...close, revision: 2 });
  tracker.receive(close);
  assert.deepEqual(publications, [["second"], []]);
});
