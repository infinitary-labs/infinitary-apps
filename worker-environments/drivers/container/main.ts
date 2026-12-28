import { parseArgs } from "node:util";
import { serve } from "../../lib/serve.ts";
import { ContainerDriver } from "./driver.ts";
import { exec } from "./exec.ts";
import { FileLedger, ledgerFolder } from "./ledger.ts";
import { RUNTIMES, type RuntimeName } from "./runtimes.ts";

const USAGE = `node main.ts --runtime docker|podman|container serve
node main.ts --runtime docker|podman|container exec [--env NAME]... [--failure-file PATH] ID -- COMMAND...`;

function usage(): never {
  console.error(USAGE);
  process.exit(64);
}

const [flag, name = "", face, ...rest] = process.argv.slice(2);
if (flag !== "--runtime" || !Object.hasOwn(RUNTIMES, name)) usage();
const runtime = RUNTIMES[name as RuntimeName]();
const ledger = new FileLedger(ledgerFolder(name));
const driver = new ContainerDriver(runtime, ledger);

if (face === "serve") await serve(driver.handlers(), process.stdin, process.stdout);
else if (face === "exec") {
  const split = rest.indexOf("--");
  const command = rest.slice(split + 1);
  if (split < 0 || command.length === 0) usage();
  const { values, positionals } = parseArgs({
    args: rest.slice(0, split),
    allowPositionals: true,
    options: { env: { type: "string", multiple: true }, "failure-file": { type: "string" } },
  });
  const [id, ...extra] = positionals;
  if (id === undefined || extra.length > 0) usage();
  const failureFile = values["failure-file"];
  process.exitCode = await exec(driver, runtime, ledger, {
    id,
    names: values.env ?? [],
    command,
    ...(failureFile !== undefined && { failureFile }),
  });
} else usage();
