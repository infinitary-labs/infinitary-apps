import { DEFAULT_SHELL_PREFERENCES, layoutSchema } from "@shared/preferences";
import { expect, it } from "vitest";
import { connectClient } from "../../../tests/helpers/connectionClient";
import { home } from "../../../tests/helpers/connectionHome";
import type { CoreDispatch } from "../dispatcher";

// Issue #495 (resizable side rails): older builds ignore the saved rail
// widths. A view that does not name `rail-widths` reads the layout strictly,
// so it is never sent them, and a view that names it reads them.
it("leaves the rail widths out of the layout an older view is answered or pushed", async () => {
  const layout = { ...DEFAULT_SHELL_PREFERENCES.layout, railWidths: { left: 0.25 } };
  const preferences = { ...DEFAULT_SHELL_PREFERENCES, layout };
  const at = await home({
    dispatch: (async (channel) => {
      if (channel === "inf:shell:preferences") return preferences;
      if (channel === "inf:settings:layout:get") return layout;
      throw new Error("Unexpected request");
    }) as CoreDispatch,
  });
  const grant = await at.join();
  const old = await connectClient(grant, { protocolVersion: "16.0.0", changes: [] });
  const current = await connectClient(grant, {
    protocolVersion: "16.0.0",
    changes: ["rail-widths"],
  });
  const olderLayout = layoutSchema.omit({ railWidths: true });
  expect(olderLayout.parse(await old.invoke("inf:settings:layout:get", []))).toEqual(
    DEFAULT_SHELL_PREFERENCES.layout,
  );
  expect(await current.invoke("inf:settings:layout:get", [])).toEqual(layout);
  at.events.emit("inf:shell:preferences", preferences);
  const pushed = await old.push((push) => push.channel === "inf:shell:preferences");
  expect((pushed.payload as typeof preferences).layout).not.toHaveProperty("railWidths");
  expect((await current.push((push) => push.channel === "inf:shell:preferences")).payload).toEqual(
    preferences,
  );
  await old.close();
  await current.close();
});
