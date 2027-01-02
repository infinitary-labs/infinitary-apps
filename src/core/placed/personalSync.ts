import { type EffectivePolicy, NO_POLICY } from "@shared/managedPolicy";
import type {
  PersonalSourceKey,
  PersonalSourceVersions,
  PersonalVersion,
} from "@shared/personalSet";
import { workOrders } from "@shared/work";
import { contractChange, listsChange } from "../connection/contractChanges";
import type { PersonalFile } from "../session/personalSet";
import type { WorkDevices } from "./workDevices";

/** The home sends its personal set, whole, when it changes (`personal-sync.md`). */
export const PERSONAL_SYNC = contractChange("personal-sync");

export const PERSONAL_SOURCES = contractChange("personal-sources");

/** The set carries the skills of the person's Claude Code plugins (`personal-plugins.md`). */
export const PERSONAL_PLUGINS = contractChange("personal-plugins");

/** The set carries the kept copies of the person's turned-on hooks (`personal-hooks.md`). */
const PERSONAL_HOOKS = contractChange("personal-hooks");

/**
 * The home's set as it stands, asked again on each call: its version
 * (`HomePersonalSet.current`), and the whole set only when one is sent
 * (`HomePersonalSet.read`).
 */
export type HomePersonalSet = {
  enabled: () => boolean;
  /**
   * With `plugins` false, the set as a computer without `personal-plugins`
   * keeps it, and with `hooks` false as one without `personal-hooks`.
   */
  current: (plugins?: boolean, hooks?: boolean) => Promise<{ version: PersonalVersion }>;
  read: (
    plugins?: boolean,
    hooks?: boolean,
  ) => Promise<{ version: PersonalVersion; files: PersonalFile[] }>;
};

export type HomePersonal = HomePersonalSet & {
  /** A new version was read: each computer in reach is sent it at once. */
  onChange: (listener: () => void) => () => void;
  sources?: {
    keysFor: (deviceId: string) => PersonalSourceKey[];
    of: (key: PersonalSourceKey) => HomePersonalSet;
  };
};

/** A computer that reports its own administrator policy at each contact (`managed-policy.md`). */
const MANAGED_POLICY = contractChange("managed-policy");

const keepAnswerSchema = workOrders["inf:session:personal"].response;

/**
 * Keeps the home's personal instructions and skills on each computer that
 * runs work (docs/personal-resources.md, "One set, kept on each computer"):
 * each computer's roster says which version it keeps, and the home sends
 * its set only when that is not the version it has now, one send at a time
 * per computer. A task never carries the set; a computer out of reach keeps
 * the version it had and is sent the new one when it is back.
 */
export class PersonalSync {
  /** The version each computer said it keeps, by its roster or a keep's answer. */
  private readonly kept = new Map<string, PersonalVersion | undefined>();
  private readonly keptSources = new Map<string, PersonalSourceVersions>();
  /** One send at a time to each computer. */
  private readonly sending = new Map<string, Promise<void>>();

  constructor(
    private readonly options: {
      devices: Pick<WorkDevices, "ask" | "inReach" | "version">;
      personal: HomePersonal;
      log: (line: string) => void;
      /**
       * The administrator's policy for work on that computer, the strictest
       * of the home's and its own (docs/managed-policy.md): with personal
       * resources off nothing is sent there, and with plugin skills off the
       * set goes without its plugin files.
       */
      policy?: (deviceId: string) => EffectivePolicy;
      /**
       * Whether that computer reported its policy in this contact: one that
       * reports it is sent nothing before the report, since until then
       * `policy` reads its own keys as none (`SaidPolicies.reportedInContact`).
       */
      policyReported?: (deviceId: string) => boolean;
    },
  ) {}

  /** What a computer's roster said it keeps, read at each contact. */
  heard(
    deviceId: string,
    personal: PersonalVersion | undefined,
    sources: PersonalSourceVersions = {},
  ): void {
    this.kept.set(deviceId, personal);
    this.keptSources.set(deviceId, sources);
  }

  /** It went out of reach: what it keeps is read again at its next contact. */
  forget(deviceId: string): void {
    this.kept.delete(deviceId);
    this.keptSources.delete(deviceId);
  }

  keptOn(deviceId: string): PersonalVersion | undefined {
    return this.kept.get(deviceId);
  }

  keptSourceOn(deviceId: string, source: PersonalSourceKey): PersonalVersion | undefined {
    return this.keptSources.get(deviceId)?.[source];
  }

  /**
   * Brings a computer in reach to the home's set when the switch is on and
   * it keeps another version. A send that fails leaves it the version it
   * had, which its crew reads until a later send arrives.
   */
  bring(deviceId: string): Promise<void> {
    const before = this.sending.get(deviceId) ?? Promise.resolve();
    const next = before.then(() => this.send(deviceId));
    const settled = next.catch((error: unknown) =>
      this.options.log(
        `could not send the personal instructions to ${deviceId}: ${error instanceof Error ? error.message : String(error)}`,
      ),
    );
    this.sending.set(deviceId, settled);
    void settled.finally(() => {
      if (this.sending.get(deviceId) === settled) this.sending.delete(deviceId);
    });
    return settled;
  }

  private allowed(deviceId: string): EffectivePolicy | undefined {
    const reported = this.options.policyReported;
    if (
      reported &&
      listsChange(this.options.devices.version(deviceId)?.changes, MANAGED_POLICY) &&
      !reported(deviceId)
    )
      return undefined;
    const policy = this.options.policy?.(deviceId) ?? NO_POLICY;
    return policy.disablePersonalResources ? undefined : policy;
  }

  private async send(deviceId: string): Promise<void> {
    if (!this.options.devices.inReach(deviceId) || !this.kept.has(deviceId)) return;
    const changes = this.options.devices.version(deviceId)?.changes;
    if (!listsChange(changes, PERSONAL_SYNC)) return;
    await this.sendSet(deviceId, undefined, this.options.personal);
    const sources = this.options.personal.sources;
    if (!sources || !listsChange(changes, PERSONAL_SOURCES)) return;
    for (const key of sources.keysFor(deviceId)) await this.sendSet(deviceId, key, sources.of(key));
  }

  private keptVersion(deviceId: string, source: PersonalSourceKey | undefined) {
    return source === undefined ? this.kept.get(deviceId) : this.keptSourceOn(deviceId, source);
  }

  private async sendSet(
    deviceId: string,
    source: PersonalSourceKey | undefined,
    set: HomePersonalSet,
  ): Promise<void> {
    if (!set.enabled() || !this.options.devices.inReach(deviceId)) return;
    const policy = this.allowed(deviceId);
    if (!policy) return;
    const changes = this.options.devices.version(deviceId)?.changes;
    const plugins = listsChange(changes, PERSONAL_PLUGINS) && !policy.disableClaudePluginSkills;
    const hooks = listsChange(changes, PERSONAL_HOOKS);
    const now = await set.current(plugins, hooks);
    if (this.keptVersion(deviceId, source)?.version === now.version.version) return;
    const { version, files } = await set.read(plugins, hooks);
    if (!set.enabled() || !this.options.devices.inReach(deviceId)) return;
    const still = this.allowed(deviceId);
    if (!still || (plugins && still.disableClaudePluginSkills)) return;
    if (!this.kept.has(deviceId) || this.keptVersion(deviceId, source)?.version === version.version)
      return;
    const answer = keepAnswerSchema.parse(
      await this.options.devices.ask(deviceId, "inf:session:personal", [
        {
          ...(source !== undefined ? { source } : {}),
          version: version.version,
          since: version.since,
          files: files.map((file) => ({
            path: file.path,
            data: file.data.toString("base64"),
            ...(file.exec ? { exec: true } : {}),
          })),
        },
      ]),
    );
    if (source === undefined) this.kept.set(deviceId, answer.personal);
    else
      this.keptSources.set(deviceId, {
        ...this.keptSources.get(deviceId),
        [source]: answer.personal,
      });
  }
}
