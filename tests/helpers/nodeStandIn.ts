import { mkdirSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { shellWord } from "../../src/core/devices/shellWord";

// A shebang cannot carry an interpreter path containing spaces.
export function writeNodeStandIn(path: string, source: string, node = process.execPath): void {
  const bodyDir = join(dirname(path), `.${basename(path)}-node`);
  mkdirSync(bodyDir, { recursive: true });
  const body = join(bodyDir, basename(path));
  writeFileSync(body, source);
  writeFileSync(path, `#!/bin/sh\nexec ${shellWord(node)} ${shellWord(body)} "$@"\n`, {
    mode: 0o755,
  });
}
