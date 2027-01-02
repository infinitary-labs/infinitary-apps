import { type ComputerUseOrderChannel, computerUseOrders } from "@shared/workComputerUse";
import { COMPUTER_USE_ELSEWHERE } from "../computerUse/computersPolicy";
import type { ComputerUse } from "../computerUse/owner";
import { DeviceOutOfReachError } from "../connection/connection";
import { ComputerBehindError, listsChange } from "../connection/contractChanges";

/**
 * Computer use on one computer, reached from the home through the computer
 * port (`./computers.ts`; docs/computer-use.md, "On a computer that runs
 * work"). Which apps a task may use and every command stay that computer's.
 */
export type ComputerUseSide = {
  /** Why no task there can use an app before that computer updates, naming it; null otherwise, and while its version is not known. */
  behind: () => ComputerBehindError | null;
  /**
   * Ends computer use for the task there at once, and answers whether it was
   * using an app. Refuses, naming the computer, one that is behind or out of
   * reach, where nothing was ended.
   */
  stop: (task: string) => Promise<boolean>;
};

/** The home's own, called directly; absent where no tool is supported. */
export function homeComputerUse(owner: Pick<ComputerUse, "stop"> | undefined): ComputerUseSide {
  return { behind: () => null, stop: async (task) => (await owner?.stop(task)) ?? false };
}

/** A computer that runs work's, each stop an order there. */
export function deviceComputerUse(there: {
  deviceId: string;
  /** How words name it. */
  name: () => string;
  /** The contract changes it listed; undefined before its hello. */
  changes: () => readonly string[] | undefined;
  ask: (channel: ComputerUseOrderChannel, args: unknown) => Promise<unknown>;
}): ComputerUseSide {
  const behind = () => {
    const changes = there.changes();
    if (changes === undefined || listsChange(changes, COMPUTER_USE_ELSEWHERE)) return null;
    const name = there.name();
    return new ComputerBehindError(
      // i18n-exempt: served to the first mate, which words it for the captain.
      `${name} must be updated before a task on it can use an app: this version has no computer use for ${name}'s tasks.`,
      there.deviceId,
      COMPUTER_USE_ELSEWHERE,
    );
  };
  return {
    behind,
    stop: async (task) => {
      const refusal = behind();
      if (refusal) throw refusal;
      try {
        const answer = await there.ask("inf:computer-use:stop", [{ task }]);
        return computerUseOrders["inf:computer-use:stop"].response.parse(answer).stopped;
      } catch (error) {
        if (!(error instanceof DeviceOutOfReachError)) throw error;
        throw new DeviceOutOfReachError(
          // i18n-exempt: served to the first mate, which words it for the captain.
          `${there.name()} is out of reach, so computer use was not stopped there.`,
          { deviceId: there.deviceId, cause: error },
        );
      }
    },
  };
}
