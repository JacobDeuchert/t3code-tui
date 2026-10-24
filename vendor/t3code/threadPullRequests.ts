// Local shim, NOT synced from t3code. Upstream packages/client-runtime/src/threadPullRequests.ts
// builds these helpers from the source-control forge registry (canonical host/repo keys per
// forge). The TUI never renders pull requests, so a structural key comparison is enough here;
// a missed update only leaves a PR link stale in state nobody reads.

import type { ThreadPullRequestLink } from "./contracts/threadPullRequest.js";

interface ThreadWithPullRequests {
  readonly pullRequests?: ReadonlyArray<ThreadPullRequestLink> | undefined;
}

function keyOf(link: ThreadPullRequestLink): string {
  return `${link.host.trim().toLowerCase()}/${link.repository.trim().toLowerCase()}#${link.number}`;
}

export function applyThreadPullRequestLinkUpdate<T extends ThreadWithPullRequests>(
  thread: T,
  updated: ThreadPullRequestLink,
): T {
  return {
    ...thread,
    pullRequests: (thread.pullRequests ?? []).map((link) =>
      keyOf(link) === keyOf(updated) ? updated : link,
    ),
  };
}
