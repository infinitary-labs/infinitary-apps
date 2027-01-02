import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { shellQuote } from "../../src/core/terminalStep/wrapper";
import { containerRuntimeSchema, isGuest, WINDOWS_RUNTIMES } from "../../src/shared/runsIn";
import { scratchDir } from "../helpers/scratchDirs";

/** The runtime this computer has, as the journey's own shell reaches it: never through the app. */
export const RUNTIME = containerRuntimeSchema
  .exclude(WINDOWS_RUNTIMES)
  .parse(process.env.INFINITARY_CONTAINER_RUNTIME ?? "docker");

const GUEST = isGuest(RUNTIME);
const LIMA = RUNTIME === "lima";
/** The program each is asked through. */
const PROGRAM = LIMA ? "limactl" : GUEST ? "tart" : RUNTIME;

/** A runtime that never answers fails its step here, since a blocked worker can end no test. */
const run = (...args: string[]) =>
  execFileSync(PROGRAM, args, {
    encoding: "utf8",
    timeout: 60_000,
    killSignal: "SIGKILL",
  }).trim();

/** What the app's launch gives it of its own, and Podman finds its containers by. */
const HOME_NAMES = ["HOME", "XDG_CONFIG_HOME", "XDG_CACHE_HOME", "XDG_DATA_HOME"];

/**
 * What the app's environment needs to reach this computer's own runtime.
 * Podman keeps its images, its containers and the database of both in the
 * person's home, and a journey's app has a throwaway one. A second database
 * hands out the first one's locks again, since both share one lock segment,
 * and then either Podman can wait for ever. Naming only the store's folder
 * (CONTAINERS_STORAGE_CONF) leaves the database behind, so the app finds a
 * `podman` that runs the real one with this process's own home, as in the app
 * a person starts. Lima keeps its machines and the images it downloaded there too,
 * and a socket's path in a throwaway home would be too long for it. Tart finds its machines and images by a variable alone.
 */
export function runtimeEnv(): Record<string, string> {
  if (GUEST && !LIMA) return { TART_HOME: process.env.TART_HOME ?? join(homedir(), ".tart") };
  if (RUNTIME !== "podman" && !LIMA) return {};
  const bin = scratchDir(`infinitary-${PROGRAM}-`);
  const lines = HOME_NAMES.map((name) => {
    const value = process.env[name];
    return value === undefined ? `unset ${name}` : `export ${name}=${shellQuote(value)}`;
  });
  const real = execFileSync("/bin/sh", ["-c", `command -v ${PROGRAM}`], {
    encoding: "utf8",
  }).trim();
  const script = ["#!/bin/sh", ...lines, `exec ${shellQuote(real)} "$@"`, ""].join("\n");
  writeFileSync(join(bin, PROGRAM), script, { mode: 0o755 });
  return { PATH: `${bin}:${process.env.PATH ?? ""}` };
}

/**
 * Every container on this computer by name, stopped ones too. Of Tart's
 * machines only those the driver names, since a Mac that runs work has other
 * tasks' machines, which come and go while a journey waits for its own to go.
 */
export function containers(): string[] {
  if (LIMA)
    return run("list", "--quiet")
      .split("\n")
      .filter((name) => name.startsWith("workenv-"))
      .sort();
  if (GUEST) {
    const machines = JSON.parse(run("list", "--source", "local", "--format", "json")) as {
      Name: string;
    }[];
    return machines
      .map(({ Name }) => Name)
      .filter((name) => name.startsWith("workenv-"))
      .sort();
  }
  const listed =
    RUNTIME === "container" ? run("ls", "-a", "-q") : run("ps", "-a", "--format", "{{.Names}}");
  return listed.split("\n").filter(Boolean).sort();
}

/** Someone else's container, which no task's close may touch. Answers its removal. */
export function startBystander(name: string): () => void {
  run("run", "-d", "--name", name, "docker.io/library/node:24-bookworm", "sleep", "600");
  return () => void run("rm", "-f", name);
}

const inside = (name: string, ...command: string[]) =>
  LIMA
    ? run("--log-level=error", "shell", "--tty=false", "--workdir=/", name, ...command)
    : run("exec", name, ...command);

/** As root, which a container's commands are and Lima's user becomes: the first process's files are root's. */
export const readInside = (name: string, file: string): string =>
  inside(name, ...(LIMA ? ["sudo", "cat", file] : ["cat", file]));

/** How many folders of this computer a container has. */
export function mountCount(name: string): number {
  // Neither app has a word on a machine's shared folders, and a guest mounts each as one of these.
  if (GUEST)
    return inside(name, "mount")
      .split("\n")
      .filter((line) => /virtio-?fs|9p|sshfs/i.test(line)).length;
  const [found] = JSON.parse(run("inspect", name)) as {
    Mounts?: unknown[];
    configuration?: { mounts?: unknown[] };
  }[];
  return (found?.Mounts ?? found?.configuration?.mounts ?? []).length;
}

/** The files in a container's own folders that hold `text`, one to a line. */
export const searchInside = (name: string, text: string): string =>
  inside(
    name,
    "sh",
    "-c",
    // grep ends with 1 for finding nothing.
    'grep -rslF -- "$1" /etc /home /opt /root /run /tmp /var /Users /private 2>/dev/null || [ $? -le 2 ]',
    "search",
    text,
  );
