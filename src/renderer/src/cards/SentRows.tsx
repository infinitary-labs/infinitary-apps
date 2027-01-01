import {
  fileSizeWords,
  type SentFile,
  type SentPictureOwner,
  type SentPictureRead,
  type SentPictures,
} from "@shared/attachments";
import * as m from "@shared/i18n/messages.generated";
import { viewableKindOf } from "@shared/viewableFiles";
import { useEffect, useRef, useState } from "react";
import { PictureViewer, type ViewerPicture } from "../design/cards/PictureViewer";
import { thisDesktop } from "../design/core/desktop";
import {
  CARD_FILE_WORDS,
  cardFileMissingWords,
  cardFileNotSavedWords,
  cardFileRevealedWords,
  cardFileSavedWords,
} from "./cardFileWords";
import { FileViewer } from "./FileViewer";
import "./sentRows.css";

/**
 * What the captain sent beside their words (docs/composer.md, "Pictures you
 * sent" and "Files you sent"): each picture small, read once it comes into
 * view and opened large in the picture viewer, and each file as a row with its
 * name and size, never the preview its reader got, which opens it on a press. One primitive
 * for the conversation, a card's thread, a past card and the Crewmate tab.
 */

/**
 * The pictures read so far, newest use last, so a picture shown again is not
 * read again. Only a read that answered is kept: a refused or failed one is
 * read again when its row comes back into view. The kept bytes stay under
 * `KEPT_BYTES`, the least recently shown dropped first, since a long
 * conversation may hold many pictures.
 */
const reads = new Map<string, { read: Promise<SentPictureRead | null>; bytes: number }>();
let keptBytes = 0;
/** About 48 MB of pictures, counted as the base64 text each read holds. */
export const KEPT_BYTES = 64 * 1024 * 1024;

export function readPicture(
  owner: SentPictureOwner,
  number: number,
): Promise<SentPictureRead | null> {
  const key = `${owner.kind}\n${owner.id}\n${number}`;
  const kept = reads.get(key);
  if (kept) {
    reads.delete(key);
    reads.set(key, kept);
    return kept.read;
  }
  const entry = { read: Promise.resolve<SentPictureRead | null>(null), bytes: 0 };
  entry.read = window.infinitary.conversation.sentPicture(owner, number).then(
    (read) => {
      if (reads.get(key) === entry && read.state === "ready") {
        entry.bytes = read.data.length;
        keptBytes += entry.bytes;
        dropOldest(key);
      }
      return read;
    },
    () => {
      if (reads.get(key) === entry) reads.delete(key);
      return null;
    },
  );
  reads.set(key, entry);
  return entry.read;
}

/** Drops the least recently shown reads until the kept bytes fit, never `keep`. */
function dropOldest(keep: string): void {
  for (const [key, entry] of reads) {
    if (keptBytes <= KEPT_BYTES) return;
    if (key === keep) continue;
    reads.delete(key);
    keptBytes -= entry.bytes;
  }
}

/** How many reads the window keeps now and their bytes, for a test of the bound. */
export function keptReads(): { count: number; bytes: number } {
  return { count: reads.size, bytes: keptBytes };
}

/**
 * How many times `element` has come into view, and whether it is in view
 * now; a window without the observer counts it seen once, at once, and in
 * view from then on.
 */
function useSeen(element: React.RefObject<HTMLElement | null>): { seen: number; inView: boolean } {
  const [seen, setSeen] = useState(0);
  const [inView, setInView] = useState(false);
  useEffect(() => {
    const target = element.current;
    if (!target) return;
    if (typeof IntersectionObserver === "undefined") {
      setSeen(1);
      setInView(true);
      return;
    }
    const observer = new IntersectionObserver((entries) => {
      const now = entries.some((entry) => entry.isIntersecting);
      setInView(now);
      if (now) setSeen((count) => count + 1);
    });
    observer.observe(target);
    return () => observer.disconnect();
  }, [element]);
  return { seen, inView };
}

type Shown = { state: "reading" } | { state: "ready"; src: string } | { state: "gone" };

export function SentPictureRow({ sent }: { sent: SentPictures }) {
  const row = useRef<HTMLDivElement>(null);
  const { seen, inView } = useSeen(row);
  const [shown, setShown] = useState<Shown[]>(() =>
    sent.pictures.map(() => ({ state: "reading" })),
  );
  // The picture open in the viewer, by its place in the order sent.
  const [open, setOpen] = useState<number | null>(null);
  const opener = useRef<HTMLButtonElement | null>(null);
  const { owner, pictures } = sent;
  const states = useRef(shown);
  states.current = shown;
  const showable = useRef(false);
  showable.current = inView || open !== null;

  // Each time the row comes into view, read every picture not read yet. Only
  // the computer's word that a copy is gone or changed draws it gone; a read
  // that failed leaves its tile unread, to be read again the next time.
  useEffect(() => {
    if (!seen) return;
    let live = true;
    pictures.forEach((_, index) => {
      if (states.current[index]?.state !== "reading") return;
      void readPicture(owner, index + 1).then((read) => {
        // A read that answers after its row left view keeps the tile unread.
        if (!live || !read || (read.state === "ready" && !showable.current)) return;
        setShown((now) =>
          now.map((was, at) =>
            at !== index
              ? was
              : read.state === "ready"
                ? { state: "ready", src: `data:${read.mimeType};base64,${read.data}` }
                : { state: "gone" },
          ),
        );
      });
    });
    return () => {
      live = false;
    };
  }, [seen, owner, pictures]);

  // A row out of view lets its pictures go, unless its viewer is open, so a
  // long history holds no more than the rows in view and the kept reads; it
  // reads them again, from the kept reads when they are there, on its return.
  useEffect(() => {
    if (inView || open !== null) return;
    setShown((now) =>
      now.some((one) => one.state === "ready")
        ? now.map((one) => (one.state === "ready" ? { state: "reading" } : one))
        : now,
    );
  }, [inView, open]);

  // The viewer pages the pictures whose copies are there, in the order sent,
  // and stays on the one shown as more of them arrive.
  const ready = shown.flatMap((one, index) =>
    one.state === "ready" ? [{ index, src: one.src }] : [],
  );
  const showing = open === null ? -1 : ready.findIndex((entry) => entry.index === open);
  const viewerPictures: ViewerPicture[] = ready.map(({ index, src }) => ({
    src,
    alt: nameOf(pictures[index]?.name),
    width: 0,
    height: 0,
  }));

  return (
    <div ref={row} className="fm-sent-pictures" data-sent-pictures="">
      {pictures.map((picture, index) => {
        const one = shown[index] ?? { state: "reading" };
        const name = nameOf(picture.name);
        if (one.state === "gone") {
          return (
            <div
              key={picture.id}
              className="fm-sent-gone"
              data-sent-picture-gone=""
              role="img"
              aria-label={`${name}. ${m.sentPictureGone()}`}
            >
              <span className="fm-sent-gone-name">{name}</span>
              <span className="fm-sent-gone-words">{m.sentPictureGone()}</span>
            </div>
          );
        }
        return (
          <button
            key={picture.id}
            type="button"
            className="fm-sent-picture"
            data-sent-picture={index + 1}
            aria-label={name}
            disabled={one.state !== "ready"}
            onClick={(event) => {
              opener.current = event.currentTarget;
              setOpen(index);
            }}
          >
            {one.state === "ready" ? <img src={one.src} alt="" /> : null}
          </button>
        );
      })}
      {showing >= 0 && (
        <PictureViewer
          // A picture that arrives while the viewer is open joins its pages
          // in the order sent, the one shown kept.
          key={ready.map((entry) => entry.index).join(",")}
          title={m.sentPicturesViewerTitle()}
          pictures={viewerPictures}
          index={showing}
          onIndex={(at) => {
            const shownNow = ready[at];
            if (shownNow) setOpen(shownNow.index);
          }}
          onClose={() => {
            setOpen(null);
            opener.current?.focus();
          }}
        />
      )}
    </div>
  );
}

function nameOf(name: string | undefined): string {
  return name?.trim() || m.sentPictureUnnamed();
}

export function SentFileRow({ files }: { files: readonly SentFile[] }) {
  return (
    <div className="fm-sent-files" data-sent-files="">
      {files.map((file, index) => (
        <SentFileItem
          // The same name may come twice; a line's files never reorder.
          // biome-ignore lint/suspicious/noArrayIndexKey: files keep their order
          key={index}
          file={file}
          place={index + 1}
        />
      ))}
    </div>
  );
}

/** What a row says of its file after a press; until one it says the size. */
type Told = { state: "saved"; savedAs: string; path: string } | { state: "words"; words: string };

/**
 * One sent file. One its record can open does what a card's file row does (docs/card-authoring.md,
 * "Files for the captain"), and a paired browser downloads it; any other is its name and size.
 */
function SentFileItem({ file, place }: { file: SentFile; place: number }) {
  const [told, setTold] = useState<Told | null>(null);
  const [busy, setBusy] = useState(false);
  const [saving, setSaving] = useState(false);
  const [viewing, setViewing] = useState<HTMLElement | null>(null);
  const name = file.pasted ? m.sentFilePasted() : file.name;
  const open = file.open;

  const say = (words: string) => setTold({ state: "words", words });

  const openSaved = async (savedAs: string) => {
    if (!open) return;
    const result = await window.infinitary.conversation.openSentFile(open.owner, open.number);
    if (result === "missing") say(cardFileMissingWords(savedAs));
    else if (result === "revealed") say(cardFileRevealedWords(savedAs));
    else if (result === "failed") say(CARD_FILE_WORDS.openFailed);
  };

  const save = async () => {
    if (!open) return null;
    setSaving(true);
    try {
      const saved = await window.infinitary.conversation.saveSentFile(open.owner, open.number);
      setTold({ state: "saved", savedAs: saved.savedAs, path: saved.path });
      return saved;
    } finally {
      setSaving(false);
    }
  };

  const act = async (work: () => Promise<void>, failure: string) => {
    setBusy(true);
    try {
      await work();
    } catch {
      say(failure);
    } finally {
      setBusy(false);
    }
  };

  const press = (opener: HTMLElement) => {
    if (!open || busy) return;
    if (told?.state === "saved" && told.path) {
      void act(() => openSaved(told.savedAs), CARD_FILE_WORDS.openFailed);
      return;
    }
    void act(async () => {
      const read = await window.infinitary.conversation.sentFile(open.owner, open.number, 0);
      if (read.state === "reference") return say(m.sentFileStays());
      if (read.state !== "ready") return say(m.sentPictureGone());
      // A paired browser has no file viewer, so there every kind is downloaded.
      if (!thisDesktop().inBrowser && viewableKindOf(file)) return setViewing(opener);
      // A browser downloads the file itself and has no saved copy to open: it answers no path.
      const saved = await save();
      if (saved?.path) await openSaved(saved.savedAs);
    }, cardFileNotSavedWords(name));
  };

  const state = saving ? CARD_FILE_WORDS.saving : told ? toldWords(told) : null;
  const content = (
    <>
      <span className="fm-sent-file-mark" aria-hidden="true" />
      <span className="fm-sent-file-words">
        <span className="fm-sent-file-name">{name}</span>
        {state === null ? (
          <span className="fm-sent-file-size">{fileSizeWords(file.bytes)}</span>
        ) : (
          <span className="fm-sent-file-state" aria-live="polite">
            {state}
          </span>
        )}
      </span>
    </>
  );
  if (!open) {
    return (
      <div className="fm-sent-file" data-sent-file={place}>
        {content}
      </div>
    );
  }
  return (
    <>
      <button
        type="button"
        className="fm-sent-file fm-sent-file-open"
        data-sent-file={place}
        aria-busy={busy}
        onClick={(event) => press(event.currentTarget)}
      >
        {content}
      </button>
      {viewing && (
        <FileViewer
          name={name}
          open={() => window.infinitary.conversation.viewSentFile(open.owner, open.number)}
          saving={saving}
          saveLine={told ? toldWords(told) : undefined}
          onSave={() => {
            if (!busy) void act(async () => void (await save()), cardFileNotSavedWords(name));
          }}
          onClose={() => {
            setViewing(null);
            viewing.focus();
          }}
        />
      )}
    </>
  );
}

function toldWords(told: Told): string {
  return told.state === "saved" ? cardFileSavedWords(told.savedAs) : told.words;
}

/** Both rows under a captain's words, when they sent anything beside them. */
export function SentRows({
  sent,
  files,
}: {
  sent?: SentPictures | undefined;
  files?: readonly SentFile[] | undefined;
}) {
  if (!sent && !files?.length) return null;
  return (
    <>
      {sent && <SentPictureRow sent={sent} />}
      {files?.length ? <SentFileRow files={files} /> : null}
    </>
  );
}
