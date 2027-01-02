import { randomUUID } from "node:crypto";
import {
  type BoundToken,
  BROWSER_TOKEN_PREFIX,
  type PageTokens,
  type TaskPageTokens,
} from "../secrets/pageTokens";
import { addressOf, type BrowsersCore, shown } from "./browserRecord";
import {
  type BrowserAnswer,
  type BrowserTokenInput,
  hiddenWords,
  invalid,
  refused,
} from "./crewmateCommands";
import { frameHost } from "./outline";

/** Default challenge response field populated by Cloudflare Turnstile widgets. */
export const DEFAULT_CHALLENGE_FIELD = "cf-turnstile-response";
/** Challenge tokens are short-lived; 5 minutes matches Turnstile's 300s lifetime. */
export const CHALLENGE_TOKEN_TTL_MS = 5 * 60_000;
const TOKENS_KEPT_PER_TASK = 20;
const ALLOWED_RESPONSE_FIELDS = new Set([
  "cf-turnstile-response",
  "g-recaptcha-response",
  "h-captcha-response",
]);

type KeptToken = BoundToken & { value: Buffer };

/**
 * Ephemeral challenge tokens bound from a task's own browser page for direct
 * handoff to a protected Secrets recipient process (never exposed to agent
 * output, transcripts, logs or files).
 */
export class EphemeralTokens implements PageTokens {
  private readonly tokens = new Map<string, Map<string, KeptToken>>();
  private readonly now: () => number;

  constructor(
    private readonly core: Pick<BrowsersCore, "browsers" | "commands" | "options" | "touch">,
  ) {
    this.now = core.options.now ?? Date.now;
  }

  forTask(task: string): TaskPageTokens {
    return {
      peek: (ref) => this.peek(task, ref),
      consume: (ref) => this.consume(task, ref),
    };
  }

  /** Capture a solved challenge token from the current page without returning its value. */
  async bind(task: string, input: BrowserTokenInput = {}): Promise<BrowserAnswer> {
    const field = (input.field ?? DEFAULT_CHALLENGE_FIELD).trim();
    if (!field || field.length > 128 || /[\s\0]/.test(field)) {
      // i18n-exempt: served to the crewmate in English
      return invalid("token needs a valid field name.");
    }
    const browser = this.core.browsers.get(task);
    if (!browser) return this.core.commands.noBrowser(task);
    if (browser.control !== "crewmate") {
      return refused(
        // i18n-exempt: served to the crewmate in English
        "The captain has this task's browser or was asked to take it, so no token was bound.",
      );
    }
    if (browser.current.hidden) return refused(hiddenWords(browser.current));
    this.core.touch(task, browser);
    const entry = browser.current;
    const site = frameHost(addressOf(browser, entry));
    if (!site) {
      return refused(
        // i18n-exempt: served to the crewmate in English
        "This page has no website address of its own, so no challenge token could be bound.",
      );
    }
    if (!entry.page.hiddenFields) {
      // i18n-exempt: served to the crewmate in English
      return refused("This browser engine cannot read hidden challenge fields from the page.");
    }
    const fields = await entry.page.hiddenFields().catch(() => undefined);
    if (!fields) {
      return refused(
        // i18n-exempt: served to the crewmate in English
        "The page did not answer while reading challenge fields. Try again once it has settled.",
      );
    }
    const named = fields.filter((one) => one.name === field);
    const eligible = named.filter(
      (one) =>
        one.type !== "password" &&
        ((one.tag === "input" && one.type === "hidden") || ALLOWED_RESPONSE_FIELDS.has(field)),
    );
    if (named.length > 0 && eligible.length === 0) {
      return refused(
        // i18n-exempt: served to the crewmate in English
        `Field "${field}" is not a hidden challenge response field; passwords and typed fields are never bound this way.`,
      );
    }
    const values = eligible.map((one) => one.value).filter((value) => value.trim().length > 0);
    const distinct = [...new Set(values)];
    if (distinct.length === 0) {
      return refused(
        // i18n-exempt: served to the crewmate in English
        `No solved token was found in "${field}" on ${shown(browser, entry.page.url())}. Wait for the check to finish or hand the browser to the captain to solve it.`,
      );
    }
    if (distinct.length > 1) {
      return refused(
        // i18n-exempt: served to the crewmate in English
        `Multiple distinct values matched "${field}" on this page, so no token was bound.`,
      );
    }
    const tokenValue = distinct[0] as string;
    // Note the token in hiddenValues so later snapshots/URLs/logs redact it if echoed.
    browser.hiddenValues.note(tokenValue);

    const ref = `${BROWSER_TOKEN_PREFIX}${randomUUID()}`;
    const now = this.now();
    const kept = this.prune(task, now);
    kept.set(ref, {
      ref,
      site,
      field,
      value: Buffer.from(tokenValue, "utf8"),
      expiresAt: now + CHALLENGE_TOKEN_TTL_MS,
    });
    for (const old of kept.keys()) {
      if (kept.size <= TOKENS_KEPT_PER_TASK) break;
      const evicted = kept.get(old);
      evicted?.value.fill(0);
      kept.delete(old);
    }
    return {
      // i18n-exempt: served to the crewmate in English, never contains the token value
      text: `Bound ${field} from ${site} as ${ref}.`,
      token: {
        ref,
        field,
        site,
        expiresInSeconds: Math.round(CHALLENGE_TOKEN_TTL_MS / 1000),
      },
    };
  }

  /** Zero and drop all tokens kept for a task. */
  forget(task: string): void {
    const kept = this.tokens.get(task);
    if (!kept) return;
    for (const entry of kept.values()) entry.value.fill(0);
    kept.clear();
    this.tokens.delete(task);
  }

  /** Zero and drop all tokens kept across every task. */
  forgetAll(): void {
    for (const task of [...this.tokens.keys()]) this.forget(task);
  }

  private peek(task: string, ref: string): BoundToken | undefined {
    const kept = this.prune(task, this.now()).get(ref);
    if (!kept) return undefined;
    return {
      ref: kept.ref,
      site: kept.site,
      field: kept.field,
      expiresAt: kept.expiresAt,
    };
  }

  private consume(task: string, ref: string): Buffer | undefined {
    const map = this.prune(task, this.now());
    const kept = map.get(ref);
    if (!kept) return undefined;
    map.delete(ref);
    if (map.size === 0) this.tokens.delete(task);
    const copy = Buffer.from(kept.value);
    kept.value.fill(0);
    return copy;
  }

  private prune(task: string, now: number): Map<string, KeptToken> {
    let map = this.tokens.get(task);
    if (!map) {
      map = new Map<string, KeptToken>();
      this.tokens.set(task, map);
      return map;
    }
    for (const [ref, kept] of map) {
      if (kept.expiresAt <= now) {
        kept.value.fill(0);
        map.delete(ref);
      }
    }
    return map;
  }
}
