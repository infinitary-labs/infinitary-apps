import type { ThisMac } from "@shared/devices";
import type { MineItem } from "@shared/listingShare";
import type { ListingsView } from "@shared/listings";
import { useCallback, useEffect, useRef, useState } from "react";
import { followPolicyChanges } from "../app/followPolicy";
import { useShellStore } from "../app/store";
import { isView } from "../devices/viewWords";
import { useAddedPanels } from "./useAddedPanels";
import { useSettingSave } from "./useSettingSave";

/** The last answers this window read, drawn while the page opened again asks for newer ones. */
let lastView: ListingsView | null = null;
let lastMine: MineItem[] | null = null;

const lacksTabs = (thisMac: ThisMac | null) =>
  isView(thisMac) && thisMac.communityTabsNeedUpdateThere === true;

/**
 * What Settings, Community's tabs share: the public list, and the person's
 * own items as they stand in it. Find and Mine read one answer, so an item
 * never stands differently in the two.
 */
export function useCommunity() {
  const thisMac = useShellStore((s) => s.thisMac);
  const computer = isView(thisMac) ? thisMac.name : null;
  const listsOlder = isView(thisMac) && thisMac.communityNeedsUpdateThere === true;
  const tabsOlder = lacksTabs(thisMac);
  const [view, setView] = useState(lastView);
  const [mine, setMine] = useState(lastMine);
  const [asking, setAsking] = useState(!listsOlder);
  const [failed, setFailed] = useState(false);
  const [mineFailed, setMineFailed] = useState(false);
  const newest = useRef(0);
  const newestMine = useRef(0);

  const askMine = useCallback(async (): Promise<MineItem[] | "older" | "failed"> => {
    // A reading that began before the window heard which home it shows ends after it.
    if (tabsOlder || lacksTabs(useShellStore.getState().thisMac)) return "older";
    return window.infinitary.listings.mine().catch(() => "failed" as const);
  }, [tabsOlder]);
  const hearMine = useCallback((answer: MineItem[] | "older" | "failed") => {
    setMineFailed(answer === "failed");
    if (typeof answer === "string") return;
    lastMine = answer;
    setMine(answer);
  }, []);

  const read = useCallback(
    async (fresh: boolean) => {
      const asked = ++newest.current;
      setAsking(true);
      try {
        const next = await window.infinitary.listings.get(fresh);
        const askedMine = ++newestMine.current;
        // Drawn together: the list alone would offer Add on the person's own item for a moment.
        const made = await askMine();
        if (asked !== newest.current) return;
        lastView = next;
        setView(next);
        if (askedMine === newestMine.current) hearMine(made);
        setFailed(false);
      } catch {
        if (asked === newest.current) setFailed(true);
      } finally {
        if (asked === newest.current) setAsking(false);
      }
    },
    [askMine, hearMine],
  );

  const readMine = useCallback(async () => {
    const asked = ++newestMine.current;
    const was = lastMine;
    const made = await askMine();
    if (asked !== newestMine.current) return;
    hearMine(made);
    if (typeof made === "string" || listsOlder) return;
    // A share task that closed may have changed the list, which was last read before that.
    const closed = was?.some(
      (one) => one.open && !made.find(({ kind, id }) => kind === one.kind && id === one.id)?.open,
    );
    if (closed) void read(true);
  }, [askMine, hearMine, listsOlder, read]);

  useEffect(() => {
    if (listsOlder) return;
    // The kept answer draws Mine at once; the newer list may take as long as the network does.
    void readMine();
    void read(true);
    // What is blocked follows the policy, and a link that came back asks again.
    const stop = followPolicyChanges(() => void read(false));
    return () => {
      newest.current += 1;
      newestMine.current += 1;
      stop();
    };
  }, [listsOlder, read, readMine]);

  // A share task that starts or closes changes how its item stands, as does a panel the person makes.
  const liveTasks = useShellStore((s) => Object.keys(s.crewActivity).sort().join(" "));
  const heardTasks = useRef(liveTasks);
  useEffect(() => {
    if (heardTasks.current === liveTasks) return;
    heardTasks.current = liveTasks;
    if (!listsOlder) void readMine();
  }, [liveTasks, listsOlder, readMine]);
  useEffect(() => {
    if (listsOlder) return;
    return window.infinitary.plugins.personal.onSnapshot(() => void readMine());
  }, [listsOlder, readMine]);

  const panels = useAddedPanels(!tabsOlder);
  const runbooks = useSettingSave(() => window.infinitary.settings.getRunbooks());
  const refreshRunbooks = runbooks.refresh;
  useEffect(() => {
    if (tabsOlder) return;
    void refreshRunbooks();
    const again = () => void refreshRunbooks();
    const stops = [followPolicyChanges(again), window.infinitary.settings.onAddedChange(again)];
    return () => {
      for (const stop of stops) stop();
    };
  }, [tabsOlder, refreshRunbooks]);

  return {
    view,
    mine,
    asking,
    failed,
    mineFailed,
    /** The first mate's computer's name, when its Infinitary is too old for the lists, or for Added and Mine. */
    listsOlder: listsOlder ? computer : null,
    tabsOlder: tabsOlder ? computer : null,
    read,
    readMine,
    panels,
    runbooks: {
      ...runbooks,
      change: (change: () => Promise<unknown>) =>
        runbooks.save(async () => {
          await change();
          return window.infinitary.settings.getRunbooks();
        }),
    },
  };
}

export type Community = ReturnType<typeof useCommunity>;
