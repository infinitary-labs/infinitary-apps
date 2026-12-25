import { formatList } from "./i18n/format.ts";
import * as m from "./i18n/messages.generated.ts";

/** The words of handing a kept secret to a connection (docs/secrets.md, "Handing a kept secret to a connection"). */
export const SECRET_GIVE_WORDS = {
  title: (name: string, connection: string) => m.secretsGiveTitle({ name, connection }),
  get connection() {
    return m.secretsGiveConnection();
  },
  /** Beside a connection that is not there yet. */
  get added() {
    return m.secretsGiveAdded();
  },
  get arrivesAs() {
    return m.secretsGiveArrivesAs();
  },
  get replaces() {
    return m.secretsGiveReplaces();
  },
  replacesValue: (variable: string) => m.secretsGiveReplacesValue({ variable }),
  get used() {
    return m.secretsGiveUsed();
  },
  get usedValue() {
    return m.secretsGiveUsedValue();
  },
  get stays() {
    return m.secretsGiveStays();
  },
  /** What the press keeps, one line each; none when nothing is allowed for good on the connection. */
  staysLines: (keeps: {
    readonly actions: readonly string[];
    readonly groups: readonly string[];
    readonly events: readonly string[];
  }): string[] => [
    ...(keeps.actions.length
      ? [m.secretsGiveStaysActions({ actions: formatList(keeps.actions) })]
      : []),
    ...(keeps.groups.includes("reads") ? [m.secretsGiveStaysReads()] : []),
    ...(keeps.groups.includes("changes") ? [m.secretsGiveStaysChanges()] : []),
    ...(keeps.events.length ? [m.secretsGiveStaysEvents({ rules: formatList(keeps.events) })] : []),
  ],
  get allow() {
    return m.secretsGiveAllow();
  },
  get keep() {
    return m.secretsGiveKeep();
  },
  /** What the press asks for where the computer confirms: once, since later starts ask nothing. */
  get asksHere() {
    return m.secretsGiveAsksHere();
  },
  /** The system's own confirmation, which names what the one Allow covers. */
  get confirm() {
    return m.secretsGiveConfirm();
  },
  failed: (name: string, connection: string) => m.secretsGiveFailed({ name, connection }),
  /** Said once a replaced secret is saved: which connections got it, then which kept the earlier value. */
  saved: (updated: readonly string[], held: readonly string[], saved: string): string =>
    [
      updated.length ? m.secretsGiveSavedUpdated({ connections: formatList(updated) }) : saved,
      ...(held.length ? [m.secretsGiveSavedHeld({ connections: formatList(held) })] : []),
    ].join(" "),
  forgetHolds: (connections: readonly string[]) =>
    m.secretsGiveForgetHolds({ connections: formatList(connections) }),
};
