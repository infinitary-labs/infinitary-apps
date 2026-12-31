import type { CutOff } from "@shared/authFailure";
import type { GatewayRefusal } from "@shared/claudeAccess";
import type { CredentialStamp } from "../accounts/credentialHealth";
import type { AccountCutOff, HoldSeen } from "./accountRecord";

/**
 * How a cut-off on an account's row comes about and changes
 * (docs/quota.md, "Typed cut-offs"). `AccountVault` alone writes the row;
 * an answer that is the same object is no change to save.
 */

/** The row for a cut-off a session observed at `now`. */
export function newCutOff(cutOff: CutOff, seen: HoldSeen | undefined, now: number): AccountCutOff {
  const spent = cutOff.class === "no_headroom";
  return {
    class: cutOff.class,
    since: now,
    ...(spent && cutOff.resetsAt !== undefined ? { resetsAt: cutOff.resetsAt } : {}),
    ...(spent && seen?.leftPercent !== undefined ? { leftPercent: seen.leftPercent } : {}),
    ...(cutOff.class === "refused" && cutOff.credits === true ? { credits: true as const } : {}),
    ...(spent && cutOff.creditsState !== undefined ? { creditsState: cutOff.creditsState } : {}),
    ...(cutOff.class === "signed_out" && cutOff.gateway ? { gateway: cutOff.gateway } : {}),
    // Left for the next read to adopt: the last one may predate a renewal,
    // and a stale stamp would clear the fact on the next read.
    stamp: {},
  };
}

/** The cut-off with the reset and the credits the same one, seen again, names. */
export function withCredits(standing: AccountCutOff, again: CutOff): AccountCutOff {
  const resetsAt = again.resetsAt ?? standing.resetsAt;
  const creditsState = again.creditsState ?? standing.creditsState;
  if (resetsAt === standing.resetsAt && creditsState === standing.creditsState) return standing;
  return {
    ...standing,
    ...(resetsAt !== undefined ? { resetsAt } : {}),
    ...(creditsState !== undefined ? { creditsState } : {}),
  };
}

/**
 * The cut-off with what is now known of the address it came back from. Once
 * Anthropic accepted the sign-in, a later refusal from the address keeps
 * that; with no `next`, the refusal was Anthropic's own.
 */
export function withGateway(
  standing: AccountCutOff,
  next: GatewayRefusal | undefined,
): AccountCutOff {
  const { gateway: known, ...plain } = standing;
  if (!next) return known ? plain : standing;
  const accepted = next.accepted || known?.accepted ? { accepted: true as const } : {};
  const gateway = { source: next.source, said: next.said, ...accepted };
  const same =
    gateway.source === known?.source &&
    gateway.said === known.said &&
    gateway.accepted === known.accepted;
  return same ? standing : { ...plain, gateway };
}

/**
 * The cut-off after a fresh read saw `seen`: none once a fact it waits on
 * changed, else with the stamp parts its note could not see.
 */
export function settledCutOff(
  standing: AccountCutOff,
  seen: CredentialStamp,
): AccountCutOff | undefined {
  const changed = (part: keyof CredentialStamp) =>
    standing.stamp[part] !== undefined &&
    seen[part] !== undefined &&
    seen[part] !== standing.stamp[part];
  const cleared =
    (standing.class === "no_headroom" && changed("login")) ||
    (standing.class === "signed_out" &&
      (changed("login") ||
        changed("route") ||
        // A login Anthropic accepts renews itself every few hours, which
        // changes nothing at an address that refuses it.
        (changed("written") && !standing.gateway?.accepted))) ||
    (standing.class === "refused" && (changed("login") || changed("client")));
  if (cleared) return undefined;
  // A kept refusal takes the renewal's write, so that one is not read as a
  // new sign-in once Anthropic refuses the login itself (`noteRejected`).
  const renewed = standing.gateway && changed("written") ? { written: seen.written } : {};
  const stamp: CredentialStamp = { ...seen, ...standing.stamp, ...renewed };
  const same = (Object.keys(stamp) as (keyof CredentialStamp)[]).every(
    (part) => stamp[part] === standing.stamp[part],
  );
  return same ? standing : { ...standing, stamp };
}
