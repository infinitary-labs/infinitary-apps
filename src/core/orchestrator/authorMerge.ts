import type { AuthorMerge } from "@shared/authorMerge";
import { RISK_DIMENSIONS, type RiskDeclaration } from "@shared/cards";
import type { Rigor } from "@shared/rigor";
import type { StartDirection } from "@shared/taskPolicies";
import type { MergeChoice, MergeDirection } from "../decisions/mergeQuestion";

type Authority = {
  directions: readonly MergeDirection[];
  projectMerges: boolean;
  start?: StartDirection;
  risk?: RiskDeclaration;
  carefulPass: boolean;
  care: Rigor;
};

export function permitsMerges(d: MergeDirection): boolean {
  return Boolean(d.heard) && d.origin === "captain-turn";
}

/**
 * The author judges the words. Only the host can match that judgment to an authority and version.
 * Every direction needs an answer, and one that leaves this merge to the person wins over any
 * permission: a passed review never settles an ask about Careful work.
 */
export function authorChoice(
  { autoMerge, mergeSource: source }: AuthorMerge,
  facts: string,
  { directions, start, projectMerges, risk, carefulPass, care }: Authority,
): MergeChoice {
  if (autoMerge !== true || !source || source.facts !== facts || !risk) return "unsure";
  const asks = (d: MergeDirection) => source.asks?.[`d:${d.id}`];
  const asking = directions.find(
    (d) => asks(d) === "yes" || (asks(d) === "careful" && care === "reviewed"),
  );
  if (asking) return `ask:d:${asking.id}`;
  if (!directions.every(asks)) return "unsure";
  const levels = RISK_DIMENSIONS.map((dimension) => risk[dimension]?.level);
  if (levels.some((level) => level !== "low" && level !== "medium")) return "unsure";
  const medium = levels.includes("medium");
  if (medium && source.max !== "medium") return "unsure";
  if (
    (source.review === "always" || (medium && source.review === "medium")) &&
    (care !== "reviewed" || !carefulPass)
  )
    return "unsure";
  if (source.under === "project") return projectMerges && !start ? "none" : "unsure";
  const d = directions.find((item) => `d:${item.id}` === source.under);
  if (!d || !permitsMerges(d) || (start && (start.id !== d.id || start.revision !== d.revision)))
    return "unsure";
  return `merge:d:${d.id}`;
}
