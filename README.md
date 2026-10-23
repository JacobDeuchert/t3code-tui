# t3code-tui

A terminal client for a [t3code](https://github.com/pingdotgg/t3code) server. One process = one
thread; session/pane management belongs to [herdr](https://herdr.dev). See `PLAN.md` for the
full design.

**Status: prototype.** Single-thread viewer + prompt against a local `t3 serve`.

## Setup

```sh
pnpm install
mkdir -p ~/.config/t3code-tui
t3 auth session issue --label t3code-tui --token-only > ~/.config/t3code-tui/token
chmod 600 ~/.config/t3code-tui/token
```

Token gotcha: sessions are signed with a per-data-dir key. If your server runs with
`--base-dir` (e.g. a Home Manager service), pass the **same** `--base-dir` to
`t3 auth session issue` — the CLI defaults to `~/.t3`, and a token minted there is
`invalid_credential` to a server using another data dir.

## Usage

```sh
pnpm dev                  # t3t — draft a new thread in this directory's project
pnpm dev -- -c            # t3t --continue — resume the latest thread for this directory
pnpm dev -- --instance claude-code --model claude-opus-5   # explicit harness+model
pnpm dev -- --server http://localhost:3773                 # server override (env: T3T_SERVER)
pnpm dev -- --demo        # UI playground, no server needed
```

Keys: `Enter` send · `Esc` interrupt turn · `Ctrl+C` clear prompt · `Ctrl+C Ctrl+C` quit
(pure detach — the agent keeps running server-side; `t3t -c` to reattach).

## Floating panels (herdr)

Keys in the TUI can open a herdr **plugin pane** — with `placement = "popup"` that is a
session-modal terminal float that owns all input (Escape included), leaves the tiled layout
alone, and closes when its command exits. Ideal for lazygit or an editor over the running
thread; the agent keeps streaming underneath.

Link the example plugin (or copy it and edit the commands):

```sh
herdr plugin link "$PWD/examples/herdr-plugin"
herdr plugin list
```

Then bind keys in `~/.config/t3code-tui/config.toml`:

```toml
[[panels]]
key = "ctrl+g"              # modifier chord — plain keys belong to the prompt
plugin = "local.t3t-panels"
entrypoint = "lazygit"
placement = "popup"         # optional; the manifest's placement otherwise
width = "90%"               # optional; cells (number) or percentage (string)
height = "90%"
label = "lazygit"           # optional; shown in the startup hint

[[panels]]
key = "ctrl+e"
plugin = "local.t3t-panels"
entrypoint = "editor"
```

The TUI passes its own cwd on every open, so panels start where the thread works. Outside
herdr the keys are not bound and a note says so. Pick chords herdr itself does not intercept —
it sees keys before the pane does.

## Development

```sh
pnpm typecheck
pnpm test
pnpm tsx vendor/t3code/sync.ts   # re-vendor from the pinned t3code commit
```

Layout: `src/cli/` args+config · `src/net/` Effect-quarantined server connection ·
`src/ui/` pi-tui components (no Effect) · `vendor/t3code/` synced upstream slice.
