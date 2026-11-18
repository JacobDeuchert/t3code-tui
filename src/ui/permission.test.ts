import assert from "node:assert/strict";
import test from "node:test";
import { parsePermissionMode, permissionLabel } from "./permission.js";

test("parsePermissionMode accepts ids, labels and aliases", () => {
  assert.equal(parsePermissionMode("full-access"), "full-access");
  assert.equal(parsePermissionMode("Full Access"), "full-access");
  assert.equal(parsePermissionMode("yolo"), "full-access");
  assert.equal(parsePermissionMode("ask"), "approval-required");
  assert.equal(parsePermissionMode("accept edits"), "auto-accept-edits");
  assert.equal(parsePermissionMode(" AUTO "), "auto");
  assert.equal(parsePermissionMode("plan"), undefined);
});

test("permissionLabel names each mode", () => {
  assert.equal(permissionLabel("auto-accept-edits"), "Accept edits");
});
