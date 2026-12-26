import { type ComputerReach, deviceLabel } from "@shared/devices";
import { panelNamer } from "@shared/panelSignIns";
import type {
  PanelComputerQuotaReading,
  PanelComputerQuotas,
  PanelQuotaProvider,
} from "@shared/personal/contracts";
import { CLAUDE_PROVIDER_ID } from "@shared/providers";
import { panelQuotaSnapshot, type QuotaSnapshotView, servedProviderOf } from "@shared/quota";
import type { ComputerSignIns } from "@shared/signIns";
import type { DeviceSignIns } from "../devices/deviceSignIns";
import type { HomeDevices } from "../devices/homeDevices";
import type { CoreEventSink } from "../events";
import type { HomeQuota } from "./homeQuota";
import { type ClaudeNames, claudeNamer } from "./panelAccountLabels";

/** One computer that runs work, as its sign-ins view says it now. */
export type QuotaComputer = {
  computerId: string;
  label: string;
  reach: ComputerReach;
  signIns: Pick<ComputerSignIns, "accounts" | "quota"> | null;
  /** It was asked and could not say its sign-ins. */
  unanswered?: boolean | undefined;
};

/**
 * What a panel or a card reading `quota.computers` is handed (docs/quota.md,
 * "Every computer's allowance"): the home, then each computer that runs
 * work, each row through `panelQuotaSnapshot` as `quota.snapshot`'s is. A
 * computer's own snapshot names its Claude accounts by sign-in email, so
 * they are named here, by the home's one list of names.
 */
export function computerQuotas(
  home: { label: string; snapshot: QuotaSnapshotView | undefined },
  computers: readonly QuotaComputer[],
  names: ClaudeNames,
): PanelComputerQuotas {
  const nameOf = claudeNamer(names);
  const plain = withoutAddresses(names);
  return {
    computers: [
      { computerId: null, label: home.label, reading: known(home.snapshot, plain) },
      ...computers.map((computer) => ({
        computerId: computer.computerId,
        label: computer.label,
        reading: readingOf(computer, nameOf, plain),
      })),
    ],
  };
}

function readingOf(
  computer: QuotaComputer,
  nameOf: ReturnType<typeof claudeNamer>,
  plain: Plain,
): PanelComputerQuotaReading {
  if (computer.reach === "out-of-reach") return { status: "unknown", reason: "out-of-reach" };
  if (computer.reach !== "in-reach") return { status: "unknown", reason: "connecting" };
  if (!computer.signIns)
    return { status: "unknown", reason: computer.unanswered ? "unavailable" : "missing" };
  const { accounts, quota } = computer.signIns;
  // Every Claude account is named in the order it is listed, one with no
  // reading included, so its place does not move when its reading arrives.
  const claude = new Map(
    accounts
      .filter((account) => account.providerId === CLAUDE_PROVIDER_ID)
      .map((account) => [account.id, nameOf(account)]),
  );
  if (!quota) return { status: "unknown", reason: "missing" };
  return known(
    {
      ...quota,
      providers: quota.providers.map(({ panelAccountLabel: _there, ...row }) => {
        const name =
          servedProviderOf(row.provider) === CLAUDE_PROVIDER_ID
            ? claude.get(row.accountId ?? "")
            : row.accountLabel;
        return name === undefined ? row : { ...row, panelAccountLabel: name };
      }),
    },
    plain,
  );
}

function known(snapshot: QuotaSnapshotView | undefined, plain: Plain): PanelComputerQuotaReading {
  const panel = panelQuotaSnapshot(snapshot ?? null);
  if (!panel) return { status: "unknown", reason: "missing" };
  return {
    status: "known",
    fetchedAt: panel.fetchedAt,
    providers: panel.providers.map((row) => withoutAddress(row, plain)),
  };
}

type Plain = (text: string | undefined) => string | undefined;

/**
 * A row's free text can hold an address: a name the captain typed, or a
 * sentence an allowance reader's own command printed. A Claude sign-in the
 * home knows is written as its account's name; text still holding an address
 * after that is left out whole.
 */
function withoutAddresses(names: ClaudeNames): Plain {
  const named = panelNamer(names.signIns);
  return (text) => {
    const said = text === undefined ? undefined : named(text);
    return said === undefined || /\S@\S/.test(said) ? undefined : said;
  };
}

function withoutAddress(row: PanelQuotaProvider, plain: Plain): PanelQuotaProvider {
  const { accountLabel: _label, plan: _plan, detail: _detail, ...rest } = row;
  const accountLabel = plain(row.accountLabel);
  const plan = plain(row.plan);
  const detail = plain(row.detail);
  return {
    ...rest,
    label: plain(row.label) ?? row.provider,
    ...(accountLabel === undefined ? {} : { accountLabel }),
    ...(plan === undefined ? {} : { plan }),
    ...(detail === undefined ? {} : { detail }),
  };
}

/**
 * The home's one owner of `quota.computers`: composed when read, and pushed
 * after a change only when the value moved, since a computer's sign-ins are
 * pushed for much that is no allowance.
 */
export class ComputerQuotas {
  private said = "";

  constructor(
    private readonly options: {
      compose: () => PanelComputerQuotas;
      /** Asks each computer in reach that has said nothing yet; its answer arrives as a change. */
      ask: () => void;
      emit: (quotas: PanelComputerQuotas) => void;
    },
  ) {}

  read(): PanelComputerQuotas {
    this.options.ask();
    return this.options.compose();
  }

  changed(): void {
    const quotas = this.options.compose();
    const said = JSON.stringify(quotas);
    if (said === this.said) return;
    this.said = said;
    this.options.emit(quotas);
  }
}

export function startComputerQuotas({
  ownName,
  homeQuota,
  devices,
  deviceSignIns,
  emit,
}: {
  ownName: () => string;
  homeQuota: Pick<HomeQuota, "quota" | "claudeNames">;
  devices: Pick<HomeDevices["pairing"], "list" | "subscribe">;
  deviceSignIns: Pick<DeviceSignIns, "view" | "read">;
  emit: CoreEventSink;
}): ComputerQuotas {
  const quotas = new ComputerQuotas({
    compose: () => {
      const said = new Map(deviceSignIns.view().map((view) => [view.deviceId, view]));
      return computerQuotas(
        { label: ownName(), snapshot: homeQuota.quota.latest() },
        // Labels are the ones `computers.resources` gives, so a panel reading both can match them.
        devices.list().flatMap((device) => {
          const view = said.get(device.id);
          if (!view) return [];
          return [
            {
              computerId: device.id,
              label: deviceLabel(device),
              reach: view.reach,
              signIns: view.signIns,
              unanswered: view.unanswered,
            },
          ];
        }),
        homeQuota.claudeNames(),
      );
    },
    ask: () => void deviceSignIns.read(),
    emit: (value) => emit("inf:quota:computers", value),
  });
  // A rename moves a label with no reading behind it.
  devices.subscribe(() => quotas.changed());
  return quotas;
}
