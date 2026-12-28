import { fileSizeWords } from "@shared/attachments";
import { formatList } from "@shared/i18n/format";
import * as m from "@shared/i18n/messages.generated";
import { said, wordSaid, wordSentence } from "@shared/i18n/said";
import {
  LISTED_EACH_ROWS,
  LISTED_ROWS,
  LISTED_WORDS_MAX,
  type ListedLook,
  type ListedRefusal,
  type ListedRow,
  listedFilesPage,
} from "@shared/listings";
import { isPanelChange, panelChangeLabel } from "@shared/panelChanges";
import { agoShown } from "@shared/recordBar";
import { listingReportPage } from "@shared/releaseTracking";
import { readsSaid } from "@shared/vocabulary";
import type React from "react";
import { useEffect, useId, useRef, useState } from "react";
import { readCardsAgain } from "../app/cardsReadAgain";
import { useShellStore } from "../app/store";
import { Button } from "../design/core/Button";
import { GroupedPills } from "../design/core/GroupedPills";
import { Input } from "../design/core/Input";
import { focusWithRing } from "../design/focus";
import { changesOff, changesOffWords, isView } from "../devices/viewWords";
import { updateAdded } from "./AddedItemRow";
import { AddressLink, openPage } from "./AddressLink";
import { PolicyLockedValue } from "./policyLock";
import { FileButtons } from "./RunbookFiles";
import {
  ROW_GAP,
  SECTION_GAP,
  SETTINGS_QUIET_TEXT,
  SectionLabel,
  SettingError,
} from "./settingRows";
import type { Community } from "./useCommunity";
import { useFocusThroughSave } from "./useFocusThroughSave";
import "./communityLists.css";

/**
 * Settings, Community's Find (docs/personal-panels.md, "In Community"): the
 * public list as the first mate's computer keeps and searches it, a page at a
 * time, with each item's details and its Add. Add raises the consent card
 * asking the first mate raises, so nothing here adds anything itself.
 */

type Kind = ListedRow["kind"];

export function CommunityLists({ community }: { community: Community }) {
  const { find, listsOlder, panels: addedPanels, runbooks: addedBooks } = community;
  const { question, answered, asking } = find;
  const [open, setOpen] = useState<string | null>(null);
  const field = useRef<HTMLInputElement>(null);
  const pills = useRef<HTMLDivElement>(null);
  const found = answered?.found;
  // The rows drawn answer this one, which trails a key just typed by one answer.
  const words = answered?.question.words.trim() ?? "";
  const kind = answered?.question.kind;
  const changed = () => {
    void find.look();
    void addedPanels.refresh();
    void addedBooks.refresh();
  };
  const choose = (next: Kind) => {
    find.ask({ ...question, kind: next });
    field.current?.scrollIntoView({ block: "nearest" });
    const pill = pills.current?.querySelector<HTMLElement>(`input[value="${next}"]`);
    if (pill) focusWithRing(pill);
  };
  const long = found && Math.max(found.shared.runbook, found.shared.panel) > LISTED_EACH_ROWS;
  const nothing = words !== "" && found && found.found.runbook + found.found.panel === 0;
  const kinds: Kind[] = kind ? [kind] : ["runbook", "panel"];
  const listOf = (one: Kind) => (
    <SharedList
      kind={one}
      rows={found?.rows.filter((row) => row.kind === one) ?? []}
      total={found?.found[one] ?? 0}
      alone={kind !== undefined}
      searched={words !== ""}
      open={open}
      onOpen={setOpen}
      onChanged={changed}
      onAll={() => choose(one)}
      onMore={() => void find.more()}
      empty={
        !found || found.readAt === null
          ? asking
            ? m.communityReading()
            : m.communityNotRead()
          : one === "runbook"
            ? m.communityNoRunbooks()
            : m.communityNoPanels()
      }
    />
  );
  return (
    <div data-community-lists="" aria-busy={asking}>
      <Input
        ref={field}
        type="search"
        aria-label={m.communityFind()}
        placeholder={m.communityFind()}
        autoComplete="off"
        spellCheck={false}
        maxLength={LISTED_WORDS_MAX}
        data-community-find=""
        value={question.words}
        onChange={(event) => {
          find.ask({ ...question, words: event.currentTarget.value });
          // Typing after scrolling away brings back only the letters, which cuts the field in half.
          event.currentTarget.scrollIntoView({ block: "nearest" });
        }}
        onKeyDown={(event) => {
          if (event.key !== "Escape" || question.words === "" || event.nativeEvent.isComposing)
            return;
          event.preventDefault();
          event.stopPropagation();
          find.ask({ ...question, words: "" });
        }}
      />
      {listsOlder === null ? (
        <CommunityNotice community={community} leavesFocusTo={() => field.current} />
      ) : (
        <p role="status" data-community-notice="older" style={LINE}>
          {m.communityUpdateThere({ computer: listsOlder })}
        </p>
      )}
      {listsOlder === null && (long || question.kind) && (
        <div ref={pills} style={{ marginTop: ROW_GAP }}>
          <GroupedPills
            name={m.communityWhichKind()}
            htmlName="community-kind"
            value={question.kind ?? "all"}
            options={[
              { value: "all", label: m.communityAllKinds() },
              { value: "runbook", label: m.communityRunbooks() },
              { value: "panel", label: m.communityPanels() },
            ]}
            onChange={(next) =>
              find.ask({ words: question.words, ...(next === "all" ? {} : { kind: next }) })
            }
          />
        </div>
      )}
      {listsOlder !== null ? null : nothing ? (
        <p role="status" data-community-none="" style={LINE}>
          {kind === undefined
            ? m.communityNoMatch({ words })
            : kind === "runbook"
              ? m.communityNoMatchRunbooks({ words })
              : m.communityNoMatchPanels({ words })}
        </p>
      ) : (
        kinds.map((one) => {
          if (words !== "" && found?.found[one] === 0) return null;
          const box = { className: "fm-shared-list", style: { marginTop: SECTION_GAP } };
          return one === "runbook" ? (
            <div key={one} data-setting="community-runbooks" {...box}>
              {listOf(one)}
            </div>
          ) : (
            <div key={one} data-setting="community-panels" {...box}>
              {listOf(one)}
            </div>
          );
        })
      )}
    </div>
  );
}

export const LINE: React.CSSProperties = {
  margin: `${ROW_GAP} 0 0`,
  color: SETTINGS_QUIET_TEXT,
  fontSize: "var(--text-sm)",
};

/** Why the list may not be the newest, with the way to ask again; nothing while it is. */
export function CommunityNotice({
  community,
  leavesFocusTo,
}: {
  community: Community;
  /** Where focus goes from Try again: the notice, and the button in it, go once the list is read. */
  leavesFocusTo: () => HTMLElement | null | undefined;
}) {
  const { find, listsOlder, read } = community;
  if (listsOlder !== null) return null;
  const { answered, failed, asking } = find;
  const state = failed ? "out-of-reach" : answered?.found.state;
  if (state !== "out-of-reach" && state !== "unreadable") return null;
  const readAt = answered?.found.readAt ?? null;
  return (
    <div
      role="status"
      data-community-notice={state}
      style={{ ...LINE, display: "flex", flexWrap: "wrap", alignItems: "center", gap: ROW_GAP }}
    >
      <span style={{ flex: "1 1 240px" }}>
        {state === "unreadable"
          ? m.communityUnreadable()
          : readAt === null
            ? m.communityOutOfReachNever()
            : m.communityOutOfReach({ ago: agoShown(readAt, Date.now()) })}
      </span>
      <Button
        size="sm"
        variant="secondary"
        pending={asking}
        disabled={asking}
        onClick={() => {
          const to = leavesFocusTo();
          if (to) focusWithRing(to);
          void read();
        }}
      >
        {m.communityTryAgain()}
      </Button>
    </div>
  );
}

function SharedList({
  kind,
  rows,
  total,
  alone,
  searched,
  open,
  onOpen,
  onChanged,
  onAll,
  onMore,
  empty,
}: {
  kind: Kind;
  rows: ListedRow[];
  /** How many of this kind are found, drawn or not. */
  total: number;
  /** The one kind the person chose, read a page at a time. */
  alone: boolean;
  searched: boolean;
  open: string | null;
  onOpen: (id: string | null) => void;
  onChanged: () => void;
  onAll: () => void;
  onMore: () => void;
  /** What stands in for the rows when there are none. */
  empty: string;
}) {
  const box = useRef<HTMLElement>(null);
  const drawnBefore = useRef<number | null>(null);
  useEffect(() => {
    if (drawnBefore.current === null || rows.length <= drawnBefore.current) return;
    const door = box.current?.querySelectorAll<HTMLElement>(".fm-shared-open")[drawnBefore.current];
    drawnBefore.current = null;
    if (door) focusWithRing(door);
  });
  const name = kind === "runbook" ? m.communityRunbooks() : m.communityPanels();
  const left = total - rows.length;
  return (
    <section ref={box} aria-label={name}>
      <SectionLabel>{headingOf({ kind, total, alone, searched }) ?? name}</SectionLabel>
      {rows.length === 0 ? (
        <p style={{ ...LINE, margin: 0 }}>{empty}</p>
      ) : (
        <ul
          style={{
            listStyle: "none",
            margin: 0,
            padding: 0,
            display: "flex",
            flexDirection: "column",
            gap: ROW_GAP,
          }}
        >
          {rows.map((row) => (
            <SharedRow
              key={row.id}
              listing={row}
              open={open === row.id}
              onOpen={(shown) => onOpen(shown ? row.id : null)}
              onChanged={onChanged}
            />
          ))}
        </ul>
      )}
      {left > 0 && (
        <Button
          size="sm"
          variant="ghost"
          style={{ marginTop: ROW_GAP }}
          onClick={() => {
            if (!alone) return onAll();
            drawnBefore.current = rows.length;
            onMore();
          }}
        >
          {alone
            ? m.communityShowMoreCount({ count: Math.min(left, LISTED_ROWS) })
            : kind === "runbook"
              ? m.communityShowAllRunbooks({ count: total })
              : m.communityShowAllPanels({ count: total })}
        </Button>
      )}
    </section>
  );
}

/** What the rows under it are and in which order, or nothing when the kind's name alone says it. */
function headingOf({
  kind,
  total,
  alone,
  searched,
}: {
  kind: Kind;
  total: number;
  alone: boolean;
  searched: boolean;
}): string | undefined {
  if (total === 0 || (searched && !alone)) return undefined;
  if (kind === "runbook")
    return !alone
      ? m.communityNewestRunbooks()
      : searched
        ? m.communityRunbooksBest({ count: total })
        : m.communityRunbooksNewest({ count: total });
  return !alone
    ? m.communityNewestPanels()
    : searched
      ? m.communityPanelsBest({ count: total })
      : m.communityPanelsNewest({ count: total });
}

function SharedRow({
  listing,
  open,
  onOpen,
  onChanged,
}: {
  listing: ListedRow;
  open: boolean;
  onOpen: (open: boolean) => void;
  onChanged: () => void;
}) {
  const thisMac = useShellStore((s) => s.thisMac);
  const off = isView(thisMac) && changesOff(thisMac) ? changesOffWords(thisMac) : undefined;
  const [adding, setAdding] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const details = useId();
  const door = useRef<HTMLButtonElement>(null);
  const box = useFocusThroughSave(adding);
  // A person who went on while the files were fetched stays where they are.
  const here = useRef(false);
  useEffect(() => {
    here.current = true;
    return () => {
      here.current = false;
    };
  }, []);
  const { version, added, blocked, mine, update: newer } = listing;

  const update = async () => {
    setAdding(true);
    setError(null);
    try {
      await updateAdded(listing.id);
      onChanged();
    } catch {
      setError(m.settingsAddedUpdateFailed());
    } finally {
      setAdding(false);
    }
  };
  const add = async () => {
    setAdding(true);
    setError(null);
    try {
      const answer = await window.infinitary.listings.add(listing.id);
      if (answer.state === "refused") {
        setError(refusalWords(answer.why));
        onChanged();
      } else if (answer.state === "added") onChanged();
      else if (here.current) await bringForward(answer.cardId);
    } catch {
      setError(m.communityWhyUnfetched());
    } finally {
      setAdding(false);
    }
  };

  return (
    <li
      ref={box}
      data-setting-row=""
      data-shared-item={listing.id}
      className="fm-shared-row"
      onKeyDown={(event) => {
        // The file reader and a menu take their own Escape first.
        if (event.key !== "Escape" || !open || event.defaultPrevented) return;
        event.preventDefault();
        event.stopPropagation();
        onOpen(false);
        door.current?.focus();
      }}
    >
      <button
        ref={door}
        type="button"
        className="fm-shared-open"
        aria-expanded={open}
        aria-controls={open ? details : undefined}
        onClick={() => onOpen(!open)}
      >
        <svg
          aria-hidden="true"
          width="12"
          height="12"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.5"
          strokeLinecap="round"
          strokeLinejoin="round"
        >
          <path d="m9 18 6-6-6-6" />
        </svg>
        <span className="fm-shared-who">
          <bdi className="fm-shared-name">{listing.name}</bdi>{" "}
          <span className="fm-shared-by">{m.communityBy({ author: listing.author, version })}</span>
        </span>{" "}
        <bdi className="fm-shared-line">{listing.description}</bdi>
      </button>
      {mine ? (
        <PolicyLockedValue>{m.communityMine()}</PolicyLockedValue>
      ) : blocked ? (
        <PolicyLockedValue>{m.settingsPolicyBlocked()}</PolicyLockedValue>
      ) : newer !== undefined ? (
        <Button
          size="sm"
          variant="primary"
          aria-label={m.settingsAddedUpdateNamed({ name: listing.name, version: newer })}
          pending={adding}
          disabled={adding}
          off={off !== undefined}
          note={off}
          onClick={() => void update()}
        >
          {m.settingsAddedUpdate()}
        </Button>
      ) : added ? (
        <PolicyLockedValue>{m.communityAdded()}</PolicyLockedValue>
      ) : (
        <Button
          size="sm"
          variant="secondary"
          aria-label={m.communityAddNamed({ name: listing.name })}
          pending={adding}
          disabled={adding}
          off={off !== undefined}
          note={off}
          onClick={() => void add()}
        >
          {m.communityAdd()}
        </Button>
      )}
      {error && (
        <div style={{ flex: "0 0 100%", paddingInlineStart: 18, paddingBlockEnd: 14 }}>
          <SettingError error={error} />
        </div>
      )}
      {open && (
        <Details
          id={details}
          listing={listing}
          onAgain={() => door.current && focusWithRing(door.current)}
        />
      )}
    </li>
  );
}

/** Settings covers the stage, so the card this press put up comes forward, read again when its push is still on its way. */
async function bringForward(cardId: string): Promise<void> {
  const shell = useShellStore.getState;
  shell().setView("home");
  if (shell().focusCard(cardId)) return;
  await readCardsAgain(shell);
  shell().focusCard(cardId);
}

/** Why an item is not shown or added, in the window's words. */
function refusalWords(why: ListedRefusal): string {
  switch (why) {
    case "out-of-reach":
      return m.communityOutOfReachNever();
    case "unreadable":
      return m.communityUnreadable();
    case "unlisted":
    case "withdrawn":
      return m.communityWhyGone();
    case "moved":
      return m.communityWhyMoved();
    case "blocked":
      return m.settingsPolicyBlocked();
    case "unfetched":
      return m.communityWhyUnfetched();
    case "taken":
      return m.communityWhyTaken();
    case "unusable":
      return m.communityWhyUnusable();
  }
}

function Details({
  id,
  listing,
  onAgain,
}: {
  id: string;
  listing: ListedRow;
  /** Try again goes as it is pressed, so its focus needs another place. */
  onAgain: () => void;
}) {
  const [look, setLook] = useState<ListedLook | null>(null);
  const [asks, setAsks] = useState(0);
  const { version, commit, blocked } = listing;
  // biome-ignore lint/correctness/useExhaustiveDependencies: Try again asks once more
  useEffect(() => {
    // A place the organization does not allow is never reached, to look or to add.
    if (blocked) return;
    let live = true;
    setLook(null);
    window.infinitary.listings.look(listing.id).then(
      (answer) => {
        if (live) setLook(answer);
      },
      () => {
        if (live) setLook({ state: "refused", why: "unfetched" });
      },
    );
    return () => {
      live = false;
    };
  }, [listing.id, commit, blocked, asks]);

  const shown: ListedLook | null = blocked ? { state: "refused", why: "blocked" } : look;
  return (
    <dl id={id} className="fm-shared-details" data-shared-details={shown?.state ?? "reading"}>
      {shown?.state === "panel" ? (
        <Reach reach={shown.reach} />
      ) : (
        <>
          <dt>{listing.kind === "runbook" ? m.communityFiles() : m.cardConsentReads()}</dt>
          <dd aria-busy={shown === null}>
            {shown === null ? (
              <span role="status">{m.communityReadingFiles()}</span>
            ) : shown.state === "runbook" ? (
              <Files name={listing.name} files={shown.files} />
            ) : (
              <Refused
                words={refusalWords(shown.why)}
                {...(blocked
                  ? {}
                  : {
                      onRetry: () => {
                        onAgain();
                        setAsks(asks + 1);
                      },
                    })}
              />
            )}
          </dd>
        </>
      )}
      <dt>{m.communityLicense()}</dt>
      <dd>{listing.license}</dd>
      <dt>{m.communityRepository()}</dt>
      <dd>
        <AddressLink
          address={listing.repository}
          url={listedFilesPage(listing.repository, commit, listing.folder)}
        />
      </dd>
      <dt />
      <dd>
        <Button
          size="sm"
          variant="secondary"
          aria-label={m.communityReportNamed({ name: listing.name })}
          onClick={() => openPage(listingReportPage(listing.id, version))}
        >
          {m.communityReport()}
        </Button>
      </dd>
    </dl>
  );
}

function Refused({ words, onRetry }: { words: string; onRetry?: () => void }) {
  return (
    <span
      role="status"
      style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: ROW_GAP }}
    >
      {words}
      {onRetry && (
        <Button size="sm" variant="secondary" onClick={onRetry}>
          {m.communityTryAgain()}
        </Button>
      )}
    </span>
  );
}

/** A runbook's files, each opening as text; a picture is named with its size. */
function Files({
  name,
  files,
}: {
  name: string;
  files: Extract<ListedLook, { state: "runbook" }>["files"];
}) {
  const others = files.filter((file) => file.text === undefined);
  return (
    <>
      {/* The buttons keep room for their focus ring, which would set them in from the other values. */}
      <div style={{ margin: "calc(-1 * var(--space-1))" }}>
        <FileButtons
          title={name}
          names={files.filter((file) => file.text !== undefined).map((file) => file.name)}
          read={async (file) => {
            const found = files.find((one) => one.name === file);
            return { text: found?.text ?? "", size: found?.size ?? 0 };
          }}
        />
      </div>
      {others.length > 0 && (
        <p style={{ ...LINE, marginTop: "var(--space-2)" }}>
          {m.communityOtherFiles({
            files: formatList(others.map((file) => `${file.name} (${fileSizeWords(file.size)})`)),
          })}
        </p>
      )}
    </>
  );
}

/** What a panel reaches, in the rows and words its consent card uses. */
function Reach({ reach }: { reach: Extract<ListedLook, { state: "panel" }>["reach"] }) {
  const reads = readsSaid(reach.reads, reach.views);
  const changes = reach.actions.filter(isPanelChange);
  return (
    <>
      <dt>{m.cardConsentReads()}</dt>
      <dd data-shared-reads="">
        {(reads && wordSentence([reads])) ?? m.cardConsentNothingOfYours()}
      </dd>
      {reach.integrations.length > 0 && (
        <>
          <dt>{m.cardConsentUses()}</dt>
          <dd>
            {reach.integrations.map((use) => (
              <p key={use.integration}>
                <bdi>{use.integration}</bdi>:{" "}
                {formatList([...(use.actions ?? []), ...(use.events ?? [])])}.{" "}
                {m.cardConsentUsesWhy({ why: use.why })}
              </p>
            ))}
          </dd>
        </>
      )}
      {reach.moves && (
        <>
          <dt>{m.cardConsentMoves()}</dt>
          <dd>{m.cardConsentMovesValue()}</dd>
        </>
      )}
      {changes.length > 0 && (
        <>
          <dt>{m.cardConsentChanges()}</dt>
          <dd>
            {formatList(changes.map((name) => wordSaid(said(panelChangeLabel(name))) ?? name))}
          </dd>
        </>
      )}
      <dt>{m.cardConsentKeeps()}</dt>
      <dd>
        {reach.storageBytes === null
          ? m.cardConsentKeepsLittle()
          : m.cardConsentKeepsUpTo({ size: fileSizeWords(reach.storageBytes) })}
      </dd>
    </>
  );
}
