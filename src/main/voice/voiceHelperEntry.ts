import { existsSync } from "node:fs";
import { access } from "node:fs/promises";
import { basename, join } from "node:path";
import {
  createRecognizerHandler,
  type HalfPrecisionRequest,
  type HalfPrecisionResponse,
  LIVE_MODEL_ID,
  type RecognizerLogLine,
  type RecognizerRequest,
  type RecognizerResponse,
  type SpeechAbilityRequest,
  type SpeechAbilityResponse,
  speechDevice,
  type Transcriber,
  WHISPER_MODEL_ID,
  WHISPER_PIPELINE_OPTIONS,
} from "@shared/voiceRecognizer";
import { speechCheck } from "../../core/call/speechDetector";
import { type ProbeLibrary, runsHalfPrecision } from "./halfPrecisionProbe";
import { createListenHandler, type LiveLibrary, loadLiveRecognizer } from "./liveRecognizer";

/**
 * The voice helper's entry (docs/architecture.md section 8): Whisper in a
 * process of its own, an Electron utility process the main process starts
 * on the first recording and ends after three idle minutes
 * (./voiceHelper.ts). ONNX Runtime's native build runs the model here on the
 * graphics provider it lists (`speechDevice`), so its graphics work and
 * memory stay out of the window and out of the process that draws it. Asked
 * what that library can do (`SpeechAbilityRequest`), it answers the
 * providers it lists without opening a graphics device; asked whether the
 * card can run the model (`HalfPrecisionRequest`), it opens one for a single
 * small step, never the model. The main process keeps a second one of these
 * for the live model alone, which runs on the processor (`ListenRequest`).
 *
 * The models directory arrives as the last argument; the weights are read
 * from disk there and nowhere else. The argument before it is a call's speech
 * detector, which tells a person from a noise. Audio arrives in messages and
 * leaves as words; nothing here writes a file or opens a connection (D-13).
 * Entry-point only - it runs on load: the app forks it, and only its test
 * imports it, with a stand-in port.
 */

const [speechModelPath = "", modelsDir = ""] = process.argv.slice(-2);

// This process never needs the network: refuse it before the model library
// loads, so nothing it does can reach out.
globalThis.fetch = () => Promise.reject(new Error("The voice helper has no network."));

type ParentPort = {
  postMessage: (
    message: RecognizerResponse | SpeechAbilityResponse | HalfPrecisionResponse | RecognizerLogLine,
  ) => void;
  on: (
    event: "message",
    listener: (event: {
      data: RecognizerRequest | SpeechAbilityRequest | HalfPrecisionRequest;
    }) => void,
  ) => void;
};

const parentPort = (process as unknown as { parentPort?: ParentPort }).parentPort;

/** Keeps a line in the app's voice log, through the main process. */
const log = (line: string) => parentPort?.postMessage({ type: "log", line });

/**
 * The providers this computer's speech library lists, or null where it has
 * no build or fails to load. A failed load is logged: on a Windows PC
 * without the Visual C++ runtime the library's own error was the only sign
 * that speech had fallen back to the window (#1517).
 */
async function libraryProviders(): Promise<string[] | null> {
  try {
    const { listSupportedBackends } = await import("onnxruntime-node");
    return listSupportedBackends().map((backend) => backend.name);
  } catch (error) {
    log(
      // i18n-exempt: a voice log line, never shown to a person
      `The speech library did not load: ${error instanceof Error ? error.message : String(error)}`,
    );
    return null;
  }
}

/** Whether this computer's graphics card runs the encoder's 16-bit work, or null where the check could not say. */
async function cardRunsHalfPrecision(): Promise<boolean | null> {
  try {
    const device = speechDevice((await libraryProviders()) ?? []);
    if (!device) return null;
    return await runsHalfPrecision(
      (await import("onnxruntime-node")) as unknown as ProbeLibrary,
      device,
    );
  } catch (error) {
    log(
      // i18n-exempt: a voice log line, never shown to a person
      `The graphics card check failed: ${error instanceof Error ? error.message : String(error)}`,
    );
    return null;
  }
}

async function load(): Promise<Transcriber | null> {
  // Without weights there is nothing to load (development and the
  // end-to-end suite can show the voice controls without them), and the
  // GPU device is never opened.
  if (!existsSync(join(modelsDir, WHISPER_MODEL_ID, "config.json"))) return null;
  const device = speechDevice((await libraryProviders()) ?? []);
  if (!device) throw new Error("This computer's speech library cannot use its graphics card.");
  const { env, pipeline } = await import("@huggingface/transformers");
  env.allowRemoteModels = false;
  env.allowLocalModels = true;
  env.localModelPath = modelsDir;
  env.useFSCache = false;
  // Asked only for a weights file's path, the library still opens the file and
  // queues all of it in JavaScript memory, where nothing reads it. Freeing
  // those 1.6 GB froze a transcription for 4 to 11 s (#2655). A path answered
  // from its cache opens nothing; it asks by the local path, then by the web
  // address, and needs both answered.
  env.useCustomCache = true;
  env.customCache = {
    match: async (key: string) => {
      const file = join(modelsDir, WHISPER_MODEL_ID, "onnx", basename(key));
      if (!file.endsWith(".onnx")) return undefined;
      return access(file).then(
        () => file,
        () => undefined,
      );
    },
    put: async () => {},
  };
  const asr = await pipeline("automatic-speech-recognition", WHISPER_MODEL_ID, {
    ...WHISPER_PIPELINE_OPTIONS,
    device,
  });
  return asr as unknown as Transcriber;
}

const handle = createRecognizerHandler(load, log, speechCheck(speechModelPath));

const listen = createListenHandler(async () =>
  loadLiveRecognizer(
    join(modelsDir, LIVE_MODEL_ID),
    (await import("onnxruntime-node")) as unknown as LiveLibrary,
  ),
);

parentPort?.on("message", ({ data }) => {
  if (data.type === "ability") {
    void libraryProviders().then((providers) =>
      parentPort.postMessage({ id: data.id, type: "ability", providers }),
    );
    return;
  }
  if (data.type === "half-precision") {
    void cardRunsHalfPrecision().then((runs) =>
      parentPort.postMessage({ id: data.id, type: "half-precision", runs }),
    );
    return;
  }
  const answer = data.type === "listen" ? listen(data) : handle(data);
  void answer.then((response) => parentPort.postMessage(response));
});
