import type { FmEvent } from "@shared/events";
import type { HomeDevices } from "../devices/homeDevices";
import type { CoreEventSink } from "../events";
import type { CrewSupervisor } from "../orchestrator/crewSupervisor";
import type { ManagedPolicyOwner } from "../policy/managedPolicy";
import { startTerminalSteps } from "../terminalStep/startTerminalSteps";
import type { RepoRegistry } from "../workspace/repoRegistry";
import { HomeTerminals } from "./homeTerminals";
import { PersonTerminals } from "./personTerminals";
import { terminalTasks } from "./taskCopies";
import { homeTerminals } from "./terminalRoutes";
import { Terminals } from "./terminals";

/** The home's own shells, its way to every other computer's, and what windows and steps ask of both. */
export function startHomeTerminals({
  homeDevices,
  homeName,
  placed,
  repos,
  policy,
  broadcastEvent,
  emit,
  ...steps
}: Omit<
  Parameters<typeof startTerminalSteps>[0],
  "devices" | "workDevices" | "terminals" | "supervisor"
> & {
  homeDevices: Pick<HomeDevices, "pairing" | "work" | "terminalFile">;
  placed: Parameters<typeof terminalTasks>[0]["placed"];
  supervisor: Pick<CrewSupervisor, "cards" | "hostOps" | "tellTerminalOpened">;
  repos: Pick<RepoRegistry, "list">;
  policy: Pick<ManagedPolicyOwner, "current" | "subscribe">;
  broadcastEvent: (event: FmEvent) => void;
  emit: CoreEventSink;
}) {
  const { pairing: devices, work: workDevices, terminalFile: file } = homeDevices;
  const own = new Terminals();
  const routes = homeTerminals(own, workDevices, devices);
  const off = () => policy.current().effective.disableTerminal === true;
  const terminals = new HomeTerminals({
    own: new PersonTerminals(own, { off }),
    routes,
    file,
    devices: () => devices.list(),
    work: workDevices,
    homeName,
    tasks: terminalTasks({
      tasks: steps.tasks,
      placed,
      nameOf: (computer) =>
        devices.list().find((device) => device.id === computer)?.name ?? homeName(),
      tell: (taskId, computer) => steps.supervisor.tellTerminalOpened(taskId, computer),
    }),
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
  steps.tasks.onChange(({ taskIds, removed, reset }) =>
    terminals.tasksChanged((id) => reset || taskIds.includes(id) || removed.includes(id)),
  );
  const terminalSteps = startTerminalSteps({
    ...steps,
    homeName,
    devices,
    workDevices,
    terminals: routes,
  });
  return { terminals, terminalSteps };
}
