# t3code-tui

A terminal client for a [T3 Code](https://github.com/pingdotgg/t3code) server. One `t3t` process
shows one thread; panes and sessions are left to [herdr](https://herdr.dev) or your terminal
multiplexer. Quitting only detaches: the agent keeps running on the server.

This is an unofficial personal project and still a prototype. It follows T3 Code's API, so a
server update can break it.

## Requirements

- A running T3 Code server that speaks orchestration protocol 2. `t3t` never starts one itself.
- Node.js 22 or newer and pnpm, or Nix on Linux
- Optional: herdr for forking into panes, agent status, floating panels and browser tabs

## Install

With Nix:

```sh
nix run github:JacobDeuchert/t3code-tui -- --demo       # try the UI, no server needed
nix profile install github:JacobDeuchert/t3code-tui     # installs `t3t`
```

From a checkout:

```sh
pnpm install
pnpm dev -- --demo
```

`scripts/t3t-dev` runs the checkout from any directory without a build. Symlink it onto your
`PATH` as `t3t` to use the commands below.

## Connect to a server

Create a token on the machine running the server:

```sh
mkdir -p ~/.config/t3code-tui
(umask 077; t3 auth session issue --label t3code-tui --token-only > ~/.config/t3code-tui/token)
```

> [!WARNING]
> Anyone with this token can use your T3 Code server as you, including running agents on that
> machine. Keep the file private. Tokens expire after 30 days by default; create a new one the
> same way.

If your server runs with `--base-dir`, pass the **same** `--base-dir` to `t3 auth session issue`.
Tokens are signed per data directory, so the server otherwise rejects them with
`invalid_credential`.

`t3t` connects to `http://localhost:3773`. Use `--server <url>` or `T3T_SERVER` for another one.

## Usage

```sh
t3t                  # draft a new thread in this directory's project
t3t -c               # continue the latest thread for this directory (or start one)
t3t -r               # pick one of this directory's threads
t3t -r <thread-id>   # attach to a thread by id or unique prefix
t3t --instance claudeAgent --model claude-opus-5   # choose provider instance and model
```

`Enter` sends, `Esc` interrupts the turn, `Ctrl+C` clears the prompt and `Ctrl+C Ctrl+C` quits.
`/help` lists all keys and commands, `t3t --help` all flags.

Inside herdr, `Shift+Enter` sends and then focuses the topmost inbox thread with an open pane,
skipping working, snoozed and settled ones; without one, or if sending fails, the focus stays.
This needs the herdr fork's thread list (`focus_next` pane token). Elsewhere `Shift+Enter` adds
a line; `Ctrl+J` does everywhere.

`/usage` shows the server's provider limits and reset times, plus tokens, sessions and estimated
cost across projects for the last 30 local calendar days. Use `/usage 1d` for today, or choose
`7d`, `30d` or `90d`. Grant provider usage access in T3 Code's Usage tab if prompted.

## Skills

The provider's skills for the thread's workspace come from the server (`server.refreshProviders`)
and complete in the prompt: `/` lists them after the built-in commands, `$` lists them anywhere in
the text. A skill is written as `$name`, like in t3code's web composer; the server turns it into the
provider's own invocation (Claude's `/name`). Mentions of known skills are colored in the prompt.

## Suggested next prompt

When the server's **Settings → Threads → Suggest next prompt** is on (the default), a finished
turn leaves a predicted next message dimmed in the empty prompt, for providers that predict one
(Claude, Codex, Pi, ACP agents). Whitespace and `Esc` leave the suggestion visible.
`Tab` or `→` replaces any whitespace with the suggestion so you can edit or send it.
Clearing the prompt brings it back, even after taking it.
It disappears when a new turn starts and isn't offered while viewing a subagent.
Servers without the feature never show one.

## Subagents

The thread's subagents (running ones, and those of the latest turn) are listed below the
status line. `↓` on an empty prompt selects one, `Enter` shows its transcript in place
of the thread's, and `Esc` returns to the main thread. The subagent view is read-only.
`/agents` picks from all subagents of the thread, older turns included.

## Goals

`/goal <objective>` sets a goal the agent keeps working toward over several turns, using the
provider's own goal feature (Codex, Claude, and OpenCode or Antigravity versions that have one).
`/goal clear`, `/goal pause` and `/goal resume` control it (Claude can only clear). The goal, its
status and usage show above the prompt. `/goal` is offered in completion only where the provider
supports it.

## Side chats

`/side <question>` (or `/btw <question>`) asks a side question without touching the thread: the
server starts a hidden side chat that knows the thread's context, and its answer shows in a window
floating over the bottom of the screen while the main thread keeps working above it. The window has
its own prompt for follow-ups; `Ctrl+↑/↓` scrolls it. `Esc` returns to main without stopping the
side chat. A second status line shows when it’s working, needs input, or is ready. `/side` reopens
the last chat; `/side-resume` picks from all of this thread’s side chats.
`Ctrl+C` clears a draft first, otherwise interrupts a running turn or closes an idle window.
During approvals and questions, `Esc` keeps the prompt’s own action; use `Ctrl+C` to return
to main without answering. Needs a server with side chat support and a thread with at least one message.

## Forking

`/fork` forks the thread at its latest stable point into a new, visible thread (`<title> fork`;
the server carries the context over, no messages are copied). Inside herdr the fork opens as
`t3t -r <fork-id>` in a new pane split off the focused pane of the same workspace (the herdr
fork's `pane.run_command` with `workspace_id`); elsewhere the TUI prints that command.

## Images

Pasting the path of a PNG/JPEG/GIF/WebP file (≤10 MiB) attaches it as `[Image #n]`;
delete the marker to drop it. `Ctrl+V` attaches a clipboard image if available,
otherwise it pastes plain text. It reads via `wl-paste` (or `xclip` on X11) on
the machine running the TUI. Use `Ctrl+Shift+V` for your terminal's own paste,
especially over SSH or when a VM clipboard bridge only shares images.
Over SSH, attach with `herdr --remote <host>` from your machine: herdr's
`Ctrl+V` then copies the clipboard image to the host and pastes its path, which the
TUI picks up. (Plain `ssh` + `herdr` on the host can't reach your clipboard.)

## Charts and HTML pages

Pages an agent shows with T3's `html_render` tool appear in the transcript as
a still image. This needs a terminal with Kitty graphics; in herdr, set
`kitty_graphics = true` under `[experimental]`. `T3T_IMAGES=0` turns images off.

The Nix package brings its own headless Chrome for the screenshot; elsewhere t3t
uses the one T3 Code downloads. `T3T_CHROME` names a different one. Pages get no network
access except scripts and fonts from a few public CDNs. Images are cached in
`~/.cache/t3t/html-render`.

## Switching models

`/model` picks from your favorites in `config.toml`, each a provider instance + model + optional
effort:

```toml
[[favorites]]
instance = "claudeAgent"
model = "claude-opus-5"
effort = "high"          # optional; else keeps the current effort if the model has it
label = "Opus high"      # optional; else the server's "Provider / Model"

[[favorites]]
instance = "codex"
model = "gpt-5.5"
```

On a draft the pick is what the thread launches with. On a started thread it applies from your
next prompt on; a prompt sent while a turn runs then queues instead of steering. Switching to
another provider hands the conversation over when the thread supports it (Claude, Codex);
favorites that can't apply in place are marked `new thread`, and picking one starts a new thread
with that model.

New threads start with the first favorite. To start with something else, set a default:

```toml
[defaultModel]
instance = "claudeAgent"
model = "claude-opus-5"
effort = "high"          # optional
label = "Opus high"      # optional
```

`/default-model` picks one of your favorites as the default instead, without editing the config:
the pick applies to the next new thread (and to a draft you haven't sent yet) and is saved to
`~/.local/state/t3code-tui/default-model.toml` (`$XDG_STATE_HOME`), where it outranks
`[defaultModel]` for every later session. Handy when `config.toml` is managed read-only (Nix
home-manager); delete that file to fall back to the config again.

`--instance`/`--model` flags win over all of these; with none configured the project's default
model (then the server's) applies.

## Prompt cache countdown

The status line shows how long the provider's prompt cache stays hot (`cache 4:12`) and turns
to `cache cold` once it expires; `/status` has the details. Claude reports its cache lifetime,
so it works out of the box. For providers that don't (Codex, …), set one in `config.toml`:

```toml
[promptCache]
"gpt-5.5" = "10m"   # model slug
codex-work = "5m"   # provider instance id
codex = 300         # driver kind; plain numbers are seconds
```

The most specific key wins: model, then instance, then driver. Configured or inferred values
show as `cache ~4:12` because they are estimates.

## Agent status (herdr)

Inside herdr (`HERDR_SOCKET_PATH` + `HERDR_PANE_ID` set) the TUI reports its pane as agent
`t3code` via `pane.report_agent`: `working` while a turn runs, `blocked` on a pending approval,
`idle` otherwise (herdr derives `done` itself). Once a thread exists the report carries
`t3t -r <thread-id>` as resume command, so herdr can reopen the thread after a restart. On quit
the pane is released back to herdr's own detection.

## Browser tabs

T3 runs browser tabs in the background. The status line shows `/browser N`
for the current thread (or the subagent you are viewing). Press **Alt+P** or
run `/browser` to watch a tab in a split to the right. With several tabs, pick one by title or URL.
With a compatible herdr link router, Ctrl-clicking a routed web link attaches
to the exact URL or the only tab on that origin in this pane's thread. It
never navigates the tab. Unmatched or ambiguous links open as usual.
**Take control** forwards mouse and keyboard input to that same tab;
**Release control** hands it back. Close the split to detach without closing
the tab. An agent can still close its own tabs.

Requires a T3 server with agent browser access and working headless Chrome,
plus a herdr plugin with the id `local.link-router` on the same machine as t3t.
That plugin is **not included here**: its `web` pane has to open the URL in
`LINK_URL` in a terminal browser that runs JavaScript.

Only attaching starts a viewer. A temporary loopback page exchanges a
single-use link for a short-lived T3 media ticket; the T3 bearer token stays
in t3t. Reopen `/browser` if the connection expires.

## Floating panels (herdr)

Keys in the TUI can open a herdr **plugin pane**. The example plugin uses
`placement = "overlay"`: a real pane zoomed over the thread that leaves the tiled layout
alone, closes when its command exits and gives focus back. Ideal for lazygit or an editor
over the running thread; the agent keeps streaming underneath. `popup` (a session-modal
float) also works, but it takes every key, herdr's prefix included, so herdr keys cannot
close or leave it.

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
placement = "overlay"       # optional; the manifest's placement otherwise
# width = "90%"             # popup only; cells (number) or percentage (string)
# height = "90%"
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
```

- `src/cli/`: arguments and config
- `src/net/`: server connection, the only place that uses Effect
- `src/ui/`: [pi-tui](https://github.com/earendil-works/pi) components
- `vendor/t3code/`: the parts of T3 Code's API and client code that `t3t` uses

To update the vendored code, put an upstream commit in `vendor/t3code/PINNED_COMMIT`, run
`pnpm tsx vendor/t3code/sync.ts` and fix any type errors. The script reads a local T3 Code
checkout at `../t3code`, or wherever `T3CODE_REPO` points.

## License

[MIT](LICENSE). The code in `vendor/t3code/` comes from T3 Code, also under the
[MIT license](vendor/t3code/LICENSE).
