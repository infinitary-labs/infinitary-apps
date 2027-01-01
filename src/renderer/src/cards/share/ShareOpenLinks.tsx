import type { CardLinkView } from "@shared/cardLinks";
import { formatDate } from "@shared/i18n/format";
import * as m from "@shared/i18n/messages.generated";
import { useId } from "react";
import { Button } from "../../design";
import { useCutWords } from "../../design/core/overflowTitle";

/** A title takes a second line, then is cut, with the whole of it on rest: End link is pressed on its word. */
function LinkTitle({ id, title }: { id: string; title: string }) {
  const cut = useCutWords(title);
  return (
    <span
      {...cut}
      id={id}
      style={{
        color: "var(--fg-1)",
        display: "-webkit-box",
        WebkitBoxOrient: "vertical",
        WebkitLineClamp: 2,
        overflow: "hidden",
        overflowWrap: "anywhere",
      }}
    >
      {title}
    </span>
  );
}

/**
 * The open links the Share panel lists once every free link is in use (docs/card-links.md, "The Share panel"), each
 * with End link, so a person makes room for this card's link without leaving the panel.
 */
export function ShareOpenLinks({
  links,
  ending,
  disabled,
  onEnd,
}: {
  links: readonly CardLinkView[];
  /** The link whose End link is on its way. */
  ending: string | null;
  disabled: boolean;
  onEnd: (linkId: string) => void;
}) {
  const id = useId();
  return (
    <ul
      aria-label={m.settingsSharingCardLinks()}
      data-share-open-links=""
      style={{ margin: 0, padding: 0, listStyle: "none", display: "grid", gap: "var(--space-2)" }}
    >
      {links.map((link) => (
        <li
          key={link.id}
          data-share-open-link={link.id}
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            gap: "var(--space-3)",
            fontSize: "var(--text-sm)",
          }}
        >
          <span style={{ minWidth: 0, display: "grid" }}>
            <LinkTitle id={`${id}-${link.id}`} title={link.title} />
            <span style={{ color: "var(--fg-3)" }}>
              {m.settingsSharingCardLinkUntil({
                date: formatDate(link.expiresAt, { month: "long", day: "numeric" }),
              })}
            </span>
          </span>
          <Button
            variant="danger"
            size="sm"
            aria-describedby={`${id}-${link.id}`}
            pending={ending === link.id}
            disabled={disabled}
            onClick={() => onEnd(link.id)}
          >
            {m.cardShareEnd()}
          </Button>
        </li>
      ))}
    </ul>
  );
}
