import { encode } from "@toon-format/toon";
import { AxiError } from "axi-sdk-js";
import type { AxiArguments, AxiCommand, TaskAxiCli } from "../axi/cli";
import { COMPUTER_COMMAND } from "./commandWords";
import type { ComputerConnection } from "./types";

export const COMPUTER_COMMANDS_LIST = ["list", "click", "set-value"] as const;

/**
 * Where this command stands in the order a crewmate reaches for
 * (docs/axi-commands.md): the last of the four, said on every answer.
 */
const REACH_ORDER =
  "Prefer a shell, files or an integration, then the task browser, then this command."; // i18n-exempt: served to a crewmate in English
const DESCRIPTION =
  "Another app on this Mac, driven in the background: list an allowed app's controls with stable refs, click one by ref, and set a value by ref, read back as verified."; // i18n-exempt: served to a crewmate in English

function invalid(message: string, help: string[] = []): never {
  throw new AxiError(message, "VALIDATION_ERROR", help);
}

function usage(command: string, spec: string): string[] {
  // i18n-exempt: served to a crewmate in English
  return [`Usage: ${COMPUTER_COMMAND} ${spec}`, `Run \`${COMPUTER_COMMAND} ${command} --help\``];
}

export function computerCommands(): Record<string, AxiCommand<ComputerConnection>> {
  return {
    list: {
      usage: "list <app>", // i18n-exempt: served to a crewmate in English
      description: "List an allowed app's controls with stable refs.", // i18n-exempt: served to a crewmate in English
      run: async (args, conn) => {
        const app = args.positional.join(" ").trim();
        // i18n-exempt: served to a crewmate in English
        if (!app) invalid("list needs an app name", usage("list", "list <app>"));
        const reply = await conn.call("list", "computer.list", { app });
        if (reply.kind === "answer" && reply.answer.refused)
          throw new AxiError(reply.answer.text ?? "Refused.", "REFUSED");
        const data = reply.kind === "answer" ? (reply.answer.data ?? {}) : {};
        return encode({
          ...data,
          // i18n-exempt: served to a crewmate in English
          help: [
            `Click with \`click ${app} @ref\`, set a value with \`set-value ${app} @ref <value>\``,
            REACH_ORDER,
          ],
        });
      },
    },
    click: {
      usage: "click <app> @ref", // i18n-exempt: served to a crewmate in English
      description: "Click a control by its ref.", // i18n-exempt: served to a crewmate in English
      run: async (args, conn) => {
        if (args.positional.length !== 2)
          // i18n-exempt: served to a crewmate in English
          invalid("click needs an app and a ref", usage("click", "click <app> @ref"));
        const app = args.positional[0];
        const ref = args.positional[1];
        const reply = await conn.call("click", "computer.click", { ref, app });
        if (reply.kind === "answer" && reply.answer.refused)
          throw new AxiError(reply.answer.text ?? "Refused.", "REFUSED");
        const data = reply.kind === "answer" ? (reply.answer.data ?? {}) : {};
        return encode({ ...data, ref, help: [REACH_ORDER] });
      },
    },
    "set-value": {
      usage: "set-value <app> @ref <value>", // i18n-exempt: served to a crewmate in English
      description: "Set a control's value by its ref and read it back as verified.", // i18n-exempt: served to a crewmate in English
      run: async (args, conn) => {
        if (args.positional.length < 3)
          invalid(
            // i18n-exempt: served to a crewmate in English
            "set-value needs an app, a ref and a value",
            // i18n-exempt: served to a crewmate in English
            usage("set-value", "set-value <app> @ref <value>"),
          );
        const app = args.positional[0];
        const ref = args.positional[1];
        const value = args.positional.slice(2).join(" ");
        const reply = await conn.call("set-value", "computer.set-value", { ref, value, app });
        if (reply.kind === "answer" && reply.answer.refused)
          throw new AxiError(reply.answer.text ?? "Refused.", "REFUSED");
        const data = reply.kind === "answer" ? (reply.answer.data ?? {}) : {};
        return encode({ ...data, ref, value, help: [REACH_ORDER] });
      },
    },
  };
}

export function computerAxi(
  version: string,
  connect: () => Promise<ComputerConnection>,
): TaskAxiCli<ComputerConnection> {
  return {
    name: COMPUTER_COMMAND,
    description: DESCRIPTION,
    version,
    commands: computerCommands(),
    bare: "an allowed app's controls with stable refs", // i18n-exempt: served to a crewmate in English
    home: async (conn) =>
      encode({ command: COMPUTER_COMMAND, purpose: DESCRIPTION, help: [REACH_ORDER] }),
    connect,
  };
}
