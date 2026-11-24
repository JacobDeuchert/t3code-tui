import assert from "node:assert/strict";
import test from "node:test";
import { escapeDecision } from "./approval.js";
import type { ApprovalRequest } from "../net/types.js";

const request = (decisions: ApprovalRequest["options"][number]["decision"][]): ApprovalRequest => ({
  kind: "approval",
  requestId: "r",
  title: "Run command",
  detail: undefined,
  reason: undefined,
  options: decisions.map((decision) => ({ decision, label: decision })),
});

test("Esc declines, else cancels, else does nothing", () => {
  assert.equal(escapeDecision(request(["accept", "cancel", "decline"])), "decline");
  assert.equal(escapeDecision(request(["accept", "cancel"])), "cancel");
  assert.equal(escapeDecision(request(["accept"])), undefined);
});
