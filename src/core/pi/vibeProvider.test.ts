import { rmSync } from "node:fs";
import { join } from "node:path";
import { STARTER_SLOTS, TRACKED_FAMILIES } from "@shared/modelSlots";
import {
  catalogEntry,
  catalogServesRole,
  MISTRAL_VIBE_PROVIDER_ID,
  providerServesRole,
} from "@shared/providers";
import { describe, expect, it, vi } from "vitest";
import { codingSpec } from "../../../tests/helpers/codingSession";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { resolveModel } from "../orchestrator/firstmateModelPick";
import { admits } from "../session/session";
import {
  controlProfileForModelProvider,
  controlProfileForPlaced,
  MISTRAL_VIBE_CONTROL_PROFILE,
  PI_CONTROL_PROFILE,
} from "./controlProfile";
import { createPiSessionFactory } from "./session";
import { createPiSessionFactory as createLazyPiSessionFactory } from "./sessionFactory";

/**
 * Intent: INA-6 registers Mistral Vibe as a crewmate-only Pi subscription
 * (spread, no crew search), tracks every family it serves, ships no starter
 * slots, refuses the first mate and native steer, and reports the
 * followup-queue steer profile. No new session backend is added.
 */

describe("Mistral Vibe provider registration", () => {
  it("is a crewmate-only Pi subscription with spread accounts and no crew search", () => {
    const entry = catalogEntry(MISTRAL_VIBE_PROVIDER_ID);
    expect(entry).toMatchObject({
      id: MISTRAL_VIBE_PROVIDER_ID,
      name: "Mistral Vibe",
      tier: "subscription",
      backend: "pi",
      roles: ["crewmate"],
      accountMode: "spread",
      crewSearch: null,
    });
    expect(catalogServesRole(MISTRAL_VIBE_PROVIDER_ID, "crewmate")).toBe(true);
    expect(catalogServesRole(MISTRAL_VIBE_PROVIDER_ID, "firstmate")).toBe(false);
    expect(providerServesRole(MISTRAL_VIBE_PROVIDER_ID, "crewmate")).toBe(true);
    expect(providerServesRole(MISTRAL_VIBE_PROVIDER_ID, "firstmate")).toBe(false);
    expect(TRACKED_FAMILIES[MISTRAL_VIBE_PROVIDER_ID]).toBe("every");
    expect(STARTER_SLOTS[MISTRAL_VIBE_PROVIDER_ID]).toBeUndefined();
  });

  it("uses the followup-queue control profile and keeps the first mate off Vibe", () => {
    const profile = controlProfileForModelProvider(MISTRAL_VIBE_PROVIDER_ID);
    expect(profile).toBe(MISTRAL_VIBE_CONTROL_PROFILE);
    expect(profile.steer).toBe("followup-queue");
    expect(
      controlProfileForPlaced({ pi: PI_CONTROL_PROFILE }, "pi", MISTRAL_VIBE_PROVIDER_ID),
    ).toBe(MISTRAL_VIBE_CONTROL_PROFILE);
    expect(controlProfileForPlaced({ pi: PI_CONTROL_PROFILE }, "pi", "anthropic")).toBe(
      PI_CONTROL_PROFILE,
    );
    expect(admits(profile, { steer: "native" })).toBe(false);
    expect(admits(profile, { steer: "followup-queue" })).toBe(true);
    const setFirstmateModel = vi.fn();
    const chosen = resolveModel(
      {
        availableModels: () => [{ provider: MISTRAL_VIBE_PROVIDER_ID, id: "fake-one" }],
        quotaModels: () => undefined,
        settings: {
          getFirstmateModel: () => undefined,
          setFirstmateModel,
        },
      } as never,
      undefined,
    );
    expect(chosen).toBeUndefined();
    expect(setFirstmateModel).not.toHaveBeenCalled();
  });

  it("refuses a Pi session that needs native steer with the typed Vibe message", async () => {
    const root = scratchDir("infinitary-vibe-steer-refusal-");
    try {
      const spec = {
        ...codingSpec({
          binding: { backend: "pi", runtime: {} as never },
          cwd: root,
          model: { provider: MISTRAL_VIBE_PROVIDER_ID, id: "fake-one" },
          recordDir: join(root, "record"),
        }),
        needs: { steer: "native" as const },
      };
      const factory = createPiSessionFactory({ agentDir: join(root, "agent") });
      expect(factory.controlProfileFor?.(MISTRAL_VIBE_PROVIDER_ID)).toBe(
        MISTRAL_VIBE_CONTROL_PROFILE,
      );
      expect(factory.controlProfileFor?.("anthropic")).toBe(PI_CONTROL_PROFILE);
      expect(
        createLazyPiSessionFactory({ agentDir: join(root, "agent") }).controlProfileFor?.(
          MISTRAL_VIBE_PROVIDER_ID,
        ),
      ).toBe(MISTRAL_VIBE_CONTROL_PROFILE);
      await expect(factory.open(spec)).rejects.toThrow(
        "Mistral Vibe cannot serve native steer; its control profile reports followup-queue only.",
      );
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
