import { SRCDOC_FRAME_CSP } from "@shared/plugins/containment";
import { buildFrameDocument } from "@shared/plugins/frameDocument";
import { expect, test } from "vitest";
import { commands } from "vitest/browser";
import {
  buildPrototypeSrcdoc,
  cardBodyMarkup,
  cardStylesheet,
  INSET_SPACER,
} from "../../src/renderer/src/cards/prototypeSrcdoc";
import { sharePreviewPage } from "../../src/renderer/src/cards/share/previewPage";
import { frameStylesheet } from "../../src/renderer/src/plugins/frames/frameStylesheet";

/**
 * Issue #1389, part 1: a long card reads like a report. An h1, h2 or h3 after
 * earlier content starts a section under space and a hairline as wide as the
 * card, an h4 or h5 a subsection under space alone, and nothing else moves.
 * Measured in the real card document, in a sandboxed frame.
 */

const FRAME = "section-rhythm-card";
/** --space-5 over the line, --space-4 under it, --space-2 from a heading to its own text. */
const OVER = 24;
const UNDER = 16;
const OWN = 8;

const SECTION = { over: OVER, line: 1, under: UNDER };
const SUBSECTION = { over: UNDER, line: 0, under: 0 };
const NONE = { over: OWN, line: 0, under: 0 };
const FIRST = { over: null, line: 0, under: 0 };

function inFrame<T, A>(read: (argument: A) => T, argument: A): Promise<Awaited<T>> {
  return commands.evaluateInFrame(FRAME, read.toString(), argument) as Promise<Awaited<T>>;
}

async function drawn(srcdoc: string, width = 520): Promise<void> {
  const frame = document.createElement("iframe");
  frame.name = FRAME;
  frame.setAttribute("sandbox", "allow-scripts");
  frame.style.cssText = `width:${width}px;height:2000px;border:0`;
  const loaded = new Promise((done) => frame.addEventListener("load", done, { once: true }));
  frame.srcdoc = srcdoc;
  document.body.replaceChildren(frame);
  await loaded;
  await inFrame(() => document.fonts.ready.then(() => true), null);
}

const card = (body: string, width?: number, marks: number[] = []) =>
  drawn(buildPrototypeSrcdoc(body, "dark", marks), width);

/** The space over an element's box, its line and the space under the line, by id. */
const rhythm = (id: string) =>
  inFrame((target) => {
    const element = document.getElementById(target) as HTMLElement;
    const style = getComputedStyle(element);
    const seen = (each: Element | null): each is HTMLElement =>
      each instanceof HTMLElement && each.offsetHeight > 0 && !each.hasAttribute("data-inf-inset");
    let before: Element | null = element;
    // A section's first part stands under what comes before the section.
    while (before && before !== document.body && !seen(before.previousElementSibling))
      before = before.parentElement;
    let above = before === document.body ? null : before?.previousElementSibling;
    // What a section ends in, not the section's own box, whose last margin runs through it.
    while (above?.matches("section") && above.lastElementChild) above = above.lastElementChild;
    return {
      over: above
        ? Math.round(element.getBoundingClientRect().top - above.getBoundingClientRect().bottom)
        : null,
      line: Number.parseFloat(style.borderTopWidth),
      under: Number.parseFloat(style.paddingTop),
    };
  }, id);

const box = (selector: string) =>
  inFrame((target) => {
    const { left, right, top, bottom, width } = (
      document.querySelector(target) as Element
    ).getBoundingClientRect();
    return { left, right, top, bottom, width };
  }, selector);

const PLAN = `
<h2 id="title">Move saved drafts to the home computer</h2>
<p id="lead">You asked on Tuesday for drafts that follow you. I recommend keeping them on the home computer.</p>
<h2 id="why">Why this is needed</h2>
<p id="why-text">A draft written on one computer is missing on the next.</p>
<ul><li>Two people lost a reply this month.</li><li>Nothing says where a draft is kept.</li></ul>
<h3 id="options">What I compared</h3>
<table><tr><th>Choice</th><th>Cost</th></tr><tr><td>Home computer</td><td>Small</td></tr></table>
<h4 id="sub">Kept on each computer</h4>
<p>Simple, and the drafts still part ways.</p>
<h5 id="small">Size</h5>
<p>Under a day.</p>
<h6 id="label">Note</h6>
<p>Both need the same store.</p>
<hr id="rule">
<p id="after-rule">Nothing is sent before you choose.</p>
<hr id="ruled">
<h2 id="after-hr">What happens next</h2>
<h3 id="stacked">First step</h3>
<p>The store moves first.</p>
<details open><summary>Steps</summary><p>One.</p><h3 id="folded">In the fold</h3><p>Two.</p></details>
<div class="inf-panel"><p>Kept.</p><h3 id="panel">In the panel</h3></div>
<fieldset><legend>Where?</legend><p>Pick one.</p><h3 id="asked">In the question</h3></fieldset>
<div class="inf-row"><p>Row.</p><h3 id="row">In a row</h3></div>
<div class="inf-grid"><p>Grid.</p><h3 id="grid">In a grid</h3></div>`;

test("a long plan parts its sections by space and one line, and its subsections by space alone", async () => {
  await card(PLAN);
  expect(await rhythm("title")).toEqual(FIRST);
  for (const id of ["why", "options"]) expect(await rhythm(id), id).toEqual(SECTION);
  for (const id of ["sub", "small"]) expect(await rhythm(id), id).toEqual(SUBSECTION);
  expect(await rhythm("label")).toEqual(NONE);
  // A heading stays with its own text.
  expect((await box("#why-text")).top - (await box("#why")).bottom).toBeCloseTo(OWN, 0);
  // A rule is the same line, and one under it is not drawn twice.
  expect(await rhythm("rule")).toEqual({ over: OVER, line: 1, under: 0 });
  expect((await box("#after-rule")).top - (await box("#rule")).bottom).toBeCloseTo(UNDER, 0);
  expect(await rhythm("after-hr")).toEqual({ over: UNDER, line: 0, under: 0 });
  // A heading directly under another stays with it.
  expect(await rhythm("stacked")).toEqual(NONE);
  // A heading in a box of its own keeps the box's layout.
  for (const id of ["folded", "panel", "asked", "row", "grid"])
    expect(await rhythm(id), id).toMatchObject({ line: 0, under: 0 });
  expect((await rhythm("folded")).over).toBe(OWN);
});

test("the line spans the card while the heading's words keep the 66 character measure", async () => {
  const long = "A heading long enough to need a second line at the measure ".repeat(3);
  await card(`<p id="lead">Lead.</p><h2 id="wide">${long}</h2><p>Text.</p>`, 1000);
  const read = () =>
    inFrame(() => {
      const heading = document.getElementById("wide") as HTMLElement;
      const words = document.createRange();
      words.selectNodeContents(heading);
      const probe = document.createElement("div");
      probe.style.cssText = `width:66ch;font:${getComputedStyle(heading).font};letter-spacing:normal`;
      document.body.append(probe);
      const measure = probe.getBoundingClientRect().width;
      probe.remove();
      const body = getComputedStyle(document.body);
      return {
        line: heading.getBoundingClientRect().width,
        words: words.getBoundingClientRect().width,
        measure,
        content:
          document.body.clientWidth -
          Number.parseFloat(body.paddingLeft) -
          Number.parseFloat(body.paddingRight),
      };
    }, null);
  const stage = await read();
  expect(stage.line).toBeCloseTo(stage.content, 0);
  expect(stage.words).toBeLessThanOrEqual(stage.measure + 1);
  expect(stage.content).toBeGreaterThan(stage.measure);

  // Maximized, the body is the reading column and the line spans it.
  await inFrame(() => document.documentElement.setAttribute("data-inf-maximized", "reading"), null);
  const maximized = await read();
  expect(maximized.line).toBeCloseTo(maximized.content, 0);
  expect(await rhythm("wide")).toEqual(SECTION);
});

test("wrapped sections part as plain ones do, by one line each", async () => {
  await card(`<p>Two ideas need your pick.</p>
    <section><h3 id="one">First idea</h3><p>Text.</p><h3 id="inner">Its cost</h3><p>Small.</p></section>
    <section><h3 id="two">Second idea</h3><p>Text.</p></section>
    <section id="bare"><p>No heading here.</p></section>
    <section class="inf-panel"><h3 id="boxed">Boxed</h3></section>`);
  for (const id of ["one", "inner", "two", "bare"]) expect(await rhythm(id), id).toEqual(SECTION);
  expect(await rhythm("boxed")).toMatchObject({ line: 0, under: 0 });

  await card(`<section><h2 id="first">Opens the card</h2><p>Text.</p></section>`);
  expect(await rhythm("first")).toEqual(FIRST);
});

/** The merge card the app writes (`tieredPresentationCardBody`), its views in sections under Before and after. */
const MERGE = `<h3 id="why">Why</h3>
<p>Long cards were hard to scan.</p>
<h3 id="changed">What changed</h3>
<ul><li>Sections part by space and a line.</li></ul>
<h3 id="views">Before and after</h3>
<p><strong>Before:</strong> One gap everywhere.</p>
<p><strong>After:</strong> Sections stand apart.</p>
<section id="view-one"><p>The plan card</p><table style="table-layout:fixed"><tr><td>Before</td><td>After</td></tr></table></section>
<section id="view-two"><p>The merge card</p><table style="table-layout:fixed"><tr><td>Before</td><td>After</td></tr></table></section>
<h3 id="checked">Checked</h3>
<p>Measured in the card's own page.</p>
<details><summary>Not done</summary><p>Parts 2 to 5.</p></details>`;

test("a generated merge card parts its h3 sections, clear of the risk chart, and its views by space alone", async () => {
  await drawn(buildPrototypeSrcdoc(INSET_SPACER + MERGE, "dark"), 560);
  await inFrame(() => {
    document.documentElement.style.setProperty("--inf-inset-width", "200px");
    document.documentElement.style.setProperty("--inf-inset-height", "90px");
  }, null);
  expect(await rhythm("why")).toEqual(FIRST);
  for (const id of ["changed", "checked"]) expect(await rhythm(id), id).toEqual(SECTION);
  expect(await rhythm("views")).toMatchObject({ line: 1, under: UNDER });
  expect(await rhythm("view-one")).toEqual(NONE);
  expect(await rhythm("view-two")).toEqual(SUBSECTION);
  const chart = await box("[data-inf-inset]");
  const beside = await box("#changed");
  expect(beside.top).toBeLessThan(chart.bottom);
  expect(beside.right).toBeLessThanOrEqual(chart.left + 1);
  const below = await box("#views");
  expect(below.top).toBeGreaterThanOrEqual(chart.bottom);
  expect(below.right).toBeGreaterThan(chart.left);

  // The host's own summary of what changed since is content, so Why starts a section under it.
  await card(
    `<section class="inf-since-seen"><h6>You approved an earlier version</h6><p>One fix since.</p></section>${MERGE}`,
  );
  expect(await rhythm("why")).toEqual(SECTION);
});

test("change bars and hidden parts start no section", async () => {
  const body = `<p hidden>Not shown.</p><h2 id="first">First</h2><p>New words.</p><h2 id="next">Next</h2><p>Text.</p>`;
  const marks = [body.indexOf("<p>New")];
  expect(cardBodyMarkup(body, marks).marked).toBe(true);
  await card(body, 520, marks);
  expect(await rhythm("first")).toEqual(FIRST);
  expect(await rhythm("next")).toEqual(SECTION);
});

test("a shared report keeps its section line and a styled revision keeps its own layout", async () => {
  const report = `<p>One draft is ready to move.</p><h2 id="next">Where the draft goes</h2><p>Keep it on the home computer.</p>`;
  await drawn(buildPrototypeSrcdoc(report, "dark", [], "", true));
  expect.soft(await rhythm("next"), "ordinary shared report").toEqual(SECTION);

  const preview = `<style>p { font-size: 14px; }</style>${report}`;
  const marks = [preview.indexOf("<p>One draft")];
  await card(preview, 520, marks);
  expect.soft(await rhythm("next"), "marked styled preview").toEqual(NONE);

  const copy = {
    title: "Draft storage",
    html: cardBodyMarkup(`${report}
      <section><h3 id="wrapped-copy">How to open the draft</h3><p>Open it on either computer.</p></section>
      <section id="unheaded-copy"><p>The draft stays private.</p></section>`).html,
  };
  const drawCopy = (html: string) =>
    drawn(
      buildFrameDocument({ csp: SRCDOC_FRAME_CSP, theme: "dark", style: cardStylesheet(), html }),
    );
  await drawCopy(copy.html);
  const headings = ["next", "wrapped-copy", "unheaded-copy"];
  const linkedRhythm = await Promise.all(headings.map(rhythm));
  expect(linkedRhythm).toEqual([SECTION, SECTION, SUBSECTION]);
  await drawCopy(sharePreviewPage(copy));
  expect(await Promise.all(headings.map(rhythm)), "Share preview and the same copy").toEqual(
    linkedRhythm,
  );
});

test("hidden parts do not break a rule or start an opening section", async () => {
  await card(`<p>Library hours change on Friday.</p><hr id="rule"><p hidden>Staff notes.</p>
    <h2 id="after-rule">Friday hours</h2><p>Open until four.</p>
    <section><p hidden>Staff notes.</p><h3 id="wrapped">Weekend hours</h3><p>Open from ten to two.</p></section>`);
  expect(await rhythm("rule")).toMatchObject({ line: 1 });
  expect
    .soft(await rhythm("after-rule"), "heading after the explicit rule")
    .toMatchObject({ line: 0, under: 0 });
  expect
    .soft(await rhythm("wrapped"), "first visible heading in a later section")
    .toMatchObject({ line: 1, under: UNDER });

  await card(`<section> </section><section hidden><p>Staff notes.</p></section>
    <section><p hidden>Staff notes.</p></section><section id="opening"><p>The reading room opens at ten.</p></section>`);
  expect(await rhythm("opening")).toMatchObject({ line: 0, under: 0 });

  await card(`<section><p>Library hours change on Friday.</p><hr id="closing-rule"></section>
    <h2 id="direct-after-wrapper">Friday hours</h2><p>Open until four.</p>
    <article><p>Weekend hours differ.</p><hr id="article-rule"></article>
    <section><h2 id="wrapped-after-wrapper">Weekend hours</h2><p>Open until two.</p></section>`);
  for (const id of ["closing-rule", "article-rule"])
    expect(await rhythm(id), id).toMatchObject({ line: 1 });
  for (const id of ["direct-after-wrapper", "wrapped-after-wrapper"])
    expect.soft(await rhythm(id), id).toMatchObject({ line: 0, under: 0 });

  await card(`<section><p>The reading room is open until two.</p></section>
    <article id="starts-with-rule"><hr id="opening-rule"><p>Ask at the desk about holiday hours.</p></article>`);
  expect(await rhythm("opening-rule")).toMatchObject({ line: 1 });
  expect(await rhythm("starts-with-rule")).toMatchObject({ line: 0, under: 0 });
});

test("an author's own style wins, and a preview keeps its author's layout", async () => {
  await card(
    `<p>Lead.</p><h2 id="own" style="margin-top:3px;border-top:0;padding-top:2px">Own</h2><p>Text.</p>`,
  );
  expect(await rhythm("own")).toEqual({ over: OWN, line: 0, under: 2 });
  for (const part of ["<style>.x{color:red}</style>", "<canvas></canvas>"]) {
    await card(`<p>Lead.</p><h2 id="preview">Screen</h2><hr id="ruled"><p>Text.</p>${part}`);
    expect(await rhythm("preview"), part).toEqual(NONE);
  }
});

test("right-to-left cards keep the line and mirror the room after the words", async () => {
  await card(`<p>Lead.</p><h2 id="next">Next</h2><p>Text.</p>`, 1000);
  await inFrame(() => document.documentElement.setAttribute("dir", "rtl"), null);
  expect(await rhythm("next")).toEqual(SECTION);
  const padding = await inFrame(() => {
    const style = getComputedStyle(document.getElementById("next") as Element);
    return {
      left: Number.parseFloat(style.paddingLeft),
      right: Number.parseFloat(style.paddingRight),
    };
  }, null);
  expect(padding.left).toBeGreaterThan(0);
  expect(padding.right).toBe(0);
});

test("a side panel's headings are unchanged", async () => {
  await drawn(
    buildFrameDocument({
      csp: SRCDOC_FRAME_CSP,
      theme: "dark",
      style: frameStylesheet(),
      html: `<p>Lead.</p><h2 id="two">Two</h2><p>Text.</p><h3 id="three">Three</h3><p>Text.</p><h4 id="four">Four</h4>`,
    }),
  );
  for (const id of ["two", "three", "four"]) expect(await rhythm(id), id).toEqual(NONE);
});
