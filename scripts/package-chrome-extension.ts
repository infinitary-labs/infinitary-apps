import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { EXTENSION_ID } from "../src/shared/ownChrome/wire.ts";
import { buildChromeExtension } from "./build-chrome-extension.ts";
import { REPO_ROOT } from "./moduleRunner.ts";

const [output] = process.argv.slice(2);
if (!output?.endsWith(".zip")) throw new Error("name the Chrome Web Store output .zip file");
const archive = resolve(output);
const { key, ...manifest } = JSON.parse(
  readFileSync(join(REPO_ROOT, "src/chromeExtension/manifest.json"), "utf8"),
);
const id = createHash("sha256")
  .update(Buffer.from(key, "base64"))
  .digest("hex")
  .slice(0, 32)
  .replace(/./g, (digit) => String.fromCharCode(97 + Number.parseInt(digit, 16)));
if (id !== EXTENSION_ID) throw new Error("The unpacked Chrome key and app extension ID differ");

const folder = mkdtempSync(join(tmpdir(), "infinitary-chrome-upload-"));
try {
  await buildChromeExtension(folder);
  // The Store owns the signing key. Only an unpacked build uses the public key from source.
  writeFileSync(join(folder, "manifest.json"), `${JSON.stringify(manifest, null, 2)}\n`);
  const files = readdirSync(folder, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => join(entry.parentPath, entry.name).slice(folder.length + 1))
    .sort();
  rmSync(archive, { force: true });
  execFileSync("zip", ["-q", "-X", archive, ...files], { cwd: folder });
} finally {
  rmSync(folder, { force: true, recursive: true });
}
