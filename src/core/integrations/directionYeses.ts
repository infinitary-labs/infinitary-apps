import type { IntegrationPlacesView } from "@shared/integrations";
import { EVERYWHERE_SCOPE, PRIVATE_SCOPE } from "../knowledge/access";
import type { StandingDirections } from "../knowledge/directions";

/**
 * Where directions heard from the captain can let a crewmate's outside write
 * go when it names one (INF-8232 part 3, Settings -> Integrations): each
 * project with such directions, by the name Knowledge gives its scope, a
 * whole project's included, then Everywhere, with how many.
 * The same directions a crewmate is served as already allowed
 * (`keptYeses`): the captain's own, heard, and not First mate only.
 */
export function directionYeses(
  directions: Pick<StandingDirections, "standing" | "known" | "scopeOf">,
): NonNullable<IntegrationPlacesView["directions"]> {
  const counts = new Map<string, { name: string; whole?: true; count: number }>();
  for (const row of directions.standing({ kind: "firstmate", origin: "agent", canCreate: false })) {
    if (row.origin !== "captain-turn" || !row.heard || row.scope === PRIVATE_SCOPE) continue;
    if (!directions.known(row.scope)) continue;
    // A whole project combined into another is counted under the one it follows,
    // the scope Knowledge's filter lists it under.
    const kept = directions.scopeOf(row.scope);
    const scope = kept?.id ?? row.scope;
    const seen = counts.get(scope);
    counts.set(scope, {
      name: seen?.name ?? row.scopeName,
      ...(kept?.whole ? { whole: true } : {}),
      count: (seen?.count ?? 0) + 1,
    });
  }
  const everywhere = counts.get(EVERYWHERE_SCOPE)?.count;
  const projects = [...counts]
    .filter(([scope]) => scope !== EVERYWHERE_SCOPE)
    .map(([scope, { name, whole, count }]) => ({ scope, name, ...(whole ? { whole } : {}), count }))
    // A whole project follows the repository it is named after.
    .sort((a, b) => a.name.localeCompare(b.name) || Number(!!a.whole) - Number(!!b.whole));
  return [
    ...projects,
    ...(everywhere ? [{ scope: EVERYWHERE_SCOPE, name: "", count: everywhere }] : []),
  ];
}
