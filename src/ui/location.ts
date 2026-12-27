export interface ProjectLocation {
  /** Directory name of the project. */
  project: string;
  /** Undefined outside a git repo. */
  branch: string | undefined;
  /** The checkout has uncommitted changes, untracked files included. */
  dirty: boolean;
}

const MAX_PROJECT = 24;
const MAX_BRANCH = 32;

function shorten(text: string, max: number): string {
  const chars = [...text];
  return chars.length > max ? chars.slice(0, max - 1).join("") + "…" : text;
}

/** `project:branch`, each part capped so neither can crowd out the status line. */
export function formatLocation({ project, branch }: Omit<ProjectLocation, "dirty">): string {
  const name = shorten(project, MAX_PROJECT);
  return branch ? `${name}:${shorten(branch, MAX_BRANCH)}` : name;
}
