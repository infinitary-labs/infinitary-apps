import { cpus, totalmem } from "node:os";
import {
  type ComparisonCall,
  type ComparisonTrial,
  groupBy,
  median,
  perTaskRatio,
  trialMetrics,
} from "./claudeCodeCompareScore.ts";
import recorded from "./claudeCodeCompareRecorded.json" with { type: "json" };

export type SeatName = "firstmate" | "infinitary" | "plain";
/** The part of the round a manifest's or a score's `only` keeps; a field left out keeps everything. */
export type Selection = { seats?: SeatName[]; tasks?: string[]; repeats?: number[] };
/** The hardware a run was timed on. A name would follow its owner into the record; the kind of computer is what sets the time. */
export type Computer = { cpu: string; cores: number; memoryGb: number };

export function selected(only: Selection | undefined, row: { task: string; repeat: number; seat: SeatName }): boolean {
  return (only?.seats?.includes(row.seat) ?? true) && (only?.tasks?.includes(row.task) ?? true) &&
    (only?.repeats?.includes(row.repeat) ?? true);
}

/** `trial` with only the seats, tasks and repeats `only` names, or nothing when none is left. */
export function selectTrial(trial: ComparisonTrial, only: Selection): ComparisonTrial | undefined {
  const kept = trialSeats(trial).filter((seat) => selected(only, { ...trial, seat }));
  if (!kept.length) return;
  if (kept.length === trialSeats(trial).length) return trial;
  const [seat] = kept;
  return seat === "firstmate"
    // A builder's own requests show the filing before it succeeded, however that builder ended.
    ? { ...trial, seats: ["firstmate"], ending: trial.calls.some((call) => call.seat === "builder") ? "complete" : trial.ending, calls: callsOf(trial, "firstmate"), wallMs: trial.firstmateMs }
    : { ...trial, seats: ["infinitary"], calls: callsOf(trial, "builder"), wallMs: trial.wallMs - trial.firstmateMs, firstmateMs: 0,
      ...(trial.builderCommands ? { commands: trial.builderCommands } : {}) };
}

export const callsOf = (trial: ComparisonTrial, seat: ComparisonCall["seat"]) => trial.calls.filter((call) => call.seat === seat);

export function trialSeats(trial: ComparisonTrial): SeatName[] {
  return trial.seats ?? (trial.side === "plain" ? ["plain"] : ["firstmate", "infinitary"]);
}

export function thisComputer(): Computer {
  const cores = cpus();
  return { cpu: cores[0]?.model ?? "unknown", cores: cores.length, memoryGb: Math.round(totalmem() / 2 ** 30) };
}
export const computerWords = ({ cpu, cores, memoryGb }: Computer) => `${cpu}, ${cores} cores, ${memoryGb} GB`;

const tokenKeys = ["input", "cacheRead", "cacheWrite5m", "cacheWrite1h", "output"] as const;
/** One seat's recorded requests, summed: how many, then the counters `tokenKeys` names, in that order. */
type SeatUsage = [requests: number, ...tokens: (number | null)[]];
export type RecordedRound = {
  version: string;
  clientVersion: string;
  model: string;
  computer: Computer;
  /** Each task's identity (`taskIdentity`), by its id. */
  tasks: Record<string, string>;
  trials: (Pick<ComparisonTrial, "task" | "repeat" | "side" | "ending" | "acceptance" | "usageComplete" | "wallMs" | "firstmateMs"> & {
    firstmate?: SeatUsage;
    builder: SeatUsage;
  })[];
};
/** The last full round's trials, read from their own records by `--record`. */
export const RECORDED = recorded as unknown as RecordedRound;

export function recordRound(trials: ComparisonTrial[], round: Pick<RecordedRound, "version" | "clientVersion" | "model">): RecordedRound {
  const computer = oneComputer(trials);
  if (!computer) throw new Error("A recorded round names the one computer it ran on");
  const tasks = Object.fromEntries(trials.map(({ task, identity }) => {
    if (!identity) throw new Error(`${task} names no identity`);
    return [task, identity] as const;
  }).sort(([a], [b]) => a.localeCompare(b)));
  const usage = (trial: ComparisonTrial, seat: ComparisonCall["seat"]): SeatUsage => {
    const { calls, ...tokens } = trialMetrics({ ...trial, usageComplete: true, calls: callsOf(trial, seat) });
    return [calls, ...tokenKeys.map((key) => tokens[key])];
  };
  return {
    ...round, computer, tasks,
    trials: trials.map((trial) => ({
      task: trial.task, repeat: trial.repeat, side: trial.side, ending: trial.ending, acceptance: trial.acceptance,
      usageComplete: trial.usageComplete, wallMs: trial.wallMs, firstmateMs: trial.firstmateMs,
      ...(trial.side === "infinitary" ? { firstmate: usage(trial, "firstmate") } : {}),
      builder: usage(trial, "builder"),
    })),
  };
}

export function recordedTrials(round: RecordedRound = RECORDED): ComparisonTrial[] {
  return round.trials.map(({ firstmate, builder, ...trial }) => {
    const call = (seat: ComparisonCall["seat"], [requests, ...tokens]: SeatUsage): ComparisonCall => ({
      seat, requests, model: round.model, startedAt: 0, endedAt: null, toolMs: null, summaries: 0, commands: [],
      ...Object.fromEntries(tokenKeys.map((key, i) => [key, tokens[i] ?? null])) as Pick<ComparisonCall, (typeof tokenKeys)[number]>,
    });
    return { ...trial, computer: round.computer, identity: round.tasks[trial.task]!, modelMs: null, toolMs: null,
      calls: [...(firstmate ? [call("firstmate", firstmate)] : []), call("builder", builder)] };
  });
}

type Round = { clientVersion: string; model: string };
/** Why the recorded round says nothing about these runs, or undefined while it does. */
export function recordedMismatch(trials: ComparisonTrial[], run: Round, round: RecordedRound = RECORDED): string | undefined {
  if (run.clientVersion !== round.clientVersion)
    return `The recorded runs used Claude Code ${round.clientVersion}, and these used ${run.clientVersion}`;
  if (run.model !== round.model) return `The recorded runs used ${round.model}, and these used ${run.model}`;
  const other = [...new Set(trials.filter(({ task, identity }) => !identity || identity !== round.tasks[task]).map(({ task }) => task))];
  return other.length ? `The recorded runs built another version of ${other.join(", ")}` : undefined;
}

/** The recorded plain runs beside the pairs these Infinitary trials ran. */
export function withRecordedPlain(trials: ComparisonTrial[], run: Round, round: RecordedRound = RECORDED): ComparisonTrial[] {
  const mismatch = recordedMismatch(trials, run, round);
  if (mismatch) throw new Error(mismatch);
  const ran = new Set(trials.map(({ task, repeat }) => `${task}/${repeat}`));
  return [...trials, ...recordedTrials(round).filter(({ side, task, repeat }) => side === "plain" && ran.has(`${task}/${repeat}`))];
}

/** The one computer every trial ran on; nothing when two did or a record names none. */
function oneComputer(trials: ComparisonTrial[]): Computer | undefined {
  const [first] = trials;
  if (!first?.computer) return;
  const words = computerWords(first.computer);
  return trials.every(({ computer }) => computer && computerWords(computer) === words) ? first.computer : undefined;
}

export const CHANGE_METRICS = ["weightedTokens", "inputTokens", "calls", "wallMs"] as const;
type ChangeMetric = (typeof CHANGE_METRICS)[number];
type Reading = Record<ChangeMetric, number | null>;
type Part = "firstmate" | "builder" | "whole";
const PARTS: Record<Part, SeatName[]> = { firstmate: ["firstmate"], builder: ["infinitary"], whole: ["firstmate", "infinitary"] };
const each = <T>(of: (key: ChangeMetric) => T) => Object.fromEntries(CHANGE_METRICS.map((key) => [key, of(key)])) as Record<ChangeMetric, T>;
/** A run whose usage was cut before the gate read it gives time and calls; the others give the tokens. */
const medians = (trials: ComparisonTrial[]): Reading => {
  const rows = trials.map((trial) => trialMetrics(trial));
  return each((key) => median(rows.flatMap((row) => row[key] === null ? [] : [row[key]])));
};
export function geometricMean(ratios: (number | null)[]): number | null {
  if (!ratios.length || ratios.some((ratio) => ratio === null || !(ratio > 0))) return null;
  return Math.exp(ratios.reduce<number>((sum, ratio) => sum + Math.log(ratio!), 0) / ratios.length);
}
const partOf = (trials: ComparisonTrial[], part: Part) => trials.flatMap((trial) =>
  PARTS[part].every((seat) => trialSeats(trial).includes(seat)) ? [selectTrial(trial, { seats: PARTS[part] })!] : []);

/**
 * How far one unchanged run lands from the others: run i of every task over the median of that task's
 * other runs, as a geometric mean over the tasks, for each i. A change inside this band shows nothing.
 */
export function unchangedSpread(trials: ComparisonTrial[]) {
  const tasks = [...groupBy(trials, ({ task }) => task).values()].filter((runs) => runs.length > 1);
  const most = Math.max(0, ...tasks.map((runs) => runs.length));
  const rounds = Array.from({ length: most }, (_, i) => {
    const having = tasks.filter((runs) => runs[i]).map((runs) => ({ one: medians([runs[i]!]), rest: medians(runs.filter((_, at) => at !== i)) }));
    return each((key) => geometricMean(having.map(({ one, rest }) => perTaskRatio(one[key], rest[key]))));
  });
  return each((key) => {
    const read = rounds.flatMap((round) => round[key] === null ? [] : [round[key]]);
    return read.length > 1 ? { low: Math.min(...read), high: Math.max(...read), runs: read.length } : null;
  });
}

/**
 * What a change did, read from a few runs of it: each part it ran again (first mate, builder or the whole
 * trial) against the version before, per-task medians first and their geometric mean after, with the
 * spread of unchanged runs beside it. The version before is `before` when it ran, or else the recorded
 * round. Tokens come from the provider's own count, so they compare across computers; time compares only
 * between runs of one computer.
 */
export function scoreChange(after: ComparisonTrial[], run: Round, before: ComparisonTrial[] = [], round: RecordedRound = RECORDED) {
  const infinitary = (trials: ComparisonTrial[]) => trials.filter(({ side }) => side === "infinitary");
  const measured = (trials: ComparisonTrial[]) => infinitary(trials).filter((trial) => trial.ending !== "stopped" && !trial.notStarted);
  const left = [...after, ...before].filter(({ side }) => side === "infinitary").filter((trial) => trial.ending === "stopped" || trial.notStarted);
  const mismatch = recordedMismatch([...after, ...before], run, round);
  if (mismatch && !before.length) throw new Error(`${mismatch}. Run the version before beside this one`);
  const history = mismatch ? [] : recordedTrials(round);
  const changed = measured(after);
  const ran = new Set(changed.map(({ task }) => task));
  const plain = history.filter(({ side, task }) => side === "plain" && ran.has(task));
  const reference = before.length ? measured(before) : infinitary(history);
  const past = infinitary(history).filter(({ task }) => ran.has(task));
  const notes: string[] = mismatch ? [`${mismatch}, so neither they nor plain Claude Code are beside this score.`] : [];

  if (!changed.length) notes.push("No run of the change finished, so there is nothing to score.");
  const unread = [...changed, ...measured(before)].filter(({ usageComplete }) => !usageComplete).map(({ task, repeat }) => `${task} repeat ${repeat}`);
  if (unread.length) notes.push(`Tokens were not fully read for ${unread.join(", ")}, so the medians take them from the other runs.`);

  const parts = Object.fromEntries((Object.keys(PARTS) as Part[]).flatMap((part) => {
    const now = groupBy(partOf(changed, part), ({ task }) => task);
    const was = groupBy(partOf(reference, part), ({ task }) => task);
    const tasks = [...now.keys()].filter((task) => was.has(task)).sort();
    const alone = [...now.keys()].filter((task) => !was.has(task)).sort();
    if (alone.length) notes.push(`${part}: no run of the version before on ${alone.join(", ")}, so the score leaves them out.`);
    if (!tasks.length) return [];
    const both = tasks.flatMap((task) => [...now.get(task)!, ...was.get(task)!]);
    const timed = oneComputer(both) !== undefined;
    const perTask = tasks.map((task) => {
      const [a, b] = [now.get(task)!, was.get(task)!];
      const [after, before] = [medians(a), medians(b)];
      const side = (runs: ComparisonTrial[], median: Reading) => ({ runs: runs.length, median,
        ...(part === "firstmate" ? { filed: runs.filter(({ ending }) => ending === "complete").length }
          : { passed: runs.filter(({ ending, acceptance }) => ending === "complete" && acceptance === "pass").length }) });
      return { task, after: side(a, after), before: side(b, before),
        ratio: each((key) => key === "wallMs" && !timed ? null : perTaskRatio(after[key], before[key])) };
    });
    // One pair of a task's runs says nothing of the spread, so the recorded round's three stand in for it.
    const own = unchangedSpread(tasks.flatMap((task) => was.get(task)!));
    const recordedSpread = unchangedSpread(partOf(past, part).filter(({ task }) => tasks.includes(task)));
    const spread = each((key) => own[key] ? { ...own[key], from: before.length ? "the version before" : "the recorded runs" }
      : recordedSpread[key] ? { ...recordedSpread[key], from: "the recorded runs" } : null);
    const change = each((key) => geometricMean(perTask.map(({ ratio }) => ratio[key])));
    if (!timed) notes.push(`${part}: these runs and the version before ran on different computers, so their times are not compared.`);
    return [[part, { tasks: tasks.length, change, spread,
      beyondSpread: each((key) => change[key] === null || !spread[key] ? null : change[key] < spread[key].low || change[key] > spread[key].high),
      perTask }] as const];
  }));

  return { reference: before.length ? "the version before" : "the recorded runs", parts,
    againstPlain: plain.length ? againstPlain(changed, reference, past, plain) : null,
    leftOut: left.map(({ task, repeat, ending }) => ({ task, repeat, why: ending === "stopped" ? "stopped by the round's input limit" : "interrupted" })), notes };
}

/**
 * The whole Infinitary trial over plain Claude Code, after the change and before it. Where the change ran
 * one seat alone, the other seat's median comes from the version before or the recorded round, and
 * `measuredApart` says so. A sum of two seats' medians is not the median of whole trials, so both sides
 * are then summed the same way.
 */
function againstPlain(after: ComparisonTrial[], before: ComparisonTrial[], past: ComparisonTrial[], plain: ComparisonTrial[]) {
  const tasks = [...new Set(after.map(({ task }) => task))].filter((task) => [before, past].some((runs) => runs.some((run) => run.task === task))).sort();
  if (!tasks.length) return null;
  const of = (runs: ComparisonTrial[], task: string, part: Part) => partOf(runs.filter((run) => run.task === task), part);
  const whole = [after, before].every((runs) => tasks.every((task) => runs.filter((run) => run.task === task)
    .every((run) => trialSeats(run).length === 2) && of(runs, task, "whole").length > 0));
  const ratios = (runs: ComparisonTrial[]) => each((key) => geometricMean(tasks.map((task) => {
    const other = plain.filter((trial) => trial.task === task);
    const parts = whole ? [of(runs, task, "whole")] : (["firstmate", "builder"] as const).map((part) =>
      [runs, before, past].map((from) => of(from, task, part)).find((found) => found.length) ?? []);
    if (!other.length || parts.some((part) => !part.length)) return null;
    if (key === "wallMs" && !oneComputer([...parts.flat(), ...other])) return null;
    const values = parts.map((part) => medians(part)[key]);
    return values.includes(null) ? null : perTaskRatio(values.reduce<number>((sum, value) => sum + value!, 0), medians(other)[key]);
  })));
  return { tasks: tasks.length, measuredApart: !whole, after: ratios(after), before: ratios(before) };
}
