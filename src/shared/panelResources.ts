import * as m from "./i18n/messages.generated.ts";
import type { ComputerLoadReading, LoadRun } from "./load.ts";
import type {
  PanelComputerResourceReading,
  PanelComputerResources,
  PanelComputerRuns,
  PanelHeavyRun,
  PanelHeavyRunLine,
} from "./personal/computerContracts.ts";
import type { ComputerResourceReading, ComputerResourcesView } from "./resources.ts";

export const RESOURCE_DEMAND_RENEW_MS = 5_000;

/**
 * What a panel is given for `computers.resources`: installed memory, the one
 * figure, Mac pressure, known disks and graphics use. The raw counts stay on the published reading and
 * never reach a panel, so a panel cannot compute its own RAM used.
 */
export function panelComputerResources(view: ComputerResourcesView): PanelComputerResources {
  return {
    computers: view.computers.map((computer) => ({
      computerId: computer.computerId,
      label: computer.label,
      reading: panelReading(computer.reading),
    })),
  };
}

function panelReading(reading: ComputerResourceReading): PanelComputerResourceReading {
  if (reading.status !== "fresh") return reading;
  const { graphics, memory } = reading.observation;
  const { memoryPressure } = memory;
  return {
    status: "fresh",
    ageMs: reading.ageMs,
    ...(reading.disks
      ? {
          disks: reading.disks.map(({ startup, name, freeBytes, totalBytes }) => ({
            name: startup ? m.devicesStartupDisk() : name,
            freeBytes,
            totalBytes,
          })),
        }
      : {}),
    ...(reading.memoryUsedBytes === undefined ? {} : { memoryUsedBytes: reading.memoryUsedBytes }),
    observation: {
      status: "sampled",
      epoch: reading.observation.epoch,
      sequence: reading.observation.sequence,
      sampleMs: reading.observation.sampleMs,
      cpu: {
        logicalCpus: reading.observation.cpu.logicalCpus,
        idleFraction: reading.observation.cpu.idleFraction,
      },
      memory: {
        totalBytes: memory.totalBytes,
        ...(memoryPressure === undefined ? {} : { memoryPressure }),
      },
      ...(graphics ? { graphics: { busyFraction: graphics.busyFraction } } : {}),
    },
  };
}

/**
 * What a panel is given for `computers.runs`. Built field by field, so program
 * names, stops and any field later added to the reading reach no panel.
 */
export function panelComputerRuns(view: ComputerResourcesView): PanelComputerRuns {
  return {
    computers: view.computers.map((computer) => ({
      computerId: computer.computerId,
      label: computer.label,
      line: panelRunLine(computer.load),
    })),
  };
}

function panelRunLine(load: ComputerLoadReading | undefined): PanelHeavyRunLine {
  if (!load) return { status: "unknown" };
  const scheduler = load.scheduler ? { scheduler: load.scheduler } : {};
  if (load.status === "fresh")
    return { status: "fresh", ...scheduler, runs: load.runs.map(panelRun) };
  // The runs an unknown reading keeps are its last known ones, which may have ended.
  return {
    status: "unknown",
    ...scheduler,
    ...(load.stopped ? { stopped: { cause: load.stopped.cause, since: load.stopped.since } } : {}),
  };
}

function panelRun(run: LoadRun): PanelHeavyRun {
  const { reason, free, diskFreeBytes, ageMs, runningMs, container } = run;
  return {
    id: run.id,
    taskId: run.taskId,
    state: run.state,
    demand: { cpu: run.demand.cpu, memoryBytes: run.demand.memoryBytes },
    ahead: run.ahead,
    ...(reason === undefined ? {} : { reason }),
    ...(free ? { free: { cpu: free.cpu, memoryBytes: free.memoryBytes } } : {}),
    ...(diskFreeBytes === undefined ? {} : { diskFreeBytes }),
    ...(ageMs === undefined ? {} : { ageMs }),
    ...(runningMs === undefined ? {} : { runningMs }),
    ...(container ? { container } : {}),
  };
}
