import { renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { scratchDir } from "../helpers/scratchDirs";

/** The file whose arrival in a `wordsHeldIn` folder lets one recording's words go. */
const WORDS_LET_GO = "words-let-go";

/**
 * Lets the words of the recording the stand-in holds in `folder` go to the
 * window: its own `text`, or `words` in its place, empty for a recording
 * with nothing to hear.
 */
export function letWordsGo(folder: string, words?: string): void {
  // Renamed once whole, so the stand-in never reads half of it.
  const written = join(folder, "words-written");
  writeFileSync(written, JSON.stringify(words ?? null));
  renameSync(written, join(folder, WORDS_LET_GO));
}

/**
 * A stand-in for the voice helper and its 1.6 GB model (src/main/voice/voiceHelperEntry.ts),
 * which every launch forks as its voice helper (INFINITARY_VOICE_HELPER_ENTRY,
 * a development run only) unless a check asks for the app's own
 * (`useAppVoiceHelper`). It speaks the helper's messages
 * (@shared/voiceRecognizer). Every recording still travels from the window
 * through the main process to a helper process; this one answers `text`
 * for any recording that arrived as PCM, and refuses one that did not.
 * Asked what its speech library can do, it lists WebGPU, as the library's
 * builds for Apple silicon and Linux x64 do, and its graphics card runs the
 * model, so speech runs in the helper on
 * every computer the suite runs on. Returns the entry's path.
 *
 * With `stuckOnce`, a folder, each helper process writes its process id
 * there as a line of `pids`, and the first recording any of them gets is
 * never answered, as a pass that never ends (#1686); a `stuck` file there
 * marks that it happened, so a later helper answers.
 *
 * With `wordsHeldIn`, a folder, each recording's words wait there until the
 * journey lets them go (`letWordsGo`), as a slow computer keeps a person
 * waiting: one release answers one recording, the oldest first, as the real
 * helper takes its recordings.
 */
export function writeVoiceHelperStandIn(
  text: string,
  { stuckOnce, wordsHeldIn }: { stuckOnce?: string; wordsHeldIn?: string } = {},
): string {
  const entry = join(scratchDir("infinitary-voice-helper-"), "voiceHelperStandIn.mjs");
  writeFileSync(
    entry,
    `import { appendFileSync, existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
const text = ${JSON.stringify(text)};
const stuckOnce = ${JSON.stringify(stuckOnce ?? null)};
const release = ${JSON.stringify(wordsHeldIn ? join(wordsHeldIn, WORDS_LET_GO) : null)};
const port = process.parentPort;
const waiting = [];
if (release)
  setInterval(() => {
    if (waiting.length === 0 || !existsSync(release)) return;
    const words = JSON.parse(readFileSync(release, "utf8"));
    rmSync(release);
    port.postMessage({ id: waiting.shift(), type: "result", text: words ?? text });
  }, 10);
if (stuckOnce) appendFileSync(join(stuckOnce, "pids"), process.pid + "\\n");
port.on("message", ({ data }) => {
  if (data.type === "transcribe" && stuckOnce && !existsSync(join(stuckOnce, "stuck"))) {
    writeFileSync(join(stuckOnce, "stuck"), "");
    return;
  }
  if (data.type === "ability") {
    port.postMessage({ id: data.id, type: "ability", providers: ["cpu", "webgpu"] });
  } else if (data.type === "half-precision") {
    port.postMessage({ id: data.id, type: "half-precision", runs: true });
  } else if (data.type === "init") {
    port.postMessage({ id: data.id, type: "ready" });
  } else if (data.audio instanceof Float32Array && data.audio.length > 0) {
    if (release) waiting.push(data.id);
    else port.postMessage({ id: data.id, type: "result", text });
  } else {
    port.postMessage({ id: data.id, type: "error", message: "No recording arrived." });
  }
});
`,
  );
  return entry;
}
