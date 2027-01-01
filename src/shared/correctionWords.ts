import { formatList } from "./i18n/format";
import * as m from "./i18n/messages.generated";
import { type Said, said, saidList, saidPart } from "./i18n/said";

/**
 * Where a kept rule applies, as the Keep card names it: a project by its
 * name, every project, or the first mate alone (docs/knowledge.md, "Scope").
 * A project's reach marks a whole project of several repositories, whose
 * name a repository may share, and names the repositories it leaves out
 * (#1480).
 */
export type KeepReach =
  | { kind: "project"; name: string; whole?: boolean; except?: readonly string[] }
  | { kind: "everywhere" }
  | { kind: "first-mate" };

/** A project's reach as the card names it: the project, marked when whole, then what it leaves out. */
export function reachName(reach: Extract<KeepReach, { kind: "project" }>): string {
  const project = reach.whole ? m.knowledgeWholeProjectName({ project: reach.name }) : reach.name;
  return reach.except?.length
    ? m.correctionOfferReachExcept({ project, repositories: formatList(reach.except) })
    : project;
}

/**
 * The Keep card's own words, shared by the independent correction offer and
 * its product journeys; worded in the captain's language each time the core
 * draws the card.
 */
export const CORRECTION_OFFER_WORDS = {
  get title() {
    return m.correctionOfferTitle();
  },
  /** The Keep button that saves at one reach, named by it. */
  keep: (reach: KeepReach) =>
    reach.kind === "project"
      ? m.correctionOfferKeepFor({ project: reachName(reach) })
      : reach.kind === "everywhere"
        ? m.correctionOfferKeepEverywhere()
        : m.correctionOfferKeepFirstMate(),
  /** A replacement's keep: it saves new wording for a kept direction, whatever its reach. */
  get keepWording() {
    return m.correctionOfferKeepWording();
  },
  get decline() {
    return m.correctionOfferDecline();
  },
  /** The card's question names the proposed reach; a project's name is the slot the card draws bold. */
  question: (reach: KeepReach) =>
    reach.kind === "project"
      ? m.correctionOfferQuestion({ project: reachName(reach) })
      : reach.kind === "everywhere"
        ? m.correctionOfferQuestionEverywhere()
        : m.correctionOfferQuestionFirstMate(),
  fromTask: (task: string) => m.correctionOfferFromTask({ task }),
  get fromConversation() {
    return m.correctionOfferFromConversation();
  },
  /**
   * Where the app keeps the rule and who follows it (INF-19236's plan, part 1):
   * one line for a lone Keep. With a second Keep, `lines` says who follows each
   * button's rule, unless a project's Keep stands beside Keep everywhere, whose
   * one sentence covers both.
   */
  place: (reach: KeepReach, second?: KeepReach): { lead: string; lines: string[] } => {
    if (!second)
      return {
        lead:
          reach.kind === "project"
            ? reach.except?.length
              ? m.correctionOfferPlaceExcept({ repositories: formatList(reach.except) })
              : m.correctionOfferPlace()
            : reach.kind === "everywhere"
              ? m.correctionOfferPlaceEverywhere()
              : m.correctionOfferPlaceFirstMate(),
        lines: [],
      };
    const both = [reach, second];
    const project = both.find((one) => one.kind === "project");
    const everywhere = both.find((one) => one.kind === "everywhere");
    // Its one sentence says every crewmate on the project's tasks follows it,
    // which a reach leaving repositories out does not keep.
    if (project && everywhere && !project.except?.length)
      return {
        lead: m.correctionOfferPlaceBoth({
          keep: CORRECTION_OFFER_WORDS.keep(project),
          everywhere: CORRECTION_OFFER_WORDS.keep(everywhere),
        }),
        lines: [],
      };
    return {
      lead: m.correctionOfferPlaceEach(),
      lines: both.map((one) => {
        const keep = CORRECTION_OFFER_WORDS.keep(one);
        return one.kind === "project"
          ? one.except?.length
            ? m.correctionOfferFollowProjectExcept({
                keep,
                repositories: formatList(one.except),
              })
            : m.correctionOfferFollowProject({ keep })
          : one.kind === "everywhere"
            ? m.correctionOfferFollowEverywhere({ keep })
            : m.correctionOfferFollowFirstMate({ keep });
      }),
    };
  },
  /** The open task writing the same rule into the project's documents, and what its merge does. */
  fileStays: (task: string) => m.correctionOfferFileStays({ task }),
  fileRetires: (task: string) => m.correctionOfferFileRetires({ task }),
  untilMerges: (task: string) => m.correctionOfferUntilMerges({ task }),
  untilDone: (task: string, title: string) => m.correctionOfferUntilDone({ task, title }),
  get reword() {
    return m.correctionOfferReword();
  },
  get rewordOrFile() {
    return m.correctionOfferRewordOrFile();
  },
  alreadyHas: (task: string) => m.correctionOfferAlreadyHas({ task }),
  get yourCorrection() {
    return m.correctionOfferYourCorrection();
  },
  /** Why the card ended without a keep, shown on the ended card. */
  get endedNotSaved() {
    return m.correctionEndedNotSaved();
  },
  get endedNotNeeded() {
    return m.correctionEndedNotNeeded();
  },
  get endedNoProject() {
    return m.correctionEndedNoProject();
  },
};

/** The kept confirmation; a project the app no longer knows reads as this project. */
export function keptProjectDirection(project: string | undefined, text: string): string {
  return project ? m.correctionKept({ project, text }) : m.correctionKeptHere({ text });
}

/**
 * `keptDirection` as a fact, for its line on a task's record, which the
 * record words in the reader's language (docs/i18n.md, "Saved facts").
 */
export function keptDirectionSaid(reach: KeepReach | undefined, text: string): Said {
  if (reach?.kind === "everywhere") return said("correctionKeptEverywhere", { text });
  if (reach?.kind === "first-mate") return said("correctionKeptFirstMate", { text });
  if (!reach?.name) return said("correctionKeptHere", { text });
  // The reach is saved as its parts, names as they are, so the record words
  // a whole project and what it leaves out in its reader's language.
  const project = reach.whole
    ? saidPart("knowledgeWholeProjectName", { project: reach.name })
    : reach.name;
  const repository = (name: string) => saidPart("correctionKeptRepository", { repository: name });
  const [first, ...rest] = reach.except ?? [];
  return first === undefined
    ? said("correctionKept", { project, text })
    : said("correctionKeptExcept", {
        project,
        repositories: saidList([repository(first), ...rest.map(repository)]),
        text,
      });
}

/** The kept confirmation at the reach the captain's Keep saved. */
export function keptDirection(reach: KeepReach | undefined, text: string): string {
  return reach?.kind === "everywhere"
    ? m.correctionKeptEverywhere({ text })
    : reach?.kind === "first-mate"
      ? m.correctionKeptFirstMate({ text })
      : keptProjectDirection(reach ? reachName(reach) : undefined, text);
}
