import { type ComputerReach, deviceLabel } from "@shared/devices";
import type {
  PanelComputerQuotaReading,
  PanelComputerQuotas,
  PanelQuotaProvider,
  PanelQuotaWindow,
} from "@shared/personal/contracts";
import { CLAUDE_PROVIDER_ID } from "@shared/providers";
import { panelQuotaSnapshot, type QuotaSnapshotView, servedProviderOf } from "@shared/quota";
import { boundsNothing } from "@shared/quotaSignals";
import type { ComputerSignIns } from "@shared/signIns";
import type { DeviceSignIns } from "../devices/deviceSignIns";
import type { HomeDevices } from "../devices/homeDevices";
import type { CoreEventSink } from "../events";
import type { HomeQuota } from "./homeQuota";
import { type ClaudeNames, claudeAccountNames } from "./panelAccountLabels";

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
 * work, each row through `panelQuotaSnapshot` as `quota.snapshot`'s is. The
 * home alone names Claude accounts for a panel, so a computer's are named
 * here, by the home's one list of names.
 */
export function computerQuotas(
  home: { label: string; snapshot: QuotaSnapshotView | undefined },
  computers: readonly QuotaComputer[],
  names: ClaudeNames,
): PanelComputerQuotas {
  // Every Claude account is named in the order it is listed, one with no
  // reading or on a computer out of reach included, so no place moves when a
  // reading arrives or a connection drops.
  const claude = computers.map(({ signIns }) =>
    (signIns?.accounts ?? []).filter((account) => account.providerId === CLAUDE_PROVIDER_ID),
  );
  const named = claudeAccountNames(names, claude);
  const plain = withoutIdentity(home.snapshot, computers, names);
  return {
    computers: [
      { computerId: null, label: home.label, reading: known(home.snapshot, plain) },
      ...computers.map((computer, index) => ({
        computerId: computer.computerId,
        label: computer.label,
        reading: readingOf(
          computer,
          new Map(claude[index]?.map((account, at) => [account.id, named[index]?.[at]])),
          plain,
        ),
      })),
    ],
  };
}

function readingOf(
  computer: QuotaComputer,
  claude: ReadonlyMap<string, string | undefined>,
  plain: Plain,
): PanelComputerQuotaReading {
  if (computer.reach === "out-of-reach") return { status: "unknown", reason: "out-of-reach" };
  if (computer.reach !== "in-reach") return { status: "unknown", reason: "connecting" };
  if (!computer.signIns)
    return { status: "unknown", reason: computer.unanswered ? "unavailable" : "missing" };
  const { quota } = computer.signIns;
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
    providers: panel.providers.map((row) => plainRow(row, plain)),
  };
}

/** The text as it is, or undefined when it says who an account belongs to. */
type Plain = (text: string | undefined) => string | undefined;

/**
 * A row's free text can say whose account it is: a name the captain typed, or
 * a label or sentence an allowance reader's own command printed. Text holding
 * an address, or an organization or account id any computer here knows, is
 * left out whole.
 */
function withoutIdentity(
  home: QuotaSnapshotView | undefined,
  computers: readonly QuotaComputer[],
  names: ClaudeNames,
): Plain {
  const accounts = computers.flatMap(({ signIns }) => signIns?.accounts ?? []);
  const rows = [home, ...computers.map(({ signIns }) => signIns?.quota)].flatMap(
    (quota) => quota?.providers ?? [],
  );
  const identities = [
    ...names.here.map((account) => account.organization),
    ...accounts.flatMap((account) => [account.id, account.organization]),
    ...rows.flatMap((row) => [row.accountId, row.account]),
  ].flatMap((said) => (said?.trim() ? [said.trim().replace(/[.*+?^${}()|[\]\\]/g, "\\$&")] : []));
  // Whole words only: an organization named "Ace" is not in "pace".
  const held =
    identities.length === 0
      ? undefined
      : new RegExp(
          `(?<![\\p{L}\\p{N}])(?:${[...new Set(identities)].join("|")})(?![\\p{L}\\p{N}])`,
          "iu",
        );
  return (text) =>
    text === undefined || /\S@\S/.test(text) || held?.test(text) ? undefined : text;
}

function plainRow(row: PanelQuotaProvider, plain: Plain): PanelQuotaProvider {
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
    // What is paid past the plan is no limit of the subscription.
    windows: row.windows
      .filter((window) => !boundsNothing(window.id))
      .map((window, index) => plainWindow(window, `window_${index + 1}`, plain)),
  };
}

function plainWindow(window: PanelQuotaWindow, place: string, plain: Plain): PanelQuotaWindow {
  const { resetText: _reset, ...rest } = window;
  const id = plain(window.id) ?? place;
  const resetText = plain(window.resetText);
  return {
    ...rest,
    id,
    label: plain(window.label) ?? id,
    ...(resetText === undefined ? {} : { resetText }),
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
