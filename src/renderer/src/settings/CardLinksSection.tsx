import type { CardLinkView } from "@shared/cardLinks";
import { formatDate } from "@shared/i18n/format";
import * as m from "@shared/i18n/messages.generated";
import { useLayoutEffect, useRef, useState } from "react";
import { useCardLinks } from "../cards/share/cardLinksView";
import { Button } from "../design";
import { PolicyLockedLine, useManagedPolicy } from "./policyLock";
import {
  ROW_GAP,
  SECTION_GAP,
  SETTINGS_QUIET_TEXT,
  SectionLabel,
  SettingError,
} from "./settingRows";

const sameLinks = (one: readonly CardLinkView[], other: readonly CardLinkView[]) =>
  one.length === other.length && one.every((link) => other.some(({ id }) => id === link.id));

/**
 * Settings → General → Sharing's Card links (docs/card-links.md, "Open links"): every link still open, with Copy link
 * and End link, and End all links once there are two. Ending one deletes its copy, votes and notes from the share
 * service, so End all links asks first, with Keep focused so Enter never ends them. The question stands for the links
 * open as it was asked: one added or gone since takes it back, and a press ends only the links it asked about.
 */
export function CardLinksSection() {
  const view = useCardLinks();
  const policy = useManagedPolicy();
  const [ending, setEnding] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  /** The links End all links' question asks about, while it shows. */
  const [asked, setAsked] = useState<readonly CardLinkView[] | null>(null);
  const [endingAll, setEndingAll] = useState(false);
  const question = useRef<HTMLFieldSetElement>(null);
  const keepButton = useRef<HTMLButtonElement>(null);
  const endAllButton = useRef<HTMLButtonElement>(null);
  const wasAsked = useRef(false);
  const asking = asked !== null;
  useLayoutEffect(() => {
    if (asking) keepButton.current?.focus();
    else if (wasAsked.current) endAllButton.current?.focus();
    wasAsked.current = asking;
  }, [asking]);
  const open = view?.links;
  useLayoutEffect(() => {
    // The links go one by one while they are being ended, which is no news to the person who asked for it.
    if (!asked || !open || endingAll || sameLinks(asked, open)) return;
    // Another computer's change moves focus only when the question held it, never out of a field being typed in.
    wasAsked.current = question.current?.contains(document.activeElement) ?? false;
    setAsked(null);
  }, [asked, open, endingAll]);
  if (!view) return null;
  /** Ends each link in turn; one the service could not end stops the rest, which stay listed. */
  const end = async (links: readonly CardLinkView[]) => {
    setError(null);
    try {
      for (const link of links) {
        setEnding(link.id);
        const ended = await window.infinitary.cardLinks.end(link.id);
        if (ended.ok) continue;
        setError(
          ended.refusal === "unreachable"
            ? m.cardShareRefusedUnreachable()
            : m.cardShareRefusedUnavailable(),
        );
        return;
      }
    } catch {
      setError(m.cardShareRefusedUnavailable());
    } finally {
      setEnding(null);
    }
  };
  const endAll = async (links: readonly CardLinkView[]) => {
    setEndingAll(true);
    await end(links);
    setEndingAll(false);
    setAsked(null);
  };
  return (
    <section data-card-links="" style={{ marginTop: SECTION_GAP, display: "grid", gap: ROW_GAP }}>
      <SectionLabel>{m.settingsSharingCardLinks()}</SectionLabel>
      <p style={{ margin: 0, fontSize: "var(--text-sm)", color: SETTINGS_QUIET_TEXT }}>
        {view.disabled ? m.settingsPolicyCardSharingOff() : m.settingsSharingCardLinksDescription()}
      </p>
      {view.disabled ? <PolicyLockedLine policy={policy} policyKey="disableCardSharing" /> : null}
      {view.links.length === 0 ? (
        <p style={{ margin: 0, fontSize: "var(--text-sm)", color: SETTINGS_QUIET_TEXT }}>
          {m.settingsSharingCardLinksNone()}
        </p>
      ) : (
        <ul style={{ margin: 0, padding: 0, listStyle: "none", display: "grid", gap: ROW_GAP }}>
          {view.links.map((link) => (
            <li
              key={link.id}
              data-card-link={link.id}
              style={{
                display: "flex",
                alignItems: "center",
                justifyContent: "space-between",
                gap: "var(--space-3)",
              }}
            >
              <span style={{ minWidth: 0, display: "grid" }}>
                <span
                  style={{
                    fontSize: "var(--text-base)",
                    color: "var(--fg-1)",
                    overflow: "hidden",
                    textOverflow: "ellipsis",
                    whiteSpace: "nowrap",
                  }}
                >
                  {link.title}
                </span>
                <span style={{ fontSize: "var(--text-sm)", color: SETTINGS_QUIET_TEXT }}>
                  {m.settingsSharingCardLinkUntil({
                    date: formatDate(link.expiresAt, { month: "long", day: "numeric" }),
                  })}
                </span>
              </span>
              <span style={{ display: "flex", gap: "var(--space-2)", flexShrink: 0 }}>
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={() => void navigator.clipboard.writeText(link.url).catch(() => {})}
                >
                  {m.cardShareCopyLink()}
                </Button>
                <Button
                  variant="danger"
                  size="sm"
                  data-card-link-end=""
                  pending={ending === link.id}
                  disabled={ending !== null}
                  onClick={() => {
                    setAsked(null);
                    void end([link]);
                  }}
                >
                  {m.cardShareEnd()}
                </Button>
              </span>
            </li>
          ))}
        </ul>
      )}
      {asked ? (
        <fieldset
          ref={question}
          aria-label={m.settingsSharingCardLinksEndAll()}
          data-card-links-end-all-ask=""
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "flex-end",
            flexWrap: "wrap",
            gap: "var(--space-2)",
            minWidth: 0,
            margin: 0,
            padding: 0,
            border: "none",
          }}
          onKeyDown={(event) => {
            if (event.key !== "Escape" || endingAll) return;
            event.preventDefault();
            event.stopPropagation();
            setAsked(null);
          }}
        >
          <span style={{ flex: "1 1 24ch", fontSize: "var(--text-sm)", color: "var(--fg-1)" }}>
            {m.settingsSharingCardLinksEndAllQuestion({ count: asked.length })}
          </span>
          <Button
            variant="danger"
            size="sm"
            data-card-links-end-all-confirm=""
            pending={endingAll}
            disabled={ending !== null}
            onClick={() => void endAll(asked)}
          >
            {m.settingsSharingCardLinksEndAll()}
          </Button>
          {/* Last, where End all links was, so a double press on that keeps the links. */}
          <Button
            ref={keepButton}
            variant="secondary"
            size="sm"
            disabled={endingAll}
            onClick={() => setAsked(null)}
          >
            {m.settingsRunbooksRemoveKeep()}
          </Button>
        </fieldset>
      ) : view.links.length > 1 ? (
        <span style={{ display: "flex", justifyContent: "flex-end" }}>
          <Button
            ref={endAllButton}
            variant="secondary"
            size="sm"
            data-card-links-end-all=""
            disabled={ending !== null}
            onClick={() => {
              setError(null);
              setAsked(view.links);
            }}
          >
            {m.settingsSharingCardLinksEndAll()}
          </Button>
        </span>
      ) : null}
      <SettingError error={error} surface="card-links" />
    </section>
  );
}
