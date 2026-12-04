/**
 * The proof that a Claude login the provider refused does not stay refused
 * after the person signs in again (docs/quota.md, "A refusal and the
 * sign-in it was about"). This module imports the app core and the test
 * harness, so the CLI (`scripts/prove-refused-clears.ts`) loads it through
 * the Vite module runner; vitest imports it directly.
 *
 * It runs the REAL account vault and the REAL boxed Claude client against a
 * stub of the Anthropic API on 127.0.0.1 that answers 403
 * `oauth_org_not_allowed`: a throwaway HOME, a dummy token, no login read,
 * no sign-in started, nothing billed, nothing sent over the network. The
 * person's own Claude login is never touched.
 */

import { claudeAvailableModels } from "../src/core/claude/claudeModels.ts";
import type { CutOff } from "../src/shared/authFailure.ts";
import { answerText, startStubApi, writeAnthropicError } from "../tests/helpers/anthropicDialect.ts";
import { claudeSeatBox, seatBoxesFlushed } from "../tests/helpers/claudeSeatHarness.ts";
import {
  finishSeatTurn,
  PERMISSION_ERROR,
  quietBridge,
  seatTurn,
  vaultOver,
} from "../tests/helpers/refusalSeat.ts";

export type ProofStep = { ok: boolean; say: string };
export type ProofReport = { ok: boolean; steps: ProofStep[] };

function failedWith(events: { type: string }[]): CutOff | undefined {
  const failure = events.find((event) => event.type === "turn_failed") as
    | { cutOff?: CutOff }
    | undefined;
  return failure?.cutOff;
}

/** Run both scenarios and say, step by step, what held. */
export async function proveRefusedClears(): Promise<ProofReport> {
  const steps: ProofStep[] = [];
  const check = (ok: boolean, say: string): boolean => {
    steps.push({ ok, say });
    return ok;
  };
  const api = await startStubApi(() => true);
  try {
    // A: refused, then the same account signs in again, then requests flow.
    {
      const { vault, id } = await vaultOver();
      const box = claudeSeatBox(api, undefined, {
        onServed: (accountId, startedAt) => vault.noteServed(accountId, startedAt),
      });
      api.answer((_request, res) => writeAnthropicError(res, 403, PERMISSION_ERROR));
      const refused = await seatTurn(box, id, vault, "hello");
      await refused.prompted;
      await finishSeatTurn(refused.session);
      const cutOff = failedWith(refused.events);
      check(
        cutOff?.class === "refused" &&
          cutOff.evidence?.error === "oauth_org_not_allowed" &&
          cutOff.evidence.status === 403,
        `A1. The provider answers 403 oauth_org_not_allowed; the turn fails as ${cutOff?.class ?? "no cut-off"}, carrying what it said (${cutOff?.evidence?.error ?? "nothing"}, HTTP ${cutOff?.evidence?.status ?? "-"}).`,
      );
      check(
        !vault.servesSync(id) && vault.availableModels().length === 0,
        "A2. Claude is withheld: the account serves no model.",
      );
      await vault.signIn(id, quietBridge());
      check(
        vault.servesSync(id) === true &&
          vault.availableModels().length === claudeAvailableModels().length,
        "A3. The same account signs in again (the same login): the refusal clears and Claude's models are served.",
      );
      api.answer((request, res) => answerText(request, res, "Aye."));
      const before = api.requests.length;
      const clean = await seatTurn(box, id, vault, "hello again");
      await clean.prompted;
      await finishSeatTurn(clean.session);
      check(
        api.requests.length > before && !clean.events.some((event) => event.type === "turn_failed"),
        `A4. A request goes out and the turn ends clean (${api.requests.length - before} request to the provider).`,
      );
      check(vault.servesSync(id) === true, "A5. Claude is still served after that clean turn.");
    }

    // B: a turn that began before the sign-in fails after it; a later one is held.
    {
      const { vault, id } = await vaultOver();
      const box = claudeSeatBox(api, undefined, {
        onServed: (accountId, startedAt) => vault.noteServed(accountId, startedAt),
      });
      let refuse: (() => void) | undefined;
      const held = new Promise<void>((resolve) => {
        refuse = resolve;
      });
      api.answer((_request, res) => {
        void held.then(() => writeAnthropicError(res, 403, PERMISSION_ERROR));
      });
      const arrived = api.nextRequest();
      const inFlight = await seatTurn(box, id, vault, "start the work");
      await arrived;
      // The client's launch and the sign-in cannot share a millisecond.
      await new Promise((resolve) => setTimeout(resolve, 5));
      await vault.signIn(id, quietBridge());
      refuse?.();
      await inFlight.prompted;
      await finishSeatTurn(inFlight.session);
      check(
        failedWith(inFlight.events)?.class === "refused" && vault.servesSync(id) === true,
        "B1. A turn in flight when the person signs in is refused after it: that refusal is about the login just replaced, so it is not held.",
      );
      api.answer((_request, res) => writeAnthropicError(res, 403, PERMISSION_ERROR));
      const later = await seatTurn(box, id, vault, "try again");
      await later.prompted;
      await finishSeatTurn(later.session);
      check(
        !vault.servesSync(id),
        "B2. A turn that begins after the sign-in and is refused is held: a real refusal still stops requests.",
      );
    }
  } finally {
    try {
      await seatBoxesFlushed();
    } finally {
      await api.close();
    }
  }
  return { ok: steps.every((step) => step.ok), steps };
}

/** The report as the lines the command prints. */
export function describeProof(report: ProofReport): string {
  return [
    "Refused Claude login, sign in again (a boxed client against a stub API on this computer: no login read, nothing billed)",
    ...report.steps.map((step) => `${step.ok ? "PASS" : "FAIL"}  ${step.say}`),
    report.ok ? "Proved: a refusal clears on sign-in and requests flow." : "NOT proved: see FAIL above.",
  ].join("\n");
}
