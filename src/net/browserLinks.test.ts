import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { connect } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { listenForBrowserLinks, matchBrowserTab } from "./browserLinks.js";

const tab = { threadId: "thread", tabId: "a", title: "", url: "http://localhost:3000/page" };
const other = { ...tab, tabId: "b", url: `${tab.url}#details` };

test("attach only to a unique exact URL or unique origin", () => {
  assert.equal(matchBrowserTab([tab, other], other.url), other);
  assert.equal(matchBrowserTab([tab], "http://LOCALHOST:3000/elsewhere"), tab);
  assert.equal(matchBrowserTab([tab, other], "http://localhost:3000/"), undefined);
  assert.equal(matchBrowserTab([tab, { ...other, url: tab.url }], tab.url), undefined);
  for (const url of ["http://localhost:3001/", "https://localhost:3000/", "file:///page", "bad"]) {
    assert.equal(matchBrowserTab([tab], url), undefined);
  }
});

test("link router sees live tabs and falls back on attach failure or tab closure", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "t3t-"));
  const opened: string[] = [];
  const links = listenForBrowserLinks(async (selected) => {
    if (selected === other) throw new Error("pane unavailable");
    opened.push(selected.tabId);
  }, { XDG_RUNTIME_DIR: dir, HERDR_SOCKET_PATH: "herdr", HERDR_PANE_ID: "w1:p2" });
  assert.ok(links);
  t.after(async () => {
    links.server.close();
    await rm(dir, { recursive: true });
  });
  await once(links.server, "listening");
  const path = links.server.address();
  assert.ok(typeof path === "string");
  async function click() {
    const client = connect(path as string);
    client.end(tab.url);
    const [reply] = await once(client, "data");
    return reply.toString();
  }
  links.setTabs([tab]);
  assert.equal(await click(), "1");
  links.setTabs([other]);
  assert.equal(await click(), "0");
  links.setTabs([]);
  assert.equal(await click(), "0");
  assert.deepEqual(opened, ["a"]);
});
