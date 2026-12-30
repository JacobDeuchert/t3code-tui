import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { HerdrClient } from "./herdr.js";

test("focusNextThread: each request is a new, expiring token value", async () => {
  const dir = await mkdtemp(join(tmpdir(), "t3t-herdr-"));
  const path = join(dir, "herdr.sock");
  const requests: Array<{ method: string; params: Record<string, unknown> }> = [];
  const server = createServer((socket) => {
    socket.once("data", (line) => {
      requests.push(JSON.parse(String(line)));
      socket.end('{"id":"x","result":{}}\n');
    });
  });
  await new Promise<void>((resolve) => server.listen(path, resolve));
  try {
    const herdr = new HerdrClient({ HERDR_SOCKET_PATH: path, HERDR_PANE_ID: "w1:p1" });
    await herdr.focusNextThread();
    await herdr.focusNextThread();
    const values = requests.map(({ method, params }) => {
      assert.equal(method, "pane.report_metadata");
      assert.equal(params.pane_id, "w1:p1");
      assert.ok(Number(params.ttl_ms) > 0);
      return (params.tokens as { focus_next: string }).focus_next;
    });
    assert.equal(values.length, 2);
    assert.notEqual(values[0], values[1]);
  } finally {
    server.close();
    await rm(dir, { recursive: true });
  }
});

test("focusNextThread: not offered outside a herdr pane", () => {
  assert.equal(new HerdrClient({}).canFocusNextThread, false);
});
