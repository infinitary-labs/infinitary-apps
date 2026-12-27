import { fileSizeWords } from "@shared/attachments";
import { currentLanguage } from "@shared/i18n/current";
import { formatList } from "@shared/i18n/format";
import * as m from "@shared/i18n/messages.generated";
import { said, wordSaid, wordSentence } from "@shared/i18n/said";
import {
  type ListedLook,
  type ListedRefusal,
  type Listing,
  type ListingsView,
  listedFilesPage,
  newestListed,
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
 * public list as the first mate's computer keeps it, searched here, with each
 * item's details and its Add. Add raises the consent
 * card asking the first mate raises, so nothing here adds anything itself.
 */

type Kind = Listing["kind"];

/** Rows a list draws first, and how many Show more adds. */
const FIRST_ROWS = 6;
const MORE_ROWS = 20;

export function CommunityLists({ community }: { community: Community }) {
  const {
    view,
    mine,
    asking,
    read,
    listsOlder,
    panels: addedPanels,
    runbooks: addedBooks,
  } = community;
  const [words, setWords] = useState("");
  const [open, setOpen] = useState<string | null>(null);
  const find = useRef<HTMLInputElement>(null);
  const own = new Set(
    mine?.filter((one) => one.stands === "shared").map((one) => `${one.kind}:${one.id}`),
  );
  const newer = new Map(
    [
      ...(addedPanels.value ?? []).map((panel) => panel.added),
      ...(addedBooks.value ?? []).flatMap((book) => book.added ?? []),
    ].flatMap((added) =>
      added.update === undefined || added.stopped ? [] : [[added.id, added.update]],
    ),
  );

  const asked = words.toLowerCase().split(/\s+/).filter(Boolean);
  const rows = (kind: Kind) =>
    (view?.listings ?? [])
      .filter((one) => one.kind === kind && !one.withdrawn && matches(one, asked))
      .sort((a, b) => a.name.localeCompare(b.name, currentLanguage()));
  const runbooks = rows("runbook");
  const panels = rows("panel");
  const nothing = asked.length > 0 && runbooks.length + panels.length === 0;
  const never = !view || view.readAt === null;
  const changed = () => {
    void read(false);
    void addedPanels.refresh();
    void addedBooks.refresh();
  };
  const list = (kind: Kind, found: Listing[]) => (
    <SharedList
      kind={kind}
      rows={found}
      view={view}
      open={open}
      onOpen={setOpen}
      own={own}
      newer={newer}
      onChanged={changed}
      empty={
        never
          ? asking
            ? m.communityReading()
            : m.communityNotRead()
          : kind === "runbook"
            ? m.communityNoRunbooks()
            : m.communityNoPanels()
      }
    />
  );
  return (
    <div data-community-lists="" aria-busy={asking}>
      <Input
        ref={find}
        type="search"
        aria-label={m.communityFind()}
        placeholder={m.communityFind()}
        autoComplete="off"
        spellCheck={false}
        data-community-find=""
        value={words}
        onChange={(event) => setWords(event.currentTarget.value)}
        onKeyDown={(event) => {
          if (event.key !== "Escape" || words === "" || event.nativeEvent.isComposing) return;
          event.preventDefault();
          event.stopPropagation();
          setWords("");
        }}
      />
      <CommunityNotice community={community} leavesFocusTo={() => find.current} />
      {listsOlder !== null ? null : nothing ? (
        <p role="status" data-community-none="" style={LINE}>
          {m.communityNoMatch({ words: words.trim() })}
        </p>
      ) : (
        <>
          {(runbooks.length > 0 || asked.length === 0) && (
            <div
              className="fm-shared-list"
              data-setting="community-runbooks"
              style={{ marginTop: SECTION_GAP }}
            >
              {list("runbook", runbooks)}
            </div>
          )}
          {(panels.length > 0 || asked.length === 0) && (
            <div
              className="fm-shared-list"
              data-setting="community-panels"
              style={{ marginTop: SECTION_GAP }}
            >
              {list("panel", panels)}
            </div>
          )}
        </>
      )}
    </div>
  );
}

export const LINE: React.CSSProperties = {
  margin: `${ROW_GAP} 0 0`,
  color: SETTINGS_QUIET_TEXT,
  fontSize: "var(--text-sm)",
};

/** Every word typed is somewhere in the item's name, line, maker or id. */
function matches({ id, name, description, author }: Listing, words: readonly string[]): boolean {
  const own = `${id} ${name} ${description} ${author}`.toLowerCase();
  return words.every((word) => own.includes(word));
}

/** Why the list may not be the newest, with the way to ask again; nothing while it is. */
export function CommunityNotice({
  community,
  leavesFocusTo,
}: {
  community: Community;
  /** Where focus goes from Try again: the notice, and the button in it, go once the list is read. */
  leavesFocusTo: () => HTMLElement | null | undefined;
}) {
  const { view, failed, listsOlder, asking, read } = community;
  if (listsOlder !== null)
    return (
      <p role="status" data-community-notice="older" style={LINE}>
        {m.communityUpdateThere({ computer: listsOlder })}
      </p>
    );
  const state = failed ? "out-of-reach" : view?.state;
  if (state !== "out-of-reach" && state !== "unreadable") return null;
  const readAt = view?.readAt ?? null;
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
          void read(true);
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
  view,
  open,
  onOpen,
  own,
  newer,
  onChanged,
  empty,
}: {
  kind: Kind;
  rows: Listing[];
  view: ListingsView | null;
  open: string | null;
  onOpen: (id: string | null) => void;
  /** The person's own listings, as `kind:id`. */
  own: ReadonlySet<string>;
  /** The newer version listed of each added item that has one, by its id. */
  newer: ReadonlyMap<string, string>;
  onChanged: () => void;
  /** What stands in for the rows when there are none. */
  empty: string;
}) {
  const [limit, setLimit] = useState(FIRST_ROWS);
  const box = useRef<HTMLElement>(null);
  const next = useRef<string | null>(null);
  useEffect(() => {
    if (next.current === null) return;
    const row = box.current?.querySelector<HTMLElement>(
      `[data-shared-item="${CSS.escape(next.current)}"] button`,
    );
    next.current = null;
    if (row) focusWithRing(row);
  });
  const name = kind === "runbook" ? m.communityRunbooks() : m.communityPanels();
  return (
    <section ref={box} aria-label={name}>
      <SectionLabel>{name}</SectionLabel>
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
          {rows.slice(0, limit).map((listing) => (
            <SharedRow
              key={listing.id}
              listing={listing}
              added={view?.added?.includes(listing.id) === true}
              blocked={view?.blocked?.includes(listing.id) === true}
              own={own.has(`${listing.kind}:${listing.id}`)}
              newer={newer.get(listing.id)}
              open={open === listing.id}
              onOpen={(shown) => onOpen(shown ? listing.id : null)}
              onChanged={onChanged}
            />
          ))}
        </ul>
      )}
      {rows.length > limit && (
        <Button
          size="sm"
          variant="ghost"
          style={{ marginTop: ROW_GAP }}
          onClick={() => {
            next.current = rows[limit]?.id ?? null;
            setLimit(limit + MORE_ROWS);
          }}
        >
          {m.communityShowMore()}
        </Button>
      )}
    </section>
  );
}

function SharedRow({
  listing,
  added,
  blocked,
  own,
  newer,
  open,
  onOpen,
  onChanged,
}: {
  listing: Listing;
  added: boolean;
  blocked: boolean;
  own: boolean;
  newer: string | undefined;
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
  const { version } = newestListed(listing);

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
      {own ? (
        <PolicyLockedValue>{m.communityMine()}</PolicyLockedValue>
      ) : blocked ? (
        <PolicyLockedValue>{m.settingsPolicyBlocked()}</PolicyLockedValue>
      ) : added && newer !== undefined ? (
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
          blocked={blocked}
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
  blocked,
  onAgain,
}: {
  id: string;
  listing: Listing;
  blocked: boolean;
  /** Try again goes as it is pressed, so its focus needs another place. */
  onAgain: () => void;
}) {
  const [look, setLook] = useState<ListedLook | null>(null);
  const [asks, setAsks] = useState(0);
  const { version, commit } = newestListed(listing);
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
