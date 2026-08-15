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

const files: Array<{ src: string; dest: string; rewrites: Rewrite[] }> = [
  ...["orchestration", "baseSchemas", "model", "environment", "providerInstance", "auth"].map(
    (name) => ({
      src: `packages/contracts/src/${name}.ts`,
      dest: `contracts/${name}.ts`,
      rewrites: [tsExtensionImports],
    }),
  ),
  ...["threadReducer", "shellReducer", "threadSort"].map((name) => ({
    src: `packages/client-runtime/src/state/${name}.ts`,
    dest: `client-runtime/${name}.ts`,
    rewrites: [
      tsExtensionImports,
      [/from\s+"@t3tools\/contracts\/settings"/g, 'from "./settingsTypes.js"'] as Rewrite,
      [/from\s+"@t3tools\/contracts"/g, 'from "../contracts/index.js"'] as Rewrite,
    ],
  })),
];

for (const file of files) {
  let content = execFileSync("git", ["-C", t3codeRepo, "show", `${commit}:${file.src}`], {
    encoding: "utf8",
    maxBuffer: 16 * 1024 * 1024,
  });
  for (const [pattern, replacement] of file.rewrites) {
    content = content.replace(pattern, replacement);
  }
  const header =
    `// Vendored from t3code ${commit.slice(0, 12)} — ${file.src}\n` +
    `// (MIT) https://github.com/pingdotgg/t3code — do not edit; run vendor/t3code/sync.ts\n\n`;
  const dest = join(vendorDir, file.dest);
  mkdirSync(dirname(dest), { recursive: true });
  writeFileSync(dest, header + content);
  console.log(`synced ${file.dest}`);
}
