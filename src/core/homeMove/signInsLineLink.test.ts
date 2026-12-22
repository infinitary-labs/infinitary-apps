import type { CustomLinkMirror } from "@shared/customLink";
import { describe, expect, it } from "vitest";
import { signInsLine } from "./signInsLine";
import { HOME_MOVE_WORDS } from "./words";

// INA-12: the move's missing sign-ins line resolves a linked custom connection.
const HOME = "fm-custom-173241c7acccedc0";
const REMOTE = "fm-custom-88c3cd5180626d69";

const mirror: CustomLinkMirror = {
  remoteProviderId: REMOTE,
  homeProviderId: HOME,
  models: [
    {
      homeModelId: "accounts/fireworks/models/glm-5.3-flash",
      remoteModelId: "accounts/fireworks/models/deepseek-v4p1-flash-1017",
    },
  ],
};

describe("the move's missing sign-ins line for a linked custom connection", () => {
  const signedIn = {
    providers: () => [
      { id: "anthropic-claude", name: "Claude" },
      { id: HOME, name: "Team Fireworks" },
    ],
    forges: () => [],
  };
  const paired = "accounts/fireworks/models/glm-5.3-flash";
  const line = (
    chosen: { provider: string; id: string },
    there: { providers: string[]; forges: string[]; customLinks?: CustomLinkMirror[] } | null,
  ) =>
    signInsLine(
      { ...signedIn, firstMateModel: () => chosen, signInsThere: async () => there },
      "mini",
      "Mac mini",
    );

  it("treats a linked home custom connection as present there when its paired connection is signed in", async () => {
    expect(
      await line(
        { provider: HOME, id: paired },
        { providers: [REMOTE], forges: [], customLinks: [mirror] },
      ),
    ).toEqual({
      gaps: [
        {
          id: "sign-ins",
          level: "notes",
          text: HOME_MOVE_WORDS.signInAgain("Mac mini", ["Claude"]),
        },
      ],
      missing: { providers: [{ id: "anthropic-claude", name: "Claude" }], forges: [] },
    });
  });

  it("keeps naming the home custom connection when no signed-in link pairs the first mate's model", async () => {
    const cases: [string, NonNullable<Parameters<typeof line>[1]>][] = [
      [paired, { providers: [REMOTE], forges: [] }],
      [paired, { providers: [], forges: [], customLinks: [mirror] }],
      [paired, { providers: ["fm-custom-0000000000000001"], forges: [], customLinks: [mirror] }],
      [
        "accounts/fireworks/models/unpaired",
        { providers: [REMOTE], forges: [], customLinks: [mirror] },
      ],
      [paired, { providers: [REMOTE], forges: [], customLinks: [{ ...mirror, models: [] }] }],
    ];
    for (const [id, there] of cases) {
      expect(await line({ provider: HOME, id }, there)).toEqual({
        gaps: [
          {
            id: "sign-ins",
            level: "notes",
            tone: "warn",
            text: `${HOME_MOVE_WORDS.signInAgain("Mac mini", ["Claude", "Team Fireworks"])} ${HOME_MOVE_WORDS.firstMateStops("Mac mini", ["Team Fireworks"])}`,
          },
        ],
        missing: {
          providers: [
            { id: "anthropic-claude", name: "Claude" },
            { id: HOME, name: "Team Fireworks" },
          ],
          forges: [],
        },
      });
    }
  });
});
