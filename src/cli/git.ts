import { execFile } from "node:child_process";

function git(cwd: string, args: string[]): Promise<string | undefined> {
  return new Promise((resolve) => {
    execFile("git", args, { cwd, timeout: 2000 }, (err, stdout) =>
      resolve(err ? undefined : stdout.trim() || undefined),
    );
  });
}

/**
 * Current branch of the repo containing `cwd` (also before the first commit);
 * the short commit hash on a detached HEAD; undefined outside a repo or without git.
 */
export async function gitBranch(cwd: string): Promise<string | undefined> {
  return (
    (await git(cwd, ["symbolic-ref", "--short", "-q", "HEAD"])) ??
    (await git(cwd, ["rev-parse", "--short", "HEAD"]))
  );
}
