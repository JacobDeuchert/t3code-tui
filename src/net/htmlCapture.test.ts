import assert from "node:assert/strict";
import test from "node:test";
import { isAllowedRequest } from "./htmlCapture.js";

test("rendered pages reach chart CDNs and inline data only", () => {
  assert.equal(isAllowedRequest("https://cdn.jsdelivr.net/npm/chart.js"), true);
  assert.equal(isAllowedRequest("data:image/png;base64,AAAA"), true);
  for (const url of [
    "http://cdn.jsdelivr.net/npm/chart.js",
    "https://cdn.jsdelivr.net:8443/x",
    "https://cdn.jsdelivr.net.evil.test/x",
    "http://127.0.0.1:3773/",
    "http://localhost/",
    "https://192.168.1.1/",
    "file:///etc/passwd",
    "nonsense",
  ]) {
    assert.equal(isAllowedRequest(url), false, url);
  }
});
