import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { dirname } from "node:path";

/** What this computer keeps of its backup: where it goes, which install it is, how the last push went. */
export type BackupRecord = {
  repository: { address: string; id: string; name: string; private: boolean | null };
  /** This install's id in its branch (`newInstallId`). */
  install: string;
  /** The workspace's first commit: another one means the workspace was made anew. */
  base: string;
  /** This computer's segment of the branch, kept from the first push so a rename keeps the branch. */
  machine?: string;
  /** Stands in for the hardware id where the computer gives none. */
  machineSalt?: string;
  lastPush?: { at: number; commit: string; branch: string };
  /** `retrying` marks a failure the backup tries again after (a lost connection); any other stops it. */
  failure?: { at: number; text: string; retrying?: true };
};

function isRecord(value: unknown): value is BackupRecord {
  const v = value as Partial<BackupRecord> | null;
  const r = v?.repository;
  return (
    typeof v === "object" &&
    v !== null &&
    typeof r?.address === "string" &&
    typeof r.id === "string" &&
    typeof r.name === "string" &&
    typeof v.install === "string" &&
    typeof v.base === "string"
  );
}

/**
 * The one file the backup keeps, in the data folder and apart from the
 * workspace so a backup commits nothing of its own. It moves with the rest
 * of the record, and the new computer's hardware gives it its own branch.
 * Read once at start; the copy in memory is
 * the truth and each write reaches the file in order behind it.
 */
export class BackupRecordFile {
  private held: BackupRecord | null;
  private saving: Promise<void> = Promise.resolve();

  private constructor(
    private readonly path: string,
    held: BackupRecord | null,
  ) {
    this.held = held;
  }

  static async open(path: string): Promise<BackupRecordFile> {
    try {
      const parsed: unknown = JSON.parse(await readFile(path, "utf8"));
      return new BackupRecordFile(path, isRecord(parsed) ? parsed : null);
    } catch {
      return new BackupRecordFile(path, null);
    }
  }

  read(): BackupRecord | null {
    return this.held;
  }

  attached(): boolean {
    return this.held !== null;
  }

  /** Forgets the attach; what the repository already holds stays there. */
  clear(): void {
    this.held = null;
    this.saving = this.saving.then(() => rm(this.path, { force: true })).catch(() => {});
  }

  write(record: BackupRecord): void {
    this.held = record;
    const text = `${JSON.stringify(record, null, 2)}\n`;
    this.saving = this.saving
      .then(async () => {
        await mkdir(dirname(this.path), { recursive: true });
        const next = `${this.path}.next`;
        await writeFile(next, text, "utf8");
        await rename(next, this.path);
      })
      .catch(() => {});
  }
}
