import type { ScriptedCall } from "../../helpers/scriptedCalls";
import { type Scenario, type ScenarioAnswer, SPAWN_PROMPT_MARKER } from "../mockProvider";
import { contextRepos, providerMessages, sinceLastUser, spawnedTaskOf } from "../providerRequest";
import { MOCK_GITHUB_STORY, preparedRevision, prepareMockStory } from "./changeStory";
import { mergeShellCall, mergeShellTurn } from "./mergeShell";

/**
 * Hermetic replay for a change's own work (docs/forge.md, "A change's own work"), not a claim
 * that a live model obeys. One prompt has the first mate start a crewmate for each named part and
 * file the legend behind the dates, so it starts at their approved version. Each crewmate commits
 * its one file and puts up its merge card, and two parts are made to read against other work:
 * - The export first offers a version that took in the dates' branch, which nobody approved yet,
 *   then the version without it.
 * - The export, told `rebuildOn` a batch's version, starts again on it with one more file,
 *   declares that repair changed work and puts up its new merge card.
 * The axis writes its file in two commits. Nothing here merges: the journey presses each card.
 */
const MARKER = "exercise own-work records";
const REBUILD = `${MARKER}: rebuild the export on`;

export const PARTS = ["dates", "legend", "export", "axis"] as const;
export type Part = (typeof PARTS)[number];

export const ownWorkPrompt = (project: string, parts: readonly Part[]) =>
  `${SPAWN_PROMPT_MARKER} ${project} ${MARKER} ${parts.join(" ")}`;
export const partTask = (project: string, part: Part) => `${project} ${MARKER} ${part}`;
export const partTitle = (part: Part) => `feat(${part}): add the ${part} file`;
export const rebuildOn = (version: string) => `${REBUILD} ${version}`;
/** The file the rebuilt export adds beside its first one. */
export const REBUILT_FILE = "export-more.txt";

export const ownWork: Scenario =
  () =>
  ({ body, isFirstmate, wantsStream }) =>
    wantsStream ? move(body, isFirstmate) : undefined;

function move(body: string, firstmate: boolean): ScenarioAnswer | undefined {
  const { user, results, pending } = firstmate
    ? { ...sinceLastUser(body), pending: false }
    : mergeShellTurn(body, MARKER);
  if (!user.includes(MARKER)) return undefined;
  if (pending) return { text: "" };
  if (firstmate) return firstmateMove(body, user, results);
  const part = ownPart(body);
  const on = new RegExp(`${REBUILD} ([0-9a-f]{40})`).exec(user)?.[1];
  const steps = on ? rebuildSteps(body, results, on) : buildSteps(body, part, results);
  const next = steps[results.length];
  return next ? { calls: [next] } : { text: "Ready." };
}

/** The part a crewmate builds: its brief names it on its own `Goal:` line. */
function ownPart(body: string): Part {
  const brief = providerMessages(body).find(({ role, text }) => role === "user" && text);
  return PARTS.find((part) => brief?.text.split("\n").includes(`Goal: ${goal(part)}`)) ?? "dates";
}
const goal = (part: Part) => `Add the ${part} file`;

const PUSH = "git push --quiet --force origin HEAD";
const writes = (file: string, words: string, title: string) =>
  `printf '${words}\\n' > ${file} && git add ${file} && git commit --quiet -m "${title}"`;

/** The branch another part pushed, waited for by the file only it has. */
const TAKE_DATES = [
  "found=",
  'for try in $(seq 60); do git fetch --quiet origin; for each in $(git for-each-ref --format="%(objectname)" refs/remotes/origin); do git cat-file -e $each:dates.txt 2>/dev/null && found=$each; done; [ -n "$found" ] && break; sleep 1; done',
  'git merge --quiet --no-edit "$found"',
].join("; ");

function offer(
  part: Part,
  results: string[],
  reading: string | undefined,
  card = `merge-${part}`,
): ScriptedCall[] {
  const title = partTitle(part);
  const presentation = preparedRevision(results.join("\n"));
  return [
    prepareMockStory(title, reading, {
      ...MOCK_GITHUB_STORY,
      why: [`The meter needs its ${part} file.`],
      whatChanged: [`The meter has its ${part} file.`],
      before: [`The meter had no ${part} file.`],
      after: [`The meter has its ${part} file.`],
    }),
    { name: "open_change", args: { title, presentation } },
    { name: "check_change", args: {} },
    {
      name: "emit_card",
      args: {
        id: card,
        title,
        presentation,
        actions: [
          { id: "merge", label: "Merge", default: true, effect: { kind: "merge", after: "close" } },
        ],
      },
    },
  ];
}

function buildSteps(body: string, part: Part, results: string[]): ScriptedCall[] {
  const title = partTitle(part);
  const file = `${part}.txt`;
  const base = part === "legend" ? "git rev-parse HEAD^ HEAD" : "git rev-parse main HEAD";
  const commits = [
    ...(part === "axis" ? [writes("axis-scale.txt", "scale", "chore: add the axis scale")] : []),
    writes(file, part, title),
  ].join(" && ");
  if (part !== "export")
    return [
      mergeShellCall(body, `${commits} && ${PUSH} && ${base}`),
      ...offer(part, results, results[0]),
      { name: "report", args: { text: `${MARKER} ${part}: its merge card is up.` } },
    ];
  return [
    mergeShellCall(body, `${commits} && ${TAKE_DATES} && ${PUSH} && ${base}`),
    ...offer(part, results, results[0]),
    mergeShellCall(body, `git reset --quiet --hard HEAD^1 && ${PUSH} && ${base}`),
    ...offer(part, results, results[5]),
    { name: "report", args: { text: `${MARKER} ${part}: its merge card is up.` } },
  ];
}

function rebuildSteps(body: string, results: string[], on: string): ScriptedCall[] {
  const [first, from, to] = results[0]?.match(/\b[0-9a-f]{40}\b/g) ?? [];
  // A story keeps the base its first one named, which the default branch has since left behind.
  const [story, open, check, card] = offer(
    "export",
    results,
    `${first} ${to}`,
    // The first card was answered, and an answered card is not asked again.
    "merge-export-rebuilt",
  );
  return [
    mergeShellCall(
      body,
      [
        "old=$(git rev-parse HEAD)",
        `git reset --quiet --hard ${on}`,
        writes(REBUILT_FILE, "more", partTitle("export")),
        PUSH,
        "git rev-parse $old^ $old HEAD",
      ].join(" && "),
    ),
    story as ScriptedCall,
    open as ScriptedCall,
    {
      name: "check_change",
      args: {
        conflictRepair: {
          fromHead: from ?? "",
          toHead: to ?? "",
          newBase: on,
          impact: "changed-work",
          changedPaths: [REBUILT_FILE],
          evidence: "The export gains one more file on the batch's version.",
          validation: "Read both export files at the new version.",
        },
      },
    },
    check as ScriptedCall,
    card as ScriptedCall,
    { name: "report", args: { text: `${MARKER} export: the rebuilt version's card is up.` } },
  ];
}

function firstmateMove(body: string, user: string, results: string[]): ScenarioAnswer | undefined {
  if (!user.includes(SPAWN_PROMPT_MARKER)) return undefined;
  const asked = user.slice(user.indexOf(SPAWN_PROMPT_MARKER) + SPAWN_PROMPT_MARKER.length);
  const [project = "", rest = ""] = asked.trim().split(` ${MARKER} `);
  const repoId = contextRepos(body).find(([name]) => name === project)?.[1];
  const named = PARTS.filter((part) => rest.split(/\s+/).includes(part));
  // The dates come first, so the legend is filed behind a task that is there.
  const next = named[results.length];
  if (!next) return { text: "Started." };
  const intent = {
    title: partTask(project, next),
    goal: goal(next),
    user_words: `${MARKER} ${next}`,
    repo_id: repoId,
  };
  if (next === "legend")
    return {
      calls: [
        {
          name: "create_task",
          args: {
            ...intent,
            blocked_by: [spawnedTaskOf(results[0]) ?? "missing"],
            start_policy: "when-ready",
          },
        },
      ],
    };
  return {
    calls: [
      {
        name: "spawn_crewmate",
        args: {
          ...intent,
          shape: {
            rigor_ask: "quick",
            skipped_plan_because: "Own-work reproduction; implementation fixture",
          },
        },
      },
    ],
  };
}
