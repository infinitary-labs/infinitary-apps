import type { WorkInvokeChannel } from "@shared/ipc";
import { ROUTED_SEARCH } from "@shared/webSearch";
import type { PlacedSpec } from "@shared/work";
import { GENERATE_IMAGE_TOOL_NAME } from "../pi/generateImageTool";
import type { SessionBinding, TaskShell } from "../session/session";
import { startWaitFor, WAIT_FOR_TOOL_NAME, type WaitForRequest } from "../waits/conditionWait";
import { conversationImages } from "./besideImages";
import { conversationWebSearch } from "./besideWebSearch";
import type { SessionHostOptions } from "./sessionHostOptions";

/**
 * The tool calls a conversation opening here runs beside it: the hosted
 * `web_search` (`web-search-list.md`) and `generate_image`
 * (`image-generation.md`) on this computer's own accounts, and `wait_for` on
 * the conversation's shell. Web search and image generation ask the home only
 * their switches and book what they spent there; `wait_for` asks the home
 * nothing.
 */
export function conversationHostedTools(
  host: Pick<SessionHostOptions, "webSearch" | "images" | "factories" | "bind" | "runWait">,
  spec: Pick<PlacedSpec, "tools" | "model" | "providerSearch" | "fenced"> & {
    binding: Pick<PlacedSpec["binding"], "project">;
  },
  input: {
    ask: (channel: WorkInvokeChannel, args: Record<string, unknown>) => Promise<unknown>;
    log: (line: string) => void;
    taskId: string;
    binding: SessionBinding;
    cwd: string;
    taskFolder: string;
    shell?: () => TaskShell | undefined;
  },
) {
  const search = conversationWebSearch({
    here: host.webSearch,
    sessions: host.factories,
    bind: (asked, model) => host.bind(asked, model),
    ask: input.ask,
    log: input.log,
    taskId: input.taskId,
    binding: input.binding,
    model: spec.model,
    project: spec.binding.project,
    providerSearch: spec.providerSearch,
  });
  const pictures = conversationImages(host, spec, input);
  const runWait = host.runWait;
  const wait =
    runWait && !spec.fenced
      ? (request: WaitForRequest) => {
          const shell = input.shell?.();
          return startWaitFor(runWait, {
            ownerId: input.taskId,
            cwd: input.cwd,
            ...(shell ? { shell } : {}),
            ...request,
          });
        }
      : undefined;
  return {
    /** Whether a crewmate tool by this name is run here rather than forwarded. */
    runsHere: (name: string) =>
      (search.onWebSearch !== undefined && name === ROUTED_SEARCH.tool) ||
      (pictures !== undefined && name === GENERATE_IMAGE_TOOL_NAME) ||
      (wait !== undefined && name === WAIT_FOR_TOOL_NAME),
    callbacks: {
      ...(search.onWebSearch ? { onWebSearch: search.onWebSearch } : {}),
      ...(pictures ? { onGenerateImage: pictures } : {}),
      ...(wait ? { onWaitFor: wait } : {}),
    },
    providerSearch: search.providerSearch,
  };
}
