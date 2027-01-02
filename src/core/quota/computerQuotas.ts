import type { AccountView } from "@shared/accounts";
import { type ComputerReach, deviceLabel } from "@shared/devices";
import { formatNumber } from "@shared/i18n/format";
import * as m from "@shared/i18n/messages.generated";
import { panelQuotaSnapshot } from "@shared/panelQuota";
import type {
  PanelComputerQuotaReading,
  PanelComputerQuotas,
  PanelQuotaProvider,
  PanelQuotaWindow,
} from "@shared/personal/contracts";
import { CLAUDE_PROVIDER_ID } from "@shared/providers";
import { type QuotaSnapshotView, servedProviderOf } from "@shared/quota";
import { boundsNothing } from "@shared/quotaSignals";
import type { DeviceSignIns } from "../devices/deviceSignIns";
import type { HomeDevices } from "../devices/homeDevices";
import type { CoreEventSink } from "../events";
import type { HomeReadings } from "./homeQuotaReadings";
import { claudeAccountPlaces } from "./panelAccountLabels";

type QuotaAccount = Pick<AccountView, "id" | "providerId" | "label" | "identity" | "organization">;

/** The home, or one computer that runs work, as its sign-ins say it now. */
export type QuotaComputer = {
  /** Null for the home. */
  computerId: string | null;
  label: string;
  reach: ComputerReach;
  signIns: { accounts: readonly QuotaAccount[]; quota: QuotaSnapshotView | null } | null;
  /** It was asked and could not say its sign-ins. */
  unanswered?: boolean | undefined;
};

/**
 * What a panel or a card reading `quota.computers` is handed (docs/quota.md,
 * "Every computer's allowance"): the home, then each computer that runs
 * work, each row through `panelQuotaSnapshot` as `quota.snapshot`'s is. The
 * home numbers every computer's Claude accounts for this read alone, so a
 * paired computer's can go by another number elsewhere.
 */
export function computerQuotas(computers: readonly QuotaComputer[]): PanelComputerQuotas {
  // Every Claude account is named in the order it is listed, one with no
  // reading or on a computer out of reach included, so no place moves when a
  // reading arrives or a connection drops.
  const claude = computers.map(({ signIns }) =>
    (signIns?.accounts ?? []).filter((account) => account.providerId === CLAUDE_PROVIDER_ID),
  );
  const places = claudeAccountPlaces(claude);
  const plain = withoutIdentity(computers);
  return {
    computers: computers.map((computer, index) => ({
      computerId: computer.computerId,
      label:
        plain(computer.label) ?? m.accountsPanelComputerPlace({ number: formatNumber(index + 1) }),
      reading: readingOf(
        computer,
        new Map(claude[index]?.map((account, at) => [account.id, places[index]?.[at]])),
        plain,
      ),
    })),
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
  const panel = panelQuotaSnapshot(
    quota && {
      ...quota,
      providers: quota.providers.map(({ panelAccountLabel: _said, ...row }) => {
        // A Claude account's number is the app's own words, which `plain` would
        // drop for an organization named "Co": it sits inside "Account".
        const name =
          servedProviderOf(row.provider) === CLAUDE_PROVIDER_ID
            ? claude.get(row.accountId ?? "")
            : plain(row.accountLabel);
        return name === undefined ? row : { ...row, panelAccountLabel: name };
      }),
    },
  );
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
 * Free text can say whose account it is: a computer's or an account's name the
 * person typed, or a label or sentence an allowance reader's own command
 * printed. Text holding an address, or an organization or account id any
 * computer here knows, is left out whole. An identity counts inside a longer
 * word too, since Japanese or Chinese text sets no space around a name; what
 * that leaves out too much of falls back to a neutral name.
 */
function withoutIdentity(computers: readonly QuotaComputer[]): Plain {
  const fold = (text: string) => text.normalize("NFKC").toLowerCase();
  const identities = computers
    .flatMap(({ signIns }) => [
      ...(signIns?.accounts ?? []).flatMap((account) => [account.id, account.organization]),
      ...(signIns?.quota?.providers ?? []).flatMap((row) => [row.accountId, row.account]),
    ])
    .flatMap((said) => (said?.trim() ? [fold(said).trim()] : []));
  return (text) => {
    if (text === undefined) return undefined;
    const folded = fold(text);
    return /\S@\S/.test(folded) || identities.some((identity) => folded.includes(identity))
      ? undefined
      : text;
  };
}

function plainRow(row: PanelQuotaProvider, plain: Plain): PanelQuotaProvider {
  const { plan: _plan, detail: _detail, ...rest } = row;
  const plan = plain(row.plan);
  const detail = plain(row.detail);
  return {
    ...rest,
    label: plain(row.label) ?? row.provider,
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
  homeReadings,
  devices,
  deviceSignIns,
  emit,
}: {
  ownName: () => string;
  homeReadings: Pick<HomeReadings, "quota" | "follow"> & {
    vault: Pick<HomeReadings["vault"], "list" | "identitySync" | "organizationSync">;
  };
  devices: Pick<HomeDevices["pairing"], "list" | "subscribe">;
  deviceSignIns: Pick<DeviceSignIns, "view" | "read">;
  emit: CoreEventSink;
}): ComputerQuotas {
  const { vault, quota } = homeReadings;
  const quotas = new ComputerQuotas({
    compose: () => {
      const said = new Map(deviceSignIns.view().map((view) => [view.deviceId, view]));
      return computerQuotas([
        {
          computerId: null,
          label: ownName(),
          reach: "in-reach",
          signIns: {
            accounts: vault.list().map((account) => ({
              id: account.id,
              providerId: account.providerId,
              label: account.label,
              identity: vault.identitySync(account.id),
              organization: vault.organizationSync(account.id),
            })),
            quota: quota.latest() ?? null,
          },
        },
        // `computers.resources` gives the same ids and labels, but a label `computerQuotas` numbers
        // differs there, so a panel reading both matches them by id.
        ...devices.list().flatMap((device) => {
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
      ]);
    },
    ask: () => void deviceSignIns.read(),
    emit: (value) => emit("inf:quota:computers", value),
  });
  homeReadings.follow(() => quotas.changed());
  // A rename moves a label with no reading behind it.
  devices.subscribe(() => quotas.changed());
  return quotas;
}
