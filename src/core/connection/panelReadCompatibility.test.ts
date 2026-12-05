import { appPanelsSchema } from "@shared/personal/appPanels";
import { type PersonalExtensionView, personalSnapshotSchema } from "@shared/personal/manifest";
import { expect, it } from "vitest";
import { connectClient } from "../../../tests/helpers/connectionClient";
import { home } from "../../../tests/helpers/connectionHome";
import type { CoreDispatch } from "../dispatcher";

it("the approved card inventory keeps older views' other panels readable", async () => {
  const notes: PersonalExtensionView = {
    id: "notes",
    source: "yours",
    by: null,
    title: "Notes",
    placement: { x: "left", y: "top" },
    order: 100,
    size: "content",
    present: true,
    ownPresence: false,
    moves: false,
    running: false,
    reads: ["tasks.board"],
    sql: [],
    panel: null,
    frame: { version: "0".repeat(16) },
    server: null,
    cardViews: [],
    cards: {},
    header: [],
    commands: [],
    error: null,
  };
  const cards: PersonalExtensionView = {
    ...notes,
    id: "cards",
    title: "Cards",
    reads: ["cards.inventory"],
  };
  const batches: PersonalExtensionView = {
    ...notes,
    id: "batches",
    title: "Batches",
    reads: ["batches.list"],
  };
  const panels = personalSnapshotSchema.parse({
    extensions: [notes, cards, batches],
    drafts: [{ ...cards, id: "cards-draft" }],
  });
  const appPanel = ({
    id,
    title,
    placement,
    order,
    size,
    ownPresence,
    moves,
    reads,
    sql,
    cardViews,
    cards,
    header,
    frame,
  }: PersonalExtensionView) => ({
    id,
    title,
    placement,
    order,
    size,
    ownPresence,
    moves,
    reads,
    sql,
    cardViews,
    cards,
    header,
    frame,
  });
  const appPanels = appPanelsSchema.parse({
    panels: [appPanel(notes), appPanel(cards), appPanel(batches)],
  });
  const at = await home({
    dispatch: (async (channel) => {
      if (channel === "inf:plugins:personal:list") return panels;
      if (channel === "inf:plugins:app-panels") return appPanels;
      throw new Error("Unexpected request");
    }) as CoreDispatch,
  });
  const grant = await at.join();
  const older = await connectClient(grant, {
    system: { system: "ios" },
    changes: ["settings-current"],
  });
  const current = await connectClient(grant, { changes: ["card-inventory"] });
  const olderPanels = { extensions: [notes, batches], drafts: [] };
  expect(await older.invoke("inf:plugins:personal:list", [])).toEqual(olderPanels);
  expect(await current.invoke("inf:plugins:personal:list", [])).toEqual(panels);
  expect(await older.invoke("inf:plugins:app-panels", [])).toEqual({
    panels: [appPanel(notes), appPanel(batches)],
  });
  expect(await current.invoke("inf:plugins:app-panels", [])).toEqual(appPanels);
  at.events.emit("inf:plugins:personal", panels);
  expect((await older.push((push) => push.channel === "inf:plugins:personal")).payload).toEqual(
    olderPanels,
  );
  expect((await current.push((push) => push.channel === "inf:plugins:personal")).payload).toEqual(
    panels,
  );
  at.events.emit("inf:plugins:app-panels", appPanels);
  expect((await older.push((push) => push.channel === "inf:plugins:app-panels")).payload).toEqual({
    panels: [appPanel(notes), appPanel(batches)],
  });
  expect((await current.push((push) => push.channel === "inf:plugins:app-panels")).payload).toEqual(
    appPanels,
  );
  await older.close();
  await current.close();
});
