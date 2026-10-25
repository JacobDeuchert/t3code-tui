import { homedir } from "node:os";
import { parseArgs } from "node:util";
import { App } from "../ui/app.js";
import { colors } from "../ui/theme.js";
import {
  loadDefaultModel,
  loadPanelBindings,
  loadToken,
  resolveServerUrl,
  type PanelBinding,
} from "./config.js";
import { runDemo } from "./demo.js";
import type { ModelChoice, Session, ThreadState } from "../net/types.js";
import { connect } from "../net/session.js";
import { HerdrClient } from "../net/herdr.js";

const HELP = `t3code-tui — terminal client for a t3code server (bin: t3t)

usage:
  t3t                 start a draft for a new thread in this directory's project
  t3t -c, --continue  resume the most recent thread for this directory
  t3t -r, --resume    pick one of this directory's threads to attach to
  t3t -r <thread-id>  attach to a thread by id (or unique prefix), any project
  t3t --instance <id> --model <m> [--label <l>]   pick harness+model explicitly
  t3t --effort <level>  reasoning effort for the next prompt (e.g. low, medium, high)
  t3t --server <url>  server override (default http://localhost:3773, env T3T_SERVER)
  t3t --demo          UI playground without a server

commands: /resume switch to another thread in this folder · /new start a new thread

keys: Enter send · Esc interrupt turn · Ctrl+X cycle effort · Ctrl+C clear prompt
      Ctrl+C Ctrl+C quit (detach)
      plus any [[panels]] keys from config.toml (herdr floating panels)`;

function stateFromNet(state: ThreadState): Parameters<App["setState"]>[0] {
  return state;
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

  let panels: PanelBinding[];
  try {
    panels = loadPanelBindings();
  } catch (err) {
    console.error(String(err instanceof Error ? err.message : err));
    process.exitCode = 1;
    return;
  }

  let session: Session | undefined;
  let activeTurn = false;
  const herdr = new HerdrClient();
  // Action ids are just the key strings; the binding carries the rest.
  const panelsByKey = new Map<string, PanelBinding>(panels.map((panel) => [panel.key, panel]));

  const quit = () => {
    void (async () => {
      app.stop();
      // Quit must never hang on a wedged socket teardown.
      await Promise.race([
        session?.close(),
        new Promise((resolve) => setTimeout(resolve, 2000)),
      ]);
      if (activeTurn) {
        console.log("agent still running — `t3t -c` to reattach");
      }
      process.exit(0);
    })();
  };

  const app = new App({
    onSubmit: (text) => {
      app.addUserMessage(text);
      session?.sendPrompt(text);
    },
    onInterrupt: () => session?.interrupt(),
    onCycleEffort: () => session?.cycleEffort(),
    onCommand: (name) => {
      const current = session;
      if (!current) {
        app.addNote(`/${name} is available once connected`);
        return;
      }
      switch (name) {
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
        case "new":
          app.resetTranscript();
          current.newThread();
          app.setTitle("t3code-tui");
          app.addNote("new thread — your next prompt starts it");
          return;
      }
    },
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
    onQuit: () => quit(),
  });

  app.start();
  app.setState("connecting");
  if (modelChoice) app.setModelLabel(modelChoice.label);

  const serverUrl = resolveServerUrl(values.server);
  const home = homedir();
  const cwd = process.cwd();
  const rows: [string, string][] = [
    ["server", serverUrl],
    ["dir", cwd === home || cwd.startsWith(home + "/") ? "~" + cwd.slice(home.length) : cwd],
    [
      "thread",
      resumeThreadId !== undefined
        ? `resume ${resumeThreadId}`
        : values.resume
          ? "resume (pick below)"
          : values.continue
            ? "continue latest"
            : "new",
    ],
  ];
  if (panels.length > 0) {
    if (herdr.available) {
      for (const panel of panels) app.bindKey(panel.key, panel.key);
      rows.push(["panels", panels.map((p) => `${p.key} ${p.label}`).join(" · ")]);
    } else {
      rows.push(["panels", colors.warn("disabled — not running inside herdr")]);
    }
  }
  app.showWelcome({
    title: "t3code-tui",
    rows,
    hints: [
      "Enter send · Esc interrupt · Ctrl+X cycle effort",
      "Ctrl+C clear prompt · Ctrl+C Ctrl+C quit (detach)",
      "/resume switch thread · /new new thread",
    ],
  });

  try {
    session = await connect(
      {
        serverUrl,
        token,
        cwd: process.cwd(),
        continueThread: values.continue,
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
      },
      {
        onState: (state, detail, runningSince) => {
          activeTurn = state === "running";
          app.setState(stateFromNet(state), runningSince);
          if (detail) app.addNote(detail);
        },
        onAssistantMessage: (id, content, streaming) =>
          app.assistantMessage(id, content, streaming),
        onUserMessage: (_id, content) => app.addUserMessage(content),
        onActivity: (key, line, tone, body, group) =>
          app.upsertActivity(key, line, tone, body, group),
        onTitle: (title) => app.setTitle(title),
        onContextWindow: (used, max) => app.setContextWindow(used, max),
        onModel: (label, effort) => {
          app.setModelLabel(label);
          app.setEffort(effort?.value ?? null);
        },
        onNote: (text) => app.addNote(text),
        onError: (text) => {
          app.setState("error");
          app.addErrorNote(text);
        },
      },
    );
    if (!values.continue && !values.resume && !session.hasThread()) {
      app.setState("ready");
    }
  } catch (err) {
    app.stop();
    console.error(String(err instanceof Error ? err.message : err));
    process.exit(1);
  }
}

void main();
