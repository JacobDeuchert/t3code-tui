import { homedir } from "node:os";
import { parseArgs } from "node:util";
import { FocusDwell } from "../ui/dwell.js";
import { App } from "../ui/app.js";
import { usageInfo } from "../ui/usage.js";
import { helpInfo } from "../ui/help.js";
import { colors } from "../ui/theme.js";
import {
  loadDefaultModel,
  saveDefaultModel,
  loadFavorites,
  loadPanelBindings,
  loadPromptCacheTtls,
  loadToken,
  resolveServerUrl,
  type PanelBinding,
} from "./config.js";
import { runDemo } from "./demo.js";
import type {
  Favorite,
  ModelChoice,
  PromptCacheTtlLookup,
  PromptImage,
  Session,
  SubagentInfo,
  ThreadState,
} from "../net/types.js";
import { matchEffort } from "../net/logic.js";
import { connect, settleThread } from "../net/session.js";
import { openBrowser } from "../net/browser.js";
import { listenForBrowserLinks } from "../net/browserLinks.js";
import { HerdrClient, type HerdrAgentState } from "../net/herdr.js";
import { projectLocation } from "./git.js";
import { formatWake, parseSnooze } from "../ui/snooze.js";
import { parsePermissionMode, permissionLabel, PERMISSION_OPTIONS } from "../ui/permission.js";

const HELP = `t3code-tui — terminal client for a t3code server (bin: t3t)

usage:
  t3t                 start a draft for a new thread in this directory's project
  t3t -c, --continue  resume the most recent thread for this directory (new if none)
  t3t -r, --resume    pick one of this directory's threads to attach to
  t3t -r <thread-id>  attach to a thread by id (or unique prefix), any project
  t3t --settle <thread-id>  settle this exact thread and exit after confirmation
  t3t --instance <id> --model <m> [--label <l>]   pick harness+model explicitly
  t3t --effort <level>  reasoning effort for the next prompt (e.g. low, medium, high)
  t3t --server <url>  server override (default http://localhost:3773, env T3T_SERVER)
  t3t --demo          UI playground without a server

commands: /resume switch to another thread in this folder · /new start a new thread
          /new-settle settle this thread and start a new one
          /model switch to a [[favorites]] model · /status show connection, thread, model and keys
          /usage [1d | 7d | 30d | 90d] show server limits, tokens and cost
          /default-model pick the model new threads start with (kept across sessions)
          /permission [ask|edits|auto|full] set the permission mode
          /effort [level] set the reasoning effort (picker without a level)
          /side <question> (or /btw) ask in a side chat window · /side reopens it
          /browser or Alt+P attach to a server browser tab
          /fork fork this thread into a new herdr pane (same workspace)

keys: Enter send · Esc interrupt turn · Ctrl+C clear prompt
      Ctrl+S stash the prompt (it returns after the next prompt or command)
      approvals/questions: 1-9 or ↑↓ Enter to answer · Esc deny
      secrets: type or paste, Enter save · Esc decline (values never enter the thread)
      Ctrl+C Ctrl+C / Ctrl+D quit (detach)
      plus any [[panels]] keys from config.toml (herdr floating panels)`;

function stateFromNet(state: ThreadState): Parameters<App["setState"]>[0] {
  return state;
}

/** Quote `arg` for a POSIX shell line unless it is plainly safe. */
function shellQuote(arg: string): string {
  return /^[\w@%+=:,./-]+$/.test(arg) ? arg : `'${arg.replaceAll("'", `'\\''`)}'`;
}

function herdrStateFromNet(state: ThreadState): HerdrAgentState {
  switch (state) {
    case "running":
      return "working";
    case "blocked":
      return "blocked";
    case "ready":
    case "error":
      return "idle";
    case "disconnected":
      return "unknown";
  }
}

export async function main(): Promise<void> {
  // `pnpm run dev -- -c` forwards the `--` separator itself; drop it so the
  // flags after it still parse as flags.
  const args = process.argv.slice(2).filter((token, index, all) => {
    return !(token === "--" && all.indexOf("--") === index);
  });
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: {
      continue: { type: "boolean", short: "c", default: false },
      resume: { type: "boolean", short: "r", default: false },
      settle: { type: "string" },
      instance: { type: "string" },
      model: { type: "string" },
      label: { type: "string" },
      effort: { type: "string" },
      server: { type: "string" },
      demo: { type: "boolean", default: false },
      help: { type: "boolean", short: "h", default: false },
    },
  });

  if (values.help) {
    console.log(HELP);
    return;
  }

  // `-r` takes an optional thread id; parseArgs can't express that, so it is the positional.
  if (values.settle !== undefined) {
    if (!values.settle.trim() || positionals.length || values.resume || values.continue || values.demo) {
      console.error("--settle requires an exact thread id and cannot be combined with attach or demo mode");
      process.exitCode = 1;
      return;
    }
    try {
      await settleThread(resolveServerUrl(values.server), loadToken(), values.settle);
    } catch {
      console.error("Thread settlement was not confirmed; check the server connection and operate credential.");
      process.exitCode = 1;
    }
    return;
  }

  const resumeThreadId = values.resume ? positionals.shift() : undefined;
  if (values.resume && values.continue) {
    console.error(`--resume and --continue are mutually exclusive\n\n${HELP}`);
    process.exitCode = 1;
    return;
  }
  if (positionals.length > 0) {
    console.error(`unknown argument: ${positionals[0]}\n\n${HELP}`);
    process.exitCode = 1;
    return;
  }

  if (values.demo) {
    runDemo();
    return;
  }

  let token: string;
  try {
    token = loadToken();
  } catch (err) {
    console.error(String(err instanceof Error ? err.message : err));
    process.exitCode = 1;
    return;
  }

  let modelChoice: ModelChoice | undefined;
  let effort = values.effort;
  if (values.instance && values.model) {
    modelChoice = {
      instanceId: values.instance,
      model: values.model,
      label: values.label ?? `${values.instance} / ${values.model}`,
    };
  } else {
    try {
      const configured = loadDefaultModel();
      if (configured) {
        const { effort: configuredEffort, ...choice } = configured;
        modelChoice = choice;
        effort ??= configuredEffort;
      }
    } catch (err) {
      console.error(String(err instanceof Error ? err.message : err));
      process.exitCode = 1;
      return;
    }
  }

  /** Marked in the `/default-model` picker; follows its picks. */
  let savedDefault: { instanceId: string; model: string; effort: string | undefined } | undefined =
    modelChoice && { instanceId: modelChoice.instanceId, model: modelChoice.model, effort };

  let panels: PanelBinding[];
  let promptCacheTtl: PromptCacheTtlLookup;
  let favorites: Favorite[];
  try {
    panels = loadPanelBindings();
    promptCacheTtl = loadPromptCacheTtls();
    favorites = loadFavorites();
  } catch (err) {
    console.error(String(err instanceof Error ? err.message : err));
    process.exitCode = 1;
    return;
  }

  let session: Session | undefined;
  const focus = new FocusDwell(() => session?.viewingChanged());
  let activeTurn = false;
  const herdr = new HerdrClient();
  // Action ids are just the key strings; the binding carries the rest.
  let herdrState: HerdrAgentState = "idle";
  let reportedThread: string | undefined;
  // Tell herdr what this pane is doing; once a thread exists, also how to
  // reopen it (`t3t -r <id>`) when herdr restores the pane after a restart.
  // A draft (no thread yet) is worth keeping once a prompt is typed or sent;
  // herdr closes untouched drafts when the next thread opens. The flag rides
  // on the pane, so a thread clears it and /new starts untouched again.
  let promptHasText = false;
  let promptSent = false;
  const reportDraftPrompt = () => {
    const thread = session ? session.currentThread()?.id : resumeThreadId;
    if (thread) promptSent = false;
    void herdr.reportDraftPrompt(!thread && (promptHasText || promptSent));
  };
  /** How to start t3t on `threadId` (herdr resume command, /fork pane). */
  const attachArgv = (threadId: string) => [
    "t3t",
    ...(values.server ? ["--server", values.server] : []),
    "-r",
    threadId,
  ];
  const reportToHerdr = (state: HerdrAgentState = herdrState) => {
    herdrState = state;
    reportDraftPrompt();
    // Before the first connection only `-r <id>` names the thread; report it
    // anyway so herdr knows the pane even while the server is still down.
    const threadId = session ? session.currentThread()?.id : resumeThreadId;
    // A report without resume_argv preserves the previous one in herdr.
    // Release it first when /new returns this pane to a draft. HerdrClient
    // serializes release and report, including rapid thread switches.
    if (reportedThread && !threadId) void herdr.releaseAgent();
    reportedThread = threadId;
    const resumeArgv = threadId ? attachArgv(threadId) : undefined;
    void herdr.reportAgent(state, resumeArgv);
  };
  const panelsByKey = new Map<string, PanelBinding>(panels.map((panel) => [panel.key, panel]));

  const quit = () => {
    void (async () => {
      app.stop();
      // Quit must never hang on a wedged socket teardown.
      await Promise.race([
        Promise.all([session?.close(), herdr.releaseAgent()]),
        new Promise((resolve) => setTimeout(resolve, 2000)),
      ]);
      if (activeTurn) {
        console.log("agent still running — `t3t -c` to reattach");
      }
      process.exit(0);
    })();
  };

  /** Show a subagent's transcript, or (undefined) the main thread's again. */
  const viewThread = (subagent: SubagentInfo | undefined) => {
    if (!session) return;
    app.resetTranscript(subagent);
    session.viewSubagent(subagent?.threadId);
  };

  /** Resolves to whether the server took the prompt. */
  const submit = async (text: string, images: PromptImage[]): Promise<boolean> => {
    app.addUserMessage(text);
    // Keeps the draft while its first prompt creates the thread.
    promptSent = true;
    reportDraftPrompt();
    return (await session?.sendPrompt(text, images)) ?? false;
  };

  const app = new App({
    sideChat: {
      onSubmit: (text) => session?.sendSidePrompt(text),
      onInterrupt: () => session?.interruptSideChat(),
      onClose: () => session?.closeSideChat(),
      onApprovalDecision: (requestId, decision) => session?.respondToApproval(requestId, decision, true),
      onQuestionAnswer: (requestId, answers) => session?.answerQuestion(requestId, answers, true),
      onQuestionDismiss: (requestId) => session?.dismissQuestion(requestId, true),
    },
    onSubmit: (text, images) => void submit(text, images),
    ...(herdr.canFocusNextThread
      ? {
          // A prompt that failed to send keeps the user here, with the error.
          onSubmitAndNext: (text: string, images: PromptImage[]) =>
            void submit(text, images).then((sent) => (sent ? herdr.focusNextThread() : undefined)),
        }
      : {}),
    onInterrupt: () => session?.interrupt(),
    onCommand: ({ name, arg }) => {
      if (name === "status") {
        showStatus();
        return;
      }
      if (name === "help") {
        app.showWelcome(helpInfo());
        return;
      }
      const current = session;
      if (!current) {
        app.addNote(`/${name} is available once connected`);
        return;
      }
      switch (name) {
        case "usage": {
          const match = /^(1|7|30|90)d?$/.exec(arg ?? "30");
          if (!match) {
            app.addNote("use /usage [1d | 7d | 30d | 90d]");
            return;
          }
          const days = Number(match[1]);
          void current.getUsage(days)
            .then((snapshot) => app.showWelcome(usageInfo(snapshot, days)))
            .catch((error: unknown) => {
              app.addErrorNote(`usage: ${error instanceof Error ? error.message : String(error)}`);
            });
          return;
        }
        case "resume": {
          const candidates = current.listThreads();
          if (candidates.length === 0) {
            app.addNote("no other threads in this folder");
            return;
          }
          void app.pickThread(candidates).then((id) => {
            if (!id) return;
            app.resetTranscript();
            current.switchThread(id);
          });
          return;
        }
        case "browser": {
          if (!herdr.available) {
            app.addNote("browser viewing requires herdr and the local.link-router web pane");
            return;
          }
          void app.pickBrowserTab().then(async (tab) => {
            if (tab) await openBrowser(herdr, serverUrl, token, tab);
          }).catch((error: unknown) => {
            app.addErrorNote(`browser: ${error instanceof Error ? error.message : String(error)}`);
          });
          return;
        }
        case "agents": {
          const rows = current.allSubagents();
          if (rows.length === 0) {
            app.addNote("this thread has no subagents to view");
            return;
          }
          void app.pickSubagent(rows).then((row) => row && viewThread(row));
          return;
        }
        case "side":
        case "btw": {
          const unavailable = current.sideChatUnavailable();
          if (unavailable) {
            app.addNote(`no side chat: ${unavailable}`);
            return;
          }
          if (arg === undefined) {
            if (current.reopenSideChat()) app.openSideChat();
            else app.addNote(`no side chat yet — ask one with /${name} <question>`);
            return;
          }
          app.openSideChat(arg);
          current.startSideChat(arg);
          return;
        }
        case "side-resume": {
          const unavailable = current.sideChatUnavailable();
          if (unavailable) {
            app.addNote(`no side chat: ${unavailable}`);
            return;
          }
          const candidates = current.listSideChats();
          if (candidates.length === 0) {
            app.addNote("no side chats yet — ask one with /side <question>");
            return;
          }
          void app.pickSideChat(candidates).then((id) => {
            if (!id) return;
            // A fresh window: the open one shows another side chat's transcript.
            app.closeSideChat();
            if (current.reopenSideChat(id)) app.openSideChat();
          });
          return;
        }
        case "fork": {
          if (!current.hasThread()) {
            app.addNote("nothing to fork yet — send a prompt first");
            return;
          }
          void current
            .forkThread()
            .then(async (id) => {
              const command = attachArgv(id).map(shellQuote).join(" ");
              if (!herdr.canRunInWorkspace) {
                app.addNote(`forked — open it with ${command}`);
                return;
              }
              await herdr.runCommandInWorkspace(command);
              app.addNote("forked into a new pane");
            })
            .catch((err: unknown) => {
              app.addErrorNote(`fork: ${err instanceof Error ? err.message : String(err)}`);
            });
          return;
        }
        case "copy-id": {
          const thread = current.currentThread();
          if (!thread) {
            app.addNote("no thread yet — send a prompt first");
            return;
          }
          void app.copyToClipboard(thread.id).then(() => app.addNote(`copied thread ID ${thread.id}`));
          return;
        }
        case "settle":
          if (!current.hasThread()) {
            app.addNote("no thread yet — nothing to settle");
            return;
          }
          current.settle();
          app.addNote("settled this thread");
          return;
        case "snooze": {
          if (!current.hasThread()) {
            app.addNote("no thread yet — nothing to snooze");
            return;
          }
          const snooze = (until: Date) => {
            current.snooze(until);
            app.addNote(`snoozed until ${formatWake(until)}`);
          };
          if (arg !== undefined) {
            const until = parseSnooze(arg);
            if (until) snooze(until);
            else app.addNote(`can't read "${arg}" — try 30m, 2h, 1d, 18:00, tomorrow or monday`);
            return;
          }
          void app.pickSnooze().then((until) => until && snooze(until));
          return;
        }
        case "new":
          app.resetTranscript();
          current.newThread();
          app.setTitle("t3code-tui");
          showBanner();
          return;
        case "new-settle": {
          const settled = current.hasThread();
          if (settled) current.settle();
          app.resetTranscript();
          current.newThread();
          app.setTitle("t3code-tui");
          showBanner();
          if (settled) app.addNote("previous thread settled");
          return;
        }
        case "permission": {
          const apply = (mode: string) => {
            const known = parsePermissionMode(mode);
            if (!known) {
              const names = PERMISSION_OPTIONS.map((option) => option.aliases[0] ?? option.mode);
              app.addNote(`unknown permission mode "${mode}" — try ${names.join(", ")}`);
              return;
            }
            if (known === current.permissionMode()) {
              app.addNote(`permission mode is already ${permissionLabel(known)}`);
              return;
            }
            current.setPermissionMode(known);
            app.addNote(
              current.hasThread()
                ? `permission mode: ${permissionLabel(known)}`
                : `permission mode: ${permissionLabel(known)} (applies when the thread starts)`,
            );
          };
          if (arg !== undefined) apply(arg);
          else void app.pickPermission(current.permissionMode()).then((mode) => mode && apply(mode));
          return;
        }
        case "effort": {
          const effort = current.effort();
          if (!effort) {
            app.addNote("this model has no effort setting");
            return;
          }
          const apply = (value: string) => {
            if (value === effort.value) {
              app.addNote(`effort is already ${value}`);
              return;
            }
            current.setEffort(value);
            app.addNote(`effort: ${value} from your next prompt on`);
          };
          if (arg === undefined) {
            void app.pickEffort(effort).then((value) => value && apply(value));
            return;
          }
          const value = matchEffort(effort, arg);
          if (value) apply(value);
          else app.addNote(`unknown effort "${arg}" — try ${effort.choices.join(", ")}`);
          return;
        }
        case "default-model": {
          if (favorites.length === 0) {
            app.addNote("no models to pick — add [[favorites]] to ~/.config/t3code-tui/config.toml");
            return;
          }
          const candidates = current.modelCandidates(favorites).map(({ needsNewThread: _, ...candidate }) => ({
            ...candidate,
            current:
              savedDefault !== undefined &&
              candidate.favorite.instanceId === savedDefault.instanceId &&
              candidate.favorite.model === savedDefault.model &&
              candidate.favorite.effort === savedDefault.effort,
          }));
          void app.pickModel(candidates, "Default model for new threads").then((candidate) => {
            if (!candidate || candidate.current) return;
            if (candidate.unavailable) {
              app.addNote(`can't use ${candidate.label}: ${candidate.unavailable}`);
              return;
            }
            const choice = current.setDefaultModel(candidate.favorite);
            if (!choice) {
              app.addNote("models are not loaded yet");
              return;
            }
            const effort = candidate.favorite.effort;
            try {
              saveDefaultModel({ ...choice, ...(effort ? { effort } : {}) });
            } catch (err) {
              app.addNote(`couldn't save the default model: ${err instanceof Error ? err.message : err}`);
              return;
            }
            savedDefault = { instanceId: choice.instanceId, model: choice.model, effort };
            app.addNote(`default model: ${candidate.label} for new threads, also in future sessions`);
            if (!current.hasThread()) current.setModel(candidate.favorite);
          });
          return;
        }
        case "model": {
          if (favorites.length === 0) {
            app.addNote("no models to pick — add [[favorites]] to ~/.config/t3code-tui/config.toml");
            return;
          }
          void app.pickModel(current.modelCandidates(favorites)).then((candidate) => {
            if (!candidate || candidate.current) return;
            if (candidate.unavailable) {
              app.addNote(`can't use ${candidate.label}: ${candidate.unavailable}`);
              return;
            }
            if (candidate.needsNewThread) {
              app.resetTranscript();
              current.newThread(candidate.favorite);
              app.setTitle("t3code-tui");
              showBanner();
              app.addNote(`new thread with ${candidate.label}`);
              return;
            }
            current.setModel(candidate.favorite);
          });
          return;
        }
      }
    },
    onApprovalDecision: (requestId, decision) => session?.respondToApproval(requestId, decision),
    onSecretAnswer: (requestId, answer) => {
      if (!session) return app.secretFailed(requestId, "not connected — the secret was not sent");
      session.answerSecret(requestId, answer).catch((error: unknown) => {
        app.secretFailed(requestId, error instanceof Error ? error.message : "Could not answer the secret request.");
      });
    },
    onQuestionAnswer: (requestId, answers) => session?.answerQuestion(requestId, answers),
    onQuestionDismiss: (requestId) => session?.dismissQuestion(requestId),
    onKeyAction: (key) => {
      const panel = panelsByKey.get(key);
      if (!panel) return;
      // Fire-and-forget: the popup owns the terminal until its command exits,
      // and the agent keeps streaming underneath it.
      void herdr
        .openPanel({
          pluginId: panel.pluginId,
          entrypoint: panel.entrypoint,
          ...(panel.placement ? { placement: panel.placement } : {}),
          ...(panel.width !== undefined ? { width: panel.width } : {}),
          ...(panel.height !== undefined ? { height: panel.height } : {}),
          cwd: process.cwd(),
        })
        .catch((err: unknown) => {
          app.addErrorNote(
            `${panel.label}: ${err instanceof Error ? err.message : String(err)}`,
          );
        });
    },
    onViewThread: (id) => viewThread(id),
    onQuit: () => quit(),
    onPromptText: (hasText) => {
      promptHasText = hasText;
      // Submitting clears the editor before onSubmit runs; report after it,
      // so a sent first prompt never flickers the draft to untouched.
      queueMicrotask(reportDraftPrompt);
    },
    onFocus: (now) => {
      focus.set(now);
      // Commits and edits made in another pane show once the user is back.
      if (now) refreshLocation();
    },
  });

  app.start();
  app.setState("connecting");
  if (resumeThreadId !== undefined) reportToHerdr("unknown");
  // The agent may switch branches or change files during a turn; re-check whenever the state changes.
  const refreshLocation = () => void projectLocation(process.cwd()).then((l) => app.setLocation(l));
  refreshLocation();
  if (modelChoice) app.setModelLabel(modelChoice.label);

  const serverUrl = resolveServerUrl(values.server);
  const links = listenForBrowserLinks((tab) => openBrowser(herdr, serverUrl, token, tab));
  const home = homedir();
  const cwd = process.cwd();
  const dirRow: [string, string] = [
    "dir",
    cwd === home || cwd.startsWith(home + "/") ? "~" + cwd.slice(home.length) : cwd,
  ];
  const panelRows: [string, string][] = [];
  if (panels.length > 0) {
    if (herdr.available) {
      for (const panel of panels) app.bindKey(panel.key, panel.key);
      panelRows.push(["panels", panels.map((p) => `${p.key} ${p.label}`).join(" · ")]);
    } else {
      panelRows.push(["panels", colors.warn("disabled — not running inside herdr")]);
    }
  }
  function showBanner(): void {
    app.showWelcome({
      title: "t3code-tui",
      rows: [["server", serverUrl], dirRow, ...panelRows],
    });
  }
  showBanner();

  function showStatus(): void {
    const thread = session?.currentThread();
    app.showWelcome({
      title: "status",
      rows: [
        ["server", session ? serverUrl : `${serverUrl} ${colors.warn("(not connected yet)")}`],
        dirRow,
        ["thread", thread ? thread.title || "untitled" : "new (draft)"],
        ...(thread ? [["id", thread.id] as [string, string]] : []),
        ...app.statusRows(),
        ...(session?.permissionMode()
          ? [["permission", permissionLabel(session.permissionMode()!)] as [string, string]]
          : []),
        ...panelRows,
      ],
    });
  }

  try {
    session = await connect(
      {
        serverUrl,
        token,
        cwd: process.cwd(),
        continueThread: values.continue,
        viewing: () => focus.viewing,
        ...(resumeThreadId !== undefined ? { resumeThreadId } : {}),
        ...(values.resume && resumeThreadId === undefined
          ? {
              // Cancelling the startup picker leaves nothing to attach to: quit.
              pickThread: async (candidates) => {
                const id = await app.pickThread(candidates);
                if (id !== undefined) return id;
                quit();
                return new Promise<string>(() => {});
              },
            }
          : {}),
        ...(modelChoice ? { modelChoice } : {}),
        ...(effort ? { effort } : {}),
        promptCacheTtl,
      },
      {
        onState: (state, detail, runningSince, waitingOn) => {
          activeTurn = state === "running";
          reportToHerdr(herdrStateFromNet(state));
          app.setState(stateFromNet(state), runningSince, waitingOn);
          refreshLocation();
          if (detail) app.addNote(detail);
        },
        onBackgroundWork: (summary) => app.setBackgroundWork(summary),
        onGoal: (goal, supported) => app.setGoal(goal, supported),
        onSubagents: (rows) => app.setSubagents(rows),
        onAssistantMessage: (id, content, streaming) =>
          app.assistantMessage(id, content, streaming),
        onReasoning: (key, text) => app.setThinking(key, text),
        onUserMessage: (_id, content) => app.addUserMessage(content),
        onActivity: (key, line, tone, body, group) =>
          app.upsertActivity(key, line, tone, body, group),
        onHtmlRender: (key, render) => app.addHtmlRender(key, render),
        onTitle: (title) => {
          app.setTitle(title);
          // A new thread's id first exists around here; refresh the resume argv.
          reportToHerdr();
        },
        onBrowserTabs: (tabs) => {
          links?.setTabs(tabs);
          app.setBrowserTabs(tabs);
        },
        onContextWindow: (used, max) => app.setContextWindow(used, max),
        onPromptCache: (expiresAt, estimated) => app.setPromptCache(expiresAt, estimated),
        onModel: (label, effort) => {
          app.setModelLabel(label);
          app.setEffort(effort?.value ?? null);
        },
        onSkills: (skills) => app.setSkills(skills),
        onPromptSuggestion: (text) => app.setPromptSuggestion(text),
        onPendingRequest: (request) => app.setPendingRequest(request),
        onNote: (text) => app.addNote(text),
        onWaitingForServer: (retryAt) => app.waitForServer(serverUrl, retryAt),
        onSideChat: (event) => app.sideChatEvent(event),
        onSideStatus: (last, running, blocked) => app.setSideStatus(last, running, blocked),
        onError: (text) => {
          app.setState("error");
          reportToHerdr("idle");
          app.addErrorNote(text);
        },
      },
    );
    if (!values.resume && !session.hasThread()) {
      app.setState("ready");
    }
    reportToHerdr();
  } catch (err) {
    app.stop();
    console.error(String(err instanceof Error ? err.message : err));
    // The early `-r` report must not outlive a thread that failed to open.
    await Promise.race([herdr.releaseAgent(), new Promise((resolve) => setTimeout(resolve, 1000))]);
    process.exit(1);
  }
}

void main();
