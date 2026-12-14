import type {
  PreviewEvent,
  PreviewListResult,
  PreviewSessionSnapshot,
} from "../../vendor/t3code/contracts/preview.js";
import type { BrowserTab } from "./types.js";

export function trackBrowserTabs(threadId: string, publish: (tabs: readonly BrowserTab[]) => void) {
  const tabs = new Map<string, BrowserTab>();
  let epoch: string | undefined;
  let revision = -1;
  const pending: PreviewEvent[] = [];

  function update({ runtime, tabId, navStatus }: PreviewSessionSnapshot) {
    if (runtime !== "server") return;
    const { title, url } = navStatus._tag === "Idle" ? { title: "", url: "" } : navStatus;
    tabs.set(tabId, { threadId, tabId, title, url });
  }

  function apply(event: PreviewEvent) {
    if (event.serverEpoch !== epoch || event.revision <= revision) return false;
    revision = event.revision;
    if (event.type === "closed") return tabs.delete(event.tabId);
    if ("snapshot" in event) update(event.snapshot);
    else if (tabs.has(event.tabId)) {
      const { tabId, title, url } = event;
      tabs.set(tabId, { threadId, tabId, title, url });
    }
    return true;
  }

  return {
    receive(event: PreviewEvent) {
      if (event.threadId !== threadId) return;
      if (epoch === undefined) pending.push(event);
      else if (apply(event)) publish([...tabs.values()]);
    },
    initialize(snapshot: PreviewListResult) {
      epoch = snapshot.serverEpoch;
      revision = snapshot.revision;
      snapshot.sessions.forEach(update);
      // The subscription starts before preview.list and may already be ahead of it.
      pending.forEach(apply);
      pending.length = 0;
      publish([...tabs.values()]);
    },
  };
}
