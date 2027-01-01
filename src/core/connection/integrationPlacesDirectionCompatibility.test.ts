import { type IntegrationPlacesView, integrationPlacesViewSchema } from "@shared/integrations";
import { expect, it } from "vitest";
import { z } from "zod";
import { connectClient } from "../../../tests/helpers/connectionClient";
import { home } from "../../../tests/helpers/connectionHome";
import type { CoreDispatch } from "../dispatcher";

/** The places answer as a view from before `direction-except` reads it: no `whole` on a line. */
const priorPlaces = integrationPlacesViewSchema.extend({
  directions: z
    .array(
      z
        .object({
          scope: z.string().min(1).max(64),
          name: z.string().max(1024),
          count: z.number().int().positive(),
        })
        .strict(),
    )
    .max(1024)
    .optional(),
});

// Issue #1480: Settings marks a whole project's directions line `whole`. A
// view from before reads the places answer strictly and would refuse the
// whole list over the mark, so it is answered each line without it, on the
// read and on Remove's answer alike; a view naming the change gets the mark.
it("leaves a whole project's mark off the directions lines for a view without the change", async () => {
  const listed: IntegrationPlacesView = {
    places: [],
    tasks: [],
    directions: [
      { scope: "repo-harbor", name: "harbor", count: 1 },
      { scope: "proj-repo-harbor", name: "harbor", whole: true, count: 2 },
      { scope: "everywhere", name: "", count: 1 },
    ],
  };
  const at = await home({
    dispatch: (async (channel) => {
      if (channel === "inf:integrations:places" || channel === "inf:integrations:forget-place")
        return listed;
      throw new Error("Unexpected request");
    }) as CoreDispatch,
  });
  const grant = await at.join();
  const changes = ["x-integration"];
  const older = await connectClient(grant, { changes });
  const current = await connectClient(grant, { changes: [...changes, "direction-except"] });
  expect(priorPlaces.safeParse(listed).success).toBe(false);
  const asOlder = {
    ...listed,
    directions: [
      { scope: "repo-harbor", name: "harbor", count: 1 },
      { scope: "proj-repo-harbor", name: "harbor", count: 2 },
      { scope: "everywhere", name: "", count: 1 },
    ],
  };
  const forget = ["github", "create_issue_comment", "repo-harbor"];
  for (const [channel, args] of [
    ["inf:integrations:places", []],
    ["inf:integrations:forget-place", forget],
  ] as const) {
    const answered = await older.invoke(channel, [...args]);
    expect(answered, channel).toEqual(asOlder);
    expect(priorPlaces.safeParse(answered).success, channel).toBe(true);
    expect(await current.invoke(channel, [...args]), channel).toEqual(listed);
  }
  await older.close();
  await current.close();
});
