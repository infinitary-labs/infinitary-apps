import { describe, expect, it } from "vitest";
import { checksLead, checksLeadWords } from "./checkListWords";
import type { NamedCheck } from "./checkNames";
import { inLanguage } from "./i18n/current";
import { CATALOG_LANGUAGES } from "./i18n/messages.generated";
import { said, wordSaid, wordSentence } from "./i18n/said";
import { PANEL_CHANGE_NAMES, panelChangeLabel } from "./panelChanges";
import { changesWords, readsWords } from "./panelReachWords";
import { PANEL_READ_NAMES } from "./personal/panelReadNames";
import type { StepWayBack } from "./requiredActions";
import { SQL_VIEWS } from "./sql";
import { stepWayBackSaid, stepWayBackWords } from "./stepWaits";
import { readsSaid } from "./vocabulary";

/**
 * The panel library and the phone's Settings script word these lines by
 * calling their messages, since a lookup by name holds every message in every
 * panel and on every phone, while a card or the feed keeps the same line as a
 * fact. Both must say the same in every language (INF-21859's approved plan,
 * part "catalog-out": "words, languages and constants stay the same").
 */

describe("a line worded by its message's own call", () => {
  it("says what brings a step back as its fact does, in every language", () => {
    const ways: StepWayBack[] = [
      { kind: "event", event: "App Review answers" },
      { kind: "work", work: ["INF-20959", "INF-16799"] },
      { kind: "tag", tag: "v0.8.*" },
      { kind: "tag" },
    ];
    for (const language of CATALOG_LANGUAGES)
      inLanguage(language, () => {
        for (const way of ways) {
          const fact = stepWayBackSaid(way);
          expect(stepWayBackWords(way), `${language} ${fact?.m}`).toBe(fact && wordSaid(fact));
        }
      });
    expect(stepWayBackWords({ kind: "none" })).toBeUndefined();
    expect(inLanguage("en", () => stepWayBackWords(ways[1] as StepWayBack))).toContain(
      "INF-20959, INF-16799",
    );
  });

  it("says which checks did not pass as its fact does, in every language", () => {
    const check = "Code checks and build (Linux)";
    const leads: [NamedCheck, boolean][] = [
      [{ check, whole: check, more: 0 }, false],
      [{ check, whole: check, more: 0 }, true],
      [{ check, whole: check, more: 1 }, false],
      [{ check, whole: check, more: 4 }, false],
      ...[1, 2, 5, 1234].flatMap((count) =>
        (["failed", "cancelled", "unknown"] as const).map((how): [NamedCheck, boolean] => [
          { count, how },
          false,
        ]),
      ),
    ];
    for (const language of CATALOG_LANGUAGES)
      inLanguage(language, () => {
        for (const [named, running] of leads) {
          const fact = checksLead(named, running);
          expect(checksLeadWords(named, running), `${language} ${fact.m}`).toBe(wordSaid(fact));
        }
      });
  });

  it("says what a panel reads and changes as its consent card's facts do, in every language", () => {
    const reads = ["tasks.board", "quota.snapshot", "feed.recent", "notes.unknown", "toString"];
    const views = ["v_tasks_v1", "v_usage_v2", "v_unknown_v1"];
    const line = (...reach: Parameters<typeof readsSaid>) => {
      const fact = readsSaid(...reach);
      return fact && wordSentence([fact]);
    };
    for (const language of CATALOG_LANGUAGES)
      inLanguage(language, () => {
        for (const name of PANEL_CHANGE_NAMES)
          expect(changesWords([name]), `${language} ${name}`).toBe(
            wordSaid(said(panelChangeLabel(name))),
          );
        for (const read of PANEL_READ_NAMES)
          expect(readsWords([read], []), `${language} ${read}`).toBe(line([read], []));
        for (const view of SQL_VIEWS)
          expect(readsWords([], [view]), `${language} ${view}`).toBe(line([], [view]));
        expect(readsWords(reads, views), language).toBe(line(reads, views));
      });
    expect(readsWords([], [])).toBeUndefined();
    expect(inLanguage("en", () => readsWords(["tasks.board"], ["v_tasks_v1"]))).toBe("Your tasks");
  });
});
