import { describe, expect, it } from "vitest";
import { type CreatePanelSlotFacts, createPanelSlotForm } from "./createPanelSlot";

const shown: CreatePanelSlotFacts = {
  thirdCrewmateDoneAt: 1000,
  panelsOn: true,
  ownPanel: false,
  hidden: false,
};

// The reporter's ask: the invitation stays once a panel of their own exists, as one row.
describe("the create-your-own-panel slot's rule", () => {
  it("shows the full box once three crewmates have finished, with panels on, none of the captain's own, and not hidden", () => {
    expect(createPanelSlotForm(shown)).toBe("full");
  });

  it("stays as the compact row once the captain has a panel of their own", () => {
    expect(createPanelSlotForm({ ...shown, ownPanel: true })).toBe("compact");
  });

  it("leaves in either form when any one fact fails", () => {
    for (const ownPanel of [false, true]) {
      const facts = { ...shown, ownPanel };
      expect(createPanelSlotForm({ ...facts, thirdCrewmateDoneAt: undefined })).toBeNull();
      expect(createPanelSlotForm({ ...facts, panelsOn: false })).toBeNull();
      expect(createPanelSlotForm({ ...facts, hidden: true })).toBeNull();
    }
  });

  it("waits for the first snapshot before choosing a form", () => {
    expect(createPanelSlotForm({ ...shown, ownPanel: null })).toBeNull();
  });
});
