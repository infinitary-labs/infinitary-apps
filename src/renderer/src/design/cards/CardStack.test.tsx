import * as m from "@shared/i18n/messages.generated";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { CardStack } from "./CardStack";

// INF-8231 gap 6, the captain's pick "Change the code: the Mac stops after one pass too", as the
// phone's "N new" goes away once it has shown each new card (docs/ios.md, INF-7399).
describe('the pager\'s "N new" badge', () => {
  const pager = (props: Parameters<typeof CardStack>[0]) =>
    renderToStaticMarkup(<CardStack count={4} index={3} onNew={() => {}} {...props} />);

  it("presses while a new card besides the shown one is left to show", () => {
    const html = pager({ unreadBefore: 3, unreadCurrent: true, newLeft: true });
    expect(html).toContain("data-card-new");
    expect(html).toContain(m.uiCardStackNew({ count: 4 }));
  });

  it("goes away once each new card besides the shown one was shown, keeping the arrow's dot", () => {
    const html = pager({ unreadBefore: 3, unreadCurrent: true, newLeft: false });
    expect(html).not.toContain("data-card-new");
    expect(html).not.toContain(m.uiCardStackNew({ count: 4 }));
    expect(html).toContain('data-unread-dot="before"');
  });

  it("still counts the shown card alone while its sighting is unconfirmed", () => {
    const html = pager({ unreadCurrent: true, newLeft: false });
    expect(html).not.toContain("data-card-new");
    expect(html).toContain(m.uiCardStackNew({ count: 1 }));
  });
});

// The list view's bug: "1 new" looked like a button, yet a press opened nothing. The
// resting list shows no card, so its badge presses for every new card.
describe('the resting list\'s "N new" badge', () => {
  const list = (props: Parameters<typeof CardStack>[0]) =>
    renderToStaticMarkup(
      <CardStack count={2} index={1} onNew={() => {}} listing resting {...props} />,
    );

  it("presses when the lit row is the only new card", () => {
    const html = list({ unreadCurrent: true, newLeft: true });
    expect(html).toContain("data-card-new");
    expect(html).toContain(m.uiCardStackNew({ count: 1 }));
  });

  it("presses when a row besides the lit one is new", () => {
    const html = list({ index: 0, unreadAfter: 1, newLeft: true });
    expect(html).toContain("data-card-new");
    expect(html).toContain(m.uiCardStackNew({ count: 1 }));
  });
});

// The fix covers only the resting list: under the conversation, which also
// draws the count of cards, "N new" stays the plain count it was before.
describe('the conversation\'s "N new" badge', () => {
  const conversation = (props: Parameters<typeof CardStack>[0]) =>
    renderToStaticMarkup(<CardStack count={2} index={0} onNew={() => {}} listing {...props} />);

  it("counts the card behind the conversation when it is the only new one", () => {
    const html = conversation({ unreadCurrent: true, newLeft: false });
    expect(html).not.toContain("data-card-new");
    expect(html).toContain(m.uiCardStackNew({ count: 1 }));
  });

  it("counts, without pressing, while another new card is left", () => {
    const html = conversation({ unreadAfter: 1, newLeft: true });
    expect(html).not.toContain("data-card-new");
    expect(html).toContain(m.uiCardStackNew({ count: 1 }));
  });
});
