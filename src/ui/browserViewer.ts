import {
  createPreviewFramePainter,
  createPreviewStreamClient,
  previewStreamModifiers,
  type PreviewStreamTarget,
  type PreviewStreamViewport,
} from "../../vendor/t3code/client-runtime/serverBrowserStream.js";

const status = document.querySelector("#status")!;
const button = document.querySelector("button")!;
const canvas = document.querySelector("canvas")!;
const main = document.querySelector("main")!;
const pointer = document.querySelector<HTMLElement>("#pointer")!;

async function attach() {
  const key = location.hash.slice(1);
  history.replaceState(null, "", "/");
  const response = await fetch("/attach", { method: "POST", headers: { "X-Attach": key } });
  if (!response.ok) throw new Error(`Browser access failed (${response.status})`);
  const target = await response.json() as PreviewStreamTarget;
  let viewport: PreviewStreamViewport | undefined;
  let controlling = false;
  let requested = false;
  const fit = () => {
    if (!viewport) return;
    const scale = Math.min(main.clientWidth / viewport.width, main.clientHeight / viewport.height);
    canvas.style.width = `${viewport.width * scale}px`;
    canvas.style.height = `${viewport.height * scale}px`;
  };
  // The server scales frames down to this cap, so it has to follow the pane size.
  const frameCap = () => ({
    maxWidth: main.clientWidth * devicePixelRatio,
    maxHeight: main.clientHeight * devicePixelRatio,
  });
  let streaming = false;
  const updateFrameCap = () => {
    if (!streaming) return;
    const { maxWidth, maxHeight } = frameCap();
    client.setFrameCap(maxWidth, maxHeight);
  };
  let capTimer: number | undefined;
  new ResizeObserver(() => {
    fit();
    window.clearTimeout(capTimer);
    capTimer = window.setTimeout(updateFrameCap, 150);
  }).observe(main);
  let hidePointer: number | undefined;
  const painter = createPreviewFramePainter(canvas);
  const client = createPreviewStreamClient({
    ...target,
    ...frameCap(),
  }, {
    onFrame: painter.paint,
    onPointer: ({ x, y, phase }) => {
      if (!viewport || controlling) return;
      const rect = canvas.getBoundingClientRect();
      pointer.style.left = `${rect.left + x * rect.width / viewport.width}px`;
      pointer.style.top = `${rect.top + y * rect.height / viewport.height}px`;
      pointer.classList.toggle("click", phase === "click");
      pointer.hidden = false;
      window.clearTimeout(hidePointer);
      hidePointer = window.setTimeout(() => { pointer.hidden = true; }, 1200);
    },
    onViewport: (size) => {
      viewport = size;
      fit();
      // Catches a resize that happened while (re)connecting.
      streaming = true;
      updateFrameCap();
    },
    onConnectedChange: (connected) => {
      if (!connected) {
        streaming = false;
        requested = controlling = false;
        button.disabled = true;
        status.textContent = "Disconnected — reconnecting…";
      }
    },
    onUnauthorized: () => { status.textContent = "Access expired — reopen /browser"; },
    onGone: () => { status.textContent = "Tab closed"; },
    onUnavailable: (reason) => { status.textContent = "Browser unavailable: " + reason; },
    onHostSetup: () => { status.textContent = "Browser setup required on the T3 server"; },
    onControl: ({ canOperate, controller, dialog }) => {
      // T3 automatically grants an unclaimed tab to the first interactive viewer.
      if (controller === "you" && !requested) {
        client.send({ type: "releaseControl" });
        return;
      }
      controlling = controller === "you";
      requested = controlling;
      button.disabled = !canOperate;
      button.textContent = controlling ? "Release control" : "Take control";
      status.textContent = controlling ? "You have control" : "Watching · " + controller;
      if (dialog) status.textContent += " · " + dialog.message;
      if (controlling) {
        pointer.hidden = true;
        canvas.focus();
      }
    },
  });
  button.onclick = () => {
    requested = !controlling;
    client.send({ type: requested ? "takeControl" : "releaseControl" });
  };
  const position = (event: MouseEvent) => {
    const rect = canvas.getBoundingClientRect();
    return {
      x: (event.clientX - rect.left) * viewport!.width / rect.width,
      y: (event.clientY - rect.top) * viewport!.height / rect.height,
      modifiers: previewStreamModifiers(event),
    };
  };
  canvas.oncontextmenu = (event) => event.preventDefault();
  for (const action of ["move", "down", "up"] as const) {
    canvas.addEventListener(`pointer${action}` as const, (event) => {
      if (!controlling || !viewport) return;
      if (action === "down") {
        canvas.focus();
        canvas.setPointerCapture(event.pointerId);
      }
      client.send({
        type: "mouse", action, ...position(event),
        button: action === "move" ? "none" : event.button === 2 ? "right" : event.button === 1 ? "middle" : "left",
        buttons: event.buttons, clickCount: action === "move" ? 0 : 1,
      });
    });
  }
  canvas.onwheel = (event) => {
    if (!controlling || !viewport) return;
    event.preventDefault();
    client.send({ type: "wheel", ...position(event), deltaX: event.deltaX, deltaY: event.deltaY });
  };
  for (const action of ["down", "up"] as const) {
    canvas.addEventListener(`key${action}` as const, (event) => {
      if (!controlling) return;
      event.preventDefault();
      const { key, code, keyCode } = event;
      client.send({
        type: "key", action, key, code, keyCode, modifiers: previewStreamModifiers(event),
        ...(action === "down" && key.length === 1 && !event.ctrlKey && !event.metaKey ? { text: key } : {}),
      });
    });
  }
  window.addEventListener("pagehide", () => {
    client.stop();
    painter.stop();
  });
}

void attach().catch((error: unknown) => {
  status.textContent = error instanceof Error ? error.message : "Could not attach";
});
