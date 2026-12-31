import { execFileSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import {
  appendFileSync,
  chmodSync,
  existsSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join, sep } from "node:path";
import type { AttachmentRef } from "@shared/attachments";
import { AUTOMATIC_COMPUTER } from "@shared/placement";
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { demoEncoder } from "../../../tests/e2e/demoEncoder";
import {
  type PlacementWorld,
  world as placementWorld,
} from "../../../tests/helpers/automaticPlacementWorld";
import {
  catalogLessRouter,
  type FakeCrewmate,
  fakeCrewmate,
  fakeCrewTimersEachTest,
  intentOf,
  setup,
  tick,
} from "../../../tests/helpers/crewHarness";
import { pngImage } from "../../../tests/helpers/images";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { attachmentPath, initAttachmentsDir, keepFiles, keepImages } from "../attachments";
import { configureSettingsPath, resetLoginPathForTests } from "../hostEnv";
import type { AutomaticPlacement } from "../placed/automaticPlacement";
import type { ModelCapability } from "../routing/capability";
import type { Router } from "../routing/router";
import type { PiModelRef } from "../routing/routingEngine";
import { LOCAL_MACHINE_ID } from "../session/session";
import type { TaskService } from "../tasks/taskService";
import { briefVideoFrames } from "./briefVideoFrames";
import { briefPictureNeeds, CrewBrief } from "./crewBrief";

// The goal this covers (public issue #2256): a video the captain attaches
// reaches a crewmate's model, which on Codex cannot take video (the backend
// refuses video_read), as frames it can see, and never stops, holds or fails
// a start that works without them.
//
// The FFmpeg is the pinned build the demo recorder fetches on first use; it
// publishes none for Windows, and a sh script stands in for one elsewhere, so
// Windows runs none of these.
const windows = process.platform === "win32";
const ffmpeg = windows ? "" : await demoEncoder();

/**
 * The search path a person has: `program` on it as their `ffmpeg`, or no
 * FFmpeg at all. Given as a settings file's, since the host otherwise adds the
 * folders installers use, where the computer running this may keep its own.
 */
function searchPath(program?: string): void {
  const bin = scratchDir("infinitary-video-bin-");
  if (program) symlinkSync(program, join(bin, "ffmpeg"));
  vi.stubEnv("PATH", bin);
  configureSettingsPath([bin]);
}

const usualPath = process.env.PATH;

beforeEach(() => searchPath(ffmpeg));
afterEach(() => {
  vi.unstubAllEnvs();
  resetLoginPathForTests();
});

/**
 * A QuickTime movie, the container a Mac's screen recording comes in: red
 * for `redSeconds`, then blue for `blueSeconds`, 320x240 at 10 frames a
 * second, so frame k is taken at k/10 seconds.
 */
function redThenBlueMovie(dir: string, redSeconds = 2, blueSeconds = 2): string {
  const path = join(dir, `screen-${redSeconds}-${blueSeconds}.mov`);
  execFileSync(ffmpeg, [
    "-v",
    "error",
    "-f",
    "lavfi",
    "-i",
    `color=red:s=320x240:d=${redSeconds}:r=10`,
    "-f",
    "lavfi",
    "-i",
    `color=blue:s=320x240:d=${blueSeconds}:r=10`,
    "-filter_complex",
    "[0:v][1:v]concat=n=2:v=1:a=0",
    "-c:v",
    "mpeg4",
    "-q:v",
    "2",
    path,
  ]);
  return path;
}

/** A 64x48 picture of one colour standing in for one the captain sent; each colour is a different picture. */
function captainPicture(
  dir: string,
  colour: string,
): { mimeType: string; data: string; name: string } {
  const name = `captain-${colour}.png`;
  const path = join(dir, name);
  execFileSync(ffmpeg, [
    "-v",
    "error",
    "-f",
    "lavfi",
    "-i",
    `color=${colour}:s=64x48:d=0.1`,
    "-frames:v",
    "1",
    path,
  ]);
  return { mimeType: "image/png", data: readFileSync(path).toString("base64"), name };
}

function keptMovie(movie: string, name = "screen.mov") {
  const [kept] = keepFiles(randomUUID(), [{ name, data: readFileSync(movie).toString("base64") }]);
  if (!kept) throw new Error("the movie was not kept");
  return kept;
}

/** A kept file's record as another computer wrote it, before the first mate moved here with its folders. */
function writtenElsewhere(kept: ReturnType<typeof keptMovie>) {
  const names = kept.path.split(sep).slice(-2);
  return { ...kept, path: ["C:", "Users", "before", "attachments", ...names].join("\\") };
}

/** The colour at the middle of each frame on a 2x2 sheet of 320x240 frames with 8 px between them. */
function tileColours(sheetJpeg: Buffer, dir: string): string[] {
  const file = join(dir, `${randomUUID()}.jpg`);
  writeFileSync(file, sheetJpeg);
  const width = 320 * 2 + 8;
  const rgb = execFileSync(ffmpeg, [
    "-v",
    "error",
    "-i",
    file,
    "-f",
    "rawvideo",
    "-pix_fmt",
    "rgb24",
    "-",
  ]);
  const centres = [
    [160, 120],
    [160 + 328, 120],
    [160, 120 + 248],
    [160 + 328, 120 + 248],
  ];
  return centres.map(([x = 0, y = 0]) => {
    const at = (y * width + x) * 3;
    const [r = 0, g = 0, b = 0] = [rgb[at], rgb[at + 1], rgb[at + 2]];
    if (r > 180 && g < 70 && b < 70) return "red";
    if (b > 180 && r < 70 && g < 70) return "blue";
    return `rgb(${r},${g},${b})`;
  });
}

/**
 * A video too large to keep a copy of, as a message records it: a reference
 * to where it stays, on the first mate's computer or another one.
 */
function referencedMovie(
  movie: string,
  name: string,
  computer = { computer: "home", computerId: LOCAL_MACHINE_ID },
) {
  const [kept] = keepFiles(
    randomUUID(),
    [
      {
        kind: "reference",
        name,
        path: movie,
        bytes: statSync(movie).size,
        sha256: createHash("sha256").update(readFileSync(movie)).digest("hex"),
      },
    ],
    computer,
  );
  if (!kept) throw new Error("the movie was not referenced");
  return kept;
}

/** The model the goal names, which reads pictures. */
const ASTRA = { provider: "openai-codex", id: "gpt-6.3-astra" };

function briefFor(dir: string) {
  return new CrewBrief(
    {
      tasks: {
        get: () => undefined,
        graph: { discoveredOrigins: () => [], replacedPredecessors: () => [] },
        capture: { pictures: () => [], messageFiles: () => [] },
      } as unknown as ConstructorParameters<typeof CrewBrief>[0]["tasks"],
      router: {
        takesFrames: (ref: PiModelRef) => ref.id === ASTRA.id,
      } as unknown as ConstructorParameters<typeof CrewBrief>[0]["router"],
      machines: {
        sourceFile: true,
        takesHandover: () => true,
      } as unknown as ConstructorParameters<typeof CrewBrief>[0]["machines"],
    } as ConstructorParameters<typeof CrewBrief>[0],
    {
      cards: {} as never,
      machineOf: () => "local",
      deliverHandover: async (_taskId, _path, name) => ({
        file: name,
        path: join(dir, "handover", name),
      }),
      knowledgeFor: () => undefined,
      backendOf: () => undefined,
      builderText: () => false,
      workspaceRetired: async () => {},
    },
  );
}

describe.skipIf(windows)("a video attached to a crewmate's brief", () => {
  it("rides as a sheet of frames in time order, named with when each was taken, beside the video's own path", async () => {
    const dir = scratchDir("infinitary-brief-video-");
    initAttachmentsDir(join(dir, "attachments"));
    const kept = keptMovie(redThenBlueMovie(dir));

    const result = await briefFor(dir).briefPictures("t1", [], [kept], ASTRA);

    expect(result.section).toContain("Attached file screen.mov (");
    expect(result.section).toContain("handover/screen.mov (copy in your hand-over folder).");
    expect(result.section).toContain(
      "Frames of screen.mov (4.0 s long): 1 picture rides with this brief, 4 frames to a picture, read left to right then top to bottom, taken at 0.5, 1.5, 2.5, 3.5 seconds.",
    );
    expect(result.images).toHaveLength(1);
    const sheet = result.images?.[0];
    expect(sheet?.mimeType).toBe("image/jpeg");
    expect(tileColours(Buffer.from(sheet?.data ?? "", "base64"), dir)).toEqual([
      "red",
      "red",
      "blue",
      "blue",
    ]);
    // The app keeps its own copy, so a retried first turn carries the sheet too.
    expect(result.riding).toHaveLength(1);
    const [ref] = result.riding;
    expect(ref && existsSync(attachmentPath(ref))).toBe(true);
  });

  it("rides as frames when its record names a folder on the computer the first mate moved from", async () => {
    const dir = scratchDir("infinitary-brief-video-home-moved-");
    initAttachmentsDir(join(dir, "attachments"));
    const kept = writtenElsewhere(keptMovie(redThenBlueMovie(dir)));

    const result = await briefFor(dir).briefPictures("t1", [], [kept], ASTRA);

    expect(result.section).toContain("Frames of screen.mov (4.0 s long): 1 picture rides");
    expect(result.images).toHaveLength(1);
  });

  it("samples a video whose length is not a whole number of sheets up to its last stretch, naming each frame's real time", async () => {
    const dir = scratchDir("infinitary-brief-video-odd-");
    initAttachmentsDir(join(dir, "attachments"));
    // 4.5 s: two sheets of four, so each frame stands for 0.5625 s and is
    // the first frame at or past the middle of its share: 0.28 s is taken
    // at 0.3, ... 4.22 s at 4.3, inside the video's last half second.
    const kept = keptMovie(redThenBlueMovie(dir, 2.5, 2));

    const result = await briefFor(dir).briefPictures("t1", [], [kept], ASTRA);

    expect(result.section).toContain(
      "Frames of screen.mov (4.5 s long): 2 pictures ride with this brief, 4 frames to a picture, read left to right then top to bottom, taken at 0.3, 0.9, 1.5, 2, 2.6, 3.1, 3.7, 4.3 seconds.",
    );
    const sheets = (result.images ?? []).map((image) =>
      tileColours(Buffer.from(image.data, "base64"), dir),
    );
    expect(sheets).toEqual([
      ["red", "red", "red", "red"],
      ["blue", "blue", "blue", "blue"],
    ]);
  });

  it("takes only the picture places the captain's pictures leave, theirs first", async () => {
    const dir = scratchDir("infinitary-brief-video-full-");
    initAttachmentsDir(join(dir, "attachments"));
    const kept = keptMovie(redThenBlueMovie(dir));
    const pictures = keepImages(
      randomUUID(),
      ["green", "yellow", "purple", "orange"].map((colour) => captainPicture(dir, colour)),
    );

    const full = await briefFor(dir).briefPictures("t1", pictures, [kept], ASTRA);
    const oneLeft = await briefFor(dir).briefPictures("t1", pictures.slice(0, 3), [kept], ASTRA);

    expect(full.images?.map((image) => image.mimeType)).toEqual(Array(4).fill("image/png"));
    expect(full.section).toContain(
      "No frames of screen.mov ride with this brief: earlier pictures fill its turn. The video itself is in your hand-over folder.",
    );
    expect(oneLeft.images?.map((image) => image.mimeType)).toEqual([
      "image/png",
      "image/png",
      "image/png",
      "image/jpeg",
    ]);
    expect(oneLeft.riding.slice(0, 3)).toEqual(pictures.slice(0, 3));
  });

  it("frames a video too large to keep where it stays on the first mate's computer, and says one elsewhere gets none", async () => {
    const dir = scratchDir("infinitary-brief-video-big-");
    initAttachmentsDir(join(dir, "attachments"));
    const here = referencedMovie(redThenBlueMovie(dir), "big.mov");
    const far = referencedMovie(redThenBlueMovie(dir, 1, 1), "far.mov", {
      computer: "studio-pc",
      computerId: "device-studio",
    });
    const changedMovie = redThenBlueMovie(dir, 3, 1);
    const changed = referencedMovie(changedMovie, "changed.mov");
    appendFileSync(changedMovie, Buffer.alloc(16));

    const result = await briefFor(dir).briefPictures("t1", [], [here, far, changed], ASTRA);

    expect(result.section).toContain(
      "Frames of big.mov (4.0 s long): 1 picture rides with this brief, 4 frames to a picture, read left to right then top to bottom, taken at 0.5, 1.5, 2.5, 3.5 seconds. They sample the video; the video itself, every moment at full size, stays on the first mate's computer, as its own line here says.",
    );
    expect(result.section).toContain("Attached file big.mov (");
    expect(result.section).toContain(
      "No frames of far.mov ride with this brief: it stays on studio-pc, and frames are made only from a video on the first mate's computer.",
    );
    expect(result.section).not.toContain("Frames of changed.mov");
    expect(result.images).toHaveLength(1);
    expect(tileColours(Buffer.from(result.images?.[0]?.data ?? "", "base64"), dir)).toEqual([
      "red",
      "red",
      "blue",
      "blue",
    ]);
  });

  it("asks routing for a picture reader as an extra, only while a video and an FFmpeg are there to frame it", async () => {
    const dir = scratchDir("infinitary-brief-video-route-");
    initAttachmentsDir(join(dir, "attachments"));
    const movie = redThenBlueMovie(dir);
    const tasks = {
      get: () => undefined,
      graph: { discoveredOrigins: () => [], replacedPredecessors: () => [] },
      capture: { pictures: () => [], messageFiles: () => [] },
    } as unknown as TaskService;
    const needs = (
      files: Parameters<typeof briefPictureNeeds>[4],
      pictures: AttachmentRef[] = [],
    ) => briefPictureNeeds(tasks, "t1", undefined, pictures, files);
    const kept = keptMovie(movie);
    const here = referencedMovie(movie, "big.mov");
    const far = referencedMovie(movie, "far.mov", {
      computer: "studio-pc",
      computerId: "device-studio",
    });
    const notes = keptMovie(movie, "notes.pdf");
    const pictures = keepImages(randomUUID(), [captainPicture(dir, "green")]);

    expect(await needs([])).toEqual({});
    expect(await needs([notes, far])).toEqual({});
    expect(await needs([kept])).toEqual({ frames: true });
    expect(await needs([writtenElsewhere(kept)])).toEqual({ frames: true });
    expect(await needs([here])).toEqual({ frames: true });
    // The captain's own picture stays a need, a video beside it or not.
    expect(await needs([kept], pictures)).toEqual({ images: true });
    searchPath();
    expect(await needs([kept])).toEqual({});
    searchPath(ffmpeg);
    rmSync(kept.path);
    appendFileSync(movie, Buffer.alloc(16));
    expect(await needs([kept, here])).toEqual({});
  });
});

/** A program standing in for the person's FFmpeg, as a sh script. */
function program(dir: string, name: string, script: string): string {
  const path = join(dir, name);
  writeFileSync(path, script);
  chmodSync(path, 0o755);
  return path;
}

describe.skipIf(windows)("a video whose frames cannot be made", () => {
  // The maintainers' ask: one limit for a message's videos together, and the
  // line says it took too long. The stand-in never answers, so the limit alone
  // ends the wait; it is run out by hand once the first video's run is under way.
  it("waits once for all of a message's videos, then says each took too long", async () => {
    const dir = scratchDir("infinitary-brief-video-slow-");
    const log = join(dir, "runs");
    searchPath(program(dir, "slow", `#!/bin/sh\necho run >> "${log}"\nexec /bin/sleep 60\n`));
    const limit = new AbortController();
    const videos = ["first.mp4", "second.mp4"].map((name) => ({ name, path: join(dir, name) }));

    const making = briefVideoFrames(videos, 4, () => true, limit.signal);
    await vi.waitFor(() => expect(existsSync(log)).toBe(true), { timeout: 10_000 });
    limit.abort();

    expect(await making).toEqual({
      riding: [],
      images: [],
      lines: ["first.mp4", "second.mp4"].map(
        (name) =>
          `No frames of ${name} ride with this brief: making them took too long, so your start went on without them. The video itself is in your hand-over folder.`,
      ),
    });
    expect(readFileSync(log, "utf8")).toBe("run\n");
  });

  it.each([
    {
      failure: "a program that cannot be run",
      prepare: (dir: string) => searchPath(program(dir, "broken", "#!/no/such/interpreter\n")),
      why: "making them failed on the first mate's computer",
    },
    {
      failure: "a run Node refuses before it starts, as it does a .cmd on Windows",
      name: "screen\0.mov",
      why: "making them failed on the first mate's computer",
    },
    {
      failure: "sheets that cannot be saved",
      prepare: (dir: string) => initAttachmentsDir(join(dir, "screen-2-2.mov", "attachments")),
      why: "making them failed on the first mate's computer",
    },
    {
      failure: "a file that is no video",
      prepare: (dir: string) => writeFileSync(join(dir, "screen-2-2.mov"), "not a video"),
      why: "FFmpeg could not read it as a video",
    },
  ])("says so on $failure, and the start goes on", async ({ prepare, name, why }) => {
    const dir = scratchDir("infinitary-brief-video-failed-");
    initAttachmentsDir(join(dir, "attachments"));
    const movie = redThenBlueMovie(dir);
    prepare?.(dir);
    const path = name ? join(dir, name) : movie;

    expect(await briefVideoFrames([{ name: "screen.mov", path }], 4, () => true)).toEqual({
      riding: [],
      images: [],
      lines: [
        `No frames of screen.mov ride with this brief: ${why}. The video itself is in your hand-over folder.`,
      ],
    });
  });
});

// Two models OpenRouter serves, each def as its catalog lists it.
const TEXT_ONLY = { provider: "openrouter", id: "deepseek/deepseek-v4-pro" };
const READS_PICTURES = { provider: "openrouter", id: "google/gemini-3.5-flash" };
const DEFS = new Map<string, ModelCapability>([
  [TEXT_ONLY.id, { reasoning: true, input: ["text"], contextWindow: 1_048_576 }],
  [READS_PICTURES.id, { reasoning: true, input: ["text", "image"], contextWindow: 1_048_576 }],
]);
const TEXT_ONLY_LINE =
  "No frames of screen.mov ride with this brief: your model is not known to read pictures, and frames are pictures. The video itself is in your hand-over folder.";

/** An outage as Codex words it, which the crew retries. */
const OUTAGE = "Codex error: An error occurred while processing your request. Please try again.";

type Extras = Parameters<typeof catalogLessRouter>[2];

/** A crew over these models, each session running the model it was opened for. */
function crewOver(
  models: PiModelRef[],
  options: Extras = {},
  automatic?: Pick<AutomaticPlacement, "choose">,
) {
  const crew: FakeCrewmate[] = [];
  /** What the open conversation runs on, for a case that moves it. */
  const running: { model?: PiModelRef } = {};
  const world = setup(fakeCrewmate(), {
    realRouter: (db) =>
      catalogLessRouter(db, models, { capabilityFor: (ref) => DEFS.get(ref.id), ...options }),
    ...(automatic ? { automatic } : {}),
    open: async (spec) => {
      running.model = spec.model;
      const crewmate = fakeCrewmate();
      crewmate.modelRef = () => running.model;
      crew.push(crewmate);
      return crewmate;
    },
  });
  return { ...world, crew, running };
}

/** Starts a task from a message carrying a video, with any other pictures it names. */
async function startWithVideo(
  { supervisor, crew }: ReturnType<typeof crewOver>,
  input: Partial<Parameters<typeof supervisor.intake.commission>[0]> = {},
) {
  const { taskId } = await supervisor.intake.commission({
    title: "Find the jump",
    intent: intentOf("find where the ball jumps in this recording"),
    messageFiles: [keptMovie(redThenBlueMovie(scratchDir("infinitary-video-sent-")))],
    ...input,
  });
  await vi.waitFor(() => expect(crew[0]?.promptCalls).toHaveLength(1), { timeout: 10_000 });
  return { taskId, crewmate: crew[0] as FakeCrewmate };
}

describe.skipIf(windows)("a start whose message carries only a video", () => {
  it("prefers a model that reads pictures at its level, whose first turn carries the frames", async () => {
    const world = crewOver([TEXT_ONLY, READS_PICTURES]);

    const { crewmate } = await startWithVideo(world);

    expect(world.running.model).toEqual(READS_PICTURES);
    expect(crewmate.promptImageCalls[0]?.map((image) => image.mimeType)).toEqual(["image/jpeg"]);
    expect(crewmate.promptCalls[0]).toContain("Frames of screen.mov (4.0 s long): 1 picture rides");
  });

  // Automatic picks the model with the computer, before the start routes.
  it("prefers that model too on Automatic, where choosing the computer chooses it", async () => {
    let computers: PlacementWorld | undefined;
    const world = crewOver(
      [TEXT_ONLY, READS_PICTURES],
      {},
      {
        choose: (...args) => (computers as PlacementWorld).placement.choose(...args),
      },
    );
    computers = placementWorld(undefined, {
      tasks: world.tasks,
      router: world.router as Router,
      repo: (id) => world.repos.get(id),
    });
    onTestFinished(computers.dispose);
    // A project needs git, which is searched for after the folder holding the FFmpeg.
    vi.stubEnv("PATH", usualPath);
    const path = scratchDir("infinitary-video-ledger-");
    execFileSync("git", ["-C", path, "init", "--initial-branch=main"]);
    const { repo } = await world.repos.setup({ kind: "adopt", path, name: "ledger" });
    world.repos.setRunsOn(repo.id, AUTOMATIC_COMPUTER);

    const { taskId, crewmate } = await startWithVideo(world, { repoId: repo.id });

    expect(world.tasks.get(taskId)?.placement?.snapshot.model).toEqual(READS_PICTURES);
    expect(world.running.model).toEqual(READS_PICTURES);
    expect(crewmate.promptImageCalls[0]).toHaveLength(1);
  });

  it("starts as it does without the video when the computer has no FFmpeg, saying so", async () => {
    searchPath();
    const usual = crewOver([TEXT_ONLY, READS_PICTURES]);
    const reader = crewOver([READS_PICTURES]);

    const first = await startWithVideo(usual);
    const second = await startWithVideo(reader);

    expect(usual.running.model).toEqual(TEXT_ONLY);
    expect(first.crewmate.promptImageCalls).toEqual([undefined]);
    expect(second.crewmate.promptImageCalls).toEqual([undefined]);
    expect(second.crewmate.promptCalls[0]).toContain(
      "No frames of screen.mov ride with this brief: the first mate's computer has no FFmpeg to read the video. The video itself is in your hand-over folder.",
    );
  });

  it.each([
    { ask: "every model reads text only", models: [TEXT_ONLY] },
    {
      ask: "an on demand ask, whose level holds only a model that reads text",
      models: [TEXT_ONLY, READS_PICTURES],
      slotsFor: (model: PiModelRef) =>
        model.id === TEXT_ONLY.id ? (["premium"] as const) : (["high"] as const),
      shape: { premium_ask: true },
    },
    {
      ask: "a named model that reads text only",
      models: [READS_PICTURES, TEXT_ONLY],
      shape: { override_model_id: `${TEXT_ONLY.provider}/${TEXT_ONLY.id}` },
    },
  ])(
    "starts with the file and one line saying why no frames ride: $ask",
    async ({ models, slotsFor, shape }) => {
      const world = crewOver(models, slotsFor ? { slotsFor } : {});

      const { taskId, crewmate } = await startWithVideo(world, shape ? { shape } : {});

      expect(world.running.model).toEqual(TEXT_ONLY);
      expect(world.tasks.get(taskId)).toMatchObject({ status: "active", gate: null });
      expect(crewmate.promptImageCalls).toEqual([undefined]);
      const brief = crewmate.promptCalls[0] ?? "";
      expect(brief.split(TEXT_ONLY_LINE)).toHaveLength(2);
      expect(brief).toMatch(
        /Attached file screen\.mov \(\d+ KB\): .*screen\.mov \(copy in your hand-over folder\)\./,
      );
    },
  );
});

// The maintainers' ask: moves read the same needs, so they follow the same rule.
it.skipIf(windows)(
  "moves a task with a video to the text-only model at its level, never a lower one for its frames",
  async () => {
    const sol = { provider: "openai-codex", id: "gpt-6.1-sol" };
    const world = crewOver([sol, TEXT_ONLY, READS_PICTURES], {
      capabilityFor: (ref) =>
        ref.id === sol.id
          ? { reasoning: true, input: ["text", "image"], contextWindow: 500_000 }
          : DEFS.get(ref.id),
      slotsFor: (model) =>
        model.id === READS_PICTURES.id ? (["medium"] as const) : (["high"] as const),
    });
    const words = "find where the ball jumps in this recording";
    const files = [keptMovie(redThenBlueMovie(scratchDir("infinitary-video-moved-")))];
    const { taskId } = await startWithVideo(world, {
      messageFiles: files,
      shape: { intelligence: "high" },
    });
    // The captain's message attaches to the task once its spawn returns.
    world.tasks.capture.openAsk({ id: "jump", text: words, messageFiles: files });
    world.tasks.capture.attachAsk("jump", taskId, "tool:create_task");
    expect(world.running.model).toEqual(sol);

    const plan = await world.supervisor.moves.planMove(taskId);

    expect(plan).toMatchObject({ choice: TEXT_ONLY });
    expect("preview" in plan && plan.preview.reasons).toContain(
      "frames of the attached video do not ride: no model that reads pictures serves this as well",
    );
  },
);

describe.skipIf(windows)("a first turn sent again after its provider failed", () => {
  fakeCrewTimersEachTest();

  /**
   * The provider fails the first turn before the conversation reads it, and
   * the lane's sweep sends it again past the retry's longest backoff.
   */
  async function sendAgain(
    { supervisor }: ReturnType<typeof crewOver>,
    { taskId, crewmate }: Awaited<ReturnType<typeof startWithVideo>>,
  ) {
    crewmate.emit({ type: "turn_failed", taskId, error: OUTAGE });
    crewmate.emit({ type: "turn_end", taskId });
    crewmate.finishPrompt();
    await tick();
    await vi.advanceTimersByTimeAsync(16 * 60_000);
    await supervisor.watch.sweepInbox(Date.now());
    await vi.waitFor(() => expect(crewmate.promptCalls).toHaveLength(2));
  }

  it("carries its frames again", async () => {
    const world = crewOver([READS_PICTURES]);
    const started = await startWithVideo(world);

    await sendAgain(world, started);

    expect(started.crewmate.promptImageCalls[1]).toHaveLength(1);
    expect(started.crewmate.promptCalls[1]).not.toContain("do not ride this turn");
  });

  it("goes without them, saying so, on a model that reads text only", async () => {
    const world = crewOver([READS_PICTURES, TEXT_ONLY]);
    const started = await startWithVideo(world);

    world.running.model = TEXT_ONLY;
    await sendAgain(world, started);

    expect(started.crewmate.promptImageCalls[1] ?? []).toEqual([]);
    expect(started.crewmate.promptCalls[1]).toContain(
      "The video frames your brief names do not ride this turn: your model is not known to read pictures, and frames are pictures. The video itself is where your brief says.",
    );
  });

  it("keeps the captain's own picture when a frame's copy is gone", async () => {
    const world = crewOver([READS_PICTURES]);
    const started = await startWithVideo(world, {
      attachments: keepImages(randomUUID(), [{ ...pngImage, name: "ball.png" }]),
    });
    const row = world.inbox.inFlight(started.taskId)[0]?.facts;
    if (row?.kind !== "attachments-kept") throw new Error("the brief kept no pictures");
    expect(row).toMatchObject({ frames: 1 });

    rmSync(attachmentPath(row.attachments[1] as AttachmentRef));
    await sendAgain(world, started);

    expect(started.crewmate.promptImageCalls[1]).toEqual([pngImage]);
    expect(started.crewmate.promptCalls[1]).toContain(
      "The video frames your brief names do not ride this turn: their saved copies are gone.",
    );
  });
});
