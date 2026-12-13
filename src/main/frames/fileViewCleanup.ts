import { readdir, rm } from "node:fs/promises";
import { join } from "node:path";

export async function removeAbandonedFileViews(root: string): Promise<void> {
  let entries: string[];
  try {
    entries = await readdir(root);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
    throw error;
  }
  for (const entry of entries) {
    const match = /^view-(\d+)-[A-Za-z0-9]{6}$/.exec(entry);
    if (!match) continue;
    const pid = Number(match[1]);
    if (!Number.isSafeInteger(pid) || pid < 1) continue;
    try {
      process.kill(pid, 0);
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code === "ESRCH") await rm(join(root, entry), { recursive: true, force: true });
      else if (code !== "EPERM") throw error;
    }
  }
}
