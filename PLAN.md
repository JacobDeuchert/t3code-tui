# t3code-tui — v1 Plan

A terminal client for the [t3code](https://github.com/pingdotgg/t3code) server. t3code is a
metaharness that orchestrates coding agents (Claude Code, Codex, Cursor, OpenCode, Grok, …) but
only ships GUI clients (web, desktop, mobile). This project adds a TUI so the whole workflow can
stay in the terminal, alongside nvim and [herdr](https://herdr.dev).

Status: **planning agreed 2026-08-15 (revised same day after external design review), no
implementation yet.**

## Positioning

- Personal tool first, published publicly (MIT). No community obligations yet, but every choice
  keeps the "community client" door open: the TUI talks to the server **only** through t3code's
  public typed API, never private internals or the database.
- Prior-art check (2026-08-15): the niche is empty. The closest project,
  [t1code](https://github.com/maria-rcks/t1code) (MIT, 509★), vendored the *entire* t3code
  monorepo and grafted an OpenTUI app onto its own bundled server — it cannot client a stock
  server and has been dormant since June 2026. [t3code-cli](https://github.com/MajesteitBart/t3code-cli)
  is a one-shot prompt handover, not interactive. No official TUI exists or is announced; upstream
  is moving toward first-class detached clients (client-only backend mode, pairing PRs), which
  helps us. Both prior projects are MIT and usable as references.

## Core model

**One TUI process = one t3code thread.** herdr owns panes and session lifecycle ("never hunt for
the stuck one"); the TUI is what runs inside a pane. No thread picker, no multi-pane UI, no
session management inside the TUI.

Concurrent attachment is **allowed**: multiple `t3t` processes (or the web app) on the same
thread all fold the same event stream and may all send prompts. No locking — the server's
event-sourced model makes concurrent viewers safe by construction. A read-only mode is a
possible v1.1 addition if this ever bites.

## CLI contract (bin: `t3t`)

Modeled on existing agent CLIs (claude/codex):

- `t3t` — starts a **draft** for a new thread in the current directory's project. The thread is
  **not created until the first prompt is sent** (see "Thread creation" below). If the project
  doesn't exist on the server, it is created from the cwd first.
- `t3t -c` / `--continue` — resume the most recent thread for this directory. "Most recent"
  mirrors upstream's sort rule (`threadSort.ts`, reimplemented in `src/net/logic.ts`): latest user
  message (with timestamp fallbacks), **archived threads excluded**, ID tie-breaker. Snoozed/settled/errored/empty
  threads stay eligible.
- `t3t --agent <driver> --model <model>` — bypass the picker. Resolves the driver name to a
  provider **`instanceId`** (the only stable routing key); errors if multiple configured
  instances share the driver and no instance is specified.
- `t3t --server <url>` — override server (default `http://localhost:3773`, also via config/env).
- `t3t login` — credential bootstrap, **localhost-only in v1**: shells out to
  `t3 auth session issue --token-only` when `t3` is on PATH, otherwise prints the command and
  accepts a pasted token. Remote servers are reachable via `--server` with a manually
  transplanted token, but there is no remote bootstrap/pairing flow in v1.

## New-session picker

On plain `t3t`, show a **favorites-only** harness+model picker (pi-tui `SelectList`), first entry
preselected (Enter-Enter = default). Favorites are an ordered list in the config file; each entry
stores a display label plus the fields `ModelSelection` actually needs: provider **`instanceId`**,
`model`, and optional provider-specific options. Entries are validated against the server's
provider snapshot; dead entries are marked, not fatal. Deliberately **no** full server-side
catalog — favorites keep it from becoming a 500-model select. Skipped on `--continue`, explicit
flags, or a single configured favorite.

## Stack

| Layer | Choice | Why |
|---|---|---|
| UI | [`@earendil-works/pi-tui`](https://github.com/earendil-works/pi) | Native-scrollback rendering (history lands in herdr/tmux copy-mode and survives exit), differential flicker-free streaming, built-in `Markdown` + multiline `Editor`, zero native deps, plain imperative TS. |
| Runtime | Node LTS, TypeScript, ESM | pi-tui needs no Bun/FFI; matches t3code's toolchain; trivial Nix packaging. |
| Network | Effect (vendored t3code slice) | t3code is Effect end-to-end; reusing its typed contract is the early-warning system against upstream drift. Effect is **quarantined to `src/net/`** — the UI layer never sees it. |
| Build | plain `tsc` + `tsx` for dev, pnpm | No bundler until there's a reason. |
| Packaging | Nix flake (dev shell + package) | Whole surrounding stack (NixOS, herdr, t3code) is flaked. |

OpenTUI was evaluated and rejected for v1: alt-screen viewport model (history invisible to
copy-mode, gone on exit), Bun-first with a Zig FFI native binary (heavier on Nix), pre-1.0 churn.

## Server integration

Facts verified against the t3code repo (`../t3code`) on 2026-08-15, corrected after review;
**re-verified 2026-10-03 for orchestration V2** (upstream `de34391427`, server 0.0.45):

- **Protocol**: Effect RPC over one WebSocket at `/ws?wsTicket=…&orchestrationProtocol=2` (V2
  servers answer 426 without the protocol param). Contracts under `packages/contracts/src/`
  (`orchestrationV2.ts` is the core).
- **Thread creation (lazy bootstrap)**: like the official web client, the first prompt of a new
  session goes through the `orchestration.launchThread` RPC with `initialMessage` — thread + run
  are created atomically. Later prompts are `message.dispatch` commands (`deliveryIntent: auto`
  lets the server steer/queue mid-run). Until then the TUI is in local draft mode (picker done, nothing on the
  server). `subscribeThread` starts only once the thread exists.
- **Subscriptions**: `orchestration.subscribeShell` stays open for the whole process lifetime —
  its thread summaries carry `pendingRuntimeRequest` (→ `blocked`), `activityRunStatus` and
  `activityRunStartedAt` (→ running + timer) and `lastError`. `orchestration.subscribeThread`
  renders the open thread (snapshot + events, `afterSequence` resume).
- **Timeline**: the thread stream is a projection snapshot plus domain events, folded by the
  vendored `orchestrationV2Projection.ts`. Transcript rows are `turnItems` (user/assistant
  messages, `command_execution`, `file_change`, `dynamic_tool`, …) upserted whole by item id, so
  assistant text always replaces. Context usage comes from `providerTurns[].tokenUsage`.
- **Reconnect policy**: reuse upstream's cursor discipline — track `lastSequence`, dedupe on
  overlap, accept replacement snapshots when the server declares the cursor stale, resubscribe on
  reconnect. Command dispatch **reuses the same `commandId` on retry**: the server keeps durable
  command receipts, so an identical retry is idempotent while a fresh UUID would double-send the
  prompt.
- **Auth**: bearer token from `t3 auth session issue --token-only`, stored at
  `~/.config/t3code-tui/` with `0600` perms. Known trade-off: this is an
  **administrative-scoped** credential (includes `access:write`, `relay:write`) — acceptable for
  a personal tool on the owner's machine; a least-privilege token-exchange flow
  (`docs/internals/environment-auth.md`) is deferred to the community version. Connect flow:
  bearer → `POST /api/auth/websocket-ticket` (tickets live ~5 min) → `ws://host/ws?wsTicket=…`.
  Bearer expiry (30 days) surfaces on reconnect, not mid-socket — the error path must
  distinguish **expired credential** ("run `t3t login`") from **server unreachable**.
- **Project auto-creation**: `project.create` (via the `projects.mutate` RPC) needs id/title/workspaceRoot
  (`defaultModelSelection` optional, scripts not accepted at create). Workspace roots are
  normalized and duplicates rejected server-side — on "already exists", refresh the shell and
  reuse the winner's project instead of failing (two panes may race at startup).
- **Server lifecycle**: the TUI **never spawns the server**. It assumes `t3 serve` is running
  (systemd/Home Manager service or a herdr pane) and fails fast with a clear message otherwise.

### Vendoring

`@t3tools/contracts` and `@t3tools/client-runtime` are `private: true` (unpublished) but the
t3code repo is MIT top-level, so we copy — **a deliberately lean slice**, not the whole client
stack (their connection supervisor and generic auth stack drag in `@t3tools/shared` and most of
the monorepo's architecture for no benefit to a single-server local client):

- orchestration schemas + their direct contract dependencies (not the all-method `rpc.ts`, which
  imports terminal/preview/git/review/settings/assets schemas),
- a **TUI-owned small RPC group** declaring only the ~8 methods we call,
- `orchestrationV2Projection` + `shellReducer` (and the `shared/orchestrationV2Timeline` helper),
- a plain ticket-fetch helper for the auth handshake.

Mechanics: `vendor/t3code/` holds the copied sources with attribution; `vendor/t3code/sync.ts`
re-copies from a **pinned t3code commit** (`vendor/t3code/PINNED_COMMIT`); upgrading = bump pin,
run sync, fix type errors. `catalog:` refs are rewritten to concrete versions during sync.
**Effect version must match upstream's pinned beta, including their patch to Effect RPC
internals** (`patches/effect@*.patch`) — the flake/package.json carries both.

## UI / rendering (v1)

- **Messages**: user/assistant markdown via pi-tui `Markdown` (highlighted code blocks),
  streaming deltas appended live into native scrollback.
- **Activities** (tool calls, edits, shell commands): compact one-liners in the flow
  (`⏺ Edit src/foo.ts`). No expand/collapse, no tool-output dumps — the diff is on disk and nvim
  is one pane away.
- **Status line** (above the prompt): provider+model and session state
  (`running / ready / blocked / error`) only. `blocked` is derived from the shell subscription's
  pending-approval/pending-user-input flags so a waiting session is always visible, never
  silently stuck.
- **Thread title**: reported to herdr via `pane.report_metadata` (see herdr section); OSC 0/2 is
  emitted too for plain terminals/tmux, but it does **not** drive herdr pane borders.
- **Prompt**: pi-tui `Editor` (multiline, paste handling, path autocomplete).
- **Keys**: `Esc` interrupts the running run (`run.interrupt`); `Ctrl+C` clears the
  prompt; double `Ctrl+C` quits.
- **Quit = pure detach.** Closing the TUI closes the WebSocket and nothing else — the agent
  keeps working server-side (herdr philosophy). On exit with an active turn, print
  `agent still running — t3t -c to reattach`. To stop work: `Esc` first, or the web app.
- **Approvals & user-input requests**: no response UI in v1 — the owner runs auto-approve.
  Provider *user-input* requests (`thread.user-input.respond`) can still block an auto-approved
  session; v1 makes that visible via `blocked` but answering happens elsewhere (web app).
  Response UI for both is on the community-version list.
- Not rendered in v1: checkpoints, proposed-plan UI, attachments/images, per-activity output.

## herdr integration (v1)

herdr has no t3code integration today — this is the first bridge. Target is the user's own fork,
**`https://github.com/JacobDeuchert/herdr`**, pinned at `51b7064e` (`master`, 2026-08-16); that
fork's `master` is identical to upstream `herdrdev/herdr` master, the only fork-local work being
`fork/copy-mode` (colemak copy-mode remap), which does not touch the socket API. Re-verified
against that commit (2026-08-16):

- **Transport**: newline-delimited JSON requests `{id, method, params}` over herdr's local socket
  (unix socket path from `HERDR_SOCKET_PATH`). herdr injects `HERDR_SOCKET_PATH`, `HERDR_ENV=1`,
  `HERDR_WORKSPACE_ID`, `HERDR_TAB_ID`, and `HERDR_PANE_ID` into managed processes; when absent,
  reporting is a no-op.
- **State reporting**: `pane.report_agent` officially accepts third-party reports —
  `{pane_id, source, agent, state, message?}` with `state ∈ idle | working | blocked | unknown`
  (`src/api/schema/panes.rs:368`, `src/api/schema/common.rs:142`). The `agent` field is a free
  `String`: `normalize_reported_agent_label` (`src/app/api_helpers.rs:194`) maps known labels to
  herdr's canonical ones and otherwise passes the trimmed string through — so `agent: "t3code"`
  with `source: "custom:t3code-tui"` is accepted. The TUI maps t3code session state →
  working/blocked/idle with perfect knowledge, no screen-scraping.
- **Title**: `pane.report_metadata` with `title` puts the thread title on the pane border
  (borders use `border_label`, not the OSC terminal title). Same call also carries
  `display_agent`, per-state `state_labels`, and `tokens` (patch map, `null` clears; ≤16 keys per
  report, ≤32 per pane) if we want richer sidebar rows later.
- ~~Detection-manifest fallback~~ — dropped: not needed given the socket API above (and herdr's
  *built-in* detection set is a closed Rust enum, so a manifest could not add a new agent kind —
  but reported labels are free-form, which is all we need).
- Later: a herdr **plugin** for t3code session management (spawn/manage threads from herdr).

## Configuration

`~/.config/t3code-tui/` — exact schema to be fixed at implementation start, with these
requirements already decided: TOML; explicit precedence **flags > env > config > defaults**;
favorites entries carry `label`, `instanceId`, `model`, optional provider options; token stored
in a separate `0600` file, written atomically; a schema-version field from day one.

## Structure

```
src/cli/   — arg parsing, config, login subcommand
src/net/   — Effect only: connection, auth, subscriptions, reducer glue
src/ui/    — pi-tui components, plain TS (no Effect imports)
vendor/t3code/ — synced upstream sources + sync script + pinned commit
flake.nix
```

## Testing

Light by design; primary testing is manual by the owner. Automated: unit tests for the
state/reducer layer and one pi-tui `VirtualTerminal` smoke test of the render loop. No e2e
harness against a live server in v1.

## Deferred (v1.1 / community version)

- Approval UI (`accept | acceptForSession | decline | cancel`) and user-input response UI —
  required before any community release.
- Least-privilege token exchange + remote-server bootstrap/pairing (v1 is localhost-only login,
  administrative-scoped token accepted knowingly).
- `/model` mid-session switching; full provider×model catalog browsing.
- Activity expand/collapse and tool-output rendering.
- Thread list / interactive picker subcommand (`t3t list`?); read-only attach mode.
- herdr plugin for t3code session management.
- Attachments, checkpoints, proposed-plan rendering; themes; config UI.

## Review log

- 2026-08-15: external design review (Codex) — 15 findings, all resolved: switched to lazy
  `bootstrap.createThread`, defined reconnect/commandId idempotency, moved `blocked` derivation
  to the shell subscription, leaned down the vendoring slice (+ Effect beta pin/patch),
  acknowledged administrative token scope, quit = detach, `instanceId` routing for favorites,
  `pane.report_metadata`/`pane.report_agent` for herdr (manifest fallback dropped), upstream
  `threadSort` rule for `--continue`, shared concurrent control, config schema requirements,
  project-create race handling.
