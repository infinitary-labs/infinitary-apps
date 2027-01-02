import { tmpdir } from "node:os";
import type { DiskPath } from "./diskVolumes";

export function withSystemTempRoot(roots: readonly DiskPath[]): DiskPath[] {
  return [...roots, { path: tmpdir() }];
}
