import { join } from "node:path";
import { PROTOCOL_VERSION } from "@shared/ipc";
import { type WorkOrderRequest, type WorkOrderResponse, workOrders } from "@shared/work";
import { PlacedTasks } from "../../src/core/helper/placedTasks";
import { RecordCopy } from "../../src/core/placed/recordCopy";
import { RECORD_COPY_HELPERS } from "../../src/core/placed/recordHelpers";
import { WorkDevices } from "../../src/core/placed/workDevices";

export const TASK = "a1b2c3d4";
const COMPUTER = "work-mini";

export type Answer = WorkOrderResponse<"inf:session:copy">;

type Order = WorkOrderRequest<"inf:session:copy">[0];

/** The home's copy of the task's record at `recordDir`, fed by `answer`; `changes` are what that computer lists. */
export function homeCopy(
  recordDir: string,
  answer: (order: Order) => Promise<Answer>,
  changes?: readonly string[],
): RecordCopy {
  const devices = new WorkDevices();
  devices.attach({
    ask: async (_device, channel, args) => {
      if (channel !== "inf:session:copy") throw new Error(`asked ${channel}`);
      return answer((args as WorkOrderRequest<"inf:session:copy">)[0]);
    },
    onWorkDevice: () => () => {},
    onViewDevice: () => () => {},
    ...(changes
      ? {
          welcomedNow: () => ({
            versions: [[COMPUTER, { contract: PROTOCOL_VERSION, takesWork: true, changes }]],
            work: [COMPUTER],
            views: [],
          }),
        }
      : {}),
  });
  return new RecordCopy(
    {
      task: TASK,
      deviceId: COMPUTER,
      devices,
      now: () => 0,
      log: () => {},
      following: () => false,
      callOpen: () => false,
    },
    recordDir,
  );
}

/**
 * A work computer holding the task, the home's copy answered by it over the wire's own shapes, and
 * every order and file name sent.
 */
export function trip(root: string, changes?: readonly string[]) {
  const tasks = new PlacedTasks(join(root, "work"));
  const sessions = tasks.ensure(TASK).sessions;
  const recordDir = join(root, "home", "sessions");
  const sent: string[] = [];
  const orders: Order[] = [];
  const wire = workOrders["inf:session:copy"];
  const copy = homeCopy(
    recordDir,
    async (asked) => {
      const [order] = wire.request.parse([asked]);
      orders.push(order);
      const answer = wire.response.parse(
        order.helpers
          ? await tasks.copyHelpers(order.task, order.from, order.helpers)
          : await tasks.copy(order.task, order.from, {
              withoutStaged: order.withoutStaged === true,
            }),
      );
      // One from before the change does not say that its record holds helpers.
      if (changes && !changes.includes(RECORD_COPY_HELPERS)) delete answer.helpers;
      sent.push(...answer.files.map((file) => file.name));
      return answer;
    },
    changes,
  );
  return { sessions, recordDir, copy, sent, orders };
}
