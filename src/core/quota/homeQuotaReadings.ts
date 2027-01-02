import type { QuotaSnapshotView } from "@shared/quota";
import type { ComputerSignIns } from "@shared/signIns";
import type { OwnAccounts } from "../accounts/ownAccounts";
import type { CoreEventSink } from "../events";
import type { StepRunner } from "../freeze/passSteps";
import type { AppPaths } from "../paths";
import type { StandIns } from "../standIns";
import type { AppDatabase } from "../storage/db";
import type { SettingsStore } from "../storage/settingsStore";
import { withBudgetRows } from "./budgetRows";
import { type HomeQuota, startHomeQuota } from "./homeQuota";

type QuotaOptions = Parameters<typeof startHomeQuota>[0];

/** The home's own allowance, as the wiring of the computers that run work reads it. */
export type HomeReadings = {
  vault: OwnAccounts["vault"];
  quota: HomeQuota["quota"];
  /** The home's budget rows laid on a computer's sign-ins (`DeviceSignInsOptions.laid`). */
  laid: (signIns: ComputerSignIns | null) => ComputerSignIns | null;
  /** Sets the one listener told after the windows heard of a new snapshot. */
  follow: (pushed: () => void) => void;
};

/**
 * The home's quota sensor with what hears each reading (docs/quota.md): the
 * placed-work scores, the caller and the windows. Antigravity's own readings
 * reach the same store, and `homeReadings` is what the computers' wiring
 * reads of all this.
 */
export function startHomeQuotaReadings({
  paths,
  standIns,
  db,
  placedWork,
  settings,
  own,
  auth,
  ticker,
  step,
  emit,
  onRefreshed,
  copies,
  computers,
}: {
  paths: Pick<AppPaths, "accountsDir">;
  standIns: StandIns;
  db: AppDatabase;
  placedWork: { observe: (computer: "home", snapshot: QuotaSnapshotView) => void };
  settings: SettingsStore;
  own: OwnAccounts;
  auth: QuotaOptions["auth"];
  ticker: { now: () => number };
  step: StepRunner;
  emit: CoreEventSink;
  /** After each new snapshot is scored, before the windows hear of it. */
  onRefreshed: () => void;
  copies: QuotaOptions["copies"];
  computers: QuotaOptions["computers"];
}) {
  const { vault, served, antigravity } = own;
  // Bound once the computers' wiring stands, which starts after this sensor.
  let onPushed = () => {};
  // The quota sensor, its catalog and the readings sessions push (docs/quota.md).
  const homeQuota = startHomeQuota({
    standIns,
    db,
    own,
    auth,
    broadcast: (snapshot) =>
      step("quota-snapshot", () => {
        placedWork.observe("home", snapshot);
        onRefreshed();
        emit("inf:quota", snapshot);
        onPushed();
      }),
    allowanceReaderOffers: () => settings.allowanceReaderOffers(),
    step,
    copies,
    computers,
  });
  const quota = homeQuota.quota;
  const laidBudgets = (signIns: ComputerSignIns | null) =>
    withBudgetRows(signIns, homeQuota.budgetRowOf, (id) => vault.cutOff(id), ticker.now());
  antigravity.connect(vault, homeQuota.pushed, quota, homeQuota.noteCutOff, {
    served,
    accountsDir: paths.accountsDir,
  });
  const savedQuota = quota.latest();
  if (savedQuota) placedWork.observe("home", savedQuota);
  const homeReadings: HomeReadings = {
    vault,
    quota,
    laid: laidBudgets,
    follow: (pushed) => {
      onPushed = pushed;
    },
  };
  return { homeQuota, homeReadings };
}
