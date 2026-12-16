import assert from "node:assert/strict";
import { chmod, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { imagePathFromPaste, loadImageFile, readClipboard } from "./images.js";

test("imagePathFromPaste accepts one absolute image path in the usual paste shapes", () => {
  const staged = "/tmp/herdr-clipboard/client-1-clipboard-123-0.png";
  assert.equal(imagePathFromPaste(staged), staged);
  assert.equal(imagePathFromPaste(`  ${staged}\n`), staged);
  assert.equal(imagePathFromPaste("'/home/dev/My Shot.PNG'"), "/home/dev/My Shot.PNG");
  assert.equal(imagePathFromPaste("/home/dev/My\\ Shot.jpg"), "/home/dev/My Shot.jpg");
  assert.equal(imagePathFromPaste("file:///home/dev/My%20Shot.webp"), "/home/dev/My Shot.webp");
  assert.equal(imagePathFromPaste("~/shot.gif"), path.join(os.homedir(), "shot.gif"));
});

test("imagePathFromPaste leaves other pastes alone", () => {
  assert.equal(imagePathFromPaste("shot.png"), undefined);
  assert.equal(imagePathFromPaste("/home/dev/notes.txt"), undefined);
  assert.equal(imagePathFromPaste("/a.png\n/b.png"), undefined);
  assert.equal(imagePathFromPaste("see /home/dev/shot.png"), undefined);
  assert.equal(imagePathFromPaste(""), undefined);
});

test("loadImageFile sniffs the real type and rejects non-images", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "t3t-images-"));
  try {
    const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);
    const misnamed = path.join(dir, "shot.jpg");
    await writeFile(misnamed, png);
    const image = await loadImageFile(misnamed);
    assert.equal(image.name, "shot.jpg");
    assert.equal(image.mimeType, "image/png");
    assert.equal(image.sizeBytes, png.length);
    assert.equal(image.dataUrl, `data:image/png;base64,${png.toString("base64")}`);

    const text = path.join(dir, "fake.png");
    await writeFile(text, "not an image");
    await assert.rejects(loadImageFile(text), /not a PNG, JPEG, GIF or WebP/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("readClipboard asks wl-paste even without WAYLAND_DISPLAY (VM stand-in)", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "t3t-clip-"));
  const env = { PATH: process.env.PATH, WAYLAND_DISPLAY: process.env.WAYLAND_DISPLAY, DISPLAY: process.env.DISPLAY };
  try {
    const png = path.join(dir, "current.png");
    // Same contract as the stand-in: -l lists image/png, --type image/png prints it, else exit 1.
    const stub = path.join(dir, "wl-paste");
    await writeFile(
      stub,
      `#!/bin/sh\n[ -s "${png}" ] || exit 1\ncase "$*" in\n  --list-types) echo image/png ;;\n  "--no-newline --type image/png") cat "${png}" ;;\n  *) exit 1 ;;\nesac\n`,
    );
    await chmod(stub, 0o755);
    process.env.PATH = `${dir}${path.delimiter}${env.PATH}`;
    delete process.env.WAYLAND_DISPLAY;
    delete process.env.DISPLAY;

    assert.equal(await readClipboard(), undefined);

    const bytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);
    await writeFile(png, bytes);
    const image = await readClipboard();
    assert.ok(image && typeof image !== "string");
    assert.equal(image?.mimeType, "image/png");
    assert.equal(image?.dataUrl, `data:image/png;base64,${bytes.toString("base64")}`);

    await writeFile(stub, `#!/bin/sh
case "$*" in
  --list-types) echo 'text/plain;charset=utf-8'; echo image/png ;;
  "--no-newline --type image/png") cat "${png}" ;;
  *) exit 1 ;;
esac
`);
    assert.deepEqual(await readClipboard(), image);

    await writeFile(stub, `#!/bin/sh
case "$*" in
  --list-types) echo 'text/plain;charset=utf-8' ;;
  "--no-newline --type text/plain;charset=utf-8") printf '  Grüße\\nline two\\n' ;;
  *) exit 1 ;;
esac
`);
    assert.equal(await readClipboard(), "  Grüße\nline two\n");
    assert.equal(await readClipboard({ imageOnly: true }), undefined);

    const xclip = path.join(dir, "xclip");
    await writeFile(xclip, `#!/bin/sh
case "$*" in
  "-selection clipboard -t TARGETS -o") echo STRING; echo UTF8_STRING ;;
  "-selection clipboard -t UTF8_STRING -o") printf '✓' ;;
  *) exit 1 ;;
esac
`, { mode: 0o755 });
    process.env.DISPLAY = ":0";
    assert.equal(await readClipboard(), "✓");

    process.env.PATH = dir.replace(/[^/]+$/, "nonexistent");
    await assert.rejects(readClipboard(), /no clipboard tool/);
  } finally {
    for (const [key, value] of Object.entries(env)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    await rm(dir, { recursive: true, force: true });
  }
});
