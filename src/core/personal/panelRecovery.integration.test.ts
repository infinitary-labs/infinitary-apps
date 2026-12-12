import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { disposeRuntimes, harness, PANEL } from "../../../tests/helpers/personalExtensionsHarness";
import { compilePersonalModule, PersonalCompileError } from "./compiler";
import { PersonalExtensions } from "./personalExtensions";

afterEach(disposeRuntimes);

it("recompiles only the chosen drawing, keeps the draft and undoes across restarts", async () => {
  const h = await harness();
  h.write("clock/manifest.json", '{"title":"Clock"}');
  h.write("clock/panel.tsx", `import "./city";\n${PANEL}`);
  h.write("clock/city.ts", "export const city=1;");
  h.write("clock/cards/info.tsx", PANEL);
  h.write("other/panel.tsx", PANEL);
  const start = () => PersonalExtensions.start({ ...h, watch: false });
  let service = await start();
  const clock = () => {
    const panel = service.snapshot().extensions.find((p) => p.id === "clock");
    if (!panel) throw new Error("missing clock");
    return panel;
  };
  const drawing = () => {
    const frame = clock().frame;
    if (!frame) throw new Error("missing drawing");
    return frame.version;
  };
  try {
    expect(clock().recovery).toBeUndefined();
    const first = drawing();
    h.write("clock/city.ts", "export const city=2;");
    await service.refresh();
    const version = drawing();
    expect(version).not.toBe(first);
    const file = join(h.workspaceDir, "clock/city.ts");
    rmSync(file);
    await service.refresh();
    expect(clock()).toMatchObject({
      present: false,
      frame: null,
      error: { stage: "panel" },
      recovery: { version, selected: false },
    });
    expect(await service.recover("other", version, true)).toBe(false);
    expect(await service.recover("clock", first, true)).toBe(false);
    const dir = join(h.cacheRoot, ".recovery", "clock");
    const saved = join(dir, "choice.json");
    const before = readFileSync(saved, "utf8");
    const source = join(dir, version, "city.ts");
    for (const invalid of ['import "./gone";', "export const city=3;"]) {
      writeFileSync(source, invalid);
      expect(await service.recover("clock", version, true)).toBe(false);
      expect(readFileSync(saved, "utf8")).toBe(before);
      expect(clock().frame).toBeNull();
    }
    await expect(
      compilePersonalModule({
        extensionId: "clock",
        extensionDir: join(dir, version),
        kind: "panel",
        cacheRoot: h.cacheRoot,
        expectedHash: version,
      }),
    ).rejects.toSatisfy(
      (error: unknown) =>
        error instanceof PersonalCompileError &&
        error.file === "clock/panel.tsx" &&
        !error.file.includes(h.cacheRoot),
    );
    writeFileSync(source, "export const city=2;");
    expect(await service.recover("clock", version, true)).toBe(true);
    expect(clock()).toMatchObject({
      present: true,
      frame: { version },
      cardViews: ["info"],
      recovery: { selected: true },
    });
    expect(() => readFileSync(file)).toThrow();
    expect(await service.recover("clock", version, false)).toBe(true);
    expect(clock()).toMatchObject({
      present: false,
      frame: null,
      recovery: { version, selected: false },
    });
    expect(await service.recover("clock", version, true)).toBe(true);
    service.dispose();
    service = await start();
    expect(clock().frame?.version).toBe(version);
    // Even if the cached sources disappear while selected, Undo still returns to current files.
    rmSync(source);
    await service.refresh();
    expect(clock()).toMatchObject({
      present: false,
      frame: null,
      error: { stage: "panel" },
      recovery: { version, selected: true },
    });
    expect(await service.recover("clock", version, false)).toBe(true);
    writeFileSync(source, "export const city=2;");
    expect(await service.recover("clock", version, true)).toBe(true);
    h.write("clock/city.ts", "export const city=4;");
    await service.refresh();
    expect(clock().frame?.version).toBe(version);
    expect(await service.recover("clock", version, false)).toBe(true);
    expect(clock().frame).not.toBeNull();
    expect(clock().frame?.version).not.toBe(version);
    expect(clock().recovery).toBeUndefined();
    expect(readFileSync(file, "utf8")).toBe("export const city=4;");
  } finally {
    service.dispose();
  }
});

it("refuses recovery while a live task builds, and forgets recovery state on remove or purge", async () => {
  const h = await harness();
  h.write("clock/manifest.json", '{"title":"Clock"}');
  h.write("clock/panel.tsx", `import "./city";\n${PANEL}`);
  h.write("clock/city.ts", "export const city=1;");
  const service = await PersonalExtensions.start({ ...h, watch: false });
  try {
    const version = service.snapshot().extensions.find((p) => p.id === "clock")?.frame?.version;
    if (!version) throw new Error("missing working version");
    const recoveryDir = join(h.cacheRoot, ".recovery", "clock");
    expect(existsSync(join(recoveryDir, "choice.json"))).toBe(true);

    rmSync(join(h.workspaceDir, "clock/city.ts"));
    await service.refresh();
    expect(service.snapshot().extensions.find((p) => p.id === "clock")?.recovery).toEqual({
      version,
      selected: false,
    });

    service.beginLiveTask("task-1");
    expect(await service.recover("clock", version, true)).toBe(false);
    service.endLiveTask("task-1");
    await service.refresh();

    await service.purge();
    expect(existsSync(recoveryDir)).toBe(false);
    expect(service.snapshot().extensions.find((p) => p.id === "clock")?.recovery).toBeUndefined();

    h.write("clock/city.ts", "export const city=2;");
    await service.refresh();
    expect(existsSync(join(recoveryDir, "choice.json"))).toBe(true);
    const removed = await service.remove("clock");
    expect(removed.removed).toBe(true);
    expect(existsSync(recoveryDir)).toBe(false);
  } finally {
    service.dispose();
  }
});

it("clears recovery selection when a crewmate turn commits a new version of the panel", async () => {
  const h = await harness();
  h.write("clock/manifest.json", '{"title":"Clock"}');
  h.write("clock/panel.tsx", `import "./city";\n${PANEL}`);
  h.write("clock/city.ts", "export const city=1;");
  const service = await PersonalExtensions.start({ ...h, watch: false });
  try {
    const version = service.snapshot().extensions.find((p) => p.id === "clock")?.frame?.version;
    if (!version) throw new Error("missing working version");
    rmSync(join(h.workspaceDir, "clock/city.ts"));
    await service.refresh();
    expect(await service.recover("clock", version, true)).toBe(true);
    expect(service.snapshot().extensions.find((p) => p.id === "clock")?.recovery).toEqual({
      version,
      selected: true,
    });

    service.beginLiveTask("task-fix");
    h.write("clock/city.ts", "export const city=5;");
    const result = await service.commitTurn("task-fix", "Fix clock helper");
    expect(result.committed).toBe(true);
    expect(result.touched).toContain("clock");
    service.endLiveTask("task-fix");
    await service.refresh();

    const updated = service.snapshot().extensions.find((p) => p.id === "clock");
    expect(updated?.frame).not.toBeNull();
    expect(updated?.frame?.version).not.toBe(version);
    expect(updated?.recovery).toBeUndefined();
  } finally {
    service.dispose();
  }
});
