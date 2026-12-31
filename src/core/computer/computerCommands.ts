import { encode } from "@toon-format/toon";
import { AxiError } from "axi-sdk-js";
import type { AxiArguments, AxiCommand, TaskAxiCli } from "../axi/cli";
import type { ChannelReply } from "../axi/protocol";
import { COMPUTER_COMMAND } from "./commandWords";

export const COMPUTER_COMMANDS_LIST = ["list", "click", "set-value", "read"] as const;

type ComputerConnection = {
  call: (
    command: string,
    op: string,
    input: Record<string, unknown>,
  ) => Promise<ChannelReply<{ text?: string; data?: Record<string, unknown>; refused?: string }>>;
};

// i18n-exempt: served to a crewmate in English
// i18n-exempt: served to a crewmate in English
const NO_RULES: readonly string[] = [];
const DESCRIPTION =
  "This task's computer driver: list an allowed app's controls with stable refs, click by ref, set a value by ref, and read a value back. Actions stay in the background."; // i18n-exempt: served to a crewmate in English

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
      // i18n-exempt: served to a crewmate in English
      // i18n-exempt: served to a crewmate in English
      usage: "list <app>",
      description: "List an allowed app's controls with stable refs.", // i18n-exempt: served to a crewmate in English
      run: async (args, conn) => {
        const app = args.positional.join(" ").trim();
        if (!app)
          if (!app)
            // i18n-exempt: served to a crewmate in English
            // i18n-exempt: served to a crewmate in English
            invalid("list needs an app name", usage("list", "list <app>")); // i18n-exempt: served to a crewmate in English
        const reply = await conn.call("list", "computer.list", { app });
        if (reply.kind === "answer" && reply.answer.refused)
          throw new AxiError(reply.answer.text ?? "Refused.", "REFUSED");
        const data = reply.kind === "answer" ? (reply.answer.data ?? {}) : {};
        return encode({
          ...data,
          // i18n-exempt: served to a crewmate in English
          help: ["Click with `click @ref`, set a value with `set-value @ref <value>`", ...NO_RULES], // i18n-exempt: served to a crewmate in English
        });
      },
    },
    click: {
      // i18n-exempt: served to a crewmate in English
      usage: "click @ref",
      // i18n-exempt: served to a crewmate in English
      description: "Click a control by its ref.", // i18n-exempt: served to a crewmate in English
      run: async (args, conn) => {
        if (args.positional.length !== 1)
          // i18n-exempt: served to a crewmate in English
          invalid("click needs one ref", usage("click", "click @ref")); // i18n-exempt: served to a crewmate in English
        const ref = args.positional[0];
        const app = String(args.flags["--app"] ?? "");
        const reply = await conn.call("click", "computer.click", { ref, app });
        if (reply.kind === "answer" && reply.answer.refused)
          throw new AxiError(reply.answer.text ?? "Refused.", "REFUSED");
        return encode({ ok: true, ref });
      },
    },
    "set-value": {
      // i18n-exempt: served to a crewmate in English
      usage: "set-value @ref <value>",
      // i18n-exempt: served to a crewmate in English
      description: "Set a control's value by its ref and read it back as verified.", // i18n-exempt: served to a crewmate in English
      run: async (args, conn) => {
        if (args.positional.length < 2)
          invalid(
            // i18n-exempt: served to a crewmate in English
            "set-value needs a ref and a value",
            // i18n-exempt: served to a crewmate in English
            usage("set-value", "set-value @ref <value>"),
          ); // i18n-exempt: served to a crewmate in English
        const ref = args.positional[0];
        const value = args.positional.slice(1).join(" ");
        const app = String(args.flags["--app"] ?? "");
        const reply = await conn.call("set-value", "computer.set-value", { ref, value, app });
        if (reply.kind === "answer" && reply.answer.refused)
          throw new AxiError(reply.answer.text ?? "Refused.", "REFUSED");
        const data = reply.kind === "answer" ? (reply.answer.data ?? {}) : {};
        return encode({ ...data, ref, value });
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
    bare: "an allowed app's controls with stable refs", // i18n-exempt: served to a crewmate in English // i18n-exempt: served to a crewmate in English
    home: async (conn) => encode({ command: COMPUTER_COMMAND, purpose: DESCRIPTION }),
    connect,
  };
}
