import * as m from "@shared/i18n/messages.generated";
import type { ShareItem, ShareStart } from "@shared/listingShare";
import { useCallback, useState } from "react";
import { useShellStore } from "../app/store";
import { Button } from "../design";
import { isView } from "../devices/viewWords";

/**
 * Share on a row of the captain's own panels and runbooks (docs/listing-share.md,
 * "Where it starts"): the press starts the task that prepares the share, and
 * the row says so until the tab closes. Nothing is public before that task's
 * card asks.
 */

const keyOf = ({ kind, id }: ShareItem) => `${kind}:${id}`;

type ShareLine = { words: string; failed: boolean };

function lineOf(answer: ShareStart): ShareLine {
  if (answer.started)
    return {
      words: answer.already ? m.listingShareAlready() : m.listingShareStarted(),
      failed: false,
    };
  if (answer.why === "runbook-off")
    return {
      words: m.listingShareRunbookOff({ runbook: m.settingsRunbookShareName() }),
      failed: true,
    };
  return {
    words: answer.why === "not-yours" ? m.listingShareNotYours() : m.listingShareFailed(),
    failed: true,
  };
}

/** Whether the first mate this window works with starts a share, and each row's press and line. */
export function useShare() {
  const thisMac = useShellStore((s) => s.thisMac);
  const offered = !isView(thisMac) || thisMac.sharesListings === true;
  const [pending, setPending] = useState<string | null>(null);
  const [lines, setLines] = useState<ReadonlyMap<string, ShareLine>>(new Map());
  const share = useCallback(async (item: ShareItem) => {
    const key = keyOf(item);
    setPending(key);
    let line: ShareLine;
    try {
      line = lineOf(await window.infinitary.settings.share(item));
    } catch {
      line = { words: m.listingShareFailed(), failed: true };
    }
    setLines((was) => new Map(was).set(key, line));
    setPending((now) => (now === key ? null : now));
  }, []);
  return {
    offered,
    share,
    pending: (item: ShareItem) => pending === keyOf(item),
    busy: pending !== null,
    line: (item: ShareItem) => lines.get(keyOf(item)),
  };
}

export type Sharing = ReturnType<typeof useShare>;

export function ShareButton({
  item,
  name,
  sharing,
  variant,
  tabIndex,
}: {
  item: ShareItem;
  name: string;
  sharing: Sharing;
  variant: "ghost" | "secondary";
  tabIndex?: number;
}) {
  return (
    <Button
      variant={variant}
      size="sm"
      tabIndex={tabIndex}
      data-share={keyOf(item)}
      aria-label={m.listingShareNamed({ name })}
      pending={sharing.pending(item)}
      disabled={sharing.busy}
      // In a panel's row a press is the button's, never the start of a drag.
      onPointerDown={(event) => event.stopPropagation()}
      onClick={() => void sharing.share(item)}
    >
      {m.listingShareButton()}
    </Button>
  );
}

export function ShareSaid({ line, style }: { line: ShareLine; style?: React.CSSProperties }) {
  return (
    <span
      role="status"
      data-share-said={line.failed ? "failed" : "started"}
      title={line.words}
      style={{
        fontSize: "var(--text-sm)",
        color: line.failed ? "var(--danger)" : "var(--fg-3)",
        ...style,
      }}
    >
      {line.words}
    </span>
  );
}
