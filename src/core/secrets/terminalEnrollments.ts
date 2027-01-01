import { randomBytes } from "node:crypto";
import type { ApproveCommandAnswer } from "@shared/phoneLink";
import type { SecretApprovals, SecretEnrollInput } from "@shared/secrets";
import { askingView, askingViewLists } from "../askedFromAView";
import type { ContractChangeName } from "../connection/contractChanges";
import {
  administratorStatement,
  readAdministratorStatement,
  statementDir,
  statementFile,
} from "./administratorStatement";
import { offerCode } from "./approvals";
import { type ApprovalDevice, CONFIRMED_IN_TERMINAL } from "./authority";
import type { ProtectedSecrets } from "./protected";

/** A phone that shows its offer's code and the line to run (`approver-by-terminal.md`). */
export const APPROVER_BY_TERMINAL = "approver-by-terminal" as ContractChangeName;

/** How long an offer waits: long enough to reach the server's terminal and sign in. */
export const TERMINAL_OFFER_MS = 600_000;
/** Offers waiting at once, and codes drawn in one offer's time: a program cannot draw until two codes agree. */
export const TERMINAL_OFFERS_WAITING = 8;
export const TERMINAL_CODES_DRAWN = 20;

export type TerminalHost = {
  owner: (initialize?: boolean) => Promise<ProtectedSecrets | undefined>;
  /** The name of a paired computer that may confirm the next approving device beside `devices` (`mayConfirmSetup`). */
  confirmingComputer: (devices: readonly ApprovalDevice[]) => string | undefined;
  /** Whether a paired device is a phone or tablet that may approve uses. */
  approvingPhone: (paired: string) => boolean;
  /** What the person types to confirm here (`infinitary approve-phone`); absent where it has no such way. */
  command?: () => Promise<string>;
  /** The home's own user and system; a home running as root has no user its programs lack. */
  user: { uid: number | undefined; platform: string };
  now: () => number;
  changed: () => void;
  approved: (label: string) => void;
  /** Reads the statement file. Tests alone replace it. */
  read?: (file: string) => Promise<string | undefined>;
};

type Offer = {
  paired: string;
  device: string;
  label: string;
  key: string;
  nonce: string;
  statement: string;
  code: string;
  expires: number;
};

/**
 * The first approving phone of a home no computer can confirm for
 * (docs/secrets.md, "Confirming a phone in the terminal"): the phone's key
 * waits here with a code, and only a statement this computer's administrator
 * wrote as root for that exact offer saves it, once. Pairing, the door's key
 * and every file a crew program can write count for nothing.
 */
export class TerminalEnrollments {
  /** One offer for each paired phone. */
  private readonly offers = new Map<string, Offer>();
  private drawn: number[] = [];

  constructor(private readonly host: TerminalHost) {}

  /** Why this home does not take a phone this way, or nothing where it does. */
  private async refusal(
    owner: ProtectedSecrets | undefined,
  ): Promise<Exclude<ApproveCommandAnswer, { state: "waiting" }> | undefined> {
    const { uid, platform } = this.host.user;
    if (!this.host.command || !statementDir(platform)) return { state: "unsupported" };
    if (!uid) return { state: "root" };
    const reading = owner && (await owner.status());
    if (!owner || (reading !== "available" && reading !== "uninitialized"))
      return { state: "unavailable" };
    if (await owner.canConfirm()) return { state: "here" };
    const computer = this.host.confirmingComputer(owner.authority()?.devices ?? []);
    return computer === undefined ? undefined : { state: "computer", computer };
  }

  private live(): Offer[] {
    const now = this.host.now();
    for (const [paired, offer] of this.offers)
      if (offer.expires <= now || !this.host.approvingPhone(paired)) this.offers.delete(paired);
    return [...this.offers.values()];
  }

  private asking(): string | undefined {
    const view = askingView();
    return view && askingViewLists(APPROVER_BY_TERMINAL) && this.host.approvingPhone(view)
      ? view
      : undefined;
  }

  /** What the asking phone shows: the line to run, and its own waiting offer. */
  async shown(owner: ProtectedSecrets | undefined): Promise<SecretApprovals["terminal"]> {
    const paired = this.asking();
    const command = this.host.command;
    if (!paired || !command || (await this.refusal(owner))) return undefined;
    const offer = this.live().find((one) => one.paired === paired);
    return {
      command: await command(),
      ...(offer ? { offer: { nonce: offer.nonce, expires: offer.expires } } : {}),
    };
  }

  /** Whether this way takes the asking phone's key; it then waits here and nowhere else. */
  async offer(input: SecretEnrollInput & { key: string }): Promise<boolean> {
    const paired = this.asking();
    if (!paired || (await this.refusal(await this.host.owner()))) return false;
    // A home that kept no secret yet sets its storage up now, as an app sign-in does.
    const owner = await this.host.owner(true);
    const home = owner?.authority()?.home;
    const { uid } = this.host.user;
    if (!home || !uid || (await this.refusal(owner))) return false;
    const waiting = this.live();
    const { device, label, key } = input;
    const kept = owner.authority()?.devices.find((one) => one.device === device);
    if (kept?.publicKey === key && kept.paired === paired) return true;
    const same = waiting.find(
      (one) =>
        one.paired === paired && one.key === key && one.device === device && one.label === label,
    );
    // The same offer keeps its code, so asking again draws no other.
    if (same) return true;
    const now = this.host.now();
    this.drawn = this.drawn.filter((at) => at > now - TERMINAL_OFFER_MS);
    if (
      this.drawn.length >= TERMINAL_CODES_DRAWN ||
      waiting.filter((one) => one.paired !== paired).length >= TERMINAL_OFFERS_WAITING
    )
      return true;
    this.drawn.push(now);
    const nonce = randomBytes(32).toString("base64url");
    const expires = now + TERMINAL_OFFER_MS;
    this.offers.set(paired, {
      paired,
      device,
      label,
      key,
      nonce,
      statement: administratorStatement({ home, uid, paired, device, label, key, nonce }),
      code: offerCode(key, nonce),
      expires,
    });
    // The phone reads again once its offer ended, and its switch turns off.
    setTimeout(() => this.host.changed(), TERMINAL_OFFER_MS).unref?.();
    this.host.changed();
    return true;
  }

  /** What `infinitary approve-phone` shows: the waiting phones, or who confirms instead. */
  async waiting(): Promise<ApproveCommandAnswer> {
    const refused = await this.refusal(await this.host.owner().catch(() => undefined));
    if (refused) return refused;
    return {
      state: "waiting",
      phones: this.live().map(({ label, code, statement, expires }) => ({
        label,
        code,
        statement,
        expires,
      })),
    };
  }

  /**
   * Reads the administrator's statement and saves the one phone it names.
   * Anyone may ask: only root's own file decides, and only while its offer
   * still waits, which the save takes as it starts.
   */
  async confirm(): Promise<boolean> {
    const owner = await this.host.owner().catch(() => undefined);
    const { uid, platform } = this.host.user;
    const dir = statementDir(platform);
    if (!owner || !uid || !dir || (await this.refusal(owner))) return false;
    const stated = await (this.host.read ?? readAdministratorStatement)(statementFile(dir, uid));
    const offer = stated ? this.live().find((one) => one.statement === stated) : undefined;
    const authority = owner.authority();
    if (!offer || !authority) return false;
    const { paired, device, label, key: publicKey } = offer;
    const kept = authority.devices.find((one) => one.device === device);
    const next: ApprovalDevice = {
      device,
      label,
      generation: (kept?.generation ?? 0) + 1,
      publicKey,
      paired,
      confirmedOn: CONFIRMED_IN_TERMINAL,
    };
    const saved = await owner.saveEnrollmentConfirmedOn(
      {
        rules: authority.rules,
        devices: [...authority.devices.filter((one) => one.device !== device), next],
      },
      CONFIRMED_IN_TERMINAL,
      authority.revision,
      (homeConfirms) => {
        if (
          homeConfirms ||
          this.host.confirmingComputer(authority.devices) !== undefined ||
          !this.live().includes(offer)
        )
          return false;
        return this.offers.delete(paired);
      },
    );
    this.host.changed();
    if (saved !== "stored") return false;
    this.host.approved(label);
    return true;
  }
}
