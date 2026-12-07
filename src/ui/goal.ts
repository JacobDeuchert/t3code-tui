import type { GoalInfo } from "../net/types.js";
import { formatDuration } from "./subagents.js";
import { colors, dim } from "./theme.js";

const TITLES: Record<GoalInfo["status"], string> = {
  active: "Pursuing goal",
  paused: "Goal paused",
  blocked: "Goal blocked",
  usage_limited: "Goal hit a usage limit",
  budget_limited: "Goal reached its token budget",
  complete: "Goal complete",
};

const OBJECTIVE_MAX = 120;

function formatGoalTokens(tokens: number): string {
  if (tokens < 1_000) return `${tokens}`;
  const thousands = Math.round(tokens / 1_000);
  if (thousands < 1_000) return `${thousands}k`;
  return `${(tokens / 1_000_000).toFixed(1).replace(/\.0$/, "")}m`;
}

/** Title, objective and usage of a goal; mirrors upstream presentProviderGoal. */
export function presentGoal(
  goal: GoalInfo,
  working: boolean,
): { title: string; objective: string; usage: string | undefined } {
  const usage: string[] = [];
  if (goal.tokensUsed !== undefined && goal.tokensUsed > 0) {
    const used = formatGoalTokens(goal.tokensUsed);
    usage.push(
      goal.tokenBudget == null ? `${used} tokens` : `${used} / ${formatGoalTokens(goal.tokenBudget)} tokens`,
    );
  }
  if (goal.timeUsedSeconds !== undefined && goal.timeUsedSeconds >= 60) {
    usage.push(formatDuration(goal.timeUsedSeconds * 1_000));
  }
  if (goal.checks !== undefined && goal.checks > 0) {
    usage.push(goal.checks === 1 ? "1 check" : `${goal.checks} checks`);
  }
  const flat = goal.objective.replace(/\s+/g, " ").trim();
  return {
    // An active goal between turns is set, not being pursued.
    title: goal.status === "active" && !working ? "Goal set" : TITLES[goal.status],
    objective: flat.length > OBJECTIVE_MAX ? `${flat.slice(0, OBJECTIVE_MAX - 1)}…` : flat,
    usage: usage.length > 0 ? usage.join(" · ") : undefined,
  };
}

/** The goal line above the prompt. */
export function formatGoalLine(goal: GoalInfo, working: boolean): string {
  const { title, objective, usage } = presentGoal(goal, working);
  const tone =
    goal.status === "active"
      ? colors.accent
      : goal.status === "complete" || goal.status === "paused"
        ? dim
        : colors.warn;
  return tone(`◎ ${title}`) + dim(": ") + objective + (usage ? dim(`  ·  ${usage}`) : "");
}
