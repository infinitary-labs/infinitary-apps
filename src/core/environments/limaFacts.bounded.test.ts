import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { RuntimeFact } from "@shared/runsIn";
import { limaNeeds } from "@shared/runsInWords";
import { describe, expect, it } from "vitest";
import { providerFailed } from "../../../worker-environments/lib/protocol.ts";
import { type LimaLook, limaFact } from "./limaFacts";
import { runtimeFact, runtimeRefusal } from "./runtimeFacts";

/**
 * Intent, INF-25099's goal: a machine for each task "on a Linux computer that
 * allows KVM"; "Say plainly in Settings when the computer does not allow KVM
 * or lacks the tool, and what the person can do. Never ask for administrator
 * rights on the person's behalf without showing the exact step."
 *
 * Every combination of what is looked at, on the real code.
 */
const SYSTEMS = ["linux", "darwin", "win32", "freebsd"] as const;
const PROCESSORS = ["x64", "arm64", "ia32", "riscv64"];
const MANAGERS = ["apt-get", "dnf", "zypper", "pacman"];
const QEMU: Record<string, string> = { x64: "qemu-system-x86_64", arm64: "qemu-system-aarch64" };

type Answer = "answers" | "too old" | "fails";
type Case = { look: LimaLook; programs: string[]; answer: Answer };

function* every(): Generator<Case> {
  const sets = (names: string[]) =>
    names.reduce<string[][]>((all, name) => all.flatMap((one) => [one, [...one, name]]), [[]]);
  for (const platform of SYSTEMS)
    for (const processor of PROCESSORS)
      for (const kvm of ["none", "closed", "open"] as const)
        for (const tools of sets([...Object.values(QEMU), "qemu-img", "limactl"]))
          for (const manager of [[], ...MANAGERS.map((one) => [one])])
            for (const answer of ["answers", "too old", "fails"] as const) {
              const programs = [...tools, ...manager];
              const has = (name: string) => programs.includes(name);
              yield { look: { platform, processor, kvm, account: "ada", has }, programs, answer };
            }
}

/** Said from the goal: the first thing of these that is not so, in the order a person can mend them. */
function expected({ look, programs, answer }: Case): RuntimeFact["state"] {
  const qemu = QEMU[look.processor];
  if (look.platform !== "linux" || !qemu) return "unsupported";
  if (look.kvm !== "open") return look.kvm === "none" ? "needs-kvm" : "needs-access";
  if (![qemu, "qemu-img"].every((name) => programs.includes(name))) return "needs-qemu";
  if (!programs.includes("limactl") || answer === "too old") return "missing";
  return answer === "answers" ? "ready" : "stopped";
}

const ASKS: Record<Answer, () => Promise<unknown>> = {
  answers: async () => ({}),
  "too old": async () => {
    throw providerFailed("this needs Lima 2.1 or newer", false);
  },
  fails: async () => {
    throw providerFailed("limactl does not answer", true);
  },
};
const factOf = ({ look, answer }: Case) =>
  runtimeFact("lima", ASKS[answer], {}, look.platform, look.processor, look);

describe("how Lima is on a computer", () => {
  it("is the first thing it lacks, and a start goes on only where it lacks nothing", async () => {
    let cases = 0;
    for (const one of every()) {
      cases += 1;
      const at = JSON.stringify(one);
      const fact = await factOf(one);
      expect(fact.state, at).toBe(expected(one));
      for (const there of [null, "box"])
        expect(runtimeRefusal(fact, there) === undefined, at).toBe(fact.state === "ready");
    }
    expect(cases).toBe(4 * 4 * 3 * 16 * 5 * 3);
  });

  it("shows the whole step where administrator rights are needed, in Settings and in a refusal", async () => {
    for (const one of every()) {
      const { state, command } = await factOf(one);
      const mended = ["needs-access", "needs-qemu", "missing"].includes(state);
      expect(command !== undefined, state).toBe(mended);
      if (!command) continue;
      expect(command.includes("sudo"), command).toBe(
        state !== "missing" &&
          (state === "needs-access" || MANAGERS.some((name) => one.programs.includes(name))),
      );
      const said = limaNeeds({ runtime: "lima", state, command }, "box");
      expect(said?.a).toMatchObject({ command, computer: "box" });
    }
  });

  it("names the account the crew runs as, whoever runs the step, as one word of a shell", () => {
    const step = (account: string) =>
      limaFact({ platform: "linux", processor: "x64", kvm: "closed", account, has: () => true });
    expect(step("ada.l").command).toBe("sudo usermod -aG kvm ada.l");
    expect(step("WORK\\ada $(id)").command).toBe("sudo usermod -aG kvm 'WORK\\ada $(id)'");
  });

  it("is never asked of Lima while something it needs is missing", () => {
    for (const { look } of every())
      if (look.kvm !== "open") expect(limaFact(look).state).not.toBe("ready");
  });
});

// Settings draws the command apart from its sentence, so each language must leave it last.
const CATALOG = "src/shared/i18n/messages";
describe("each language's sentence about Lima", () => {
  it.each(readdirSync(CATALOG))("ends with the command in %s", (language) => {
    const words = JSON.parse(readFileSync(join(CATALOG, language, "crewmate.json"), "utf8"));
    for (const of of ["Missing", "NeedsAccess", "NeedsQemu"])
      for (const where of ["", "Here"])
        expect(words[`crewmateLima${of}${where}`]).toMatch(/\{command\}$/);
  });
});
