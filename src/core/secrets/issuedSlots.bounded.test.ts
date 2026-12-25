import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { disposableCustody } from "../../../tests/helpers/disposableCustody";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { hostEnv } from "../hostEnv";
import type { FreshAuthentication } from "./approvals";
import { IssuedSlots } from "./issuedSlots";
import { ProtectedSecrets, type ProtectedSecretsOptions } from "./protected";
import type { RecipientFacts } from "./recipient";
import {
  type ElsewhereUse,
  type Injection,
  ISSUED_SLOT_MS,
  SecretRequests,
  validInjection,
} from "./requests";

// Intent: INA-7's smallest app change - a producing run captures named JSON
// fields of its private output into an expiring one-use host slot, and only
// the bound successor intent may spend it, always behind a fresh card
// (docs/secrets.md, "An issued credential for the next write"). Disposable
// custody and invented credentials only; no real secret is touched.
const TOKEN = "ghp_invented-slot-producer-token";
const CANARY = "canary-upload-credential-9f27";

const PRODUCE = `#!/bin/sh
printf '{"uploadCredential":"${CANARY}","note":"ok"}\\n'
`;
const PRODUCE_FAIL = `#!/bin/sh
printf '{"uploadCredential":"${CANARY}"}\\n' >&2
exit 3
`;
const USE = `#!/bin/sh
if [ "$UPLOAD_CRED" = "${CANARY}" ]; then echo spent >> "$PWD/runs.log"; exit 0; fi
echo wrong >> "$PWD/runs.log"
exit 9
`;
const COMPLETE_CANARY = "canary-completion-credential-41bd";
const USE_AND_PRODUCE = `#!/bin/sh
if [ "$UPLOAD_CRED" != "${CANARY}" ]; then exit 9; fi
printf '{"completionCredential":"${COMPLETE_CANARY}"}\n'
`;
const COMPLETE = `#!/bin/sh
if [ "$COMPLETE_CRED" = "${COMPLETE_CANARY}" ]; then echo completed >> "$PWD/runs.log"; exit 0; fi
exit 9
`;

const presentPerson: FreshAuthentication = {
  available: async () => true,
  confirm: async () => true,
};

function project() {
  const dir = realpathSync(scratchDir("secrets-slot-project-"));
  mkdirSync(join(dir, "scripts"));
  writeFileSync(join(dir, "scripts", "produce.sh"), PRODUCE);
  writeFileSync(join(dir, "scripts", "produce-fail.sh"), PRODUCE_FAIL);
  writeFileSync(join(dir, "scripts", "use.sh"), USE);
  writeFileSync(join(dir, "scripts", "use-and-produce.sh"), USE_AND_PRODUCE);
  writeFileSync(join(dir, "scripts", "complete.sh"), COMPLETE);
  return dir;
}

async function owner(options: Partial<ProtectedSecretsOptions> = {}) {
  const dir = scratchDir("secrets-slot-owner-");
  const custody = disposableCustody();
  const backend = await ProtectedSecrets.open({
    dir,
    custody,
    authentication: presentPerson,
    environment: () => hostEnv({}),
    initialize: true,
    ...options,
  });
  expect(backend.availability).toBe("available");
  await backend.putSecret("staging-deploy", "Staging deploy token", Buffer.from(TOKEN), {
    discoverable: true,
  });
  return { dir, custody, backend, requests: new SecretRequests(backend) };
}

async function approve(backend: ProtectedSecrets, requests: SecretRequests, request: string) {
  const pending = requests.pending(request);
  if (!pending) throw new Error("not waiting");
  const proof = await backend.confirmUse(request, pending.digest, pending.expires, "Run it");
  return requests.approve(request, proof);
}

function producer(cwd: string, id = "create-session"): Injection {
  return {
    id,
    reason: "Create the upload session",
    env: { STAGING_DEPLOY_TOKEN: "staging-deploy" },
    argv: ["/bin/sh", "scripts/produce.sh"],
    cwd,
    capture: { slot: "upload", fields: ["uploadCredential"], successor: "upload-files" },
  };
}

function successor(cwd: string, id = "upload-files"): Injection {
  return {
    id,
    reason: "Upload the files with the issued credential",
    env: { STAGING_DEPLOY_TOKEN: "staging-deploy" },
    argv: ["/bin/sh", "scripts/use.sh"],
    cwd,
    fromSlot: { slot: "upload", as: { UPLOAD_CRED: "uploadCredential" } },
  };
}

function elsewhereFacts(cwd: string, env: Record<string, string>): RecipientFacts {
  return {
    executable: { path: "/bin/sh", sha256: "0".repeat(64), copied: false },
    argv: ["/bin/sh", "scripts/use.sh"],
    inputs: [],
    cwd,
    env,
    delivery: "environment",
  };
}

describe("an issued credential slot", () => {
  it("captures field names only, then spends the canary once behind a fresh card", async () => {
    const cwd = project();
    const { backend, requests } = await owner();

    const produced = await requests.inject(producer(cwd));
    expect(produced.state).toBe("waiting");
    expect((await approve(backend, requests, produced.request))?.state).toBe("completed");
    expect(requests.status(produced.request)).toMatchObject({
      state: "completed",
      exitCode: 0,
      captured: ["uploadCredential"],
    });

    const spent = await requests.inject(successor(cwd));
    // A fresh card, whatever saved decisions the kept secret meets.
    expect(spent.state).toBe("waiting");
    expect((await approve(backend, requests, spent.request))?.state).toBe("completed");
    expect(readFileSync(join(cwd, "runs.log"), "utf8")).toBe("spent\n");

    // One use only: a new intent is not the bound successor's second spend.
    const again = await requests.inject(successor(cwd, "upload-again"));
    expect(again.state).toBe("unavailable");

    const shown = JSON.stringify([requests.receipts(), backend.history(), backend.exportHistory()]);
    expect(shown).toContain("uploadCredential");
    expect(shown).not.toContain(CANARY);
    expect(shown).not.toContain(TOKEN);
  });

  it("chains: one run spends a slot while capturing the next credential", async () => {
    const cwd = project();
    const { backend, requests } = await owner();
    const produced = await requests.inject(producer(cwd));
    await approve(backend, requests, produced.request);

    const middle: Injection = {
      id: "upload-files",
      reason: "Upload the files",
      env: { STAGING_DEPLOY_TOKEN: "staging-deploy" },
      argv: ["/bin/sh", "scripts/use-and-produce.sh"],
      cwd,
      fromSlot: { slot: "upload", as: { UPLOAD_CRED: "uploadCredential" } },
      capture: { slot: "complete", fields: ["completionCredential"], successor: "complete-upload" },
    };
    const spent = await requests.inject(middle);
    expect(spent.state).toBe("waiting");
    await approve(backend, requests, spent.request);
    expect(requests.status(spent.request)).toMatchObject({ captured: ["completionCredential"] });

    const last: Injection = {
      id: "complete-upload",
      reason: "Complete the upload",
      env: {},
      argv: ["/bin/sh", "scripts/complete.sh"],
      cwd,
      fromSlot: { slot: "complete", as: { COMPLETE_CRED: "completionCredential" } },
    };
    const completed = await requests.inject(last);
    expect(completed.state).toBe("waiting");
    await approve(backend, requests, completed.request);
    expect(readFileSync(join(cwd, "runs.log"), "utf8")).toBe("completed\n");
    expect(JSON.stringify([requests.receipts(), backend.history()])).not.toContain(COMPLETE_CANARY);
  });

  it("refuses any successor but the bound intent, and burns the slot when it expires", async () => {
    const cwd = project();
    let now = 1_700_000_000_000;
    const { backend, requests } = await owner({ now: () => now });
    const produced = await requests.inject(producer(cwd));
    await approve(backend, requests, produced.request);

    expect((await requests.inject(successor(cwd, "someone-else"))).state).toBe("unavailable");

    now += ISSUED_SLOT_MS + 1;
    expect((await requests.inject(successor(cwd))).state).toBe("unavailable");
    expect(existsSync(join(cwd, "runs.log"))).toBe(false);
  });

  it("fills no slot and shows no value when the producing run fails", async () => {
    const cwd = project();
    const { backend, requests } = await owner();
    const failing: Injection = {
      ...producer(cwd),
      argv: ["/bin/sh", "scripts/produce-fail.sh"],
    };
    const produced = await requests.inject(failing);
    await approve(backend, requests, produced.request);
    expect(requests.status(produced.request)).toMatchObject({ state: "completed", exitCode: 3 });
    expect(requests.status(produced.request)?.captured).toBeUndefined();
    expect((await requests.inject(successor(cwd))).state).toBe("unavailable");
    expect(JSON.stringify([requests.receipts(), backend.history()])).not.toContain(CANARY);
  });

  it("takes no saved decision: Always allowed does not spare the successor its card", async () => {
    const cwd = project();
    const { backend, requests } = await owner();
    const proposal = backend.proposeAuthority({
      rules: [],
      devices: backend.authority()?.devices ?? [],
      alwaysAllowed: ["staging-deploy"],
    });
    if (!proposal) throw new Error("no authority proposal");
    const proof = await backend.confirmAuthority(proposal.digest, Date.now() + 300_000, "Save");
    expect(await backend.saveAuthority(proposal.authority, proof)).toBe("stored");

    const produced = await requests.inject(producer(cwd));
    // The producer itself runs under the setting, with no card.
    for (let i = 0; i < 200; i++) {
      if (requests.status(produced.request)?.state === "completed") break;
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    expect(requests.status(produced.request)).toMatchObject({ state: "completed", exitCode: 0 });
    const spent = await requests.inject(successor(cwd));
    expect(spent.state).toBe("waiting");
    await approve(backend, requests, spent.request);
    expect(readFileSync(join(cwd, "runs.log"), "utf8")).toBe("spent\n");
  });

  it("answers the pre-checks disposably: an invented reference is secret, locked custody unavailable", async () => {
    const cwd = project();
    const { custody, backend } = await owner();
    const invented: Injection = {
      id: "check",
      reason: "Check before asking",
      env: { INVENTED_TOKEN: "no-such-reference" },
      argv: ["/bin/sh", "scripts/use.sh"],
      cwd,
    };
    expect(await backend.check(invented)).toEqual({ problem: "secret" });
    custody.state = "locked";
    expect(await backend.check(invented)).toEqual({ problem: "unavailable" });
  });

  it("burns a slot on spend and on expiry, and binds task and successor", () => {
    let now = 1_700_000_000_000;
    const slots = new IssuedSlots(() => now);
    const value = Buffer.from(CANARY);
    slots.fill("upload", "task-a", "next", new Map([["uploadCredential", value]]));
    // Peeking spends nothing, for the bound task and successor only.
    expect(
      slots
        .peek("upload", "task-a", "next", ["uploadCredential"])
        ?.get("uploadCredential")
        ?.toString(),
    ).toBe(CANARY);
    expect(slots.peek("upload", "task-b", "next", ["uploadCredential"])).toBeUndefined();
    expect(slots.peek("upload", "task-a", "other", ["uploadCredential"])).toBeUndefined();
    expect(slots.peek("upload", "task-a", "next", ["missing"])).toBeUndefined();
    slots.spend("upload");
    expect(slots.peek("upload", "task-a", "next", ["uploadCredential"])).toBeUndefined();
    expect(value.toString()).toBe(CANARY);

    slots.fill("upload", "task-a", "next", new Map([["uploadCredential", Buffer.from(CANARY)]]));
    now += ISSUED_SLOT_MS + 1;
    expect(slots.peek("upload", "task-a", "next", ["uploadCredential"])).toBeUndefined();
    expect(slots.holds("upload", "task-a", "next")).toBe(false);
  });

  it("keeps the request shape closed", () => {
    const base = producer("/tmp");
    expect(validInjection(base)).toBe(true);
    expect(validInjection({ ...base, capture: { slot: "s", fields: [], successor: "x" } })).toBe(
      false,
    );
    expect(
      validInjection({ ...base, capture: { slot: "s", fields: ["a", "a"], successor: "x" } }),
    ).toBe(false);
    expect(
      validInjection({ ...base, capture: { slot: "s", fields: ["a"], successor: base.id } }),
    ).toBe(false);
    expect(
      validInjection({
        id: "next",
        reason: "Next",
        env: {},
        argv: ["/bin/sh", "x.sh"],
        fromSlot: { slot: "s", as: { SOME_TOKEN: "field" } },
      }),
    ).toBe(true);
    expect(
      validInjection({
        id: "next",
        reason: "Next",
        env: { SOME_TOKEN: "staging-deploy" },
        argv: ["/bin/sh", "x.sh"],
        fromSlot: { slot: "s", as: { SOME_TOKEN: "field" } },
      }),
    ).toBe(false);
    // Slot names carry no colon, so placeholders parse the same on both routes.
    expect(
      validInjection({
        ...producer("/tmp"),
        capture: { slot: "a:b", fields: ["f"], successor: "next" },
      }),
    ).toBe(false);
  });

  it("delivers a slot to a successor on a computer that runs work, once", async () => {
    const cwd = project();
    const { backend, requests } = await owner();
    const produced = await requests.inject(producer(cwd));
    await approve(backend, requests, produced.request);

    const handed: Record<string, string> = {};
    const use = (id: string): ElsewhereUse => ({
      id,
      reason: "Upload the files",
      facts: elsewhereFacts(cwd, {
        STAGING_DEPLOY_TOKEN: "staging-deploy",
        UPLOAD_CRED: "slot:upload:uploadCredential",
      }),
      computer: { id: "work-1", label: "Work" },
      hand: async (_request, values) => {
        for (const [name, value] of Object.entries(values)) handed[name] = value.toString();
        return { exitCode: 0 };
      },
    });
    const spent = await requests.injectElsewhere("upload-files", use("upload-files"));
    expect(spent.state).toBe("waiting");
    await approve(backend, requests, spent.request);
    expect(requests.status(spent.request)).toMatchObject({ state: "completed", exitCode: 0 });
    expect(handed.UPLOAD_CRED).toBe(CANARY);
    expect(handed.STAGING_DEPLOY_TOKEN).toBe(TOKEN);

    const again = await requests.injectElsewhere("upload-again", use("upload-again"));
    expect(again.state).toBe("unavailable");
  });

  it("burns a prepared successor whose slot expires before its card", async () => {
    const cwd = project();
    let now = 1_700_000_000_000;
    const { backend, requests } = await owner({ now: () => now });
    const produced = await requests.inject(producer(cwd));
    await approve(backend, requests, produced.request);
    const spent = await requests.inject(successor(cwd));
    expect(spent.state).toBe("waiting");
    now += ISSUED_SLOT_MS + 1;
    await approve(backend, requests, spent.request);
    expect(requests.status(spent.request)?.state).toBe("invalidated");
    expect(existsSync(join(cwd, "runs.log"))).toBe(false);
  });

  it("answers the slot pre-checks from the slot, here and elsewhere", async () => {
    const cwd = project();
    const { backend, requests } = await owner();
    const computer = { id: "work-1", label: "Work" };
    const slotEnv = {
      STAGING_DEPLOY_TOKEN: "staging-deploy",
      UPLOAD_CRED: "slot:upload:uploadCredential",
    };
    // No slot yet: both checks refuse, never ask.
    expect(await backend.check(successor(cwd))).toEqual({ problem: "secret" });
    expect(await backend.checkElsewhere(computer, elsewhereFacts(cwd, slotEnv))).toEqual({
      problem: "secret",
    });

    const produced = await requests.inject(producer(cwd));
    await approve(backend, requests, produced.request);
    // Live slot: ask, with no in-place first run offered.
    const local = await backend.check(successor(cwd));
    expect(local).toMatchObject({ decision: "ask" });
    expect("firstInPlace" in local ? local.firstInPlace : undefined).toBeUndefined();
    expect(await backend.checkElsewhere(computer, elsewhereFacts(cwd, slotEnv))).toEqual({
      decision: "ask",
    });
    // Two distinct slots in one facts env refuse instead of overwriting.
    expect(
      await backend.checkElsewhere(
        computer,
        elsewhereFacts(cwd, { ...slotEnv, OTHER_CRED: "slot:complete:completionCredential" }),
      ),
    ).toEqual({ problem: "unavailable" });

    const spent = await requests.inject(successor(cwd));
    await approve(backend, requests, spent.request);
    // Spent: both checks refuse again.
    expect(await backend.check(successor(cwd))).toEqual({ problem: "secret" });
    expect(await backend.checkElsewhere(computer, elsewhereFacts(cwd, slotEnv))).toEqual({
      problem: "secret",
    });
  });

  it("bounds live slots, burning the soonest to expire", () => {
    const slots = new IssuedSlots();
    for (let i = 0; i < 17; i++)
      slots.fill(`s${i}`, "task-a", "next", new Map([["f", Buffer.from("v")]]));
    expect(slots.holds("s0", "task-a", "next")).toBe(false);
    expect(slots.holds("s16", "task-a", "next")).toBe(true);
    let live = 0;
    for (let i = 0; i < 17; i++) if (slots.holds(`s${i}`, "task-a", "next")) live += 1;
    expect(live).toBeLessThanOrEqual(16);
  });
});
