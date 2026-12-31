import type { CoreServices } from "../coreServices";
import type { CoreHandlers } from "./catalogDispatch";

export function taskAttachmentHandlers(
  services: Pick<CoreServices, "taskAttachments">,
): Pick<
  CoreHandlers,
  "inf:tasks:attachments" | "inf:tasks:attachment-check" | "inf:tasks:attachment-piece"
> {
  return {
    "inf:tasks:attachments": () => services.taskAttachments.feed(),
    "inf:tasks:attachment-check": (id) => services.taskAttachments.check(id),
    "inf:tasks:attachment-piece": (id, offset) => services.taskAttachments.piece(id, offset),
  };
}
