import assert from "node:assert/strict";
import test from "node:test";
import { visibleWidth } from "@earendil-works/pi-tui";
import type { SecretAnswer, SecretRequest } from "../net/types.js";
import { maskedLine, SecretPrompt } from "./secret.js";

const request = (inputs: SecretRequest["inputs"]): SecretRequest => ({
  kind: "secret",
  requestId: "s1",
  title: "npm token",
  reason: "publish",
  url: undefined,
  privacy: "Stored securely, never shown to the agent",
  inputs,
});
const type = (prompt: SecretPrompt, text: string) => {
  for (const ch of text) prompt.handleInput(ch);
};

test("maskedLine shows dots, never the value, and fits the width", () => {
  assert.equal(maskedLine(3, 40, false), "> •••");
  assert.ok(visibleWidth(maskedLine(500, 20, false)) <= 20);
});

test("SecretPrompt saves a single value under the empty key and masks it", () => {
  let answer: SecretAnswer | undefined;
  const prompt = new SecretPrompt(request([{ key: "", label: "npm token", placeholder: "npm_", secret: true }]), (a) => (answer = a));
  prompt.handleInput("\r");
  assert.equal(answer, undefined, "empty value is not sent");
  type(prompt, "npm_abc");
  assert.ok(!prompt.render(60).join("\n").includes("npm_abc"));
  prompt.handleInput("\r");
  assert.deepEqual(answer, { type: "save", values: { "": "npm_abc" } });
});

test("SecretPrompt walks multiple fields and Esc declines", () => {
  let answer: SecretAnswer | undefined;
  const fields = request([
    { key: "user", label: "Email", placeholder: "", secret: false },
    { key: "pass", label: "Password", placeholder: "", secret: true },
  ]);
  const prompt = new SecretPrompt(fields, (a) => (answer = a));
  type(prompt, "me@x.dev");
  prompt.handleInput("\r");
  assert.equal(answer, undefined, "Enter moves to the empty password field");
  type(prompt, "hunter2");
  prompt.handleInput("\r");
  assert.deepEqual(answer, { type: "save", values: { user: "me@x.dev", pass: "hunter2" } });

  const declined = new SecretPrompt(fields, (a) => (answer = a));
  declined.handleInput("\x1b");
  assert.deepEqual(answer, { type: "decline" });
});
