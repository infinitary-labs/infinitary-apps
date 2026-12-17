import { ANTIGRAVITY_PROVIDER_ID } from "@shared/antigravity";
import type { QuotaProviderView } from "@shared/quota";
import { describe, expect, test } from "vitest";
import { routingRow } from "../quota/catalog";
import { PushedQuotaStore, pushedProviderViews } from "../quota/pushedQuota";
import { AntigravityAllowance, antigravityAccounts, type UsageRead } from "./antigravityUsage";

/**
 * Formal verification (bounded check). Intent: issue 855, where an
 * Antigravity allowance read failed on every try and the account's row went
 * on looking fine, with nothing in the log.
 *
 * Rules, for every order of read outcomes (works, signed out, program
 * missing, any other failure) and changes of the account's sign-in, up to
 * SEQUENCE_MAX of them for one account:
 * 1. After each read the account's row names a failure reason exactly when
 *    that read failed, and it is that read's reason; a change of sign-in
 *    leaves none.
 * 2. The log holds one line, naming the account, for each read whose outcome
 *    differs from the read before it, and none for a read that repeats it;
 *    before the first read, and again after a change of sign-in, nothing has
 *    failed. Each such change also asks once for what is shown to be read
 *    again, and the row read then is already the row that read leaves.
 * 3. A failed read changes nothing else the row says: its status stays ok,
 *    it shows the reading of the last read that worked since the sign-in
 *    last changed, or none before one did, and routing reads that same
 *    reading.
 * 4. A scheduled read that chose not to run (held) counts as no read: the
 *    row, the log and what is read again stay as the read before left them.
 */

const SEQUENCE_MAX = 6;
const NOW_MS = 1_800_000_000_000;
const RESETS_AT_MS = NOW_MS + 3 * 24 * 3_600_000;
const ACCOUNT_ID = "acct_agy";

/** An outcome a read keeps on the row. */
type Kept = "works" | "signedOut" | "missing" | "failed";

type Outcome = Kept | "held";

/** One thing that happens to the account: a read ending in an outcome, or its sign-in changing. */
type Happening = Outcome | "newSignIn";

const HAPPENINGS: readonly Happening[] = [
  "works",
  "signedOut",
  "missing",
  "failed",
  "held",
  "newSignIn",
];

/** The reason each outcome leaves on the row, typed here and never read from the code under test. */
const REASON: Record<Kept, string | undefined> = {
  works: undefined,
  signedOut: "agy_signed_out",
  missing: "agy_missing",
  failed: "agy_failed",
};

/** The log line a change to each outcome writes. */
const LINE: Record<Kept, string> = {
  works: "acct_agy: allowance read works again",
  signedOut: "acct_agy: allowance read failed (agy_signed_out: sign-in check exit 1)",
  missing: "acct_agy: allowance read failed (agy_missing)",
  failed: "acct_agy: allowance read failed (agy_failed: exit 2)",
};

/** The share of the weekly allowance left that the read at `step` reports when it works: 90, 80, ... */
function percentLeftAt(step: number): number {
  return 90 - 10 * step;
}

/** What `readUsageReport` answers for each outcome (`UsageRead`). */
function answerOf(outcome: Outcome, step: number): UsageRead {
  switch (outcome) {
    case "works":
      return {
        status: "ok",
        windows: [
          {
            windowId: "seven_day",
            status: "allowed",
            utilization: 1 - percentLeftAt(step) / 100,
            resetsAt: RESETS_AT_MS,
            at: NOW_MS,
          },
        ],
      };
    case "signedOut":
      return { status: "unreadable", detail: "sign-in check exit 1", signedOut: true };
    case "missing":
      return { status: "missing" };
    case "failed":
      return { status: "unreadable", detail: "exit 2" };
    case "held":
      return { status: "unreadable", detail: "no unattended read on this version", held: true };
  }
}

function everySequence(max: number): Happening[][] {
  const all: Happening[][] = [];
  let last: Happening[][] = [[]];
  for (let length = 1; length <= max; length++) {
    last = last.flatMap((sequence) => HAPPENINGS.map((happening) => [...sequence, happening]));
    all.push(...last);
  }
  return all;
}

/** The real reader, store and row builder, wired as `AntigravityHome.connect` wires them. */
function world() {
  const store = new PushedQuotaStore();
  const log: string[] = [];
  const rereads: QuotaProviderView[] = [];
  let answer: UsageRead | undefined;
  const allowance = new AntigravityAllowance({
    accounts: antigravityAccounts(
      () => [{ id: ACCOUNT_ID, providerId: ANTIGRAVITY_PROVIDER_ID, enabled: true }],
      () => false,
    ),
    record: (accountId, windows) => store.replace(accountId, windows),
    onFailure: (accountId, reason) => store.noteFailure(accountId, reason),
    onWorkingRead: () => rereads.push(row()),
    log: (line) => log.push(line),
    now: () => NOW_MS,
    read: async () => {
      if (!answer) throw new Error("a read nothing asked for");
      return answer;
    },
  });
  function row(): QuotaProviderView {
    const [view] = pushedProviderViews(
      [
        {
          accountId: ACCOUNT_ID,
          accountLabel: "Personal",
          quotaId: "antigravity",
          providerLabel: "Antigravity",
        },
      ],
      store,
      NOW_MS,
    );
    if (!view) throw new Error("no row for the account");
    return view;
  }
  /** One read ending in `outcome`, answering the rows read again while it ran. */
  const read = async (outcome: Outcome, step: number) => {
    rereads.length = 0;
    answer = answerOf(outcome, step);
    await allowance.onPress();
    answer = undefined;
    return [...rereads];
  };
  /** The account's sign-in changes, as `HomeQuota.forgetLogin` tells the store. */
  const newSignIn = () => store.forget(ACCOUNT_ID);
  return { read, newSignIn, row, log };
}

describe("a failed Antigravity allowance read, over every order of outcomes", () => {
  test(`names the newest read's failure alone, logs each change once and keeps the last reading, for every order up to ${SEQUENCE_MAX} reads and changes of sign-in`, async () => {
    const sequences = everySequence(SEQUENCE_MAX);
    // 6 + 36 + 216 + 1296 + 7776 + 46656 orders.
    expect(sequences).toHaveLength(55986);

    for (const sequence of sequences) {
      const subject = world();
      const said = sequence.join(" > ");
      const lines: string[] = [];
      let before: Kept = "works";
      let lastWorked: number | undefined;

      for (const [step, happening] of sequence.entries()) {
        const at = `after ${said} at step ${step + 1}`;
        let rereads: QuotaProviderView[] = [];
        let changed = false;
        if (happening === "newSignIn") {
          subject.newSignIn();
          before = "works";
          lastWorked = undefined;
        } else {
          rereads = await subject.read(happening, step);
          if (happening !== "held") {
            changed = happening !== before;
            if (changed) lines.push(LINE[happening]);
            before = happening;
            if (happening === "works") lastWorked = step;
          }
        }
        const shown = lastWorked === undefined ? [] : [percentLeftAt(lastWorked)];
        const row = subject.row();

        expect(rereads, `rows read again ${at}`).toEqual(changed ? [row] : []);

        expect(row.reason, `reason ${at}`).toBe(REASON[before]);
        expect(row.status, `status ${at}`).toBe("ok");
        expect(
          row.windows.map((window) => window.percentRemaining),
          `reading shown ${at}`,
        ).toEqual(shown);
        expect(
          routingRow(row, NOW_MS)?.windows.map((window) => window.percentRemaining),
          `reading routing reads ${at}`,
        ).toEqual(shown);
      }

      expect(subject.log, `log after ${said}`).toEqual(lines);
    }
  });
});
