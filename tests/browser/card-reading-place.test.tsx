import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, expect, test } from "vitest";
import { holdReadingAnchor } from "../../src/renderer/src/cards/cardMaximize";
import { useCardReadingPlace } from "../../src/renderer/src/cards/cardReadingPlace";

/**
 * A live card's reading place across the stage's copies of it (INF-513,
 * INF-2043), measured by Chromium's own scrolling: a scroller cuts its
 * offset short when its room shrinks, and says so with a scroll event.
 *
 * Paging from card A to card B retires A's drawing and prepares a fresh,
 * unseen copy of A as B's successor; paging back promotes that copy in
 * place. The stage prepares it bare - no head, title, field or buttons - so
 * its body is taller and has less room to scroll than the shown card's
 * (`bare` in `StackedCard`). The numbers are the alpha's failing card in
 * tests/e2e/card-reading-place.spec.ts on Linux: a body whose words scroll
 * 804 px, 259 px tall when shown and 454 px when prepared.
 */

const WORDS = 804;
const SHOWN = 259;
const PREPARED = 454;
/** Where the captain left the card: the shown card holds it, the prepared copy cannot. */
const PLACE = 400;

/**
 * A copy's role on the stage, as `EntrySurface` hands it to `StackedCard`:
 * only the shown copy is `active`, and only the prepared one is `bare`; a
 * leaving drawing keeps its look.
 */
type Drawing = { id: string; shown: boolean; bare: boolean; settles?: boolean };

/** What the body holds: plain words, or a frame that says when it has drawn. */
type Content = { words: number; drawn?: boolean };

/** A card body as `StackedCard` draws it: its words, which its frame sizes, in a scroller. */
function Body({ id, shown, bare, settles, words, drawn }: Drawing & Content) {
  const ref = useCardReadingPlace(id, shown, settles);
  return (
    <div
      ref={ref}
      data-reading-body=""
      // The mark `ResponseCard` keeps on a scrolled body.
      onScroll={(event) =>
        event.currentTarget.toggleAttribute("data-card-scrolled", event.currentTarget.scrollTop > 0)
      }
      style={{ height: bare ? PREPARED : SHOWN, overflowY: "auto" }}
    >
      {drawn === undefined ? (
        <div style={{ height: words }} />
      ) : (
        <iframe
          title="Card body"
          sandbox=""
          scrolling="no"
          data-frame-drawn={drawn ? "" : undefined}
          style={{ display: "block", border: 0, width: "100%", height: words }}
        />
      )}
    </div>
  );
}

/** One mount of a card's drawing on the stage. */
class Copy {
  private readonly host = document.createElement("div");
  private readonly root: Root;
  constructor(private readonly drawing: Drawing) {
    document.body.append(this.host);
    this.root = createRoot(this.host);
  }
  /** Commits `drawing` at once, as the stage's own render does, its refs included. */
  draw({ words, drawn, ...changes }: Partial<Drawing> & Content): this {
    Object.assign(this.drawing, changes);
    flushSync(() => this.root.render(<Body {...this.drawing} words={words} drawn={drawn} />));
    return this;
  }
  get body(): HTMLDivElement {
    return this.host.querySelector("[data-reading-body]") as HTMLDivElement;
  }
  retire(): void {
    this.root.unmount();
    this.host.remove();
  }
}

const copies: Copy[] = [];
const copy = (drawing: Drawing) => {
  const made = new Copy(drawing);
  copies.push(made);
  return made;
};
afterEach(() => {
  for (const made of copies.splice(0)) made.retire();
});

/** Lets Chromium run its rendering steps: resize observations and scroll events. */
async function frames(count = 3): Promise<void> {
  for (let i = 0; i < count; i++) await new Promise((done) => requestAnimationFrame(done));
}

async function readAndPageAway(id: string, place: number): Promise<void> {
  const first = copy({ id, shown: true, bare: false }).draw({ words: WORDS });
  await frames();
  first.body.scrollTop = place;
  await frames();
  expect(first.body.scrollTop).toBe(place);
  // It stays as the leaving drawing until it fades, then leaves the stage.
  first.draw({ shown: false, words: WORDS });
  await frames();
  first.retire();
}

/** The next visit to card `id`: a fresh shown copy, wherever its saved place puts it. */
async function nextVisit(id: string): Promise<number> {
  const again = copy({ id, shown: true, bare: false }).draw({ words: WORDS });
  await frames();
  return again.body.scrollTop;
}

test("a card prepared unseen comes back to its reading place when it is shown", async () => {
  const id = "read-prepared";
  await readAndPageAway(id, PLACE);
  // B's successor: a fresh copy of A, its frame still at its floor.
  const prepared = copy({ id, shown: false, bare: true }).draw({ words: 86 });
  await frames();
  prepared.draw({ words: WORDS });
  await frames();
  // The prepared copy cannot hold the place.
  expect(prepared.body.scrollTop).toBe(WORDS - PREPARED);
  // Previous card: the prepared copy is promoted in place.
  prepared.draw({ shown: true, bare: false, words: WORDS });
  await frames();
  expect(prepared.body.scrollTop).toBe(PLACE);
  prepared.retire();
  expect(await nextVisit(id)).toBe(PLACE);
});

test("a prepared copy whose frame first reports a taller body keeps the place it cannot hold", async () => {
  const id = "read-prepared-taller";
  await readAndPageAway(id, PLACE);
  const prepared = copy({ id, shown: false, bare: true }).draw({ words: 86 });
  await frames();
  // The frame's first height, measured while it was briefly at another
  // width (drawnAtWidth.ts), gives the prepared copy room for the place.
  prepared.draw({ words: WORDS + 60 });
  await frames();
  expect(prepared.body.scrollTop).toBe(PLACE);
  // Its final height cuts the prepared copy's offset short.
  prepared.draw({ words: WORDS });
  await frames();
  expect(prepared.body.scrollTop).toBe(WORDS - PREPARED);
  prepared.draw({ shown: true, bare: false, words: WORDS });
  await frames();
  expect(prepared.body.scrollTop).toBe(PLACE);
  prepared.retire();
  expect(await nextVisit(id)).toBe(PLACE);
});

test("the captain's own scroll on the promoted card becomes its reading place", async () => {
  const id = "read-promoted-scroll";
  await readAndPageAway(id, PLACE);
  const prepared = copy({ id, shown: false, bare: true }).draw({ words: WORDS });
  await frames();
  prepared.draw({ shown: true, bare: false, words: WORDS });
  await frames();
  expect(prepared.body.scrollTop).toBe(PLACE);
  prepared.body.scrollTop = 120;
  await frames();
  prepared.draw({ shown: false, words: WORDS });
  await frames();
  prepared.retire();
  expect(await nextVisit(id)).toBe(120);
});

/** A card whose words now scroll less far than the place the captain left: its details closed again. */
const SHORTER = 500;

async function backOnShorterCard(id: string): Promise<Copy> {
  await readAndPageAway(id, PLACE);
  const again = copy({ id, shown: true, bare: false }).draw({ words: SHORTER });
  await frames();
  expect(again.body.scrollTop).toBe(SHORTER - SHOWN);
  return again;
}

// Issue #790: a place the card can no longer reach pulled every scroll back to the bottom.
test("a scroll that sends no wheel or key to a shorter card's body stays where it went", async () => {
  const id = "read-shorter-scroll";
  const again = await backOnShorterCard(id);
  // As a wheel over the card's frame, a scrollbar drag or a key on the card moves it.
  again.body.scrollTop = 100;
  await frames();
  expect(again.body.scrollTop).toBe(100);
  again.retire();
  expect(await nextVisit(id)).toBe(100);
});

// Issue #790: Home takes the body's scrolled mark off, a change the card answered by jumping back.
test("a jump to the top of a shorter card stays at the top", async () => {
  const again = await backOnShorterCard("read-shorter-home");
  again.body.scrollTo({ top: 0 });
  await frames();
  expect(again.body.scrollTop).toBe(0);
});

// Issue #790: details closed again on return, then opened, moved the captain.
test("a shorter card that has drawn gives up the place it cannot reach", async () => {
  const id = "read-shorter-drawn";
  await readAndPageAway(id, PLACE);
  const again = copy({ id, shown: true, bare: false, settles: true });
  again.draw({ words: 86, drawn: false });
  await frames();
  again.draw({ words: SHORTER, drawn: true });
  await frames();
  expect(again.body.scrollTop).toBe(SHORTER - SHOWN);
  again.draw({ words: WORDS, drawn: true });
  await frames();
  expect(again.body.scrollTop).toBe(SHORTER - SHOWN);
});

// INF-513: a frame still at its floor is not the card's height.
test("a card whose frame has not drawn keeps waiting for its place", async () => {
  const id = "read-undrawn";
  await readAndPageAway(id, PLACE);
  const again = copy({ id, shown: true, bare: false, settles: true });
  again.draw({ words: 86, drawn: false });
  await frames();
  again.draw({ words: SHORTER, drawn: false });
  await frames();
  again.draw({ words: WORDS, drawn: true });
  await frames();
  expect(again.body.scrollTop).toBe(PLACE);
});

// Issue #790: after a change of size, a scroll over the card's frame was undone by the next reflow.
test("a scroll with no wheel or key ends the hold a change of size puts on the place", async () => {
  const again = copy({ id: "read-sized", shown: true, bare: false }).draw({ words: WORDS });
  const release = holdReadingAnchor(again.body, { at: "end" });
  await frames();
  again.body.scrollTop = 100;
  await frames();
  again.draw({ words: WORDS + 200 });
  await frames();
  expect(again.body.scrollTop).toBe(100);
  release();
});

// Issue #790: the stage draws the previous card before it is shown, details closed.
test("a shorter card promoted already drawn gives up the place it cannot reach", async () => {
  const id = "read-shorter-promoted";
  await readAndPageAway(id, PLACE);
  const prepared = copy({ id, shown: false, bare: true, settles: true });
  prepared.draw({ words: SHORTER, drawn: true });
  await frames();
  prepared.draw({ shown: true, bare: false, words: SHORTER, drawn: true });
  await frames();
  prepared.draw({ words: WORDS, drawn: true });
  await frames();
  expect(prepared.body.scrollTop).toBe(SHORTER - SHOWN);
});

// Issue #790: the reflow at a wider width pulled a reader back up from the end.
test("a scroll down to the end ends the hold before a shorter reflow", async () => {
  const again = copy({ id: "read-sized-end", shown: true, bare: false }).draw({ words: WORDS });
  const release = holdReadingAnchor(again.body, { at: "fraction", fraction: 0 });
  await frames();
  again.body.scrollTop = WORDS - SHOWN;
  await frames();
  again.draw({ words: SHORTER });
  await frames();
  expect(again.body.scrollTop).toBe(SHORTER - SHOWN);
  release();
});
