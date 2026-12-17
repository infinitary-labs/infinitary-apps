import type { IncomingMessage, ServerResponse } from "node:http";
import type { Socket } from "node:net";
import type { ConnectionOptions, PairedDevices } from "./connectionTypes";
import { type AppAnswerSeams, answerApp } from "./homeApp";
import { answerSource, type SourceAnswerSeams } from "./homeSource";

/** What the home's two downloads reach of the connection. */
export type FetchSeams = Omit<SourceAnswerSeams, "admit" | "source"> & {
  /** Read at each request, as the app and its source can change while the home listens. */
  options: AppAnswerSeams["options"] & Pick<ConnectionOptions, "source">;
  devices: Pick<PairedDevices, "opened" | "admit">;
  /** Whether the relay joined this socket (docs/relay.md). */
  relayed: (socket: Socket) => boolean;
};

/**
 * The answers to `FETCH_APP_PATH` and `FETCH_SOURCE_PATH`. A computer on the list is heard by its
 * key; one the relay joined never names where it dialed.
 */
export function homeFetches(seams: FetchSeams) {
  const { devices, relayed, options, ...answering } = seams;
  const admit = (request: IncomingMessage) =>
    devices.admit(request, { relayed: relayed(request.socket) });
  return {
    fetchApp: (request: IncomingMessage, response: ServerResponse) =>
      answerApp(request, response, {
        devices: { opened: devices.opened?.bind(devices), admit },
        relayed: relayed(request.socket),
        options,
        ...answering,
      }),
    // A computer this home asks to build its source gets the committed tree at the commit it
    // runs, with its own key (docs/devices.md, "Matching the home's build"): one gzipped tar made
    // as it is sent, counted as an update's copy is. Never the uncommitted edits, nor another commit.
    fetchSource: (request: IncomingMessage, response: ServerResponse) =>
      answerSource(request, response, { admit, source: options.source, ...answering }),
  };
}
