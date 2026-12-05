import {
  DEFAULT_SHELL_PREFERENCES,
  layoutSchema,
  shellPreferencesSchema,
} from "@shared/preferences";
import { expect, it } from "vitest";
import { connectClient } from "../../../tests/helpers/connectionClient";
import { home } from "../../../tests/helpers/connectionHome";
import type { CoreDispatch } from "../dispatcher";

// A view whose hello does not list `rail-widths` reads the layout strictly and
// would refuse a dragged rail's width, so it is never pushed or answered one
// (src/shared/contract-changes/rail-widths.md).
it("leaves the dragged rail widths out of the layout a view without rail-widths is pushed or answered", async () => {
  const layout = { ...DEFAULT_SHELL_PREFERENCES.layout, railWidths: { left: 412 } };
  const look = { ...DEFAULT_SHELL_PREFERENCES, layout };
  const at = await home({
    dispatch: (async (channel) => {
      if (channel === "inf:shell:preferences") return look;
      if (channel === "inf:settings:layout:get") return layout;
      throw new Error("Unexpected request");
    }) as CoreDispatch,
  });
  const grant = await at.join();
  const older = await connectClient(grant, { changes: [] });
  const current = await connectClient(grant, { changes: ["rail-widths"] });
  const olderLayout = layoutSchema.omit({ railWidths: true });
  const olderLook = shellPreferencesSchema.extend({ layout: olderLayout });
  expect(olderLayout.parse(await older.invoke("inf:settings:layout:get", []))).toEqual(
    DEFAULT_SHELL_PREFERENCES.layout,
  );
  expect(await current.invoke("inf:settings:layout:get", [])).toEqual(layout);
  at.events.emit("inf:shell:preferences", look);
  expect(
    olderLook.parse((await older.push((push) => push.channel === "inf:shell:preferences")).payload)
      .layout,
  ).toEqual(DEFAULT_SHELL_PREFERENCES.layout);
  expect((await current.push((push) => push.channel === "inf:shell:preferences")).payload).toEqual(
    look,
  );
  await older.close();
  await current.close();
});
