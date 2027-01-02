import type { AccountView } from "@shared/accounts";
import { APPROVAL_MODES, type ApprovalMode, type CrewActionsView } from "@shared/approvalMode";
import { type AppCostLimitView, COST_LIMIT_DEFAULT_USD } from "@shared/costLimit";
import { FACT_GAP } from "@shared/factGap";
import * as m from "@shared/i18n/messages.generated";
import { levelWord } from "@shared/levelWords";
import type { ManagedPolicy } from "@shared/managedPolicy";
import type { ModelCheck } from "@shared/modelCheck";
import {
  type ModelSlotsView,
  offeringKey,
  SLOTS,
  type Slot,
  type SlotModelView,
} from "@shared/modelSlots";
import { catalogEntry, catalogServesRole, type ProviderView } from "@shared/providers";
import {
  type PiModelRefView,
  type QuotaSnapshotView,
  type RoutingSettings,
  restoredPins,
  servedModelKey,
} from "@shared/quota";
import { reasoningWord } from "@shared/reasoning";
import { levelDefaultReasoning } from "@shared/routingPolicy";
import { type DeviceSignIns, signInPlace, wordedPlace } from "@shared/signIns";
import { orderedAccounts } from "../accounts/signInFlow";
import { COST_LIMIT_WORDS, costLimitDescription } from "./costLimitWords";
import { approvalModeDoes, approvalModeWords } from "./crewActionsWords";
import { firstmateAccountChoices } from "./firstmateAccountChoices";
import {
  firstmateModelChoices,
  firstmateModelKey,
  firstmateModelOptionLabel,
  firstmatePinIsOffered,
  firstmateSeatDescription,
} from "./firstmateModelWords";
import { alwaysUseBanner, levelList, providerPrefix, usedLine } from "./levelDrops";
import {
  checkedLines,
  checkLineText,
  computerModelCheck,
  offersModelCheck,
} from "./modelCheckWords";
import { BY_NAME_LIMIT, EMPTY_HINT, matchesQuery, SLOT_HINT } from "./modelLevelWords";
import { alwaysUsed, dormantPinsOf, isPinned, modelsSummary, withPinToggled } from "./modelPins";
import { STARTING_LEVELS_RESET } from "./modelsWords";
import type {
  PhoneDescribed,
  PhoneDescription,
  PhoneDoes,
  PhonePageAt,
  PhoneReading,
} from "./phoneSettingsPage";
import { policyLockedWords, policySetters } from "./policyWords";
import { pickWord, REASONING_WORDS, reasoningChoice } from "./reasoningWords";
import { speedChoice } from "./speedWords";

/**
 * Models on a phone (docs/ios.md, "Models from the phone"): the first mate's
 * model and account, each level's models with their reasoning and speed, the
 * models tried first, how much the crew does without a yes, the cost limit
 * and the check for new models. Every rule and word is the window's own
 * (Settings → Intelligence and General); every change here is a tap, as it
 * is a click there. Development builds' local first mate stays at the
 * computer.
 */

/** The contract change that brought Crew actions (`crew-approval.md`). */
const CREW_APPROVAL = "crew-approval";
/** The ones that brought the check for new models (`model-check.md`), and for another computer's account. */
const MODEL_CHECK = "model-check";
const MODEL_CHECK_ON_COMPUTERS = "model-check-on-computers";

const READS = {
  slots: "inf:models:slots",
  routing: "inf:settings:routing:get",
  available: "inf:models:available",
  firstmate: "inf:settings:firstmate-model:get",
  firstmateAccount: "inf:settings:firstmate-account:get",
  accounts: "inf:accounts:list",
  providers: "inf:auth:providers",
  quota: "inf:quota:snapshot",
  cost: "inf:settings:cost-limit:get",
  policy: "inf:policy:get",
  shown: "inf:devices:shown",
} as const;
const CREW = { as: "crew", channel: "inf:settings:crew-actions:get" };
const DEVICES = { as: "devices", channel: "inf:devices:sign-ins" };

type Board = { slots: ModelSlotsView; routing: RoutingSettings };

export function modelsPage(at: PhonePageAt): PhoneDescription | null {
  const { facts, path } = at;
  const shown = read<{ shown: boolean }>(at, "shown");
  const reads: PhoneReading[] = [
    ...Object.entries(READS).map(([as, channel]) => ({ as, channel })),
    ...(at.has(CREW_APPROVAL) ? [CREW] : []),
    ...(shown?.shown ? [DEVICES] : []),
  ];
  const slots = read<ModelSlotsView>(at, "slots");
  const routing = read<RoutingSettings>(at, "routing");
  if (!slots || !routing) {
    const why = facts.refused.slots ?? facts.refused.routing;
    const waiting: PhoneDescribed = why
      ? { id: "refused", kind: "note", text: why, tone: "warn" }
      : facts.reached
        ? { id: "reading", kind: "progress", label: m.recordModelMenuReading() }
        : {
            id: "away",
            kind: "note",
            text: m.settingsPhoneConnectNotSent({ computer: facts.home }),
            tone: "warn",
          };
    return path.length > 0 ? null : { title: m.settingsModelsHeading(), rows: [waiting], reads };
  }
  const page = pageAt(at, { slots, routing });
  return page && { ...page, reads };
}

type Page = Omit<PhoneDescription, "reads">;

function pageAt(at: PhonePageAt, board: Board): Page | null {
  const [name = "", ...rest] = (at.path.at(-1) ?? "").split(":");
  const key = rest.join(":");
  switch (name) {
    case "":
      return root(at, board);
    case "firstmate":
      return firstmatePage(at, board);
    case "account":
      return accountPage(at);
    case "level":
      return levelPage(at, board, key as Slot);
    case "off":
      return offPage(board);
    case "add":
      return addPage(at, board, key as Slot);
    case "model":
      return modelPage(board, key);
    case "reasoning": {
      const [slot = "", ...model] = rest;
      return reasoningPage(board, slot as Slot, model.join(":"));
    }
    case "checks":
      return checksPage(at);
    default:
      return null;
  }
}

/* The first page */

function root(at: PhonePageAt, board: Board): Page {
  const { slots, routing } = board;
  const tried = alwaysUsed(routing, slots.models);
  const dormant = dormantPinsOf(routing);
  const [first, second] = tried;
  const off = slots.models.filter((model) => model.slots.length === 0);
  return {
    title: m.settingsModelsHeading(),
    rows: [
      ...firstmateRows(at),
      {
        id: "levels",
        kind: "group",
        label: m.settingsLevelsPanelLevels(),
        note: m.settingsModelsAutomaticChoice(),
      },
      { id: "summary", kind: "note", text: modelsSummary(slots, routing) },
      ...(first
        ? [note("tried", alwaysUseBanner(nameOf(first), second ? nameOf(second) : undefined))]
        : []),
      ...SLOTS.map((slot): PhoneDescribed => {
        const held = slots.models.filter((model) => model.slots.includes(slot));
        return opens(
          `level:${slot}`,
          levelWord(slot),
          held.length > 0 ? held.map((model) => model.label).join(FACT_GAP) : EMPTY_HINT[slot](),
          held.length > 0 ? String(held.length) : undefined,
        );
      }),
      opens("off", m.settingsLevelsNotInUse(), undefined, String(off.length)),
      ...(dormant.length > 0
        ? [
            note("dormant", m.settingsModelsDormantPins()),
            note(
              "dormant-list",
              dormant
                .map(
                  (pin) =>
                    slots.models.find((model) => servedModelKey(model) === servedModelKey(pin))
                      ?.label ?? servedModelKey(pin),
                )
                .join("\n"),
            ),
            {
              id: "restore",
              kind: "action" as const,
              label: m.settingsModelsRestorePins(),
              tone: "plain" as const,
              does: routes(() => restoredPins(routing)),
            },
          ]
        : []),
      {
        id: "reset",
        kind: "action",
        label: STARTING_LEVELS_RESET.reset,
        tone: "danger",
        does: {
          request: () => ({ channel: "inf:models:slots:reset", args: [] }),
          confirm: {
            by: "question",
            text: STARTING_LEVELS_RESET.note,
            yes: STARTING_LEVELS_RESET.confirm,
            no: STARTING_LEVELS_RESET.cancel,
            tone: "danger",
          },
          takes: "slots",
        },
      },
      ...checksWay(at),
      ...crewRows(at),
      ...costRows(at),
    ],
  };
}

function firstmateRows(at: PhonePageAt): PhoneDescribed[] {
  if (!("firstmate" in at.facts.answers)) return [];
  const chosen = read<PiModelRefView | null>(at, "firstmate") ?? null;
  const seat = seatOf(at);
  const account = seat?.choices.find((choice) => choice.id === seat.chosen);
  return [
    {
      id: "seat",
      kind: "group",
      // Alone, the row under it says the same words.
      ...(seat ? { label: m.settingsGeneralFirstMateModelAccount() } : {}),
      note: firstmateSeatDescription(seat?.provider),
    },
    opens(
      "firstmate",
      m.settingsGeneralFirstMateModel(),
      chosen ? firstmateModelOptionLabel(chosen) : m.settingsGeneralModelAuto(),
    ),
    ...(seat
      ? [
          opens(
            "account",
            m.settingsSubscriptionsFirstmateAccountLabel(),
            account?.label ?? m.settingsSubscriptionsNotChosenYet(),
          ),
        ]
      : []),
  ];
}

/** The crew's approval mode, with the modes the organization leaves out drawn off and the line naming where. */
function crewRows(at: PhonePageAt): PhoneDescribed[] {
  const title = m.settingsCrewActions();
  const head: PhoneDescribed = { id: "crew", kind: "group", label: title };
  if (!at.has(CREW_APPROVAL))
    return [
      head,
      note("crew-older", m.settingsPhoneConnectUpdate({ computer: at.facts.home }), "warn"),
    ];
  const view = read<CrewActionsView>(at, "crew");
  if (!view) {
    const why = at.facts.refused.crew;
    return why ? [head, note("crew-refused", why, "warn")] : [];
  }
  const limited = view.allowed.length < APPROVAL_MODES.length;
  const setters = limited
    ? policySetters(read<ManagedPolicy>(at, "policy") ?? null, "allowedApprovalModes")
    : null;
  const from = setters ? policyLockedWords(setters) : undefined;
  // One mode left to run in is the organization's choice, not the person's.
  const locked = view.allowed.length === 1 && view.pick === view.mode ? from : undefined;
  // A value with no control names itself, so the heading leaves its name out.
  const named = at.facts.canChange && !locked;
  return [
    {
      id: "crew",
      kind: "group",
      note: m.settingsCrewActionsDescription(),
      ...(named ? { label: title } : {}),
    },
    {
      id: "crew-actions",
      kind: "pick",
      label: title,
      value: view.pick,
      options: APPROVAL_MODES.map((mode) => ({
        id: mode,
        label: approvalModeWords(mode),
        note: approvalModeDoes(mode),
        ...(view.allowed.includes(mode) ? {} : { off: true }),
      })),
      does: {
        request: (mode) => ({
          channel: "inf:settings:crew-actions:set",
          args: [mode as ApprovalMode],
        }),
        confirm: { by: "tap" },
        takes: "crew",
        // A model whose program cannot work in the new mode says so on the board.
        rereads: ["slots"],
      },
      ...(locked ? { lockedBy: locked } : {}),
    },
    ...(view.mode !== view.pick
      ? [note("crew-runs", m.settingsCrewActionsRunsAs({ mode: approvalModeWords(view.mode) }))]
      : []),
    ...(from && !locked ? [note("crew-policy", from)] : []),
  ];
}

function costRows(at: PhonePageAt): PhoneDescribed[] {
  const view = read<AppCostLimitView>(at, "cost");
  if (!view) return [];
  const usd = "usd" in view.limit ? view.limit.usd : undefined;
  const set = (limit: (value: string) => unknown): PhoneDoes => ({
    request: (value) => ({ channel: "inf:settings:cost-limit:set", args: [limit(value)] }),
    confirm: { by: "tap" },
    takes: "cost",
  });
  return [
    // The switch under it says what it is.
    { id: "cost", kind: "group", note: costLimitDescription(view) },
    {
      id: "cost-limit",
      kind: "switch",
      label: COST_LIMIT_WORDS.switchLabel,
      on: usd !== undefined,
      does: set((value) => (value === "on" ? { usd: COST_LIMIT_DEFAULT_USD } : { none: true })),
    },
    ...(usd === undefined
      ? []
      : [
          {
            id: "cost-amount",
            kind: "amount" as const,
            label: COST_LIMIT_WORDS.amountLabel,
            value: String(usd),
            // i18n-exempt: the currency sign the window's own field shows
            before: "$",
            min: 0.01,
            send: m.settingsPhoneSave(),
            does: set((value) => ({ usd: Number(value) })),
          },
        ]),
  ];
}

/* The first mate's model and account */

function firstmatePage(at: PhonePageAt, { slots }: Board): Page | null {
  if (!("firstmate" in at.facts.answers)) return null;
  const chosen = read<PiModelRefView | null>(at, "firstmate") ?? null;
  const available = read<PiModelRefView[]>(at, "available");
  const choices = firstmateModelChoices(available ?? []);
  const nameable = slots.byName.filter((model) => catalogServesRole(model.provider, "firstmate"));
  const unlisted = chosen && !firstmatePinIsOffered(chosen, choices) ? chosen : null;
  // A model is called unable to run the first mate only once the list that would hold it is read.
  const stranded =
    available !== undefined &&
    unlisted !== null &&
    !nameable.some((model) => firstmateModelKey(model) === firstmateModelKey(unlisted));
  const option = (model: PiModelRefView) => ({
    id: firstmateModelKey(model),
    label: firstmateModelOptionLabel(model),
  });
  const does = (pool: readonly PiModelRefView[]): PhoneDoes => ({
    request: (key) => {
      const model = pool.find((one) => firstmateModelKey(one) === key);
      if (key !== "" && !model) return null;
      return {
        channel: "inf:settings:firstmate-model:set",
        args: [model ? { provider: model.provider, id: model.id } : null],
      };
    },
    confirm: { by: "tap" },
    takes: "firstmate",
    // A model chosen by name joins the lists, and the seat may move to another provider's account.
    rereads: ["slots", "available", "firstmateAccount"],
  });
  const query = at.typed("find").trim();
  const found = query
    ? nameable.filter((model) => matchesQuery(model, query)).slice(0, BY_NAME_LIMIT)
    : [];
  return {
    title: m.settingsGeneralFirstMateModel(),
    rows: [
      {
        id: "firstmate-model",
        kind: "pick",
        label: m.settingsGeneralFirstMateModel(),
        value: chosen ? firstmateModelKey(chosen) : "",
        options: [
          { id: "", label: m.settingsGeneralModelAuto() },
          ...(unlisted
            ? [
                stranded
                  ? {
                      id: firstmateModelKey(unlisted),
                      label: m.settingsGeneralModelStranded({
                        model: firstmateModelOptionLabel(unlisted),
                      }),
                    }
                  : option(unlisted),
              ]
            : []),
          ...choices.map(option),
        ],
        does: does(unlisted ? [unlisted, ...choices] : choices),
      },
      ...(at.facts.canChange && nameable.length > 0
        ? [
            { id: "by-name", kind: "group" as const, label: m.settingsGeneralModelByName() },
            finds(at, m.settingsGeneralModelByNameLabel()),
            ...found.map(
              (model): PhoneDescribed => ({
                id: `named:${firstmateModelKey(model)}`,
                kind: "action",
                label: model.label,
                note: model.providerLabel,
                tone: "plain",
                does: {
                  ...does([model]),
                  request: () => ({
                    channel: "inf:settings:firstmate-model:set",
                    args: [{ provider: model.provider, id: model.id }],
                  }),
                },
              }),
            ),
            ...(query && found.length === 0 ? [note("none", m.settingsLevelsPickerNone())] : []),
          ]
        : []),
    ],
  };
}

/** The provider the first mate answers with and its accounts, while there is a choice between them. */
function seatOf(at: PhonePageAt) {
  const accounts = read<AccountView[]>(at, "accounts") ?? [];
  const providers = read<ProviderView[]>(at, "providers") ?? [];
  const quota = read<QuotaSnapshotView | null>(at, "quota");
  const chosen = read<string | null>(at, "firstmateAccount") ?? null;
  const provider =
    read<PiModelRefView | null>(at, "firstmate")?.provider ??
    accounts.find((account) => account.id === chosen)?.providerId;
  const choices = firstmateAccountChoices(
    orderedAccounts(accounts, providers),
    provider,
    (account) => quota?.providers.find((row) => row.accountId === account.id),
    at.facts.now,
  );
  if (!provider || choices.length === 0) return null;
  return {
    chosen,
    choices,
    provider:
      providers.find((one) => one.id === provider)?.name ??
      catalogEntry(provider)?.name ??
      provider,
  };
}

function accountPage(at: PhonePageAt): Page | null {
  const seat = seatOf(at);
  if (!seat) return null;
  const title = m.settingsSubscriptionsFirstmateAccountLabel();
  return {
    title,
    rows: [
      {
        id: "firstmate-account",
        kind: "pick",
        label: title,
        value: seat.choices.some((choice) => choice.id === seat.chosen) ? (seat.chosen ?? "") : "",
        options: seat.choices.map((choice) => ({
          id: choice.id,
          label: choice.label,
          ...(choice.unavailable === undefined ? {} : { note: choice.unavailable, off: true }),
        })),
        does: {
          request: (id) => ({ channel: "inf:settings:firstmate-account:set", args: [id] }),
          confirm: { by: "tap" },
          takes: "firstmateAccount",
        },
      },
    ],
  };
}

/* Levels and models */

function levelPage(at: PhonePageAt, { slots, routing }: Board, slot: Slot): Page | null {
  if (!SLOTS.includes(slot)) return null;
  const held = slots.models.filter((model) => model.slots.includes(slot));
  return {
    title: levelWord(slot),
    rows: [
      note("hint", SLOT_HINT[slot]()),
      note(
        "default",
        m.settingsLevelsDefaultReasoning({
          reasoning: reasoningWord({ level: levelDefaultReasoning(slot) }),
        }),
      ),
      ...(held.length === 0 ? [note("empty", EMPTY_HINT[slot]())] : []),
      ...held.map((model) => modelRow(model, routing, reasoningNow(model, slot))),
      ...(at.facts.canChange && (slots.byName.length > 0 || held.length < slots.models.length)
        ? [opens(`add:${slot}`, m.settingsLevelsAddModel())]
        : []),
    ],
  };
}

function offPage({ slots, routing }: Board): Page {
  const off = slots.models.filter((model) => model.slots.length === 0);
  return {
    title: m.settingsLevelsNotInUse(),
    rows:
      off.length > 0
        ? off.map((model) => modelRow(model, routing))
        : [
            note(
              "placed",
              slots.byName.length > 0
                ? m.settingsLevelsAllPlacedShown()
                : m.settingsLevelsAllPlaced(),
            ),
          ],
  };
}

function addPage(at: PhonePageAt, { slots }: Board, slot: Slot): Page | null {
  if (!SLOTS.includes(slot) || !at.facts.canChange) return null;
  const query = at.typed("find").trim();
  const level = levelList([slot]);
  const listed = slots.models.filter(
    (model) => !model.slots.includes(slot) && matchesQuery(model, query),
  );
  // The rest of what the subscriptions serve is reachable by name only, as on the window's board.
  const more = query
    ? slots.byName.filter((model) => matchesQuery(model, query)).slice(0, BY_NAME_LIMIT)
    : [];
  const row = (model: SlotModelView): PhoneDescribed => ({
    id: `take:${offeringKey(model)}`,
    kind: "action",
    label: model.label,
    note: [
      model.providerLabel,
      model.slots.length > 0 ? levelList(model.slots) : m.settingsModelsNotInUse(),
    ].join(FACT_GAP),
    tone: "plain",
    does: { ...places(offeringKey(model), slot, () => true), back: true },
  });
  return {
    title: m.settingsLevelsPickerLabel({ level }),
    rows: [
      finds(at, m.settingsLevelsPickerFindLabel({ level })),
      ...listed.map(row),
      ...(more.length > 0
        ? [
            { id: "more", kind: "group" as const, label: m.settingsLevelsPickerMore() },
            ...more.map(row),
          ]
        : []),
      ...(query && listed.length === 0 && more.length === 0
        ? [note("none", m.settingsLevelsPickerNone())]
        : []),
    ],
  };
}

function modelPage({ slots, routing }: Board, key: string): Page | null {
  const model = slots.models.find((one) => offeringKey(one) === key);
  if (!model) return null;
  const speed = speedChoice(model);
  return {
    title: model.label,
    rows: [
      note(
        "used",
        `${[model.providerLabel, model.place].filter(Boolean).join(FACT_GAP)}\n${usedLine(model)}`,
      ),
      { id: "use", kind: "group", label: m.settingsLevelsPanelLevels() },
      ...SLOTS.map(
        (slot): PhoneDescribed => ({
          id: `use:${slot}`,
          kind: "switch",
          label: levelWord(slot),
          on: model.slots.includes(slot),
          does: places(key, slot, (value) => value === "on"),
        }),
      ),
      ...(model.slots.length > 0
        ? [
            { id: "reasoning", kind: "group" as const, label: m.uiTaskFactsReasoning() },
            ...SLOTS.filter((slot) => model.slots.includes(slot)).map((slot): PhoneDescribed => {
              const { offered, chosen } = reasoningChoice(model, slot);
              const now = reasoningNow(model, slot);
              return offered.length > 0 || chosen
                ? opens(`reasoning:${slot}:${key}`, levelWord(slot), undefined, now)
                : { id: `reasoning:${slot}`, kind: "line", label: levelWord(slot), value: now };
            }),
          ]
        : []),
      ...(speed
        ? [
            {
              id: "speed-group",
              kind: "group" as const,
              label: m.settingsSpeedCrewSpeed(),
              note: speed.lines.join("\n"),
            },
            {
              id: "speed",
              kind: "pick" as const,
              label: m.settingsSpeedLabel({ model: model.label }),
              value: speed.chosen,
              options: speed.options.map(({ speed: id, label, off }) => ({
                id,
                label,
                ...(off ? { off } : {}),
              })),
              does: {
                request: (value: string) => ({
                  channel: "inf:models:speed:set",
                  args: [key, value],
                }),
                confirm: { by: "tap" as const },
                takes: "slots",
              },
            },
          ]
        : []),
      {
        id: "first",
        kind: "group",
      },
      {
        id: "always",
        kind: "switch",
        label: m.settingsLevelsAlwaysUse(),
        note: m.settingsLevelsAlwaysUseNote(),
        on: isPinned(routing, model),
        does: routes(() => withPinToggled(routing, model)),
      },
    ],
  };
}

function reasoningPage({ slots }: Board, slot: Slot, key: string): Page | null {
  const model = slots.models.find((one) => offeringKey(one) === key);
  if (!model?.slots.includes(slot)) return null;
  const { chosen, offered, unavailable } = reasoningChoice(model, slot);
  if (offered.length === 0 && !chosen) return null;
  return {
    title: m.uiTaskFactsReasoning(),
    rows: [
      note("model", `${model.label}${FACT_GAP}${levelWord(slot)}`),
      {
        id: "pick",
        kind: "pick",
        label: m.uiTaskFactsReasoning(),
        value: chosen ?? "",
        options: [
          {
            id: "",
            label: REASONING_WORDS.useLevelDefault,
            note: reasoningWord({ level: levelDefaultReasoning(slot) }),
          },
          ...(unavailable && chosen ? [{ id: chosen, label: unavailable, off: true }] : []),
          ...offered.map((pick) => ({ id: pick, label: pickWord(pick) })),
        ],
        does: {
          request: (pick) =>
            pick === "persistent"
              ? { channel: "inf:models:reasoning:persistent:set", args: [key, slot] }
              : { channel: "inf:models:reasoning:set", args: [key, slot, pick || null] },
          confirm: { by: "tap" },
          takes: "slots",
        },
      },
    ],
  };
}

/* Check for new models */

/** The way in, on a phone that may check: a computer from before the check is named as the one to update. */
function checksWay(at: PhonePageAt): PhoneDescribed[] {
  if (!at.facts.canChange) return [];
  return at.has(MODEL_CHECK)
    ? [opens("checks", m.settingsSubscriptionsMenuCheckModels())]
    : [note("checks-older", updateToCheck(at.facts.home), "warn")];
}

const updateToCheck = (mac: string) => m.viewModelCheckUpdateThere({ mac });

function checksPage(at: PhonePageAt): Page | null {
  const { home, canChange } = at.facts;
  if (!canChange || !at.has(MODEL_CHECK)) return null;
  const devices = read<DeviceSignIns[]>(at, "devices") ?? [];
  const rowsOf = (
    accounts: readonly AccountView[],
    offer: (account: AccountView) => { off: string } | { on: true } | null,
    deviceId?: string,
  ) =>
    accounts.flatMap((account): PhoneDescribed[] => {
      const offered = offer(account);
      if (!offered) return [];
      const provider = catalogEntry(account.providerId)?.name ?? account.providerId;
      const id = `check:${account.id}${deviceId ? `@${deviceId}` : ""}`;
      const { label } = account;
      if ("off" in offered) return [{ id, kind: "line", label, note: offered.off }];
      return [
        {
          id,
          kind: "action",
          label,
          tone: "plain",
          note: provider,
          does: {
            request: () => ({
              channel: "inf:models:check",
              args: [account.id, ...(deviceId ? [deviceId] : [])],
            }),
            confirm: { by: "tap" },
            hears: true,
            long: true,
            rereads: ["slots", "available"],
          },
        },
        ...checkRows(id, at.heard(id) as ModelCheck | undefined, provider),
      ];
    });
  const rows = [
    ...group(
      "home",
      devices.length > 0 ? home : undefined,
      rowsOf(read<AccountView[]>(at, "accounts") ?? [], (account) =>
        offersModelCheck(account) ? { on: true } : null,
      ),
    ),
    ...devices.flatMap((device) => {
      const place = wordedPlace(signInPlace(device));
      return group(
        device.deviceId,
        place.label,
        rowsOf(
          device.signIns?.accounts ?? [],
          (account) => {
            const offer = computerModelCheck({ ...device, who: place.who }, account);
            return offer && !at.has(MODEL_CHECK_ON_COMPUTERS)
              ? { off: updateToCheck(home) }
              : offer;
          },
          device.deviceId,
        ),
      );
    }),
  ];
  return {
    title: m.settingsSubscriptionsMenuCheckModels(),
    rows: rows.length > 0 ? rows : [note("none", m.settingsPhoneNoAccounts())],
  };
}

function group(id: string, label: string | undefined, rows: PhoneDescribed[]): PhoneDescribed[] {
  return rows.length > 0 && label ? [{ id: `on:${id}`, kind: "group", label }, ...rows] : rows;
}

/** How a check ended, in the window's own lines under the account. */
function checkRows(id: string, check: ModelCheck | undefined, provider: string): PhoneDescribed[] {
  if (!check) return [];
  if (check.outcome !== "checked")
    return [note(`${id}:said`, checkLineText(check.outcome, provider), "warn")];
  const { text, details = [], lists = [] } = checkedLines(check.list);
  return [
    note(`${id}:said`, [text, ...details].join("\n")),
    ...lists.map(({ label, names }, index) =>
      note(`${id}:list:${index}`, [label, ...names].join("\n")),
    ),
  ];
}

/* Rows and changes several pages make */

function read<T>(at: PhonePageAt, name: string): T | undefined {
  return at.facts.answers[name] as T | undefined;
}

function note(id: string, text: string, tone?: "warn"): PhoneDescribed {
  return { id, kind: "note", text, ...(tone ? { tone } : {}) };
}

function opens(path: string, label: string, under?: string, value?: string): PhoneDescribed {
  return {
    id: path,
    kind: "action",
    label,
    ...(value ? { value } : {}),
    ...(under ? { note: under } : {}),
    tone: "plain",
    opens: true,
    does: { opens: path },
  };
}

function finds(at: PhonePageAt, label: string): PhoneDescribed {
  return {
    id: "find",
    kind: "text",
    label,
    value: at.typed("find"),
    placeholder: m.settingsLevelsPickerFind(),
    does: { keeps: true },
  };
}

function modelRow(model: SlotModelView, routing: RoutingSettings, value?: string): PhoneDescribed {
  const label = isPinned(routing, model) ? `${model.label} ✱` : model.label;
  const under = [model.providerLabel, model.place, model.isNew ? m.settingsLevelsNew() : undefined];
  return opens(`model:${offeringKey(model)}`, label, under.filter(Boolean).join(FACT_GAP), value);
}

/** As the window's banner names a model: its provider first, unless its own name opens with it. */
function nameOf(model: SlotModelView): string {
  return `${providerPrefix(model)} ${model.label}`.trim();
}

/** What a model reasons at in a level: its own choice, or what it runs at with none. */
function reasoningNow(model: SlotModelView, slot: Slot): string {
  const { chosen, offered, unavailable, fixed } = reasoningChoice(model, slot);
  if (unavailable) return unavailable;
  if (chosen) return pickWord(chosen);
  return offered.length > 0 ? REASONING_WORDS.useLevelDefault : fixed;
}

function places(key: string, slot: Slot, on: (value: string) => boolean): PhoneDoes {
  return {
    request: (value) => ({ channel: "inf:models:slots:set", args: [key, slot, on(value)] }),
    confirm: { by: "tap" },
    takes: "slots",
    rereads: ["available"],
  };
}

function routes(to: () => RoutingSettings): PhoneDoes {
  return {
    request: () => ({ channel: "inf:settings:routing:set", args: [to()] }),
    confirm: { by: "tap" },
    takes: "routing",
  };
}
