import { CORRECTION_OFFER_WORDS, keptProjectDirection } from "@shared/correctionWords";
import { parseServedInput } from "@shared/servedFrame";
import { renderAdapterState } from "../../../src/core/decisions/decisionModel";
import type { ScriptedCall } from "../../helpers/scriptedCalls";
import type { Scenario, ScenarioAnswer, ScenarioRequest } from "../mockProvider";
import { providerMessages, sinceLastUser } from "../providerRequest";

/** Intent: the accepted project-only offer plumbing, not model recognition.
 * This scenario names every scripted captain input and closed answer. No real
 * session text, credentials or live-model judgment appears in its fixtures. */
export const CORRECTION_PROJECT = {
  id: "repo-correction-harbor",
  name: "Harbor",
  key: "HAR",
} as const;
export const CORRECTION_CAPTION = "In Harbor, for the next 3 reviews, ask me before adding scope.";
export const CORRECTION_RULE = "For the next 3 reviews, ask me before adding scope.";
export const CORRECTION_REVISED =
  "For the next 3 reviews, ask me before adding scope, including extra tests.";
export const CORRECTION_REWORD = `Use this wording instead: ${CORRECTION_REVISED}`;
export const CORRECTION_WRITTEN = "Keep the wording shown for this project.";
export const CORRECTION_EXPLICIT = `Keep this instruction for Harbor: ${CORRECTION_RULE}`;
export const CORRECTION_DELIVERED = "I will ask before adding scope to the current review.";
export const CORRECTION_RESAVE = "Save the same project instruction again";
export const CORRECTION_CREW = "check the saved review instruction";
export const CORRECTION_FRAME_PROBE = "Check whether the card script kept the instruction";
export const CORRECTION_FRESH_REPLY =
  "Keep a new instruction from this reply: ask before changing release scope.";
export const CORRECTION_CLOSE_OFFER = "Close the pending instruction offer.";
export const CORRECTION_CHANGE = "Change the saved review instruction";
export const CORRECTION_RETIRE = "Retire the saved review instruction";
export const CORRECTION_CHANGED = "Ask before adding any scope to future reviews.";

type Offer = { id: string; text: string; scope: string; expectedRevision?: number };
type Packet = {
  offer?: {
    directionId: string;
    text: string;
    projectId: string;
    expectedRevision?: number;
    savedRevision?: number;
  };
  latestWrittenSource?: { messageId?: number; sourceId?: string };
};
export type CorrectionRetentionSeen = {
  questions: string[];
  saved: string[];
  crew: string[];
  approvals: { project: string; result: string }[];
  holdSelected?: boolean;
  heldSelected?: number;
  frameProbe?: string;
  cardId?: string;
  freshReplyResult?: string;
  inputId?: number;
  offer?: Offer;
};
const call = (name: string, args: Record<string, unknown>): ScenarioAnswer => ({
  calls: [{ name, args } as ScriptedCall],
});
function decoded(text: string | undefined): Record<string, unknown> | undefined {
  if (!text) return undefined;
  try {
    const value: unknown = JSON.parse(text);
    return value && typeof value === "object" ? (value as Record<string, unknown>) : undefined;
  } catch {
    return undefined;
  }
}

export function correctionRetention(seen: CorrectionRetentionSeen): Scenario {
  const start = () => {
    let packet: Packet | undefined;
    let writing = false;
    return ({ body, replyCheck, isFirstmate }: ScenarioRequest): ScenarioAnswer | undefined => {
      if (replyCheck) {
        const words = providerMessages(body).findLast((entry) => entry.role === "user")?.text ?? "";
        const latest = words.split("\n")[0] ?? "";
        seen.questions.push(latest);
        const positive = renderAdapterState({
          facts: { latest_captain_reply: CORRECTION_CAPTION },
        });
        return { text: latest === positive ? "review" : "ordinary" };
      }
      if (!isFirstmate) {
        if (!body.includes(CORRECTION_CREW)) return undefined;
        const { results } = sinceLastUser(body);
        const project = body.includes(`Harbor ${CORRECTION_CREW}`) ? "Harbor" : "Orchard";
        if (results.length === 0) {
          seen.crew.push(body);
          return call("bash", { command: "git rev-parse HEAD" });
        }
        const head = results[0]?.match(/[a-f0-9]{40}/)?.[0];
        if (!head) return { text: "The disposable project version is missing." };
        if (results.length === 1)
          return call("report", {
            text: "The disposable check needs the saved project instruction.",
            validation: {
              kind: "plan",
              previousRevision: 0,
              reason: "Check the saved instruction's project reach.",
              scenarios: [
                {
                  id: "local-review",
                  source: "The project instruction",
                  importance: "required",
                  action: "Run the local review check",
                  expected: "The project instruction applies only here.",
                  adverse: "Another project cannot use this confirmation.",
                  environment: "Disposable project",
                  signal: "The approval record",
                  boundary: "The local validation permission reader",
                  resources: "A disposable local project",
                  cost: "No external effect",
                },
              ],
            },
          });
        if (results.length === 2) {
          const saved = decoded(seen.saved.at(-1));
          if (typeof saved?.id !== "string") return { text: "The saved direction is missing." };
          return call("report", {
            text: "Check whether the saved instruction covers this project.",
            validation: {
              kind: "request",
              request: {
                kind: "check",
                id: "local-review-approval",
                head,
                scenario: "local-review",
                allowance: `d:${saved.id}`,
              },
            },
          });
        }
        seen.approvals.push({ project, result: results.at(-1) ?? "" });
        return { text: "Checked the local approval record." };
      }
      const { user, results } = sinceLastUser(body);
      const captainText =
        parseServedInput(user)?.findLast(
          (part) => part.kind === "user" && part.origin === "captain",
        )?.body ?? "";
      if (captainText.includes(CORRECTION_CREW)) return undefined;
      if (captainText.includes(CORRECTION_CLOSE_OFFER)) {
        if (seen.inputId === undefined) return { text: "The correction case is missing." };
        if (!results.length)
          return call("correction_case", { op: "ignore", inputId: seen.inputId });
        return { text: "Closed the instruction offer." };
      }
      if (captainText.includes(CORRECTION_FRESH_REPLY)) {
        if (!seen.cardId) return { text: "The correction card is missing." };
        if (!results.length)
          return call("app_change", {
            action: "direction",
            value: {
              op: "add",
              id: "fresh-correction-reply",
              scope: CORRECTION_PROJECT.id,
              text: "Ask before changing release scope.",
              from: seen.cardId,
            },
            evidence: "The captain gave a new instruction in the card reply.",
          });
        seen.freshReplyResult = results.at(-1);
        return { text: "Checked the new instruction." };
      }
      if (captainText.includes(CORRECTION_FRAME_PROBE)) {
        if (seen.inputId === undefined) return { text: "No source case is available." };
        if (!results.length)
          return call("correction_case", { op: "recover", inputId: seen.inputId });
        seen.frameProbe = results.at(-1);
        return { text: "Checked the card script's action." };
      }
      if (captainText.includes(CORRECTION_CHANGE) || captainText.includes(CORRECTION_RETIRE)) {
        if (results.length) return { text: "Updated the project instruction." };
        const saved = decoded(seen.saved.at(-1));
        if (typeof saved?.id !== "string" || typeof saved.revision !== "number")
          return { text: "The saved instruction is missing." };
        const retire = captainText.includes(CORRECTION_RETIRE);
        return call("app_change", {
          action: "direction",
          value: {
            op: retire ? "retire" : "revise",
            id: saved.id,
            expectedRevision: saved.revision + (retire ? 2 : 1),
            ...(!retire ? { text: CORRECTION_CHANGED } : {}),
          },
          evidence: "The project instruction changed.",
        });
      }
      if (captainText.includes(CORRECTION_RESAVE)) {
        if (results.length) return { text: "Saved the same instruction again." };
        const saved = decoded(seen.saved.at(-1));
        if (typeof saved?.id !== "string" || typeof saved.revision !== "number")
          return { text: "The saved instruction is missing." };
        return call("app_change", {
          action: "direction",
          value: {
            op: "revise",
            id: saved.id,
            expectedRevision: saved.revision,
            text: CORRECTION_REVISED,
          },
          evidence: "The saved instruction is unchanged.",
        });
      }
      const result = decoded(results.at(-1));
      const caseMatch = user.match(/(?:input: |inputId )(\d+)/);
      if (caseMatch?.[1]) seen.inputId = Number(caseMatch[1]);
      const caseTurn = Boolean(caseMatch);
      const reword = !caseTurn && user.includes(CORRECTION_REWORD);
      const writtenKeep = !caseTurn && user.includes(CORRECTION_WRITTEN);
      if (!caseTurn && !reword && !writtenKeep) {
        if (user.includes(CORRECTION_EXPLICIT)) {
          if (!results.length)
            return call("app_change", {
              action: "direction",
              value: {
                op: "add",
                id: "explicit-correction-rule",
                scope: CORRECTION_PROJECT.id,
                text: CORRECTION_RULE,
                from: "turn",
              },
              evidence: "The captain explicitly asked to keep this project instruction.",
            });
          return { text: keptProjectDirection(CORRECTION_PROJECT.name, CORRECTION_RULE) };
        }
        if (user.includes(CORRECTION_CAPTION)) return { text: CORRECTION_DELIVERED };
        if (user.includes(CORRECTION_OFFER_WORDS.keep))
          return { text: "I am checking the requested project instruction." };
        return undefined;
      }
      const inputId = seen.inputId;
      if (inputId === undefined) return { text: "No source case is available." };
      if (!results.length) return call("correction_case", { op: "inspect", inputId });
      if (result?.source) {
        packet = result as Packet;
        if (writtenKeep && packet.latestWrittenSource?.sourceId)
          return call("correction_case", {
            op: "recover",
            inputId,
            explicitSourceId: packet.latestWrittenSource.sourceId,
          });
        if (reword)
          return call("correction_case", {
            op: "offer",
            inputId,
            projectId: CORRECTION_PROJECT.id,
            text: CORRECTION_REVISED,
            reply: "I changed the proposed wording.",
            answersMessage: packet.latestWrittenSource?.messageId,
          });
        if (!packet.offer)
          return call("correction_case", {
            op: "offer",
            inputId,
            projectId: CORRECTION_PROJECT.id,
            text: CORRECTION_RULE,
          });
        return call("correction_case", { op: "recover", inputId });
      }
      if (result?.status === "offered") {
        if (typeof result.cardId === "string") seen.cardId = result.cardId;
        seen.offer = result.direction as Offer;
        return {
          text: "The current review can continue while you choose whether to keep the instruction.",
        };
      }
      if (result?.status === "not-kept" && packet?.offer) {
        if (writtenKeep && !caseTurn) return { text: "I will save the displayed instruction." };
        if (seen.holdSelected) {
          seen.heldSelected = (seen.heldSelected ?? 0) + 1;
          return { held: true };
        }
        writing = true;
        const offer = packet.offer;
        const revision =
          typeof result.expectedRevision === "number"
            ? result.expectedRevision
            : offer.expectedRevision;
        return call("app_change", {
          action: "direction",
          value: {
            op: revision === undefined ? "add" : "revise",
            id: offer.directionId,
            ...(revision === undefined ? { scope: offer.projectId } : {}),
            text: offer.text,
            ...(revision === undefined ? {} : { expectedRevision: revision }),
          },
          evidence: "The captain kept this exact project offer.",
        });
      }
      if (writing) {
        writing = false;
        return call("correction_case", { op: "recover", inputId });
      }
      if (result?.status === "kept") {
        seen.saved.push(JSON.stringify(result.direction));
        return call("correction_case", { op: "guide", inputId, affectedTaskIds: [] });
      }
      if (result?.status === "complete")
        return { text: "The saved project instruction needs no additional running-work guidance." };
      if (result?.status === "choice-pending") return { text: "No instruction has been kept." };
      return { text: "The project instruction remains pending verification." };
    };
  };
  return Object.assign(start, { answersReplyCheck: true as const });
}
