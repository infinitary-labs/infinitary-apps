// INA-12: a task moves across a linked custom connection both ways, rewriting its model ids.
import type { AccountView } from "@shared/accounts";
import { customApiViewSchema } from "@shared/customApi";
import type { CustomLink, CustomLinkMirror } from "@shared/customLink";
import { offeringKey } from "@shared/modelSlots";
import { RUNS_ON_THIS_MAC } from "@shared/repos";
import type { ComputerSignIns } from "@shared/signIns";
import { describe, expect, it, vi } from "vitest";
import { computerMoveHome, MINI, REAL_GIT_WAIT } from "../../../tests/helpers/computerMoveHome";
import { fakeCrewTimersEachTest } from "../../../tests/helpers/crewHarness";
import { CustomLinks } from "../customLinks/customLinks";
import type { CrewSupervisorOptions } from "../orchestrator/crewSupervisorOptions";
import type { ServedPool } from "../routing/computerPool";

// Real git moves: keep spawned commands at this run's own priority.
vi.mock("../utilityQos", async (importOriginal) =>
  (await import("../../../tests/helpers/unclampedQos")).unclampedQos(importOriginal),
);

fakeCrewTimersEachTest();

const HOME = "fm-custom-173241c7acccedc0";
const REMOTE = "fm-custom-88c3cd5180626d69";
const HOME_MODEL = "accounts/fireworks/models/glm-5.3-flash";
const REMOTE_MODEL = "accounts/fireworks/models/deepseek-v4p1-flash-1017";
const HOME_OTHER = "accounts/fireworks/models/deepseek-v4p1-flash-1214";
const REMOTE_OTHER = HOME_OTHER;
const FIREWORKS = "https://api.fireworks.ai/inference/v1";

function customView(accountId: string, label: string, ids: string[]) {
  return customApiViewSchema.parse({
    accountId,
    label,
    baseUrl: FIREWORKS,
    mode: "public",
    protocol: "openai-completions",
    keyPresent: true,
    noKey: false,
    headers: [],
    enabled: true,
    allowStorageDefault: false,
    certificates: [],
    models: ids.map((id) => ({
      id,
      context: 131072,
      output: 16384,
      checked: true,
      state: "checked",
    })),
  });
}

function remoteAccount(): AccountView {
  return {
    id: "acct-mini",
    providerId: REMOTE,
    kind: "api_key",
    label: "Mini Fireworks key",
    enabled: true,
    connected: true,
    pinned: false,
    createdAt: 1,
  };
}

function poolFor(provider: string, id: string): ServedPool {
  const key = offeringKey({ provider, id });
  const accounts = new Map([[provider, "acct-mini"]]);
  const modelAccounts = new Map([[key, "acct-mini"]]);
  const servedBy = new Map([[key, new Set(["acct-mini"])]]);
  const pool = {
    readings: [],
    accounts,
    modelAccounts,
    servedBy,
    available: [{ provider, id }],
    passingOver: () => pool,
    servesNow: () => true,
  };
  return pool as unknown as ServedPool;
}

/** The home's Fireworks connection, the mac mini's own, and a link the save writes first. */
async function linked(pair: boolean) {
  let stored: CustomLink[] = [];
  let said: ComputerSignIns = {
    providers: [],
    accounts: [remoteAccount()],
    quota: null,
    custom: [customView("acct-mini", "Mini Fireworks", [REMOTE_OTHER, REMOTE_MODEL])],
    served: [{ accountId: "acct-mini", models: [{ provider: REMOTE, id: REMOTE_MODEL }] }],
  };
  const home = [
    {
      providerId: HOME,
      accountId: "acct-home",
      view: customView("acct-home", "Team Fireworks", [HOME_OTHER, HOME_MODEL]),
    },
  ];
  const service = new CustomLinks({
    getLinks: () => stored,
    setLinks: (next) => {
      stored = next;
    },
    home: () => home,
    devices: {
      said: () => said,
      nameOf: () => "Kun's Mac mini",
      takes: () => true,
      inReach: () => true,
      known: () => true,
      send: async (_deviceId, remoteProviderId, mirror: CustomLinkMirror | null) => {
        const rest = (said.customLinks ?? []).filter(
          (entry) => entry.remoteProviderId !== remoteProviderId,
        );
        said = {
          ...said,
          ...(mirror
            ? { customLinks: [...rest, mirror] }
            : rest.length > 0
              ? { customLinks: rest }
              : { customLinks: undefined }),
        };
        return { ok: true as const };
      },
    },
  });
  if (pair)
    expect(
      await service.save({
        deviceId: MINI,
        remoteProviderId: REMOTE,
        homeProviderId: HOME,
        models: [{ homeModelId: HOME_MODEL, remoteModelId: REMOTE_MODEL }],
      }),
    ).toEqual({ ok: true });
  return { service, stored: () => stored };
}

function accountsStub() {
  const selected: Array<{
    taskId: string;
    provider: string;
    model?: string;
    deviceId: string | null;
  }> = [];
  const accounts = {
    selectForSpawn: (
      taskId: string,
      provider: string,
      crew?: { model: string },
      deviceId?: string | null,
    ) => {
      selected.push({
        taskId,
        provider,
        ...(crew ? { model: crew.model } : {}),
        deviceId: deviceId ?? null,
      });
      return provider === HOME ? "acct-home" : undefined;
    },
    pickForSpawn: async (_taskId: string, provider: string) => ({
      accountId: provider === HOME ? "acct-home" : undefined,
      record: () => {},
      selected: () => {},
    }),
    reselectForResume: (
      _taskId: string,
      accountId: string | null,
      _model?: { provider: string; id: string },
      deviceId?: string | null,
    ) => ({
      accountId: deviceId === MINI ? "acct-mini" : (accountId ?? "acct-home"),
      changed: false,
    }),
    labelOf: (accountId: string) =>
      accountId === "acct-home"
        ? "Team Fireworks key"
        : accountId === "acct-mini"
          ? "Mini Fireworks key"
          : undefined,
  };
  return { accounts: accounts as unknown as CrewSupervisorOptions["accounts"], selected };
}

describe("a started task on a custom connection moves across a linked connection (real git)", {
  timeout: 15_000,
}, () => {
  const { startedHere } = computerMoveHome();

  it("refuses the move when no link covers the task's model, keeping today's refusal", async () => {
    const { service } = await linked(false);
    const { accounts } = accountsStub();
    const h = await startedHere({
      routedModel: { provider: HOME, id: HOME_MODEL },
      crewmateModel: { provider: HOME, id: HOME_MODEL },
      customLinks: service,
      accounts,
      served: (machine) =>
        machine === MINI ? poolFor(REMOTE, REMOTE_MODEL) : poolFor(HOME, HOME_MODEL),
    });
    try {
      const asked = await h.supervisor.moves.requestComputerMove(h.taskId, MINI, "captain");
      expect(asked.ok).toBe(false);
      expect(asked.text).toContain("has no signed-in account that serves");
      expect(h.moveIn).not.toHaveBeenCalled();
      expect(h.tasks.get(h.taskId)?.model).toBe(`${HOME}/${HOME_MODEL}`);
    } finally {
      await h.supervisor.disposeAll();
    }
  });

  it("resolves the link both ways, naming both connections and rewriting the task's model ids", async () => {
    const { service, stored } = await linked(true);
    const { accounts, selected } = accountsStub();
    const h = await startedHere({
      routedModel: { provider: HOME, id: HOME_MODEL },
      crewmateModel: { provider: HOME, id: HOME_MODEL },
      bootModels: [
        { provider: REMOTE, id: REMOTE_MODEL },
        { provider: HOME, id: HOME_MODEL },
      ],
      customLinks: service,
      accounts,
      served: (machine) =>
        machine === MINI ? poolFor(REMOTE, REMOTE_MODEL) : poolFor(HOME, HOME_MODEL),
    });
    try {
      expect(h.tasks.get(h.taskId)?.model).toBe(`${HOME}/${HOME_MODEL}`);
      const asked = await h.supervisor.moves.requestComputerMove(h.taskId, MINI, "captain");
      expect(asked.ok).toBe(true);
      expect(asked.text).toContain("Team Fireworks (fm-custom-173241c7acccedc0)");
      expect(asked.text).toContain(`${HOME}/${HOME_MODEL}`);
      expect(asked.text).toContain("Mini Fireworks (fm-custom-88c3cd5180626d69)");
      expect(asked.text).toContain(`${REMOTE}/${REMOTE_MODEL}`);
      expect(asked.text).toContain("Kun's Mac mini's own key pays");

      h.crewmate.finishPrompt();
      await vi.waitFor(() => {
        expect(h.tasks.get(h.taskId)?.deviceId).toBe(MINI);
        expect(h.tasks.get(h.taskId)?.shape?.computer_move).toBeUndefined();
        expect(h.opened).toHaveLength(1);
      }, REAL_GIT_WAIT);
      expect(h.tasks.get(h.taskId)?.model).toBe(`${REMOTE}/${REMOTE_MODEL}`);
      expect(h.opened[0]?.model).toEqual({ provider: REMOTE, id: REMOTE_MODEL });
      expect(stored()).toHaveLength(1);

      h.boot.finishPrompt();
      const back = await h.supervisor.moves.requestComputerMove(
        h.taskId,
        RUNS_ON_THIS_MAC,
        "captain",
      );
      expect(back.ok).toBe(true);
      expect(back.text).toContain("Team Fireworks (fm-custom-173241c7acccedc0)");
      expect(back.text).toContain(`${HOME}/${HOME_MODEL}`);
      expect(back.text).toContain("Mini Fireworks (fm-custom-88c3cd5180626d69)");
      expect(back.text).toContain(`${REMOTE}/${REMOTE_MODEL}`);
      expect(back.text).toContain("own key pays");

      await vi.waitFor(() => {
        expect(h.tasks.get(h.taskId)?.deviceId).toBeNull();
        expect(h.tasks.get(h.taskId)?.shape?.computer_move).toBeUndefined();
        expect(h.sessionSpecs).toHaveLength(2);
      }, REAL_GIT_WAIT);
      expect(h.tasks.get(h.taskId)?.model).toBe(`${HOME}/${HOME_MODEL}`);
      expect(h.sessionSpecs[1]?.model).toEqual({ provider: HOME, id: HOME_MODEL });
      expect(selected).toContainEqual(
        expect.objectContaining({ provider: HOME, model: HOME_MODEL, deviceId: null }),
      );
    } finally {
      await h.supervisor.disposeAll();
    }
  });
});
