import * as m from "@shared/i18n/messages.generated";
import { Button } from "../design";
import { replaySpokenReply, stopSpokenReply, useSpokenReplies } from "./spokenRuntime";

export function SpokenReplyControls() {
  const { enabled, speaking, canReplay, error } = useSpokenReplies();
  if (!enabled || (!speaking && !canReplay && !error)) return null;
  return (
    <div
      data-spoken-reply-controls=""
      style={{ display: "flex", alignItems: "center", gap: "var(--space-2)" }}
    >
      {speaking && <Button onClick={stopSpokenReply}>{m.shellSpokenRepliesStop()}</Button>}
      {canReplay && !speaking && (
        <Button onClick={replaySpokenReply}>{m.shellSpokenRepliesReplay()}</Button>
      )}
      {error && (
        <span role="status">
          {error === "unavailable"
            ? m.shellSpokenRepliesUnavailable()
            : m.shellSpokenRepliesFailed()}
        </span>
      )}
    </div>
  );
}
