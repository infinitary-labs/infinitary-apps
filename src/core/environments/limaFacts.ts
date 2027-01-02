import { constants } from "node:fs";
import { access } from "node:fs/promises";
import { userInfo } from "node:os";
import type { RuntimeFact } from "@shared/runsIn";
import { tssUserSchema } from "@shared/secretSeal";
import { shellWord } from "../devices/shellWord";
import { onSearchPath } from "../userBin";

/** What decides whether a computer can hold Lima's machines, read before Lima itself is asked. */
export type LimaLook = {
  platform: NodeJS.Platform;
  /** The processor, as Node names it. */
  processor: string;
  kvm: "none" | "closed" | "open";
  /** The account the crew runs as, which need not be the one of whoever is its administrator. */
  account: string;
  /** The programs on its search path. */
  has: (program: string) => boolean;
};

/** QEMU and the packages that hold it, where a processor can run these machines. */
const PROCESSORS: Readonly<
  Record<string, { lima: string; qemu: string; packages: Readonly<Record<string, string>> }>
> = {
  x64: {
    lima: "x86_64",
    qemu: "qemu-system-x86_64",
    packages: {
      "apt-get": "qemu-system-x86 qemu-utils ipxe-qemu",
      dnf: "qemu-system-x86 qemu-img",
      zypper: "qemu-x86 qemu-img qemu-ipxe",
      pacman: "qemu-base",
    },
  },
  arm64: {
    lima: "aarch64",
    qemu: "qemu-system-aarch64",
    packages: {
      "apt-get": "qemu-system-arm qemu-utils qemu-efi-aarch64 ipxe-qemu",
      dnf: "qemu-system-aarch64 qemu-img",
      zypper: "qemu-arm qemu-img qemu-uefi-aarch64 qemu-ipxe",
      pacman: "qemu-system-aarch64 qemu-img edk2-aarch64",
    },
  },
};

// i18n-exempt: commands, the same in every language
const INSTALLS: Readonly<Record<string, string>> = {
  "apt-get": "sudo apt-get update && sudo apt-get install -y",
  dnf: "sudo dnf install -y",
  zypper: "sudo zypper install -y",
  pacman: "sudo pacman -S --needed",
};
/** For a system whose package manager is none of these. */
const QEMU_PAGE = "https://www.qemu.org/download/#linux";
const joinsKvm = (account: string) =>
  // i18n-exempt: a command
  `sudo usermod -aG kvm ${tssUserSchema.safeParse(account).success ? account : shellWord(account)}`;
const LIMA = "2.3.2";

/** What stands between this computer and Lima's machines, or `ready` where only Lima itself is left to ask. */
export function limaFact({
  platform,
  processor,
  kvm,
  account,
  has,
}: LimaLook): Omit<RuntimeFact, "runtime"> {
  const of = PROCESSORS[processor];
  if (platform !== "linux" || !of) return { state: "unsupported" };
  if (kvm === "none") return { state: "needs-kvm" };
  if (kvm === "closed") return { state: "needs-access", command: joinsKvm(account) };
  if (!has(of.qemu) || !has("qemu-img")) {
    const manager = Object.keys(INSTALLS).find(has);
    const command = manager ? `${INSTALLS[manager]} ${of.packages[manager]}` : QEMU_PAGE;
    return { state: "needs-qemu", command };
  }
  if (!has("limactl")) return limaMissing(processor);
  return { state: "ready" };
}

/** Lima in the person's own folder, which takes no administrator rights. */
export function limaMissing(processor: string): Omit<RuntimeFact, "runtime"> {
  const file = `v${LIMA}/lima-${LIMA}-Linux-${PROCESSORS[processor]?.lima}.tar.gz`;
  return {
    state: "missing",
    // i18n-exempt: a command
    command: `mkdir -p ~/.local && curl -fsSL https://github.com/lima-vm/lima/releases/download/${file} | tar -xz -C ~/.local`,
  };
}

export async function limaLook(
  platform: NodeJS.Platform,
  processor: string,
  env: NodeJS.ProcessEnv,
): Promise<LimaLook> {
  return {
    platform,
    processor,
    kvm: await kvmHere(),
    account: accountHere(env),
    has: (program) => onSearchPath(program, env, platform),
  };
}

function accountHere(env: NodeJS.ProcessEnv): string {
  try {
    return userInfo().username;
  } catch {
    // An account the system keeps no name of.
    return env.USER ?? "";
  }
}

const kvmHere = (): Promise<LimaLook["kvm"]> =>
  access("/dev/kvm", constants.R_OK | constants.W_OK).then(
    () => "open",
    (error: NodeJS.ErrnoException) => (error.code === "ENOENT" ? "none" : "closed"),
  );
