// INA-12: links pair a home custom connection and a work computer's own by address, protocol and model ids.
import { type CustomApiView, customApiViewSchema } from "@shared/customApi";
import type { CustomLink, CustomLinkMirror } from "@shared/customLink";
import type { ComputerSignIns } from "@shared/signIns";
import { describe, expect, it, vi } from "vitest";
import { type CustomConnection, CustomLinks } from "./customLinks";

const MINI = "mini";

const HOME_FIREWORKS = "fm-custom-173241c7acccedc0";
const HOME_SECOND = "fm-custom-db043d88557a884b";
const MINI_FIREWORKS = "fm-custom-88c3cd5180626d69";
const MINI_SECOND = "fm-custom-9c78ed6fbe982345";

const FIREWORKS = "https://api.fireworks.ai/inference/v1";
const DEEPSEEK_FLASH = "accounts/fireworks/models/deepseek-v4p1-flash-1214";
const DEEPSEEK_1017 = "accounts/fireworks/models/deepseek-v4p1-flash-1017";
const GLM_FLASH = "accounts/fireworks/models/glm-5.3-flash";

type ModelSpec = { id: string; checked?: boolean; state?: "checked" | "untested" | "failed" };

function view(
  label: string,
  specs: ModelSpec[],
  overrides: { accountId?: string; baseUrl?: string; protocol?: string; enabled?: boolean } = {},
): CustomApiView {
  return customApiViewSchema.parse({
    ...(overrides.accountId ? { accountId: overrides.accountId } : {}),
    label,
    baseUrl: overrides.baseUrl ?? FIREWORKS,
    mode: "public",
    protocol: overrides.protocol ?? "openai-completions",
    keyPresent: true,
    noKey: false,
    headers: [],
    enabled: overrides.enabled ?? true,
    allowStorageDefault: false,
    certificates: [],
    models: specs.map((model) => ({
      id: model.id,
      context: 131072,
      output: 16384,
      checked: model.checked ?? true,
      state: model.state ?? "checked",
    })),
  });
}

function connection(
  providerId: string,
  accountId: string,
  label: string,
  specs: ModelSpec[],
  overrides: { baseUrl?: string; protocol?: string } = {},
): CustomConnection {
  return {
    providerId,
    accountId,
    view: view(label, specs, { accountId, ...overrides }),
  };
}

function remoteAccount(accountId: string, providerId: string, label: string) {
  return {
    id: accountId,
    providerId,
    kind: "api_key" as const,
    label,
    enabled: true,
    connected: true,
    pinned: false,
    createdAt: 1,
  };
}

function report(
  custom: CustomApiView[],
  accounts: Array<ReturnType<typeof remoteAccount>>,
  customLinks?: CustomLinkMirror[],
): ComputerSignIns {
  return {
    providers: [],
    accounts,
    quota: null,
    custom,
    served: [],
    ...(customLinks ? { customLinks } : {}),
  };
}

function world() {
  let links: CustomLink[] = [];
  let home: CustomConnection[] = [];
  let takes = true;
  let reach = true;
  let known = true;
  let said: ComputerSignIns | null = null;
  const sent: Array<{
    deviceId: string;
    remoteProviderId: string;
    mirror: CustomLinkMirror | null;
  }> = [];
  const send = vi.fn(
    async (deviceId: string, remoteProviderId: string, mirror: CustomLinkMirror | null) => {
      sent.push({ deviceId, remoteProviderId, mirror });
      if (said) {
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
      }
      return { ok: true as const };
    },
  );
  const service = new CustomLinks({
    getLinks: () => links,
    setLinks: (next) => {
      links = next;
    },
    home: () => home,
    devices: {
      said: () => said,
      nameOf: () => "Mac mini",
      takes: () => takes,
      inReach: () => reach,
      known: () => known,
      send,
    },
  });
  return {
    service,
    send,
    sent,
    setHome: (next: CustomConnection[]) => {
      home = next;
    },
    unpair: () => {
      known = false;
    },
    setSaid: (next: ComputerSignIns | null) => {
      said = next;
    },
    saidNow: () => said,
    linksNow: () => links,
    setTakes: (next: boolean) => {
      takes = next;
    },
    setReach: (next: boolean) => {
      reach = next;
    },
  };
}

/** A home Fireworks connection, its second one, and the mac mini's two copies. */
function fireworks() {
  const configured = world();
  const homeFirst = connection(HOME_FIREWORKS, "acct_home_fw", "Team Fireworks", [
    { id: DEEPSEEK_FLASH },
    { id: GLM_FLASH },
  ]);
  const homeSecond = connection(HOME_SECOND, "acct_home_second", "Other Fireworks", [
    { id: DEEPSEEK_FLASH },
  ]);
  const remoteFirst = view("Mini Fireworks", [{ id: DEEPSEEK_FLASH }, { id: DEEPSEEK_1017 }], {
    accountId: "acct_mini_fw",
  });
  const remoteSecond = view("Mini Second", [{ id: DEEPSEEK_FLASH }], {
    accountId: "acct_mini_second",
    baseUrl: "https://api.fireworks.ai/inference/v2",
  });
  configured.setHome([homeFirst, homeSecond]);
  configured.setSaid(
    report(
      [remoteFirst, remoteSecond],
      [
        remoteAccount("acct_mini_fw", MINI_FIREWORKS, "Mini Fireworks"),
        remoteAccount("acct_mini_second", MINI_SECOND, "Mini Second"),
      ],
    ),
  );
  return {
    ...configured,
    homeFirst,
    homeSecond,
    remoteFirst,
    remoteSecond,
    save: (models: Array<{ homeModelId: string; remoteModelId: string }>) =>
      configured.service.save({
        deviceId: MINI,
        remoteProviderId: MINI_FIREWORKS,
        homeProviderId: HOME_FIREWORKS,
        models,
      }),
  };
}

describe("links between a work computer's custom connections and the home's", () => {
  it("lists only home connections with the same canonical address and protocol", () => {
    const { service, homeFirst, setHome, setSaid } = fireworks();
    // A trailing slash and uppercase host are the same address.
    const same = connection(HOME_SECOND, "acct_same", "Same Address", [{ id: GLM_FLASH }], {
      baseUrl: "https://API.FIREWORKS.AI/inference/v1/",
    });
    const otherProtocol = connection(
      "fm-custom-0000000000000001",
      "acct_protocol",
      "Anthropic Gateway",
      [{ id: GLM_FLASH }],
      { protocol: "anthropic-messages" },
    );
    const otherAddress = connection(
      "fm-custom-0000000000000002",
      "acct_address",
      "Other Host",
      [{ id: GLM_FLASH }],
      { baseUrl: "https://api.example.com/inference/v1" },
    );
    setHome([homeFirst, same, otherProtocol, otherAddress]);
    setSaid(
      report(
        [
          view("Mini Fireworks", [{ id: GLM_FLASH }], { accountId: "acct_mini_fw" }),
          view("Mini Gateway", [{ id: GLM_FLASH }], {
            accountId: "acct_mini_gw",
            protocol: "anthropic-messages",
          }),
        ],
        [
          remoteAccount("acct_mini_fw", MINI_FIREWORKS, "Mini Fireworks"),
          remoteAccount("acct_mini_gw", "fm-custom-00000000000000aa", "Mini Gateway"),
        ],
      ),
    );
    expect(
      service.view(MINI, MINI_FIREWORKS).candidates.map((entry) => entry.homeProviderId),
    ).toEqual([HOME_FIREWORKS, HOME_SECOND]);
    expect(
      service
        .view(MINI, "fm-custom-00000000000000aa")
        .candidates.map((entry) => entry.homeProviderId),
    ).toEqual(["fm-custom-0000000000000001"]);
  });

  it("never saves or lists a link whose address or protocol differs", async () => {
    const { service, sent, setHome, setSaid } = fireworks();
    const other = connection(
      "fm-custom-0000000000000002",
      "acct_address",
      "Other Host",
      [{ id: GLM_FLASH }],
      { baseUrl: "https://api.example.com/inference/v1" },
    );
    setHome([other]);
    setSaid(
      report(
        [view("Mini Fireworks", [{ id: GLM_FLASH }], { accountId: "acct_mini_fw" })],
        [remoteAccount("acct_mini_fw", MINI_FIREWORKS, "Mini Fireworks")],
      ),
    );
    expect(service.view(MINI, MINI_FIREWORKS).candidates).toEqual([]);
    const wrongAddress = await service.save({
      deviceId: MINI,
      remoteProviderId: MINI_FIREWORKS,
      homeProviderId: other.providerId,
      models: [{ homeModelId: GLM_FLASH, remoteModelId: GLM_FLASH }],
    });
    expect(wrongAddress).toEqual({
      ok: false,
      text: "That connection's address or protocol does not match Other Host on this computer.",
    });
    expect(sent).toEqual([]);
    expect(service.links()).toEqual([]);
    expect(service.view(MINI, MINI_FIREWORKS).candidates).toEqual([]);
    expect(
      service.linkedMove(null, MINI, { provider: other.providerId, id: GLM_FLASH }),
    ).toBeUndefined();
  });

  it("saves a link with same-id and different-id pairs, sends its inverse, and shows it linked", async () => {
    const { service, save, sent, linksNow } = fireworks();
    const result = await save([
      { homeModelId: DEEPSEEK_FLASH, remoteModelId: DEEPSEEK_FLASH },
      { homeModelId: GLM_FLASH, remoteModelId: DEEPSEEK_1017 },
    ]);
    expect(result).toEqual({ ok: true });
    expect(linksNow()).toEqual([
      {
        deviceId: MINI,
        remoteProviderId: MINI_FIREWORKS,
        homeProviderId: HOME_FIREWORKS,
        models: [
          { homeModelId: DEEPSEEK_FLASH, remoteModelId: DEEPSEEK_FLASH },
          { homeModelId: GLM_FLASH, remoteModelId: DEEPSEEK_1017 },
        ],
      },
    ]);
    expect(sent).toEqual([
      {
        deviceId: MINI,
        remoteProviderId: MINI_FIREWORKS,
        mirror: {
          remoteProviderId: MINI_FIREWORKS,
          homeProviderId: HOME_FIREWORKS,
          models: [
            { homeModelId: DEEPSEEK_FLASH, remoteModelId: DEEPSEEK_FLASH },
            { homeModelId: GLM_FLASH, remoteModelId: DEEPSEEK_1017 },
          ],
        },
      },
    ]);
    // Neither provider id changes, and no key enters the link or its mirror.
    expect(linksNow()[0]?.homeProviderId).toBe(HOME_FIREWORKS);
    expect(linksNow()[0]?.remoteProviderId).toBe(MINI_FIREWORKS);
    expect(JSON.stringify({ links: linksNow(), sent })).not.toContain('"key"');
    const shown = service.view(MINI, MINI_FIREWORKS);
    expect(shown.link).toEqual(linksNow()[0]);
    expect(shown.homeLabel).toBe("Team Fireworks");
    expect(shown.remoteLabel).toBe("Mini Fireworks");
    expect(shown.candidates).toEqual([]);
  });

  it("keeps each computer's saved provider ids, models and checks unchanged when linking", async () => {
    const { service, save, homeFirst, remoteFirst, linksNow } = fireworks();
    const beforeHome = structuredClone(homeFirst);
    const beforeRemote = structuredClone(remoteFirst);
    expect(await save([{ homeModelId: GLM_FLASH, remoteModelId: DEEPSEEK_1017 }])).toEqual({
      ok: true,
    });
    expect(homeFirst).toEqual(beforeHome);
    expect(remoteFirst).toEqual(beforeRemote);
    expect(service.view(MINI, MINI_FIREWORKS).remoteLabel).toBe("Mini Fireworks");
    expect(linksNow()[0]).toMatchObject({
      homeProviderId: HOME_FIREWORKS,
      remoteProviderId: MINI_FIREWORKS,
    });
  });

  it("pairs each model once and refuses unlisted or repeated models", async () => {
    const { save, sent, linksNow } = fireworks();
    expect(await save([{ homeModelId: GLM_FLASH, remoteModelId: DEEPSEEK_1017 }])).toEqual({
      ok: true,
    });
    expect(
      await save([
        { homeModelId: GLM_FLASH, remoteModelId: DEEPSEEK_FLASH },
        { homeModelId: GLM_FLASH, remoteModelId: DEEPSEEK_1017 },
      ]),
    ).toEqual({ ok: false, text: "Each model pairs with one model on the other connection." });
    expect(
      await save([
        { homeModelId: DEEPSEEK_FLASH, remoteModelId: DEEPSEEK_FLASH },
        { homeModelId: GLM_FLASH, remoteModelId: DEEPSEEK_FLASH },
      ]),
    ).toEqual({ ok: false, text: "Each model pairs with one model on the other connection." });
    expect(await save([{ homeModelId: "not-a-model", remoteModelId: DEEPSEEK_FLASH }])).toEqual({
      ok: false,
      text: "Team Fireworks on this computer has no model not-a-model.",
    });
    expect(await save([{ homeModelId: GLM_FLASH, remoteModelId: "not-a-model" }])).toEqual({
      ok: false,
      text: "Mac mini's Mini Fireworks has no model not-a-model.",
    });
    expect(sent).toHaveLength(1);
    expect(linksNow()[0]?.models).toEqual([
      { homeModelId: GLM_FLASH, remoteModelId: DEEPSEEK_1017 },
    ]);
  });

  it("refuses to put a connection in a second link until it is unlinked", async () => {
    const { service, save, setSaid, linksNow, saidNow } = fireworks();
    await save([{ homeModelId: GLM_FLASH, remoteModelId: DEEPSEEK_1017 }]);
    const second = view("Mini Third", [{ id: DEEPSEEK_FLASH }], { accountId: "acct_mini_third" });
    const before = linksNow();
    const current = saidNow()!;
    setSaid({
      ...current,
      custom: [...current.custom!, second],
      accounts: [
        ...current.accounts,
        remoteAccount("acct_mini_third", "fm-custom-0000000000000003", "Mini Third"),
      ],
    });
    expect(
      await service.save({
        deviceId: MINI,
        remoteProviderId: "fm-custom-0000000000000003",
        homeProviderId: HOME_FIREWORKS,
        models: [{ homeModelId: GLM_FLASH, remoteModelId: DEEPSEEK_FLASH }],
      }),
    ).toEqual({
      ok: false,
      text: "One of these connections is already linked to another connection. Unlink it first.",
    });
    expect(
      await service.save({
        deviceId: MINI,
        remoteProviderId: MINI_FIREWORKS,
        homeProviderId: HOME_SECOND,
        models: [{ homeModelId: DEEPSEEK_FLASH, remoteModelId: DEEPSEEK_FLASH }],
      }),
    ).toEqual({
      ok: false,
      text: "One of these connections is already linked to another connection. Unlink it first.",
    });
    expect(linksNow()).toEqual(before);
    await service.remove(MINI, MINI_FIREWORKS);
    expect(await save([{ homeModelId: GLM_FLASH, remoteModelId: DEEPSEEK_1017 }])).toEqual({
      ok: true,
    });
  });

  it("unlinks both sides and tells the computer to clear its inverse", async () => {
    const { service, save, sent, saidNow, linksNow } = fireworks();
    await save([{ homeModelId: GLM_FLASH, remoteModelId: DEEPSEEK_1017 }]);
    expect(saidNow()?.customLinks).toHaveLength(1);
    await service.remove(MINI, MINI_FIREWORKS);
    expect(linksNow()).toEqual([]);
    expect(sent.at(-1)).toEqual({ deviceId: MINI, remoteProviderId: MINI_FIREWORKS, mirror: null });
    expect(saidNow()?.customLinks).toBeUndefined();
    expect(service.view(MINI, MINI_FIREWORKS).link).toBeNull();
    expect(service.view(MINI, MINI_FIREWORKS).candidates).toHaveLength(2);
  });

  it("removes the link on both sides when either connection is removed or changes address or protocol", async () => {
    const first = fireworks();
    await first.save([{ homeModelId: GLM_FLASH, remoteModelId: DEEPSEEK_1017 }]);
    // The home connection is removed.
    first.setHome([first.homeSecond]);
    expect(first.service.links()).toEqual([]);
    expect(first.linksNow()).toEqual([]);
    await vi.waitFor(() => expect(first.sent.at(-1)?.mirror).toBeNull());
    expect(first.saidNow()?.customLinks).toBeUndefined();

    // A save of the home connection at a new address leaves its old link removed.
    const edited = fireworks();
    await edited.save([{ homeModelId: GLM_FLASH, remoteModelId: DEEPSEEK_1017 }]);
    edited.service.dropHome(HOME_FIREWORKS);
    expect(edited.linksNow()).toEqual([]);
    await vi.waitFor(() => expect(edited.sent.at(-1)?.mirror).toBeNull());
    expect(edited.saidNow()?.customLinks).toBeUndefined();

    // The home connection's protocol changes: the stored link no longer matches.
    const second = fireworks();
    await second.save([{ homeModelId: GLM_FLASH, remoteModelId: DEEPSEEK_1017 }]);
    second.setHome([
      connection(HOME_FIREWORKS, "acct_home_fw", "Team Fireworks", [{ id: GLM_FLASH }], {
        protocol: "anthropic-messages",
      }),
      second.homeSecond,
    ]);
    second.service.reconcileHome();
    expect(second.linksNow()).toEqual([]);
    await vi.waitFor(() => expect(second.sent.at(-1)?.mirror).toBeNull());
    expect(second.saidNow()?.customLinks).toBeUndefined();

    // The mac mini's connection changes address or goes away.
    const third = fireworks();
    await third.save([{ homeModelId: GLM_FLASH, remoteModelId: DEEPSEEK_1017 }]);
    third.setSaid({
      ...third.saidNow()!,
      custom: [
        view("Mini Fireworks", [{ id: DEEPSEEK_FLASH }, { id: DEEPSEEK_1017 }], {
          accountId: "acct_mini_fw",
          baseUrl: "https://api.fireworks.ai/inference/v2",
        }),
      ],
    });
    third.service.reconcileDevice(MINI);
    expect(third.linksNow()).toEqual([]);
    await vi.waitFor(() => expect(third.sent.at(-1)?.mirror).toBeNull());
    expect(third.saidNow()?.customLinks).toBeUndefined();

    const fourth = fireworks();
    await fourth.save([{ homeModelId: GLM_FLASH, remoteModelId: DEEPSEEK_1017 }]);
    fourth.setSaid({
      ...fourth.saidNow()!,
      custom: [],
      accounts: [],
    });
    fourth.service.reconcileDevice(MINI);
    expect(fourth.linksNow()).toEqual([]);
    await vi.waitFor(() => expect(fourth.sent.at(-1)?.mirror).toBeNull());
    expect(fourth.saidNow()?.customLinks).toBeUndefined();
    expect(
      fourth.service.linkedMove(null, MINI, { provider: HOME_FIREWORKS, id: GLM_FLASH }),
    ).toBeUndefined();
  });

  it("sends again a link the computer lost and clears an inverse that has no link here", async () => {
    const { service, save, sent, saidNow, setSaid, remoteFirst } = fireworks();
    await save([{ homeModelId: GLM_FLASH, remoteModelId: DEEPSEEK_1017 }]);
    const current = saidNow()!;
    // The mac mini restarted holding no inverse.
    setSaid({ ...current, customLinks: undefined });
    service.reconcileDevice(MINI);
    await vi.waitFor(() => expect(sent).toHaveLength(2));
    expect(sent[1]?.mirror).toEqual({
      remoteProviderId: MINI_FIREWORKS,
      homeProviderId: HOME_FIREWORKS,
      models: [{ homeModelId: GLM_FLASH, remoteModelId: DEEPSEEK_1017 }],
    });
    await vi.waitFor(() => expect(saidNow()?.customLinks).toHaveLength(1));

    // The computer holds an inverse for a link this computer does not keep.
    setSaid({
      ...current,
      custom: [remoteFirst],
      customLinks: [
        ...current.customLinks!,
        { remoteProviderId: MINI_SECOND, homeProviderId: HOME_SECOND, models: [] },
      ],
    });
    service.reconcileDevice(MINI);
    await vi.waitFor(() =>
      expect(sent.slice(2)).toEqual([
        { deviceId: MINI, remoteProviderId: MINI_SECOND, mirror: null },
      ]),
    );
  });

  it("keeps a link while its computer has not reported, and drops it once that computer is unpaired", async () => {
    const { service, save, sent, setSaid, unpair, linksNow } = fireworks();
    await save([{ homeModelId: GLM_FLASH, remoteModelId: DEEPSEEK_1017 }]);
    const saved = linksNow();
    // This computer restarted and has not heard the mac mini.
    setSaid(null);
    expect(service.view(MINI, MINI_FIREWORKS).link).toEqual(saved[0]);
    service.reconcileHome();
    expect(linksNow()).toEqual(saved);
    expect(sent).toHaveLength(1);
    unpair();
    expect(service.links()).toEqual([]);
  });

  it("sends orders for one connection in turn and tries a refused one again", async () => {
    const { service, save, send, sent, saidNow, setSaid } = fireworks();
    await save([{ homeModelId: GLM_FLASH, remoteModelId: DEEPSEEK_1017 }]);
    const held = saidNow()!;
    // The mac mini holds an older pairing, and its answer to the next order is slow.
    setSaid({
      ...held,
      customLinks: [{ ...held.customLinks![0]!, models: [] }],
    });
    let answer = () => {};
    send.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          answer = () => resolve({ ok: true });
        }),
    );
    service.reconcileDevice(MINI);
    const unlinked = service.remove(MINI, MINI_FIREWORKS);
    await vi.waitFor(() => expect(send).toHaveBeenCalledTimes(2));
    answer();
    await unlinked;
    expect(sent.at(-1)).toEqual({ deviceId: MINI, remoteProviderId: MINI_FIREWORKS, mirror: null });

    // A refused order leaves the mirror there; the next report sends it again.
    setSaid(held);
    send.mockRejectedValueOnce(new Error("The connection dropped."));
    service.reconcileDevice(MINI);
    await vi.waitFor(() => expect(send).toHaveBeenCalledTimes(4));
    service.reconcileDevice(MINI);
    await vi.waitFor(() => expect(saidNow()?.customLinks).toBeUndefined());
  });

  it("does not link anything on its own when only the address and models match", () => {
    const { service, send, linksNow } = fireworks();
    service.reconcileDevice(MINI);
    expect(send).not.toHaveBeenCalled();
    expect(linksNow()).toEqual([]);
    expect(
      service.linkedMove(null, MINI, { provider: HOME_FIREWORKS, id: DEEPSEEK_FLASH }),
    ).toBeUndefined();
    expect(service.view(MINI, MINI_FIREWORKS).link).toBeNull();
  });

  it("refuses to save when the computer is out of reach or older than the link order", async () => {
    const { service, save, setReach, setTakes, send } = fireworks();
    setReach(false);
    expect(await save([{ homeModelId: GLM_FLASH, remoteModelId: DEEPSEEK_1017 }])).toEqual({
      ok: false,
      text: "Mac mini is out of reach, so nothing was linked.",
    });
    setReach(true);
    setTakes(false);
    expect(await save([{ homeModelId: GLM_FLASH, remoteModelId: DEEPSEEK_1017 }])).toEqual({
      ok: false,
      text: "Update Infinitary on Mac mini to link custom connections.",
    });
    expect(send).not.toHaveBeenCalled();
    expect(service.links()).toEqual([]);
  });

  it("resolves a link for a move both ways and leaves unpaired models unlinked", async () => {
    const { service, save } = fireworks();
    await save([
      { homeModelId: DEEPSEEK_FLASH, remoteModelId: DEEPSEEK_FLASH },
      { homeModelId: GLM_FLASH, remoteModelId: DEEPSEEK_1017 },
    ]);
    const there = service.linkedMove(null, MINI, { provider: HOME_FIREWORKS, id: DEEPSEEK_FLASH });
    expect(there).toMatchObject({
      provider: MINI_FIREWORKS,
      id: DEEPSEEK_FLASH,
      homeLabel: "Team Fireworks",
      remoteLabel: "Mini Fireworks",
    });
    const differentIds = service.linkedMove(null, MINI, {
      provider: HOME_FIREWORKS,
      id: GLM_FLASH,
    });
    expect(differentIds).toMatchObject({ provider: MINI_FIREWORKS, id: DEEPSEEK_1017 });
    const back = service.linkedMove(MINI, null, { provider: MINI_FIREWORKS, id: DEEPSEEK_1017 });
    expect(back).toMatchObject({ provider: HOME_FIREWORKS, id: GLM_FLASH });
    // A home model with no pair, or another provider's model, has no link.
    expect(
      service.linkedMove(null, MINI, { provider: HOME_FIREWORKS, id: "unpaired-model" }),
    ).toBeUndefined();
    expect(
      service.linkedMove(null, MINI, { provider: HOME_SECOND, id: DEEPSEEK_FLASH }),
    ).toBeUndefined();
    expect(
      service.linkedMove(MINI, null, { provider: MINI_FIREWORKS, id: "unpaired-model" }),
    ).toBeUndefined();
    // A move another computer's way is not this link.
    expect(
      service.linkedMove(null, "other", { provider: HOME_FIREWORKS, id: DEEPSEEK_FLASH }),
    ).toBeUndefined();
  });
});
