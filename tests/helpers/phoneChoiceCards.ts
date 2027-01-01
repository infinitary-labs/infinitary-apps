import type { Core } from "@core/index";

/** A card with a required choice and a body that follows the theme. */
export function raiseHeroCard(core: Core) {
  // INF-1892: the earlier choice now stays put aside. Give this separate
  // entrance choice its own title so Tasks restores the card it names.
  const title = "Choose the harbour entrance";
  const id = core.services.supervisor.addFirstmateCard({
    id: "phone-hero",
    title,
    body: `<p>Choose which entrance to keep clear on the next chart.</p>
              <fieldset data-inf-options-only><legend>Which entrance should stay clear?</legend>
              <label><input type="radio" name="entrance" required value="north"> North Basin</label>
              <label><input type="radio" name="entrance" required value="south"> South Basin</label></fieldset>
              <p id="light"></p><script>
              const light = theme => document.getElementById("light").textContent = theme === "dark" ? "Chart for night sailing" : "Chart for daylight sailing";
              light(inf.theme); inf.onTheme(light);
              </script>`,
    actions: [
      { id: "keep", label: "Use this entrance", default: true },
      { id: "wait", label: "Not now" },
    ],
  });
  return { id, title };
}

/**
 * A choice made only on the computer beside an ordinary one, as a lapsed sign-in's card has. The app's
 * own card: only those may carry a host effect.
 */
export function raiseRestoreCard(core: Core) {
  const title = "The harbour sign-in lapsed";
  core.services.supervisor.cards.put({
    id: "phone-restore",
    author: "host",
    priority: 90,
    meta: "Harbour",
    status: "ready",
    createdAt: Date.now(),
    title,
    body: "<p>Checks wait until the harbour account signs in again.</p>",
    actions: [
      { id: "wait", label: "Keep waiting", variant: "secondary", default: true },
      {
        id: "restore",
        label: "Sign in again",
        variant: "primary",
        effect: { kind: "host", op: "restore-account", arg: "acct-harbour" },
      },
    ],
  });
  return { title };
}
