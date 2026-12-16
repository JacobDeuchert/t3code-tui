import { execFile } from "node:child_process";
import { readFile, stat } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { PromptImage } from "../net/types.js";

/** Upstream PROVIDER_SEND_TURN_MAX_IMAGE_BYTES. */
const MAX_IMAGE_BYTES = 10 * 1024 * 1024;
const IMAGE_EXTENSIONS = new Set([".png", ".jpg", ".jpeg", ".gif", ".webp"]);
const CLIPBOARD_IMAGE_TYPES = ["image/png", "image/jpeg", "image/gif", "image/webp"];

/**
 * The image file a paste names, if it is exactly one image path. herdr's
 * `--remote` clipboard bridge stages the image on this host and pastes its
 * absolute path; terminal file drops paste quoted or backslash-escaped paths.
 */
export function imagePathFromPaste(text: string): string | undefined {
  let candidate = text.trim();
  if (candidate.length === 0 || /[\r\n]/.test(candidate)) return undefined;
  if (candidate.startsWith("file://")) {
    try {
      candidate = decodeURIComponent(new URL(candidate).pathname);
    } catch {
      return undefined;
    }
  } else if (/^(['"]).*\1$/.test(candidate)) {
    candidate = candidate.slice(1, -1);
  } else {
    candidate = candidate.replace(/\\(.)/g, "$1");
  }
  if (candidate.startsWith("~/")) candidate = path.join(os.homedir(), candidate.slice(2));
  if (!path.isAbsolute(candidate)) return undefined;
  if (!IMAGE_EXTENSIONS.has(path.extname(candidate).toLowerCase())) return undefined;
  return candidate;
}

/** Mime type from magic bytes; extensions lie (and the server checks the data URL). */
function sniffImageMime(bytes: Buffer): string | undefined {
  if (bytes.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) {
    return "image/png";
  }
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return "image/jpeg";
  if (bytes.subarray(0, 4).toString("latin1") === "GIF8") return "image/gif";
  if (
    bytes.subarray(0, 4).toString("latin1") === "RIFF" &&
    bytes.subarray(8, 12).toString("latin1") === "WEBP"
  ) {
    return "image/webp";
  }
  return undefined;
}

function toPromptImage(name: string, bytes: Buffer): PromptImage {
  if (bytes.length > MAX_IMAGE_BYTES) {
    throw new Error(`${name} is ${(bytes.length / 1024 / 1024).toFixed(1)} MiB (max 10 MiB)`);
  }
  const mimeType = sniffImageMime(bytes);
  if (!mimeType) throw new Error(`${name} is not a PNG, JPEG, GIF or WebP image`);
  return {
    name,
    mimeType,
    sizeBytes: bytes.length,
    dataUrl: `data:${mimeType};base64,${bytes.toString("base64")}`,
  };
}

/** Read the file now: herdr deletes its staged clipboard images on detach. */
export async function loadImageFile(file: string): Promise<PromptImage> {
  const info = await stat(file);
  if (!info.isFile()) throw new Error(`${file} is not a file`);
  if (info.size > MAX_IMAGE_BYTES) {
    throw new Error(`${path.basename(file)} is ${(info.size / 1024 / 1024).toFixed(1)} MiB (max 10 MiB)`);
  }
  return toPromptImage(path.basename(file), await readFile(file));
}

function run(cmd: string, args: string[], listing = false): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    execFile(
      cmd,
      args,
      { encoding: "buffer", maxBuffer: 2 * MAX_IMAGE_BYTES, timeout: 3000 },
      (error, stdout, stderr) => {
        // The VM bridge exits silently with status 1 for an empty clipboard.
        const reason = stderr.toString().trim();
        if (listing && error?.code === 1 && (!reason || /nothing is copied|target TARGETS not available/i.test(reason))) {
          return resolve(Buffer.alloc(0));
        }
        if (error) reject(error);
        else resolve(stdout);
      },
    );
  });
}

const isMissingCommand = (error: unknown): boolean =>
  (error as NodeJS.ErrnoException | undefined)?.code === "ENOENT";

/**
 * Prefer images over plain text. An empty terminal paste only probes for
 * images: the terminal may be reading a different clipboard over SSH.
 *
 * `wl-paste` is tried even without WAYLAND_DISPLAY: a VM may ship a stand-in
 * that serves the host's clipboard from a shared file. Stick to the flags
 * that stand-in understands (`-l`, `--type`, `-n`).
 */
export async function readClipboard({ imageOnly = false } = {}): Promise<PromptImage | string | undefined> {
  let list: () => Promise<Buffer>;
  let read: (type: string) => Promise<Buffer>;
  if (process.env.DISPLAY && !process.env.WAYLAND_DISPLAY) {
    list = () => run("xclip", ["-selection", "clipboard", "-t", "TARGETS", "-o"], true);
    read = (type) => run("xclip", ["-selection", "clipboard", "-t", type, "-o"]);
  } else {
    list = () => run("wl-paste", ["--list-types"], true);
    read = (type) => run("wl-paste", ["--no-newline", "--type", type]);
  }
  const listed = await list().catch((error: unknown) => {
    if (isMissingCommand(error)) {
      throw new Error("no clipboard tool here — use Ctrl+Shift+V for text or paste an image path");
    }
    throw error;
  });
  const types = listed.toString("utf8").split(/\r?\n/);
  const type = CLIPBOARD_IMAGE_TYPES.find((candidate) => types.includes(candidate));
  if (type) return toPromptImage(`clipboard.${type.slice("image/".length)}`, await read(type));
  if (imageOnly) return undefined;

  const textType = types.find((t) => /^text\/plain;\s*charset=utf-8$/i.test(t))
    ?? ["UTF8_STRING", "text/plain", "STRING"].find((t) => types.includes(t));
  if (!textType) return undefined;
  return (await read(textType)).toString(textType === "STRING" ? "latin1" : "utf8") || undefined;
}
