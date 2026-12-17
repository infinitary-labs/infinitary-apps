import { localPathCandidates } from "@shared/localPaths";
import { useEffect, useMemo, useState } from "react";

const NO_PATHS: readonly string[] = [];

/**
 * The paths `text` writes that name an item on this window's computer, as
 * written: empty until the host answers, and again whenever the words change.
 */
export function useLocalPaths(text: string): readonly string[] {
  const asked = useMemo(() => localPathCandidates(text).join("\n"), [text]);
  const [known, setKnown] = useState<{ asked: string; paths: readonly string[] }>({
    asked: "",
    paths: NO_PATHS,
  });
  useEffect(() => {
    if (!asked) return;
    let current = true;
    window.infinitary.app
      .localPaths(asked.split("\n"))
      .then((paths) => {
        if (current) setKnown({ asked, paths: paths.length === 0 ? NO_PATHS : paths });
      })
      .catch(() => {});
    return () => {
      current = false;
    };
  }, [asked]);
  return known.asked === asked ? known.paths : NO_PATHS;
}

/** A press on a linked path: the system's file browser shows it, selected in its folder. */
export function revealPath(path: string): void {
  void window.infinitary.app
    .revealPath(path)
    .then((result) => {
      // i18n-exempt: not shown (a console line)
      if (!result.ok) console.info(`[infinitary] path ${path}: not shown, nothing is there now`);
    })
    .catch(() => {});
}
