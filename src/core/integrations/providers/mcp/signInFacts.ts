import { randomUUID } from "node:crypto";
import type { McpSavedSignIn } from "./store";

// One opaque identity per committed sign-in record, since `signedInAt` is a wall-clock
// reading that two sign-ins in the same millisecond share. Token renewal keeps the record,
// so it keeps the identity.
const identities = new WeakMap<McpSavedSignIn, string>();

/** A row's sign-in facts: that it is signed in, and which sign-in it is. */
export function signInFacts(signIns: readonly McpSavedSignIn[], id: string) {
  const saved = signIns.find((entry) => entry.id === id);
  if (!saved) return {};
  const identity = identities.get(saved) ?? randomUUID();
  identities.set(saved, identity);
  return { signIn: true as const, signInRevision: identity };
}
