import { SHARE_COMMAND } from "@shared/listingShare";
import { encode } from "@toon-format/toon";
import { AxiError } from "axi-sdk-js";
import type { ShareAnswer } from "../listings/shareCommand";
import type { AxiArguments, TaskAxiCli } from "./cli";
import type { ChannelReply } from "./protocol";

/**
 * `infinitary-share-axi`, the share command (docs/axi-commands.md, "The
 * share command"; docs/listing-share.md): a crewmate checks a panel or
 * runbook of the captain's, keeps a draft for their click and follows it
 * after. It never publishes anything itself.
 */

export type ShareOpInput = {
  "share.list": Record<string, never>;
  "share.check": { folder: string; meantPublic: string[] };
  "share.draft": {
    folder: string;
    name: string;
    description: string;
    license: string;
    repository?: string;
    meantPublic: string[];
  };
  "share.withdraw": { id: string };
  "share.status": { id?: string };
  "share.finish": Record<string, never>;
};
export type ShareOp = keyof ShareOpInput;

export type ShareReply = ChannelReply<ShareAnswer>;

export type ShareConnection = {
  call: <Op extends ShareOp>(
    command: string,
    op: Op,
    input: ShareOpInput[Op],
  ) => Promise<ShareReply>;
};

// i18n-exempt: the share command's answers are read by a crewmate, in English
const DESCRIPTION =
  "Share a panel or runbook of the captain's for others to add: check it, keep a draft for their click, and follow it until it is live. Nothing leaves the computer before that click.";

// i18n-exempt: the crewmate command's usage and refusals
const DRAFT_USAGE =
  'draft --folder <full path> --name "<name>" --description "<one line>" --license <SPDX id> [--repository <name>] [--public <word>]';

// i18n-exempt: the share command's answers are read by a crewmate, in English
const HELP = [
  `Run \`${SHARE_COMMAND} list\` for the captain's own panels and runbooks, with their folders`,
  `Run \`${SHARE_COMMAND} check --folder <full path>\` for what blocks sharing it`,
  `Run \`${SHARE_COMMAND} ${DRAFT_USAGE}\` to keep the share for the captain's click`,
  `Run \`${SHARE_COMMAND} status [--id <id>]\` for where it stands and what the registry said`,
  `Run \`${SHARE_COMMAND} finish\` when a share stopped partway after the click`,
  `Run \`${SHARE_COMMAND} withdraw <id>\` to keep taking a listing back for the captain's click`,
  "Read the share-item skill for the steps and the card",
];

function answered(answer: ShareAnswer, lead = ""): string {
  if (answer.refused)
    throw new AxiError(
      `${lead ? `${lead}: ` : ""}${answer.text ?? "Refused."}`,
      answer.refused === "invalid" ? "VALIDATION_ERROR" : "REFUSED",
    );
  return `${lead ? `${encode({ earlier: lead })}\n` : ""}${encode(answer.data ?? {})}\n${encode({ help: HELP })}\n`;
}

/** What one command prints for the app's reply: the answer, or how a kept one stands. */
function output(command: string, reply: ShareReply): string {
  // i18n-exempt: the share command's answers are read by a crewmate, in English
  switch (reply.kind) {
    case "answer":
      return answered(reply.answer);
    case "running":
      return `${encode({
        running: command,
        note: `The app is still working past this shell's time limit; its answer is kept for your next \`${SHARE_COMMAND}\` command that asks the app.`,
        help: [`Run \`${SHARE_COMMAND} status\` to read the answer of ${command} once it finishes`],
      })}\n`;
    case "earlier":
      return answered(
        reply.answer,
        reply.command === command
          ? `Your earlier ${command} finished`
          : `Your earlier ${reply.command} finished, so this ${command} was not run; run it again if you still need it`,
      );
    case "busy":
      throw new AxiError(
        `Your earlier ${reply.command} is still running, so this ${command} was not run`,
        "BUSY",
        [`Run \`${SHARE_COMMAND} status\` to read the earlier answer once it finishes`],
      );
  }
}

function required(args: AxiArguments, flag: string, what: string): string {
  const value = args.flags[flag];
  if (typeof value !== "string" || !value.trim())
    throw new AxiError(`Give ${what} with ${flag}.`, "VALIDATION_ERROR", HELP);
  return value.trim();
}

function optional(args: AxiArguments, flag: string): string | undefined {
  const value = args.flags[flag];
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

function meantPublic(args: AxiArguments): string[] {
  const words = args.flags["--public"];
  return Array.isArray(words) ? words : [];
}

export function shareAxi(
  version: string,
  connect: () => Promise<ShareConnection>,
): TaskAxiCli<ShareConnection> {
  // i18n-exempt: the share command's answers are read by a crewmate, in English
  return {
    name: SHARE_COMMAND,
    description: DESCRIPTION,
    version,
    connect,
    bare: "what this command is for and how to use it",
    home: async () =>
      `${encode({ command: SHARE_COMMAND, purpose: DESCRIPTION })}\n${encode({ help: HELP })}\n`,
    commands: {
      list: {
        usage: "list",
        description:
          "The panels and runbooks in the captain's own workspace: kind, id, name, folder.",
        run: async (_args, connection) =>
          output("list", await connection.call("list", "share.list", {})),
      },
      check: {
        usage: "check --folder <full path> [--public <word>]",
        description:
          "Everything that blocks sharing the folder, each with its file and what to do: what the registry refuses, keys, and personal details the app knows. A word the captain means to be public passes once named with --public, which may repeat; a key never does.",
        flags: { "--folder": "value", "--public": "values" },
        run: async (args, connection) =>
          output(
            "check",
            await connection.call("check", "share.check", {
              folder: required(args, "--folder", "the panel's or runbook's folder"),
              meantPublic: meantPublic(args),
            }),
          ),
      },
      draft: {
        usage: DRAFT_USAGE,
        description:
          "Check the folder, copy its files as they will be public, write the listing and keep both for the captain's click. It answers the ask your card sends, and what the card shows under your words.",
        flags: {
          "--folder": "value",
          "--name": "value",
          "--description": "value",
          "--license": "value",
          "--repository": "value",
          "--public": "values",
        },
        run: async (args, connection) => {
          const repository = optional(args, "--repository");
          // i18n-exempt: the crewmate command's usage and refusals
          return output(
            "draft",
            await connection.call("draft", "share.draft", {
              folder: required(args, "--folder", "the panel's or runbook's folder"),
              name: required(args, "--name", "its public name"),
              description: required(args, "--description", "one line on what it does"),
              license: required(args, "--license", "its license, such as MIT,"),
              ...(repository ? { repository } : {}),
              meantPublic: meantPublic(args),
            }),
          );
        },
      },
      withdraw: {
        usage: "withdraw <id>",
        description:
          "Keep taking the captain's own listing back for their click. Copies people already added stay with them.",
        run: async (args, connection) => {
          const [id] = args.positional;
          if (!id) throw new AxiError("Name the listing by its id.", "VALIDATION_ERROR", HELP);
          return output("withdraw", await connection.call("withdraw", "share.withdraw", { id }));
        },
      },
      status: {
        usage: "status [--id <id>]",
        description:
          "Where this task's share, or a named listing of the captain's, stands: waiting for the click, stopped partway, waiting for the registry's review, listed or closed, with what the registry wrote.",
        flags: { "--id": "value" },
        run: async (args, connection) => {
          const id = optional(args, "--id");
          return output(
            "status",
            await connection.call("status", "share.status", id ? { id } : {}),
          );
        },
      },
      finish: {
        usage: "finish",
        description:
          "Go on with a share that stopped partway after the captain's click, from where it stopped, making nothing twice.",
        run: async (_args, connection) =>
          output("finish", await connection.call("finish", "share.finish", {})),
      },
    },
  };
}
