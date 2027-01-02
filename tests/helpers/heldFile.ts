import { spawn } from "node:child_process";
import { existsSync, readFileSync, renameSync } from "node:fs";
import { hostEnv } from "../../src/core/hostEnv";

/** A main thread that waits on the held file itself cannot let it go, so the hold ends by itself after this. */
const HOLD_LIMIT_S = 5;

/**
 * The file's words go to `$1.kept` while a named pipe stands in its place, whose
 * open waits until somebody reads it. Reading goes on until the test puts the
 * file back, so whatever is saved meanwhile arrives in the order it was saved.
 * It says the file was let go only once it reads, so no write waits after that.
 */
const HOLD = `
mv "$1" "$1.kept" && mkfifo "$1" && echo held
if read -r -t "$2" go; then said="let go"; else said="held to its limit"; fi
exec 3<>"$1" 4>>"$1.kept"
echo "$said"
exec cat <&3 >&4
`;

/**
 * Holds every write to `file` as a disk busy with other programs' writes does:
 * the call that opens it waits until `letGo`, or for at most `limitS` seconds.
 */
export async function holdFile(
  file: string,
  limitS = HOLD_LIMIT_S,
): Promise<{
  /** Lets the writes go, and says whether they were still held. */
  letGo(): Promise<"let go" | "held to its limit">;
  /** What the file holds by now. */
  text(): string;
  /** Puts the file back in its place, with everything written to it. */
  putBack(): Promise<void>;
}> {
  const holder = spawn("bash", ["-c", HOLD, "hold", file, String(limitS)], {
    env: hostEnv(),
    stdio: ["pipe", "pipe", "inherit"],
  });
  const ended = new Promise((resolve) => holder.once("close", resolve));
  let said = "";
  const line = (at: number) =>
    new Promise<string>((resolve, reject) => {
      const look = () => {
        const lines = said.split("\n");
        if (lines.length > at + 1) resolve(lines[at] ?? "");
      };
      holder.stdout.on("data", look);
      holder.once("close", () => reject(new Error("the file's holder ended early")));
      look();
    });
  holder.stdout.setEncoding("utf8").on("data", (text: string) => {
    said += text;
  });
  await line(0);
  const kept = `${file}.kept`;
  holder.stdin.on("error", () => {});
  const letGo = async () => {
    holder.stdin.write("go\n");
    return (await line(1)) as "let go" | "held to its limit";
  };
  return {
    letGo,
    text: () => readFileSync(kept, "utf8"),
    putBack: async () => {
      // In this order: a write that finds the pipe with nobody reading it waits for good.
      await letGo();
      if (existsSync(kept)) renameSync(kept, file);
      holder.kill("SIGKILL");
      await ended;
    },
  };
}
