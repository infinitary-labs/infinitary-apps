import { CUT_OFF_CLASSES, type CutOffClass, type CutOffEvidence } from "@shared/authFailure";
import type { CredentialStamp } from "../accounts/credentialHealth";
import type { AccountCutOff, AccountRecord } from "./accountVault";

/**
 * The rows an account vault keeps, read and judged apart from the vault
 * itself: a cut-off in the shape this build knows, what a turn's evidence
 * says about the login it ran on, and which facts end a standing cut-off.
 */

/**
 * How strict each cut-off's way back is: a refusal clears only on the
 * captain's word or a changed login or client, a lost sign-in also on a
 * rewritten store, a spent allowance at a time. A looser one never replaces
 * a stricter one that stands.
 */
export const CUT_OFF_RANK: Record<CutOffClass, number> = {
  no_headroom: 0,
  signed_out: 1,
  refused: 2,
};

/**
 * A row as read from disk, its cut-off kept only in a shape this build
 * knows. A row from before the field has none, which is no cut-off.
 */
export function withReadableCutOff(account: AccountRecord): AccountRecord {
  const { cutOff, signedInAt, ...bare } = account;
  // A sign-in time this build cannot read is as if none was seen.
  const rest: AccountRecord = typeof signedInAt === "number" ? { ...bare, signedInAt } : bare;
  if (cutOff === undefined) return rest;
  const known =
    cutOff !== null &&
    typeof cutOff === "object" &&
    CUT_OFF_CLASSES.includes(cutOff.class) &&
    typeof cutOff.since === "number" &&
    (cutOff.resetsAt === undefined || typeof cutOff.resetsAt === "number") &&
    (cutOff.leftPercent === undefined || typeof cutOff.leftPercent === "number") &&
    (cutOff.credits === undefined || cutOff.credits === true) &&
    cutOff.stamp !== null &&
    typeof cutOff.stamp === "object";
  if (!known) return rest;
  const stamp: CredentialStamp = {};
  for (const part of ["login", "written", "client"] as const) {
    const value = cutOff.stamp[part];
    if (typeof value === "string") stamp[part] = value;
  }
  const evidence = readableEvidence(cutOff.evidence);
  const { evidence: _raw, ...held } = cutOff;
  return { ...rest, cutOff: { ...held, ...(evidence ? { evidence } : {}), stamp } };
}

/** The evidence in a shape this build knows, each part kept only if it reads as its type. */
export function readableEvidence(raw: unknown): CutOffEvidence | undefined {
  if (raw === null || typeof raw !== "object") return undefined;
  const given = raw as Record<string, unknown>;
  const evidence: CutOffEvidence = {};
  for (const part of ["error", "requestId", "clientVersion", "sessionId"] as const) {
    const value = given[part];
    if (typeof value === "string" && value !== "") evidence[part] = value;
  }
  for (const part of ["status", "turnStartedAt"] as const) {
    const value = given[part];
    if (typeof value === "number" && Number.isFinite(value)) evidence[part] = value;
  }
  if (typeof given.resumed === "boolean") evidence.resumed = given.resumed;
  return Object.keys(evidence).length > 0 ? evidence : undefined;
}

/** Whether a turn began before the account's latest sign-in (`AccountRecord.signedInAt`). */
export function beganBeforeSignIn(
  account: AccountRecord,
  evidence: CutOffEvidence | undefined,
): boolean {
  return (
    evidence?.turnStartedAt !== undefined &&
    account.signedInAt !== undefined &&
    evidence.turnStartedAt < account.signedInAt
  );
}

/**
 * Whether a fresh read's stamp shows a changed fact the standing cut-off
 * ends on: a spent allowance on another login, a lost sign-in on another
 * login or a rewritten store, a refusal on another login or client.
 */
export function cutOffEndedBy(standing: AccountCutOff, seen: CredentialStamp): boolean {
  const changed = (part: keyof CredentialStamp) =>
    standing.stamp[part] !== undefined &&
    seen[part] !== undefined &&
    seen[part] !== standing.stamp[part];
  return (
    (standing.class === "no_headroom" && changed("login")) ||
    (standing.class === "signed_out" && (changed("login") || changed("written"))) ||
    (standing.class === "refused" && (changed("login") || changed("client")))
  );
}

/** What a cut-off seen again teaches the one that stands: a changed reset, evidence it lacked. */
export function cutOffLearns(
  standing: AccountCutOff,
  resetsAt: number | undefined,
  evidence: CutOffEvidence | undefined,
): Partial<AccountCutOff> {
  return {
    ...(resetsAt !== undefined && resetsAt !== standing.resetsAt ? { resetsAt } : {}),
    ...(!standing.evidence && evidence ? { evidence } : {}),
  };
}
