import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { dirname, isAbsolute, join, relative, sep } from "node:path";
import { type PanelRecoveryState, panelRecoverySchema } from "@shared/personal/manifest";
import { type CompiledModule, compilePersonalModule } from "./compiler";

function isNotFound(error: unknown): boolean {
  return error instanceof Error && "code" in error && error.code === "ENOENT";
}

/** Only the drawing is kept. The manifest, grants, store and server always belong to the current folder. */
export class PanelRecovery {
  private readonly dir: string;
  constructor(
    private readonly cacheRoot: string,
    private readonly id: string,
  ) {
    this.dir = join(cacheRoot, ".recovery", id);
  }

  async read(): Promise<PanelRecoveryState | null> {
    try {
      return panelRecoverySchema.parse(
        JSON.parse(await readFile(join(this.dir, "choice.json"), "utf8")),
      );
    } catch (error) {
      if (isNotFound(error)) return null;
      throw error;
    }
  }

  private async write(state: PanelRecoveryState): Promise<void> {
    await mkdir(this.dir, { recursive: true });
    const file = join(this.dir, "choice.json");
    await writeFile(`${file}.tmp`, JSON.stringify(state));
    await rename(`${file}.tmp`, file);
  }

  /** Preserve exactly the graph the compiler saw, even when the editor has already saved again. */
  async remember(
    previous: PanelRecoveryState | null,
    panel: CompiledModule,
    sources: Map<string, string>,
  ): Promise<void> {
    if (previous?.selected || previous?.version === panel.hash) return;
    const dir = join(this.dir, panel.hash);
    const targets: [string, string][] = [];
    for (const [file, source] of sources) {
      const path = join(dir, file);
      const local = relative(dir, path);
      if (local === ".." || local.startsWith(`..${sep}`) || isAbsolute(local)) return;
      targets.push([path, source]);
    }
    await rm(dir, { recursive: true, force: true });
    for (const [path, source] of targets) {
      await mkdir(dirname(path), { recursive: true });
      await writeFile(path, source);
    }
    await this.write({ version: panel.hash, selected: false });
    if (previous) await rm(join(this.dir, previous.version), { recursive: true, force: true });
  }

  compile(version: string): Promise<CompiledModule> {
    return compilePersonalModule({
      extensionId: this.id,
      extensionDir: join(this.dir, version),
      kind: "panel",
      cacheRoot: this.cacheRoot,
      expectedHash: version,
    });
  }

  async choose(version: string, selected: boolean, current: () => boolean): Promise<boolean> {
    const state = await this.read();
    if (!state || state.version !== version || state.selected === selected) return false;
    if (selected) await this.compile(version);
    if (!current()) return false;
    await this.write({ version, selected });
    return true;
  }

  /** A crewmate commit takes over from a selected recovery drawing while keeping the backup sources. */
  async unselect(): Promise<void> {
    const state = await this.read();
    if (!state?.selected) return;
    await this.write({ version: state.version, selected: false });
  }

  clear(): Promise<void> {
    return rm(this.dir, { recursive: true, force: true });
  }
}
