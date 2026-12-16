import { readFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { startRelay } from "../src/core/connection/relayServer.ts";
import { RELAY_PORT } from "../src/core/connection/relayWire.ts";

/**
 * The relay, run on a server of your own (docs/relay.md, "Running a relay"):
 * your devices reach your first mate's computer through it from any
 * network, and it carries only their encrypted connection. It needs Node
 * and nothing else of the project: copy `src/core/connection/relayWire.ts`,
 * `src/core/connection/relayServer.ts` and this file, or run it from a copy
 * of the project.
 *
 *   node scripts/relay.ts [--port 47624] [--host 0.0.0.0]
 *     [--allow <pin>]... [--allow-file <file of pins, one per line>]
 *
 * `--allow` and `--allow-file` name the only first mates' computers that may
 * use it, by the pin each shows (its key's fingerprint, the `key` part of a
 * link it makes); without either, any computer that proves its key may.
 * It logs one line when a computer comes or goes and when a connection ends,
 * with how long it lasted and how many bytes went each way, never an address
 * or what was carried. Stop it with Ctrl-C.
 */

const { values } = parseArgs({
  options: {
    port: { type: "string" },
    host: { type: "string" },
    allow: { type: "string", multiple: true },
    "allow-file": { type: "string" },
  },
});

const port = values.port === undefined ? RELAY_PORT : Number(values.port);
if (!Number.isInteger(port) || port < 1 || port > 65_535) {
  console.error("--port is a number from 1 to 65535.");
  process.exit(2);
}
const allowFile = values["allow-file"];
const filed =
  allowFile === undefined
    ? null
    : allowFile === ""
      ? []
      : readFileSync(allowFile, "utf8")
          .split("\n")
          .map((line) => line.trim())
          .filter((line) => line && !line.startsWith("#"));
// An allow file that names no computer, even beside `--allow`, is a list
// its person meant to fill: starting without it could let every computer in.
if (filed !== null && filed.length === 0) {
  console.error(`--allow-file ${JSON.stringify(allowFile)} names no computer's pin.`);
  process.exit(2);
}
const pins = [...(values.allow ?? []), ...(filed ?? [])];
const relay = await startRelay({
  port,
  ...(values.host ? { host: values.host } : {}),
  ...(pins.length > 0 ? { allow: new Set(pins) } : {}),
});
console.info(
  `[relay] listening at ${relay.at}${pins.length > 0 ? ` for ${pins.length} computer(s)` : ""}`,
);
const stop = () => {
  void relay.close().then(() => process.exit(0));
};
process.once("SIGINT", stop);
process.once("SIGTERM", stop);
