import { type MergeDirections, MergeFactsNeeded } from "@core/orchestrator/mergeDirections";
import type { TaskRecord } from "@core/storage/taskRecords";
import type { AuthorMerge } from "@shared/authorMerge";
import type { RiskDeclaration } from "@shared/cards";
import { METER_RISK } from "./crewHarness";

export function factsId(text: string): string {
  const id = text.match(/"facts":"([a-f0-9]{64})"/)?.[1];
  if (!id) throw new Error(`Missing author facts: ${text.slice(0, 500)}`);
  return id;
}

type Asks = NonNullable<NonNullable<AuthorMerge["mergeSource"]>["asks"]>;

/** A yes that says no direction it was shown asks first, except as `asks` says. */
export function answerFor(text: string, under: string, asks: Asks = {}) {
  const shown = Object.keys(JSON.parse(text.match(/"asks":(\{[^}]*\})/)?.[1] ?? "{}"));
  return {
    autoMerge: true,
    mergeSource: {
      facts: factsId(text),
      under,
      max: "medium",
      review: "none",
      asks: { ...Object.fromEntries(shown.map((id) => [id, "no" as const])), ...asks },
    },
  } satisfies AuthorMerge;
}

/** Run the real card call twice as its author: ask for the facts, then return a recommendation. */
export async function recommend<T>(
  send: (input: AuthorMerge) => T,
  under: string,
): Promise<Awaited<T>> {
  let text: string;
  try {
    text = String(await send({ requestMergeFacts: true }));
  } catch (error) {
    if (!(error instanceof Error) || !error.message.includes("merge_source")) throw error;
    text = error.message;
  }
  return await send(answerFor(text, under));
}

export async function forAuthor(
  owner: MergeDirections,
  record: TaskRecord,
  card: { title: string; body: string },
  risk: RiskDeclaration = METER_RISK,
) {
  try {
    await owner.offer(record, undefined, card, risk, { requestMergeFacts: true });
  } catch (error) {
    if (!(error instanceof MergeFactsNeeded)) throw error;
    return {
      facts: JSON.parse(error.message.split("\n").at(-1) ?? ""),
      yes: (under: string, asks?: Asks) => answerFor(error.message, under, asks),
    };
  }
  throw new Error("No facts reached the author");
}
