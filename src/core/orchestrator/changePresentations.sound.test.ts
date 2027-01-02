import { createHash } from "node:crypto";
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import { DEMO_POSTER, DEMO_RECORDING } from "../../../tests/e2e/demoFixtures";
import { arrange, HEAD, TASK } from "../../../tests/helpers/changePresentationsHarness";
import { MOVING_BOX_SOUND_MP4, movingBoxBytes } from "../../../tests/helpers/mp4Fixture";
import { seedDelivery } from "../../../tests/helpers/taskDelivery";
import { stageChangePresentation } from "../pi/changePresentation";
import { recordValidation } from "../tasks/liveValidation";

const sha256 = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");

async function publishedStoryWithRecordings() {
  const at = await arrange();
  const sounding = readFileSync(MOVING_BOX_SOUND_MP4);
  const silent = movingBoxBytes();
  const poster = DEMO_POSTER.bytes;
  if (!poster) throw new Error("The recording fixture needs its real poster bytes");
  writeFileSync(join(at.worktree, "sounding.mp4"), sounding);
  writeFileSync(join(at.worktree, "silent.mp4"), silent);
  writeFileSync(join(at.worktree, "poster.png"), poster);

  // A live validation recording, kept in the card's folder as the host keeps one.
  const kept = (bytes: Buffer, extension: string) => {
    const file = `${TASK}-${sha256(bytes).slice(0, 32)}.${extension}`;
    writeFileSync(join(at.media, file), bytes);
    return file;
  };
  const proofVideo = kept(sounding, "mp4");
  const proofPoster = kept(poster, "png");
  const scenario = {
    id: "alert",
    source: "The new alert is heard.",
    importance: "required" as const,
    action: "Trigger the alert.",
    expected: "The alert sounds.",
    adverse: "Silence.",
    environment: "The app with a scripted model.",
    signal: "The recording's sound.",
    boundary: "The alert",
  };
  let proof = recordValidation(
    undefined,
    { kind: "plan", previousRevision: 0, reason: "Hear the alert.", scenarios: [scenario] },
    { head: HEAD, deviceId: null, at: 1 },
  );
  proof = recordValidation(
    proof,
    {
      kind: "run",
      id: "alert",
      head: HEAD,
      scenarioRevision: 1,
      completion: "complete",
      verdict: "go",
      reason: "The alert sounded.",
      observations: [
        {
          scenario: "alert",
          result: "pass",
          live: true,
          actual: "The alert sounded.",
          evidence: ["recording"],
          standIns: [],
          unproven: [],
          attempted: [],
        },
      ],
      evidence: [
        {
          id: "recording",
          description: "The alert as recorded",
          digest: sha256(sounding),
          bytes: sounding.length,
          file: proofVideo,
          picture: `app-frame://images/${proofPoster}`,
          media: `app-frame://media/${proofVideo}`,
          durationMs: DEMO_RECORDING.durationMs,
          posterFile: proofPoster,
          posterDigest: sha256(poster),
        },
      ],
    },
    { head: HEAD, deviceId: null, at: 2 },
  );
  const revision = proof.runs.at(-1)?.revision ?? 0;
  proof = recordValidation(
    proof,
    {
      kind: "review",
      head: HEAD,
      revision,
      code: "clear",
      coverage: "complete",
      coverageReason: "The alert is covered.",
      effects: [],
      omitted: [],
      verdict: "go",
      reason: "Played the recording.",
    },
    {
      head: HEAD,
      deviceId: null,
      at: 3,
      reviewer: "reviewer",
      assignment: { head: HEAD, revision, scenarioRevision: 1, effects: [] },
    },
  );
  seedDelivery(at.tasks, TASK, { liveValidation: proof });

  const recording = (path: string) => ({
    path,
    poster: "poster.png",
    alt: path,
    inspected: true as const,
    captureHead: HEAD,
    faults: [],
  });
  const staged = await stageChangePresentation(
    {
      ...at.draft,
      views: ["sounding", "silent"].map((id) => ({
        id,
        caption: id,
        kind: "new" as const,
        before: [],
        after: [recording(`${id}.mp4`)],
      })),
      validationRows: [{ id: "alert", scenario: "Trigger the alert", evidence: "It sounded." }],
    },
    {
      taskId: TASK,
      worktree: at.worktree,
      dir: at.media,
      probe: async () => {
        const { width, height, durationMs } = DEMO_RECORDING;
        return { ok: true, width, height, durationMs };
      },
    },
  );
  await at.service.prepare(TASK, staged, at.forge);
  await at.publish();
  return { at, sounding, silent, proofVideo };
}

// infinitary-apps#2751: "A recording with a sound track plays with sound wherever the card
// shows it." The viewer mutes a recording whose figure the host did not mark.
it("marks a merge card's recordings that keep a sound track, and no silent one", async () => {
  const { at, sounding, silent } = await publishedStoryWithRecordings();
  const { body } = await at.service.completion(TASK, 1, HEAD);

  const figures = [
    ...body.matchAll(/<figure[^>]* data-inf-demo="app-frame:\/\/media\/([^"]+)"[^>]*>/g),
  ];
  const shown = figures.map(([tag, file]) => ({
    recording: sha256(readFileSync(join(at.media, file as string))),
    sound: tag.includes(' data-inf-demo-sound="true"'),
  }));
  expect(shown).toHaveLength(3);
  expect(shown).toEqual(
    expect.arrayContaining([
      { recording: sha256(silent), sound: false },
      { recording: sha256(sounding), sound: true },
    ]),
  );
  expect(shown.filter((figure) => figure.sound)).toHaveLength(2);
});

// INF-3323: a lost proof is answered by the card's proof gate in its own words, never by a
// file-system error from whatever reads the file first.
it("draws the merge card when a proof recording is gone, for the proof gate to answer", async () => {
  const { at, proofVideo } = await publishedStoryWithRecordings();
  rmSync(join(at.media, proofVideo));

  const { body } = await at.service.completion(TASK, 1, HEAD);

  expect(body).toContain(`data-inf-demo="app-frame://media/${proofVideo}"`);
});
