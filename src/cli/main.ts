import { parseArgs } from "node:util";
import { App } from "../ui/app.js";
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
  t3t --instance <id> --model <m> [--label <l>]   pick harness+model explicitly
  t3t --server <url>  server override (default http://localhost:3773, env T3T_SERVER)
  t3t --demo          UI playground without a server

keys: Enter send · Esc interrupt turn · Ctrl+C clear prompt · Ctrl+C Ctrl+C quit (detach)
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
      instance: { type: "string" },
      model: { type: "string" },
      label: { type: "string" },
      server: { type: "string" },
      demo: { type: "boolean", default: false },
      help: { type: "boolean", short: "h", default: false },
    },
  });

  if (values.help) {
    console.log(HELP);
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
  if (values.instance && values.model) {
    modelChoice = {
      instanceId: values.instance,
      model: values.model,
      label: values.label ?? `${values.instance} / ${values.model}`,
    };
  } else {
    try {
      modelChoice = loadDefaultModel();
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

  const app = new App({
    onSubmit: (text) => {
      app.addUserMessage(text);
      session?.sendPrompt(text);
    },
    onInterrupt: () => session?.interrupt(),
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
    onQuit: () => {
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
    },
  });

  app.start();
  app.setState("connecting");
  if (modelChoice) app.setModelLabel(modelChoice.label);

  if (panels.length > 0) {
    if (herdr.available) {
      for (const panel of panels) app.bindKey(panel.key, panel.key);
      app.addNote(`panels: ${panels.map((p) => `${p.key} ${p.label}`).join(" · ")}`);
    } else {
      app.addNote("panels configured but not running inside herdr — keys disabled");
    }
  }

  try {
    session = await connect(
      {
        serverUrl: resolveServerUrl(values.server),
        token,
        cwd: process.cwd(),
        continueThread: values.continue,
        ...(modelChoice ? { modelChoice } : {}),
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
        onActivity: (key, line, tone, body) => app.upsertActivity(key, line, tone, body),
        onTitle: (title) => app.setTitle(title),
        onContextWindow: (used, max) => app.setContextWindow(used, max),
        onNote: (text) => app.addNote(text),
        onError: (text) => {
          app.setState("error");
          app.addErrorNote(text);
        },
      },
    );
    if (!values.continue && !session.hasThread()) {
      app.setState("ready");
    }
  } catch (err) {
    app.stop();
    console.error(String(err instanceof Error ? err.message : err));
    process.exit(1);
  }
}

void main();
