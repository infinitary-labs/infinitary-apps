import * as m from "@shared/i18n/messages.generated";
import type React from "react";
import { type CSSProperties, useLayoutEffect, useRef, useState } from "react";
import { useCommandKeys } from "../app/keyHints";
import { useCardFindField } from "../design/cards/CardFind";
import { CardCorner } from "../design/cards/CardSize";
import { PHONE_EDGE_TO_EDGE, PHONE_WHOLE, usePhoneCard } from "../design/cards/phoneCard";
import { ICON_BUTTON_SIZE } from "../design/core/IconButton";
import { CardCount } from "../phone/PhonePager";
import { useAsStood } from "./asStood";
import { byKey, turnIcon } from "./CardThread";
import { threadCountWords } from "./threadWords";

/**
 * The back of a phone's card, its thread (docs/browser-door.md, "On a phone's
 * screen"), as the iPhone app's `PhoneCardPane` draws it: Card, which turns it
 * back, the thread's count and the card's corner; its title in one quiet line;
 * the messages; and at its foot the same reply box and choices. One scroller
 * holds it all, as its face's does, and its foot stays when the bars step aside.
 */
export function CardBack({
  cardId,
  away,
  onCard,
  foot,
  style,
  ...drawn
}: {
  cardId: string;
  title: string;
  /** How many messages the thread holds. */
  count: number;
  /** The card was revised while this side showed. */
  updated?: boolean;
  /** It is turning to the card's face, which takes the keys and the focus already. */
  away: boolean;
  /** Turns the card to its face; `byKey` when a key pressed it. */
  onCard: (byKey: boolean) => void;
  /** The reply box and the card's choices; none on a past card. */
  foot?: React.ReactNode;
  style?: CSSProperties;
  /** The messages, given the scroller they stand in. */
  children: (scroller: React.RefObject<HTMLDivElement | null>) => React.ReactNode;
}) {
  const { title, count, updated, children } = useAsStood(drawn, drawn.count > 0);
  const scroller = useRef<HTMLDivElement>(null);
  // The messages place themselves in their scroller as they are first drawn, and a parent's ref
  // is set only after its children's effects ran, so they come one pass later, before the paint.
  const [scrolls, setScrolls] = useState(false);
  useLayoutEffect(() => setScrolls(true), []);
  const pane = usePhoneCard(true, foot !== undefined);
  const find = useCardFindField();
  const keys = useCommandKeys("cards.thread");
  return (
    <section
      data-card-back={cardId}
      data-card-middle=""
      aria-label={title}
      inert={away}
      style={{ display: "flex", flexDirection: "column", minWidth: 0, minHeight: 0, ...style }}
    >
      <div
        ref={scroller}
        data-card-body={away ? undefined : ""}
        data-card-whole=""
        onScroll={(event) =>
          event.currentTarget.toggleAttribute(
            "data-card-scrolled",
            event.currentTarget.scrollTop > 0,
          )
        }
        style={PHONE_WHOLE}
      >
        <div
          aria-hidden="true"
          data-card-room="top"
          style={{ height: "var(--bars-room-top, 0px)" }}
        />
        <div
          ref={pane.head}
          data-card-head=""
          style={{
            ...PHONE_EDGE_TO_EDGE,
            position: pane.headStays ? "sticky" : "relative",
            top: pane.headStays ? "var(--head-stands, 0px)" : undefined,
            zIndex: 2,
            background: "var(--acrylic-bg)",
          }}
        >
          <div
            data-card-head-line=""
            style={{
              display: "flex",
              alignItems: "center",
              gap: "var(--space-2)",
              minHeight: ICON_BUTTON_SIZE,
              padding: "10px 12px 0 12px",
            }}
          >
            <button
              type="button"
              data-thread-collapse=""
              data-card-turn-back=""
              aria-keyshortcuts={keys["aria-keyshortcuts"]}
              onClick={(event) => onCard(byKey(event))}
            >
              {turnIcon}
              {m.cardThreadCard()}
              {updated && (
                <span data-card-back-updated="">
                  <i aria-hidden="true" />
                  {m.cardThreadCardUpdated()}
                </span>
              )}
            </button>
            <span style={{ display: "flex", flex: 1, alignItems: "center", minWidth: 0 }}>
              {find}
            </span>
            {!find && (
              <span data-card-back-count="" style={{ fontSize: "var(--text-sm)", flex: "none" }}>
                {threadCountWords(count)}
              </span>
            )}
            <CardCount />
            <CardCorner />
          </div>
          <div data-card-back-title="">{title}</div>
        </div>
        <div data-card-back-thread="">{scrolls && children(scroller)}</div>
        <div aria-hidden="true" style={{ flex: "1 0 12px" }} />
        {foot !== undefined && (
          <div
            ref={pane.foot}
            data-card-foot=""
            data-card-foot-holds=""
            style={{
              ...PHONE_EDGE_TO_EDGE,
              position: "sticky",
              zIndex: 1,
              background: "var(--acrylic-bg)",
              borderTop: "1px solid var(--line-1)",
            }}
          >
            {foot}
          </div>
        )}
        <div
          aria-hidden="true"
          data-card-room="foot"
          style={{ height: "var(--bars-room-foot, 0px)" }}
        />
      </div>
    </section>
  );
}
