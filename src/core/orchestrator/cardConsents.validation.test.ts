import { cardSchema } from "@shared/cards";
import { inLanguage } from "@shared/i18n/current";
import { validationPermissionSchema } from "@shared/liveValidation";
import { describe, expect, it } from "vitest";
import { cardOfferConsents } from "./cardConsents";
import { validationRequestStrip } from "./validationQuestion";

describe("issue 958 recorded scopes", () => {
  it("carries complete effect and gap requests and identifies a stopped call", () => {
    const card = cardSchema.parse({
      id: "approval",
      author: "crewmate",
      priority: 1,
      title: "Approve the check",
      meta: "",
      body: "<p>Approve the check.</p>",
      actions: [
        { id: "approve", label: "Approve" },
        { id: "call", label: "Run once" },
      ],
      status: "ready",
      createdAt: 1,
      offerId: "offer-1",
    });
    const scenario = {
      id: "check",
      source: "Check the fix",
      importance: "required",
      action: "Run the check",
      expected: "The check passes",
      adverse: "The check cannot run",
      environment: "A test home",
      signal: "The result",
      boundary: "The app",
    };
    const effect = {
      kind: "effect",
      id: "send",
      head: "a".repeat(40),
      scenario: "check",
      action: "Create a test record",
      destination: "A test service",
      audience: "The reviewer",
      visibility: "others",
      persistent: true,
      purpose: "Check the fix",
      lastingEffects: "A test record",
      cleanup: "Remove it",
      access: "A test account",
      preChange: false,
      prerequisitePublication: false,
    };
    const gap = {
      kind: "gap",
      id: "missing",
      head: "a".repeat(40),
      scenario: "check",
      missingCapability: "A device",
      reason: "No device is available",
      alternatives: [
        { attempted: "Use a simulator", result: "The device behavior is not covered" },
      ],
      remedies: ["Provide a device"],
    };
    const permission = (request: object) =>
      validationPermissionSchema.parse({
        request,
        scenario,
        state: "requested",
        at: 1,
        decision: { card: "approval", offer: "offer-1", action: "approve" },
      });
    const delivery = {
      mode: "local-only" as const,
      allowanceOffers: [
        {
          card: "approval",
          offer: "offer-1",
          action: "call",
          covers: "Run the stopped check once",
          gate: "stopped-call",
        },
      ],
      liveValidation: {
        scenarioRevision: 1,
        scenarios: [],
        plans: [],
        runs: [],
        reviews: [],
        permissions: [permission(effect), permission(gap)],
      },
    } as NonNullable<Parameters<typeof cardOfferConsents>[1]>;
    const result = cardOfferConsents(card, delivery);
    expect(result).toEqual([
      {
        kind: "allowance",
        action: "call",
        covers: "Run the stopped check once",
        runsOneStoppedCall: true,
      },
      {
        kind: "effect",
        action: "approve",
        covers:
          "Version: aaaaaaa\nScenario: Run the check\nAction: Create a test record\nDestination: A test service\nWho can see it: The reviewer\nPurpose: Check the fix\nLasting effects: A test record\nCleanup: Remove it\nAccess: A test account",
        runsOneStoppedCall: false,
      },
      {
        kind: "gap",
        action: "approve",
        covers:
          "Check: Run the check\nVersion: aaaaaaa\nMissing: A device\nWhy it cannot run: No device is available\nTried instead: Use a simulator: The device behavior is not covered\nWays to close it: Provide a device",
        runsOneStoppedCall: false,
      },
    ]);

    const { alternatives: _alternatives, ...incompleteGap } = gap;
    const incompleteDelivery = {
      ...delivery,
      liveValidation: {
        ...delivery.liveValidation!,
        permissions: [{ ...permission(gap), request: incompleteGap }],
      },
    } as unknown as Parameters<typeof cardOfferConsents>[1];
    expect(cardOfferConsents(card, incompleteDelivery)).toBeUndefined();

    const exactEffect = permission({
      ...effect,
      forgeWrite: {
        host: "github.com",
        method: "POST",
        path: "/repos/octo/meter/issues/1/comments",
      },
    });
    const gapPermission = permission(gap);
    inLanguage("es", () => {
      const effectCard = validationRequestStrip([exactEffect], "Aprobar");
      expect(effectCard).toContain("<summary>Solicitud exacta</summary>");
      expect(effectCard).toContain(
        "github.com POST /repos/octo/meter/issues/1/comments\nSHA-256 del cuerpo: Sin cuerpo",
      );
      const effectCovers = cardOfferConsents(card, {
        ...delivery,
        liveValidation: { ...delivery.liveValidation!, permissions: [exactEffect] },
      });
      expect(effectCovers?.[1]?.covers).toContain(
        "Solicitud exacta: github.com POST /repos/octo/meter/issues/1/comments\nSHA-256 del cuerpo: Sin cuerpo",
      );
      const gapCard = validationRequestStrip([gapPermission], "Aprobar");
      expect(gapCard).toContain('<dt>Versión</dt><dd class="inf-mono">aaaaaaa</dd>');
      expect(gapCard).not.toContain("<dt>Comprobación</dt>");
    });
  });
});
