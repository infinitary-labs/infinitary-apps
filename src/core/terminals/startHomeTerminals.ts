import { join } from "node:path";
import type { FmEvent } from "@shared/events";
import type { HomeDevices } from "../devices/homeDevices";
import type { CoreEventSink } from "../events";
import type { HostCapabilities } from "../host";
import type { ShellGroups } from "../placed/shellGroups";
import type { ManagedPolicyOwner } from "../policy/managedPolicy";
import { startTerminalSteps } from "../terminalStep/startTerminalSteps";
import type { RepoRegistry } from "../workspace/repoRegistry";
import { HeldShells } from "./holder/heldShells";
import { SERVICE_HOLDERS } from "./holder/holderLine";
import { HomeTerminals } from "./homeTerminals";
import { PersonTerminals } from "./personTerminals";
import { homeTerminals } from "./terminalRoutes";
import { Terminals } from "./terminals";

/** The home's own shells, its way to every other computer's, and what windows and steps ask of both. */
export function startHomeTerminals({
  host,
  homeDevices,
  homeName,
  repos,
  policy,
  broadcastEvent,
  emit,
  shellGroups,
  ...steps
}: Omit<Parameters<typeof startTerminalSteps>[0], "devices" | "workDevices" | "terminals"> & {
  host: { app: Pick<HostCapabilities["app"], "userDataDir"> } & Pick<HostCapabilities, "terminals">;
  homeDevices: Pick<HomeDevices, "pairing" | "work" | "terminalFile">;
  repos: Pick<RepoRegistry, "list">;
  policy: Pick<ManagedPolicyOwner, "current" | "subscribe">;
  broadcastEvent: (event: FmEvent) => void;
  emit: CoreEventSink;
  /** The crew's shells here, whose programs never reach a holder. */
  shellGroups: ShellGroups;
}) {
  const { pairing: devices, work: workDevices, terminalFile: file } = homeDevices;
  const own = host.terminals
    ? new HeldShells(join(host.app.userDataDir, SERVICE_HOLDERS), host.terminals, shellGroups)
    : new Terminals();
  const routes = homeTerminals(own, workDevices, devices);
  const off = () => policy.current().effective.disableTerminal === true;
  const terminals = new HomeTerminals({
    own: new PersonTerminals(own, { off }),
    routes,
    file,
    devices: () => devices.list(),
    work: workDevices,
    homeName,
    projects: () =>
      repos
        .list()
        .filter((repo) => repo.kind !== "personal")
        .map(({ id, name, path, origin }) => ({ id, name, path, origin })),
    off,
    emit: broadcastEvent,
    changed: () => emit("inf:terminals", {}),
  });
  policy.subscribe(() => terminals.policyChanged());
  const terminalSteps = startTerminalSteps({
    ...steps,
    homeName,
    devices,
    workDevices,
    terminals: routes,
  });
  return { terminals, terminalSteps };
}
