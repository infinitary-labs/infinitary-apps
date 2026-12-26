import { runGitProcess } from "./gitProcess";
import { failureOf, type GitRunChild, type GitRunParent } from "./gitRunMessages";

/**
 * The process that starts the app's gits on Linux (`gitRunner.ts`). It runs
 * each with the same `runGitProcess` the app's own process uses, so a time
 * limit, a stop, an output cap and every failure are the same either way.
 *
 * The same file runs under Electron's `utilityProcess` in the app (reached
 * through `HostCapabilities.gitRunProcess`) and under a plain `fork` in
 * tests, so it speaks to whichever parent port it was given.
 */

type Port = {
  send: (message: GitRunChild) => void;
  listen: (listener: (message: GitRunParent) => void) => void;
};

function parentPort(): Port {
  const electronPort = (
    process as unknown as {
      parentPort?: {
        postMessage: (message: unknown) => void;
        on: (event: "message", listener: (event: { data: unknown }) => void) => void;
      };
    }
  ).parentPort;
  if (electronPort) {
    return {
      send: (message) => electronPort.postMessage(message),
      listen: (listener) =>
        electronPort.on("message", (event) => listener(event.data as GitRunParent)),
    };
  }
  if (process.send) {
    const send = process.send.bind(process);
    return {
      send: (message) => {
        send(message);
      },
      listen: (listener) => process.on("message", (message) => listener(message as GitRunParent)),
    };
  }
  throw new Error("the process that runs git has no parent to answer");
}

const port = parentPort();
const stops = new Map<number, AbortController>();

// A Ctrl-C or a closed terminal signals every process the terminal started.
// The app's own process stops in order then, and its last gits run through here.
for (const signal of ["SIGINT", "SIGHUP"] as const) process.on(signal, () => {});

port.listen((message) => {
  const { id } = message;
  if (message.type === "stop") {
    stops.get(id)?.abort();
    return;
  }
  const stop = message.stoppable ? new AbortController() : undefined;
  if (stop) stops.set(id, stop);
  runGitProcess(message.file, message.args, {
    ...message.options,
    ...(stop ? { signal: stop.signal } : {}),
  })
    .then(
      (stdout) => port.send({ type: "done", id, stdout }),
      (error: unknown) => port.send({ type: "failed", id, failure: failureOf(error) }),
    )
    .finally(() => stops.delete(id));
});

port.send({ type: "ready" });
