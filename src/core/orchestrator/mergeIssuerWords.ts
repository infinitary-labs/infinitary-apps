import type { MergeAuthorization } from "../storage/taskRecords";

export type MergeIssuer = MergeAuthorization["issuer"];

/** A saved wake from before issuer recording cannot attest to a captain click. */
export function mergeApprover(issuer: MergeIssuer | undefined): string {
  return issuer === "autonomy"
    ? "the app"
    : issuer === "captain"
      ? "the captain"
      : "the recorded approver";
}

export function approvalOwner(issuer: MergeIssuer | undefined, capital = false): string {
  const owner = issuer ? `${mergeApprover(issuer)}'s` : "the";
  return capital ? `T${owner.slice(1)}` : owner;
}
