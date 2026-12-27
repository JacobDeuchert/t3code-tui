import { execFile } from "node:child_process";
import { basename, dirname } from "node:path";
import type { ProjectLocation } from "../ui/location.js";

function git(cwd: string, args: string[]): Promise<string | undefined> {
  return new Promise((resolve) => {
    execFile("git", args, { cwd, timeout: 2000, maxBuffer: 16 * 1024 * 1024 }, (err, stdout) =>
      resolve(err ? undefined : stdout.trim() || undefined),
    );
  });
}

/**
 * Current branch of the repo containing `cwd` (also before the first commit);
 * the short commit hash on a detached HEAD; undefined outside a repo or without git.
 */
async function gitBranch(cwd: string): Promise<string | undefined> {
  return (
    (await git(cwd, ["symbolic-ref", "--short", "-q", "HEAD"])) ??
    (await git(cwd, ["rev-parse", "--short", "HEAD"]))
  );
}

/**
 * Directory name of the project containing `cwd`. A linked worktree reports the
 * main checkout, since its own directory is usually just named after the branch.
 * Outside a repo it is the name of `cwd` itself.
 */
async function projectName(cwd: string): Promise<string> {
  const [commonDir, root] = await Promise.all([
    git(cwd, ["rev-parse", "--path-format=absolute", "--git-common-dir"]),
    git(cwd, ["rev-parse", "--show-toplevel"]),
  ]);
  // Submodules and bare repos keep their git dir elsewhere; use the checkout there.
  const dir = commonDir && basename(commonDir) === ".git" ? dirname(commonDir) : (root ?? cwd);
  return basename(dir) || dir;
}

export async function projectLocation(cwd: string): Promise<ProjectLocation> {
  const [project, branch, changes] = await Promise.all([
    projectName(cwd),
    gitBranch(cwd),
    // Without optional locks, so this never gets in the way of the agent's own git commands.
    git(cwd, ["--no-optional-locks", "status", "--porcelain"]),
  ]);
  return { project, branch, dirty: changes !== undefined };
}
