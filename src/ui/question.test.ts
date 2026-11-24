import assert from "node:assert/strict";
import test from "node:test";
import type { QuestionAnswers, QuestionRequest } from "../net/types.js";
import { QuestionPrompt } from "./question.js";

const request = (dismissible = false): QuestionRequest => ({
  kind: "question",
  requestId: "q1",
  dismissible,
  questions: [
    {
      id: "registry",
      header: "Registry",
      question: "Where?",
      options: [{ label: "Gitea", description: "private" }, { label: "npm", description: "public", value: "npmjs" }],
      multiSelect: false,
      allowCustomAnswer: true,
    },
    {
      id: "steps",
      header: "Steps",
      question: "What else?",
      options: [{ label: "Tag", description: "" }, { label: "Changelog", description: "" }],
      multiSelect: true,
      allowCustomAnswer: false,
    },
  ],
});

test("QuestionPrompt answers each question, multi-select via toggles", () => {
  let answers: QuestionAnswers | undefined;
  const prompt = new QuestionPrompt(request(), (a) => (answers = a), () => assert.fail("not dismissible"));
  prompt.handleInput("2");
  prompt.handleInput("2");
  prompt.handleInput("1");
  prompt.handleInput("\t");
  assert.deepEqual(answers, { registry: "npmjs", steps: ["Tag", "Changelog"] });
});

test("QuestionPrompt takes a typed answer and Esc steps back or dismisses", () => {
  let answers: QuestionAnswers | undefined;
  let dismissed = false;
  const prompt = new QuestionPrompt(request(true), (a) => (answers = a), () => (dismissed = true));
  prompt.handleInput("3");
  for (const ch of "verdaccio") prompt.handleInput(ch);
  prompt.handleInput("\r");
  prompt.handleInput("\x1b");
  assert.equal(dismissed, false, "Esc on question 2 goes back");
  prompt.handleInput("1");
  prompt.handleInput("1");
  prompt.handleInput("\t");
  assert.deepEqual(answers, { registry: "Gitea", steps: ["Tag"] });
  const first = new QuestionPrompt(request(true), () => undefined, () => (dismissed = true));
  first.handleInput("\x1b");
  assert.equal(dismissed, true);
});
