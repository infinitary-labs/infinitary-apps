// Links live only on the home computer: one per connection and work computer, kept while both connections match, counting Use-followed connections and holding up to 100 pairs.
import { type CustomApiView, customApiViewSchema } from "@shared/customApi";
import { type CustomLink, customLinkSchema } from "@shared/customLink";
import type { ComputerSignIns } from "@shared/signIns";
import { describe, expect, it } from "vitest";
import { type CustomConnection, CustomLinks } from "./customLinks";

const MINI = "mini";
const STUDIO = "studio";

const HOME_FIREWORKS = "fm-custom-173241c7acccedc0";
const HOME_SECOND = "fm-custom-db043d88557a884b";
const MINI_FIREWORKS = "fm-custom-88c3cd5180626d69";
const MINI_SECOND = "fm-custom-9c78ed6fbe982345";
const MINI_ALT = "fm-custom-0000000000000003";
const STUDIO_FIREWORKS = "fm-custom-0000000000000004";

const FIREWORKS = "https://api.fireworks.ai/inference/v1";
const DEEPSEEK_FLASH = "accounts/fireworks/models/deepseek-v4p1-flash-1214";
const DEEPSEEK_1017 = "accounts/fireworks/models/deepseek-v4p1-flash-1017";
const GLM_FLASH = "accounts/fireworks/models/glm-5.3-flash";

type ModelSpec = { id: string; checked?: boolean; state?: "checked" | "untested" | "failed" };

function view(
  label: string,
  specs: ModelSpec[],
  overrides: {
    accountId?: string;
    baseUrl?: string;
    protocol?: string;
    enabled?: boolean;
    home?: { name: string; state: "current" | "changed" | "missing" };
  } = {},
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
    ...(overrides.home ? { home: overrides.home } : {}),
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
): ComputerSignIns {
  return {
    providers: [],
    accounts,
    quota: null,
    custom,
    served: [],
  };
}

function world() {
  let links: CustomLink[] = [];
  let home: CustomConnection[] = [];
  const devices = new Map<string, { name: string; said: ComputerSignIns | null; known: boolean }>();
  const service = new CustomLinks({
    getLinks: () => links,
    setLinks: (next) => {
      links = next;
    },
    home: () => home,
    devices: {
      ids: () => [...devices.keys()],
      said: (deviceId) => devices.get(deviceId)?.said ?? null,
      nameOf: (deviceId) => devices.get(deviceId)?.name ?? deviceId,
      known: (deviceId) => devices.get(deviceId)?.known ?? true,
    },
  });
  return {
    service,
    setHome: (next: CustomConnection[]) => {
      home = next;
    },
    setSaid: (deviceId: string, next: ComputerSignIns | null) => {
      const device = devices.get(deviceId) ?? { name: deviceId, said: null, known: true };
      devices.set(deviceId, { ...device, said: next });
    },
    setKnown: (deviceId: string, next: boolean) => {
      const device = devices.get(deviceId) ?? { name: deviceId, said: null, known: true };
      devices.set(deviceId, { ...device, known: next });
    },
    addDevice: (deviceId: string, name: string, said: ComputerSignIns | null = null) => {
      const current = devices.get(deviceId);
      devices.set(deviceId, { name, said: said ?? current?.said ?? null, known: true });
      return deviceId;
    },
    linksNow: () => links,
  };
}

/** A home Fireworks connection, its second one, and the Mac mini's two copies. */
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
    MINI,
    report(
      [remoteFirst, remoteSecond],
      [
        remoteAccount("acct_mini_fw", MINI_FIREWORKS, "Mini Fireworks"),
        remoteAccount("acct_mini_second", MINI_SECOND, "Mini Second"),
      ],
    ),
  );
  configured.addDevice(MINI, "Mac mini");
  return {
    ...configured,
    homeFirst,
    homeSecond,
    remoteFirst,
    remoteSecond,
    save: (
      models: Array<{ homeModelId: string; remoteModelId: string }>,
      ids: { deviceId?: string; remoteProviderId?: string; homeProviderId?: string } = {},
    ) =>
      configured.service.save({
        deviceId: ids.deviceId ?? MINI,
        remoteProviderId: ids.remoteProviderId ?? MINI_FIREWORKS,
        homeProviderId: ids.homeProviderId ?? HOME_FIREWORKS,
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
      MINI,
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
    const { service, setHome, setSaid, linksNow } = fireworks();
    const other = connection(
      "fm-custom-0000000000000002",
      "acct_address",
      "Other Host",
      [{ id: GLM_FLASH }],
      { baseUrl: "https://api.example.com/inference/v1" },
    );
    setHome([other]);
    setSaid(
      MINI,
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
    expect(linksNow()).toEqual([]);
    expect(service.links()).toEqual([]);
  });

  it("saves a link only on this computer and shows it linked", async () => {
    const { service, save, linksNow } = fireworks();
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
    // Only ids and model pairs enter a link; neither provider id changes.
    expect(Object.keys(linksNow()[0] ?? {}).sort()).toEqual([
      "deviceId",
      "homeProviderId",
      "models",
      "remoteProviderId",
    ]);
    expect(linksNow()[0]?.homeProviderId).toBe(HOME_FIREWORKS);
    expect(linksNow()[0]?.remoteProviderId).toBe(MINI_FIREWORKS);
    expect(JSON.stringify(linksNow())).not.toContain("key");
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
    const withSecret = customLinkSchema.parse({
      deviceId: MINI,
      remoteProviderId: MINI_FIREWORKS,
      homeProviderId: HOME_FIREWORKS,
      models: [],
      key: "sk-secret",
    } as unknown as CustomLink);
    expect("key" in withSecret).toBe(false);
  });

  it("pairs each model once and refuses unlisted or repeated models", async () => {
    const { save, linksNow } = fireworks();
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
    expect(linksNow()[0]?.models).toEqual([
      { homeModelId: GLM_FLASH, remoteModelId: DEEPSEEK_1017 },
    ]);
  });

  it("shares the connection limit of 100 model pairs", async () => {
    const configured = world();
    const specs = Array.from({ length: 100 }, (_, at) => ({ id: `model-${at}` }));
    const home = connection(HOME_FIREWORKS, "acct_home", "Large Home", specs);
    const remote = view("Large Mini", specs, { accountId: "acct_large" });
    configured.setHome([home]);
    configured.setSaid(
      MINI,
      report([remote], [remoteAccount("acct_large", MINI_FIREWORKS, "Large Mini")]),
    );
    const pairs = specs.map(({ id }) => ({ homeModelId: id, remoteModelId: id }));
    expect(
      customLinkSchema.safeParse({
        deviceId: MINI,
        remoteProviderId: MINI_FIREWORKS,
        homeProviderId: HOME_FIREWORKS,
        models: pairs,
      }).success,
    ).toBe(true);
    expect(
      customLinkSchema.safeParse({
        deviceId: MINI,
        remoteProviderId: MINI_FIREWORKS,
        homeProviderId: HOME_FIREWORKS,
        models: [...pairs, { homeModelId: "extra", remoteModelId: "extra" }],
      }).success,
    ).toBe(false);
    expect(
      await configured.service.save({
        deviceId: MINI,
        remoteProviderId: MINI_FIREWORKS,
        homeProviderId: HOME_FIREWORKS,
        models: pairs,
      }),
    ).toEqual({ ok: true });
    expect(configured.linksNow()[0]?.models).toHaveLength(100);
    expect(configured.service.view(MINI, MINI_FIREWORKS).link?.models).toHaveLength(100);
    expect(configured.service.view(MINI, MINI_FIREWORKS).candidates).toEqual([]);
  });

  it("allows one link per connection and work computer, so two work computers can both link", async () => {
    const configured = fireworks();
    const miniAlt = view("Mini Alt", [{ id: DEEPSEEK_FLASH }, { id: GLM_FLASH }], {
      accountId: "acct_mini_alt",
    });
    const studio = view("Studio Fireworks", [{ id: DEEPSEEK_FLASH }, { id: GLM_FLASH }], {
      accountId: "acct_studio_fw",
    });
    const miniSaid = report(
      [configured.remoteFirst, miniAlt],
      [
        remoteAccount("acct_mini_fw", MINI_FIREWORKS, "Mini Fireworks"),
        remoteAccount("acct_mini_alt", MINI_ALT, "Mini Alt"),
      ],
    );
    configured.setSaid(MINI, miniSaid);
    configured.setSaid(
      STUDIO,
      report([studio], [remoteAccount("acct_studio_fw", STUDIO_FIREWORKS, "Studio Fireworks")]),
    );
    configured.addDevice(MINI, "Mac mini", miniSaid);
    configured.addDevice(
      STUDIO,
      "Studio",
      report([studio], [remoteAccount("acct_studio_fw", STUDIO_FIREWORKS, "Studio Fireworks")]),
    );
    expect(
      await configured.save([{ homeModelId: GLM_FLASH, remoteModelId: DEEPSEEK_1017 }]),
    ).toEqual({ ok: true });
    expect(
      await configured.save([{ homeModelId: GLM_FLASH, remoteModelId: GLM_FLASH }], {
        deviceId: STUDIO,
        remoteProviderId: STUDIO_FIREWORKS,
        homeProviderId: HOME_FIREWORKS,
      }),
    ).toEqual({ ok: true });
    expect(configured.linksNow()).toHaveLength(2);
    // The same work computer cannot link its second connection to the same home connection.
    expect(
      await configured.save([{ homeModelId: GLM_FLASH, remoteModelId: GLM_FLASH }], {
        remoteProviderId: MINI_ALT,
      }),
    ).toEqual({
      ok: false,
      text: "One of these connections is already linked to another connection.",
    });
    // The same work computer cannot link its first connection to a second home connection.
    expect(
      await configured.save([{ homeModelId: DEEPSEEK_FLASH, remoteModelId: DEEPSEEK_FLASH }], {
        homeProviderId: HOME_SECOND,
      }),
    ).toEqual({
      ok: false,
      text: "One of these connections is already linked to another connection.",
    });
    // A different home connection is offered for the unlinked second work connection.
    expect(
      configured.service.view(MINI, MINI_ALT).candidates.map((entry) => entry.homeProviderId),
    ).toEqual([HOME_SECOND]);
  });

  it("says a connection is already linked instead of saying none matches", async () => {
    const configured = fireworks();
    const miniAlt = view("Mini Alt", [{ id: DEEPSEEK_FLASH }, { id: GLM_FLASH }], {
      accountId: "acct_mini_alt",
    });
    const onlyHome = connection(HOME_FIREWORKS, "acct_home_fw", "Team Fireworks", [
      { id: DEEPSEEK_FLASH },
      { id: GLM_FLASH },
    ]);
    configured.setHome([onlyHome]);
    configured.setSaid(
      MINI,
      report(
        [configured.remoteFirst, miniAlt],
        [
          remoteAccount("acct_mini_fw", MINI_FIREWORKS, "Mini Fireworks"),
          remoteAccount("acct_mini_alt", MINI_ALT, "Mini Alt"),
        ],
      ),
    );
    expect(
      await configured.save([{ homeModelId: GLM_FLASH, remoteModelId: DEEPSEEK_1017 }]),
    ).toEqual({
      ok: true,
    });
    const other = configured.service.view(MINI, MINI_ALT);
    expect(other.link).toBeNull();
    expect(other.candidates).toEqual([]);
    expect(other.alreadyLinked).toBe(true);
    expect(configured.service.view(MINI, MINI_FIREWORKS).candidates).toEqual([]);
    expect(configured.service.view(MINI, MINI_FIREWORKS).link).not.toBeNull();
  });

  it("counts a connection that follows a home connection by account id as linked", () => {
    const configured = world();
    const home = connection(HOME_FIREWORKS, "acct_home_fw", "Team Fireworks", [
      { id: DEEPSEEK_FLASH },
      { id: GLM_FLASH },
    ]);
    const followed = view("Followed Fireworks", [{ id: DEEPSEEK_FLASH }, { id: DEEPSEEK_1017 }], {
      accountId: "acct_followed",
      home: { name: "acct_home_fw", state: "current" },
    });
    const mismatched = view("Mismatched Follow", [{ id: DEEPSEEK_FLASH }], {
      accountId: "acct_followed_other",
      baseUrl: "https://api.fireworks.ai/inference/v2",
      home: { name: "acct_home_fw", state: "current" },
    });
    configured.setHome([home]);
    configured.setSaid(
      MINI,
      report(
        [followed, mismatched],
        [
          remoteAccount("acct_followed", MINI_FIREWORKS, "Followed Fireworks"),
          remoteAccount("acct_followed_other", MINI_SECOND, "Mismatched Follow"),
        ],
      ),
    );
    configured.addDevice(MINI, "Mac mini");
    expect(configured.linksNow()).toEqual([]);
    expect(configured.service.links()).toEqual([
      {
        deviceId: MINI,
        remoteProviderId: MINI_FIREWORKS,
        homeProviderId: HOME_FIREWORKS,
        models: [{ homeModelId: DEEPSEEK_FLASH, remoteModelId: DEEPSEEK_FLASH }],
      },
    ]);
    const shown = configured.service.view(MINI, MINI_FIREWORKS);
    expect(shown.link?.models).toEqual([
      { homeModelId: DEEPSEEK_FLASH, remoteModelId: DEEPSEEK_FLASH },
    ]);
    expect(shown.homeLabel).toBe("Team Fireworks");
    expect(shown.remoteLabel).toBe("Followed Fireworks");
    expect(shown.candidates).toEqual([]);
    expect(configured.service.view(MINI, MINI_SECOND).link).toBeNull();
    expect(configured.service.view(MINI, MINI_SECOND).candidates).toEqual([]);
  });

  it("keeps one link per home connection on a work computer when a stored link and a Use-followed connection meet", async () => {
    const configured = world();
    const home = connection(HOME_FIREWORKS, "acct_home_fw", "Team Fireworks", [
      { id: DEEPSEEK_FLASH },
      { id: GLM_FLASH },
    ]);
    const remote = view("Mini Fireworks", [{ id: DEEPSEEK_FLASH }, { id: DEEPSEEK_1017 }], {
      accountId: "acct_mini_fw",
    });
    const followed = view("Followed Fireworks", [{ id: DEEPSEEK_FLASH }, { id: GLM_FLASH }], {
      accountId: "acct_followed",
      home: { name: "acct_home_fw", state: "current" },
    });
    const miniAccount = remoteAccount("acct_mini_fw", MINI_FIREWORKS, "Mini Fireworks");
    const followedAccount = remoteAccount("acct_followed", MINI_SECOND, "Followed Fireworks");
    configured.setHome([home]);
    configured.setSaid(MINI, report([remote], [miniAccount]));
    configured.addDevice(MINI, "Mac mini");
    expect(
      await configured.service.save({
        deviceId: MINI,
        remoteProviderId: MINI_FIREWORKS,
        homeProviderId: HOME_FIREWORKS,
        models: [{ homeModelId: DEEPSEEK_FLASH, remoteModelId: DEEPSEEK_FLASH }],
      }),
    ).toEqual({ ok: true });
    configured.setSaid(MINI, report([remote, followed], [miniAccount, followedAccount]));
    expect(configured.service.links()).toEqual([
      {
        deviceId: MINI,
        remoteProviderId: MINI_FIREWORKS,
        homeProviderId: HOME_FIREWORKS,
        models: [{ homeModelId: DEEPSEEK_FLASH, remoteModelId: DEEPSEEK_FLASH }],
      },
    ]);
    const shown = configured.service.view(MINI, MINI_SECOND);
    expect(shown.link).toBeNull();
    expect(shown.alreadyLinked).toBe(true);
    expect(
      await configured.service.save({
        deviceId: MINI,
        remoteProviderId: MINI_FIREWORKS,
        homeProviderId: HOME_FIREWORKS,
        models: [{ homeModelId: GLM_FLASH, remoteModelId: DEEPSEEK_1017 }],
      }),
    ).toEqual({ ok: true });
    expect(configured.service.links()).toEqual([
      {
        deviceId: MINI,
        remoteProviderId: MINI_FIREWORKS,
        homeProviderId: HOME_FIREWORKS,
        models: [{ homeModelId: GLM_FLASH, remoteModelId: DEEPSEEK_1017 }],
      },
    ]);
  });

  it("counts only one Use-followed connection per home connection on a work computer", () => {
    const configured = world();
    const home = connection(HOME_FIREWORKS, "acct_home_fw", "Team Fireworks", [
      { id: DEEPSEEK_FLASH },
      { id: GLM_FLASH },
    ]);
    const first = view("First Follow", [{ id: DEEPSEEK_FLASH }], {
      accountId: "acct_first",
      home: { name: "acct_home_fw", state: "current" },
    });
    const second = view("Second Follow", [{ id: GLM_FLASH }], {
      accountId: "acct_second",
      home: { name: "acct_home_fw", state: "current" },
    });
    configured.setHome([home]);
    configured.setSaid(
      MINI,
      report(
        [first, second],
        [
          remoteAccount("acct_first", MINI_FIREWORKS, "First Follow"),
          remoteAccount("acct_second", MINI_SECOND, "Second Follow"),
        ],
      ),
    );
    configured.addDevice(MINI, "Mac mini");
    expect(configured.service.links()).toEqual([
      {
        deviceId: MINI,
        remoteProviderId: MINI_FIREWORKS,
        homeProviderId: HOME_FIREWORKS,
        models: [{ homeModelId: DEEPSEEK_FLASH, remoteModelId: DEEPSEEK_FLASH }],
      },
    ]);
    expect(configured.service.view(MINI, MINI_FIREWORKS).link).not.toBeNull();
    expect(configured.service.view(MINI, MINI_SECOND).link).toBeNull();
    expect(configured.service.view(MINI, MINI_SECOND).alreadyLinked).toBe(true);
  });

  it("refuses a stored link over a connection that already follows a home connection", async () => {
    const configured = world();
    const home = connection(HOME_FIREWORKS, "acct_home_fw", "Team Fireworks", [
      { id: DEEPSEEK_FLASH },
      { id: GLM_FLASH },
    ]);
    const followed = view("Followed Fireworks", [{ id: DEEPSEEK_FLASH }, { id: GLM_FLASH }], {
      accountId: "acct_followed",
      home: { name: "acct_home_fw", state: "current" },
    });
    configured.setHome([home]);
    configured.setSaid(
      MINI,
      report([followed], [remoteAccount("acct_followed", MINI_FIREWORKS, "Followed Fireworks")]),
    );
    configured.addDevice(MINI, "Mac mini");
    expect(
      await configured.service.save({
        deviceId: MINI,
        remoteProviderId: MINI_FIREWORKS,
        homeProviderId: HOME_FIREWORKS,
        models: [{ homeModelId: DEEPSEEK_FLASH, remoteModelId: DEEPSEEK_FLASH }],
      }),
    ).toEqual({
      ok: false,
      text: "One of these connections is already linked to another connection.",
    });
    expect(configured.linksNow()).toEqual([]);
  });

  it("leaves out a link that does not match now and counts it again when both connections match", async () => {
    // A home edit that saves a new connection leaves the original and its link.
    const edited = fireworks();
    await edited.save([{ homeModelId: GLM_FLASH, remoteModelId: DEEPSEEK_1017 }]);
    const saved = edited.linksNow();
    const newHome = connection(
      "fm-custom-0000000000000005",
      "acct_home_new",
      "New Team Fireworks",
      [{ id: GLM_FLASH }],
      { baseUrl: "https://api.fireworks.ai/inference/v2" },
    );
    edited.setHome([edited.homeFirst, edited.homeSecond, newHome]);
    expect(edited.service.links()).toEqual(saved);
    expect(edited.linksNow()).toEqual(saved);
    expect(edited.service.view(MINI, MINI_FIREWORKS).link).not.toBeNull();

    // Removing the old home connection leaves its link out while the stored row stays.
    edited.setHome([edited.homeSecond, newHome]);
    expect(edited.service.links()).toEqual([]);
    expect(edited.linksNow()).toEqual(saved);
    expect(edited.service.view(MINI, MINI_FIREWORKS).link).toBeNull();
    edited.setHome([edited.homeFirst, edited.homeSecond, newHome]);
    expect(edited.service.links()).toEqual(saved);

    // A home connection whose protocol changes no longer matches.
    const protocol = fireworks();
    await protocol.save([{ homeModelId: GLM_FLASH, remoteModelId: DEEPSEEK_1017 }]);
    const savedProtocol = protocol.linksNow();
    protocol.setHome([
      connection(HOME_FIREWORKS, "acct_home_fw", "Team Fireworks", [{ id: GLM_FLASH }], {
        protocol: "anthropic-messages",
      }),
      protocol.homeSecond,
    ]);
    expect(protocol.service.links()).toEqual([]);
    expect(protocol.linksNow()).toEqual(savedProtocol);
    protocol.setHome([protocol.homeFirst, protocol.homeSecond]);
    expect(protocol.service.links()).toEqual(savedProtocol);

    // A work connection that changes address no longer matches.
    const changed = fireworks();
    await changed.save([{ homeModelId: GLM_FLASH, remoteModelId: DEEPSEEK_1017 }]);
    const savedChanged = changed.linksNow();
    const miniAccounts = [
      remoteAccount("acct_mini_fw", MINI_FIREWORKS, "Mini Fireworks"),
      remoteAccount("acct_mini_second", MINI_SECOND, "Mini Second"),
    ];
    changed.setSaid(
      MINI,
      report(
        [
          view("Mini Fireworks", [{ id: DEEPSEEK_FLASH }, { id: DEEPSEEK_1017 }], {
            accountId: "acct_mini_fw",
            baseUrl: "https://api.fireworks.ai/inference/v2",
          }),
        ],
        miniAccounts,
      ),
    );
    expect(changed.service.links()).toEqual([]);
    expect(changed.linksNow()).toEqual(savedChanged);
    changed.setSaid(MINI, report([changed.remoteFirst, changed.remoteSecond], miniAccounts));
    expect(changed.service.links()).toEqual(savedChanged);

    // A removed work connection leaves its link out while its computer is paired.
    const removed = fireworks();
    await removed.save([{ homeModelId: GLM_FLASH, remoteModelId: DEEPSEEK_1017 }]);
    const savedRemoved = removed.linksNow();
    removed.setSaid(MINI, report([], []));
    expect(removed.service.links()).toEqual([]);
    expect(removed.linksNow()).toEqual(savedRemoved);
    removed.setSaid(MINI, report([removed.remoteFirst, removed.remoteSecond], miniAccounts));
    expect(removed.service.links()).toEqual(savedRemoved);
  });

  it("keeps a link while a connection list is empty and counts it again when the list returns", async () => {
    const configured = fireworks();
    await configured.save([{ homeModelId: GLM_FLASH, remoteModelId: DEEPSEEK_1017 }]);
    const saved = configured.linksNow();
    // An unreadable home account list looks empty.
    configured.setHome([]);
    expect(configured.service.links()).toEqual([]);
    expect(configured.linksNow()).toEqual(saved);
    expect(configured.service.view(MINI, MINI_FIREWORKS).link).toBeNull();
    configured.setHome([configured.homeFirst, configured.homeSecond]);
    expect(configured.service.links()).toEqual(saved);
    expect(configured.service.view(MINI, MINI_FIREWORKS).link).toEqual(saved[0]);
    // A work computer that cannot read its list also reports no connections.
    configured.setSaid(MINI, report([], []));
    expect(configured.service.links()).toEqual([]);
    expect(configured.linksNow()).toEqual(saved);
    configured.setSaid(
      MINI,
      report(
        [configured.remoteFirst, configured.remoteSecond],
        [
          remoteAccount("acct_mini_fw", MINI_FIREWORKS, "Mini Fireworks"),
          remoteAccount("acct_mini_second", MINI_SECOND, "Mini Second"),
        ],
      ),
    );
    expect(configured.service.links()).toEqual(saved);
  });

  it("replaces a stored link of either connection on a save and keeps the rest", async () => {
    const configured = fireworks();
    const homeV2 = connection(
      "fm-custom-0000000000000006",
      "acct_home_v2",
      "Team Fireworks v2",
      [{ id: DEEPSEEK_FLASH }],
      { baseUrl: "https://api.fireworks.ai/inference/v2" },
    );
    const miniAlt = view("Mini Alt", [{ id: DEEPSEEK_FLASH }], {
      accountId: "acct_mini_alt",
      baseUrl: "https://api.fireworks.ai/inference/v2",
    });
    const accounts = [
      remoteAccount("acct_mini_fw", MINI_FIREWORKS, "Mini Fireworks"),
      remoteAccount("acct_mini_second", MINI_SECOND, "Mini Second"),
      remoteAccount("acct_mini_alt", MINI_ALT, "Mini Alt"),
    ];
    configured.setHome([configured.homeFirst, configured.homeSecond, homeV2]);
    configured.setSaid(
      MINI,
      report([configured.remoteFirst, configured.remoteSecond, miniAlt], accounts),
    );
    await configured.save([{ homeModelId: GLM_FLASH, remoteModelId: DEEPSEEK_1017 }]);
    await configured.save([{ homeModelId: DEEPSEEK_FLASH, remoteModelId: DEEPSEEK_FLASH }], {
      remoteProviderId: MINI_SECOND,
      homeProviderId: homeV2.providerId,
    });
    // Both stored links stop matching: one connection is missing on each side.
    configured.setHome([configured.homeSecond, homeV2]);
    configured.setSaid(
      MINI,
      report(
        [configured.remoteFirst, miniAlt],
        accounts.filter((a) => a.providerId !== MINI_SECOND),
      ),
    );
    expect(configured.service.links()).toEqual([]);
    expect(configured.linksNow()).toHaveLength(2);
    // A save replaces the stored link of the same work connection and keeps the other.
    expect(
      await configured.save([{ homeModelId: DEEPSEEK_FLASH, remoteModelId: DEEPSEEK_FLASH }], {
        homeProviderId: configured.homeSecond.providerId,
      }),
    ).toEqual({ ok: true });
    expect(configured.linksNow()).toHaveLength(2);
    expect(configured.service.links()).toHaveLength(1);
    expect(configured.linksNow()).toContainEqual(
      expect.objectContaining({
        remoteProviderId: MINI_FIREWORKS,
        homeProviderId: configured.homeSecond.providerId,
      }),
    );
    expect(configured.linksNow()).toContainEqual(
      expect.objectContaining({
        remoteProviderId: MINI_SECOND,
        homeProviderId: homeV2.providerId,
      }),
    );
    // A save replaces the stored link of the same home connection and keeps the other.
    expect(
      await configured.save([{ homeModelId: DEEPSEEK_FLASH, remoteModelId: DEEPSEEK_FLASH }], {
        remoteProviderId: MINI_ALT,
        homeProviderId: homeV2.providerId,
      }),
    ).toEqual({ ok: true });
    expect(configured.linksNow()).toHaveLength(2);
    expect(configured.linksNow()).toContainEqual(
      expect.objectContaining({
        remoteProviderId: MINI_FIREWORKS,
        homeProviderId: configured.homeSecond.providerId,
      }),
    );
    expect(configured.linksNow()).toContainEqual(
      expect.objectContaining({
        remoteProviderId: MINI_ALT,
        homeProviderId: homeV2.providerId,
      }),
    );
  });

  it("keeps a link while its computer has not reported, and drops it once that computer is unpaired", async () => {
    const configured = fireworks();
    await configured.save([{ homeModelId: GLM_FLASH, remoteModelId: DEEPSEEK_1017 }]);
    const saved = configured.linksNow();
    // This computer restarted and has not heard the Mac mini.
    configured.setSaid(MINI, null);
    expect(configured.linksNow()).toEqual(saved);
    expect(configured.service.links()).toHaveLength(1);
    expect(configured.service.view(MINI, MINI_FIREWORKS).link).toEqual(saved[0]);
    configured.setKnown(MINI, false);
    expect(configured.service.links()).toEqual([]);
    expect(configured.linksNow()).toEqual([]);
  });

  it("unlinks only this computer's stored link", async () => {
    const configured = fireworks();
    await configured.save([{ homeModelId: GLM_FLASH, remoteModelId: DEEPSEEK_1017 }]);
    await configured.service.remove(MINI, MINI_FIREWORKS);
    expect(configured.linksNow()).toEqual([]);
    expect(configured.service.view(MINI, MINI_FIREWORKS).link).toBeNull();
    expect(configured.service.view(MINI, MINI_FIREWORKS).candidates).toHaveLength(2);
    expect(configured.service.links()).toEqual([]);
  });
});
