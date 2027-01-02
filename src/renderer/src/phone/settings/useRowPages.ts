import { useEffect, useMemo, useSyncExternalStore } from "react";
import { useShellStore } from "../../app/store";
import { changesOff, changesOffWords, isView } from "../../devices/viewWords";
import { type RowPageHome, RowPages, rowPageCalls } from "./rowPages";

/** How the first mate's computer stands to this browser now. */
function homeNow(): RowPageHome {
  const { thisMac } = useShellStore.getState();
  if (!isView(thisMac)) return { name: "", reached: false, canChange: false };
  const reached = thisMac.contact === "in-reach";
  return {
    name: thisMac.name,
    reached,
    // Out of reach, nobody knows whether this browser may change things; nothing is sent then.
    canChange: !reached || !changesOff(thisMac),
    ...(reached && changesOff(thisMac) ? { why: changesOffWords(thisMac) } : {}),
  };
}

/** One of the computer's Settings pages that change things, while `name` names it. */
export function useRowPages(name: string | null) {
  const pages = useMemo(() => new RowPages(rowPageCalls(window.infinitary), homeNow), []);
  const page = useSyncExternalStore(pages.subscribe, pages.shown);
  const stands = useShellStore(({ thisMac }) =>
    isView(thisMac) ? `${thisMac.contact} ${thisMac.readOnly} ${thisMac.linkBack ?? 0}` : "",
  );
  useEffect(() => {
    if (name === null) return;
    const { devices, models, policy } = window.infinitary;
    const again = () => pages.returned();
    const offs = [models.onChanged(again), policy.onChange(again), devices.onSignIns(again)];
    pages.open(name);
    return () => {
      for (const off of offs) off();
      pages.close();
    };
  }, [name, pages]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: the page reads again as the computer's standing changes
  useEffect(() => pages.returned(), [pages, stands]);
  return { pages, page: name === null ? null : page };
}
