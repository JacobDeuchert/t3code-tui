/**
 * Re-copies the vendored t3code sources from the pinned commit of a local
 * t3code checkout (env T3CODE_REPO, default: sibling ../t3code).
 *
 * Upgrading: bump PINNED_COMMIT, run `pnpm tsx vendor/t3code/sync.ts`, fix type errors.
 */
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const vendorDir = dirname(fileURLToPath(import.meta.url));
const projectRoot = resolve(vendorDir, "../..");
const t3codeRepo = process.env.T3CODE_REPO ?? resolve(projectRoot, "../t3code");
const commit = readFileSync(join(vendorDir, "PINNED_COMMIT"), "utf8").trim();

type Rewrite = [pattern: RegExp, replacement: string];

/** Shared: contracts use `./x.ts` extension imports; we emit with tsc, so use `.js`. */
const tsExtensionImports: Rewrite = [/(from\s+"\.[^"]+)\.ts"/g, '$1.js"'];

/** Package imports become relative imports into the vendored tree. */
const packageImports = (depth: string): Rewrite[] => [
  [/from\s+"@t3tools\/contracts"/g, `from "${depth}contracts/index.js"`],
  [/from\s+"@t3tools\/shared\/([\w-]+)"/g, `from "${depth}shared/$1.js"`],
];

// Transitive closure of what src/net imports (orchestrationV2 drags in most of these).
const contracts = [
  "assistantCitations",
  "auth",
  "baseSchemas",
  "chatAttachment",
  "checkpointDiff",
  "composerContext",
  "browserProfile",
  "preview",
  "environment",
  "guestShare",
  "issue",
  "model",
  "modelSelection",
  "orchestrationDispatch",
  "orchestrationProject",
  "orchestrationV2",
  "orchestrationV2IdTable",
  "project",
  "providerInstance",
  "providerPolicy",
  "providerRuntime",
  "providerUsageLimits",
  "pullRequest",
  "secretReference",
  "secretRequest",
  "sourceControl",
  "threadSearch",
  "threadPullRequest",
  "threadTags",
  "threadTitle",
  "usageLimitSourceId",
  "vcs",
];

const files: Array<{ src: string; dest: string; rewrites: Rewrite[]; commit?: string }> = [
  ...contracts.map((name) => ({
    src: `packages/contracts/src/${name}.ts`,
    dest: `contracts/${name}.ts`,
    rewrites: [tsExtensionImports],
  })),
  ...[
    "orchestrationV2DedupedBodies",
    "orchestrationV2PendingBackgroundWork",
    "orchestrationV2Timeline",
    "t3McpToolPresentation",
  ].map((name) => ({
    src: `packages/shared/src/${name}.ts`,
    dest: `shared/${name}.ts`,
    rewrites: [tsExtensionImports, ...packageImports("../")],
  })),
  {
    src: "packages/client-runtime/src/device/hubAccess.ts",
    dest: "client-runtime/hubAccess.ts",
    rewrites: [],
  },
  {
    src: "packages/client-runtime/src/preview/serverBrowserStream.ts",
    dest: "client-runtime/serverBrowserStream.ts",
    // Ahead of the pin for setFrameCap; drop this once PINNED_COMMIT includes it.
    commit: "3564dca404f",
    // The standalone viewer has no package loader, translations or Effect runtime.
    rewrites: [
      [/\.\.\/device\/hubAccess\.ts/, "./hubAccess.js"],
      [/import \{\n  PREVIEW_STREAM[\s\S]*?export const PREVIEW_STREAM_BASE_PATH/, `import type { PreviewStreamHostSetup, PreviewViewportSetting } from "../contracts/preview.js";
const PREVIEW_STREAM_HOST_SETUP_CLOSE_CODE = 4503;
const PREVIEW_STREAM_UNAVAILABLE_CLOSE_CODE = 4500;

export const PREVIEW_STREAM_BASE_PATH`],
      [/export const previewStreamControlLabel[\s\S]*?(?=const isPreviewStreamDialog)/, ""],
      [/export const previewStreamHostSetupMessage[\s\S]*/, ""],
    ],
  },
  ...["orchestrationV2Projection", "shellReducer"].map((name) => ({
    src: `packages/client-runtime/src/state/${name}.ts`,
    dest: `client-runtime/${name}.ts`,
    rewrites: [tsExtensionImports, ...packageImports("../")],
  })),
];

for (const file of files) {
  const fileCommit = file.commit ?? commit;
  let content = execFileSync("git", ["-C", t3codeRepo, "show", `${fileCommit}:${file.src}`], {
    encoding: "utf8",
    maxBuffer: 16 * 1024 * 1024,
  });
  for (const [pattern, replacement] of file.rewrites) {
    content = content.replace(pattern, replacement);
  }
  const header =
    `// Vendored from t3code ${fileCommit.slice(0, 12)} — ${file.src}\n` +
    `// (MIT) https://github.com/pingdotgg/t3code — do not edit; run vendor/t3code/sync.ts\n\n`;
  const dest = join(vendorDir, file.dest);
  mkdirSync(dirname(dest), { recursive: true });
  writeFileSync(dest, header + content);
  console.log(`synced ${file.dest}`);
}
