import { randomUUID } from "node:crypto";
import { chmod, mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import {
  type CustomDecisionAction,
  type CustomDecisionApi,
  customDecisionAddress,
  customDecisionApiSchema,
  type customDecisionConnectionSchema,
  isCustomDecisionProvider,
} from "@shared/customDecisionApi";
import * as m from "@shared/i18n/messages.generated";
import { z } from "zod";
import type { IntegrationKeys } from "../integrations/secrets";
import { assertCustomHeaders, CustomApiError } from "../pi/customApiPolicy";
import { createCustomApiTransport, readCustomApiDestination } from "../pi/customApiTransport";
import { classifyCustomDecision } from "../pi/decisionModels";
import type { SecretBroker } from "../secrets/brokers";
import { canonical, sha256 } from "../secrets/custody";
import { DECISION_MODELS_CONSUMER } from "./decisionKeys";
import { ProviderDecisionModel } from "./providerDecisionModel";

const savedConnection = z
  .strictObject({
    provider: z.string().regex(/^custom-decision-[a-f0-9-]{36}$/u),
    definition: customDecisionApiSchema,
    mode: z.enum(["local", "private", "public"]),
    source: z
      .strictObject({
        path: z.string(),
        key: z.string(),
        digest: z
          .string()
          .regex(/^[a-f0-9]{64}$/u)
          .optional(),
      })
      .optional(),
    headerRefs: z
      .array(z.strictObject({ name: z.string().min(1), ref: z.string().min(1) }))
      .optional(),
  })
  .refine(
    ({ source, headerRefs, definition }) =>
      (!source?.digest || !definition.headers) &&
      (!headerRefs?.length || (!source && !definition.headers)),
  );
type Saved = z.infer<typeof savedConnection>;
type FileEntry = { name: string; definition?: CustomDecisionApi };
type Keys = Pick<
  IntegrationKeys,
  "shown" | "keepHidden" | "forgetHidden" | "registerBroker" | "use"
>;
const CUSTOM_DECISION_BROKER = "custom-decision-headers";

export class CustomDecisionConnections {
  private writing: Promise<void> = Promise.resolve();
  private path: string | null = null;
  private entries: (FileEntry & { revision: string; digest?: string })[] = [];
  private readonly pending = new Map<string, Awaited<ReturnType<SecretBroker["prepare"]>>>();
  private keepingHeaders = false;

  private constructor(
    private readonly directory: string,
    private saved: Saved[],
    private readonly unreadable: boolean,
    private readonly keys?: Keys,
  ) {
    keys?.registerBroker({
      id: CUSTOM_DECISION_BROKER,
      signIn: true,
      prepare: async (ask) => (typeof ask === "string" ? this.pending.get(ask) : undefined),
    });
  }

  static async open(directory: string, keys?: Keys): Promise<CustomDecisionConnections> {
    let stored: unknown;
    try {
      stored = JSON.parse(await readFile(join(directory, "custom.json"), "utf8"));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT")
        return new CustomDecisionConnections(directory, [], false, keys);
      console.warn("[decisions] Could not read saved custom connections; changes are disabled.");
      return new CustomDecisionConnections(directory, [], true, keys);
    }
    const saved: Saved[] = [];
    if (Array.isArray(stored)) {
      for (const row of stored) {
        const parsed = savedConnection.safeParse(row);
        if (parsed.success) {
          const { source, definition, ...rest } = parsed.data;
          if (source && !source.digest) {
            const { headers: _headers, ...publicDefinition } = definition;
            saved.push({
              ...rest,
              definition: publicDefinition,
              source: { ...source, digest: sha256(canonical(definition)) },
            });
          } else {
            saved.push(parsed.data);
          }
        }
      }
    }
    const unreadable = !Array.isArray(stored) || saved.length !== stored.length;
    if (unreadable)
      console.warn("[decisions] Skipped unrecognized custom connections; changes are disabled.");
    return new CustomDecisionConnections(directory, saved, unreadable, keys);
  }

  namedHeaders(): readonly string[] | undefined {
    // A sweep cannot tell a newly kept header from an orphan until the save lands.
    return this.unreadable || this.keepingHeaders
      ? undefined
      : this.saved.flatMap((row) => row.headerRefs?.map(({ ref }) => ref) ?? []);
  }

  nameOf(provider: string): string | undefined {
    return this.ready().find((row) => row.provider === provider)?.definition.name;
  }

  applyFile(path: string | null, entries: readonly FileEntry[]): void {
    const prior = this.path === path ? this.entries : [];
    this.path = path;
    this.entries = entries.map((entry) => {
      const old = prior.find((row) => row.name === entry.name);
      return {
        ...entry,
        digest: entry.definition && sha256(canonical(entry.definition)),
        revision:
          old && isDeepStrictEqual(old.definition, entry.definition) ? old.revision : randomUUID(),
      };
    });
  }

  private ready(): Saved[] {
    return this.saved.flatMap((saved) => {
      const { source } = saved;
      if (!source) return [saved];
      if (source.path !== this.path) return [];
      const entry = this.entries.find((entry) => entry.name === source.key);
      return entry?.definition && entry.digest === source.digest
        ? [{ ...saved, definition: entry.definition }]
        : [];
    });
  }

  offerings() {
    return this.ready().map(({ provider, definition }) => ({
      provider,
      models: definition.models.map((model) => ({
        id: model.id,
        name: model.name,
        vendor: definition.name,
        inputPrice: model.cost.input,
        outputPrice: model.cost.output,
      })),
    }));
  }

  view(): z.infer<typeof customDecisionConnectionSchema>[] {
    const ready = this.ready();
    return [
      ...ready.map(({ provider, definition }) => ({
        provider,
        name: definition.name,
        baseUrl: customDecisionAddress(definition).url,
        state: "ready" as const,
      })),
      ...this.entries.flatMap<z.infer<typeof customDecisionConnectionSchema>>(
        ({ name, definition, revision }) => {
          if (ready.some((row) => row.source?.key === name)) return [];
          return definition
            ? [
                {
                  name: definition.name,
                  baseUrl: customDecisionAddress(definition).url,
                  headerNames: Object.keys(definition.headers ?? {}),
                  revision,
                  state: "pending" as const,
                },
              ]
            : [{ name, state: "invalid" as const }];
        },
      ),
    ];
  }

  act(action: CustomDecisionAction): Promise<string[]> {
    const next = this.writing.then(() => this.apply(action));
    this.writing = next.then(
      () => undefined,
      () => undefined,
    );
    return next;
  }

  private async apply(action: CustomDecisionAction): Promise<string[]> {
    if (this.unreadable) throw new Error(m.accountsCustomApiSaveFailed());
    if (action.kind === "remove") {
      const remaining = this.saved.filter((row) => row.provider !== action.provider);
      if (remaining.length === this.saved.length) return [];
      const removed = this.saved.find((row) => row.provider === action.provider);
      await this.write(remaining);
      for (const { ref } of removed?.headerRefs ?? []) await this.forgetHeader(ref);
      return [action.provider];
    }
    let source: Saved["source"];
    let definition: CustomDecisionApi;
    if (action.kind === "add") {
      definition = action.definition;
    } else {
      const row = this.entries.find((row) => row.revision === action.revision);
      if (!this.path || !row?.definition || !row.digest)
        throw new Error("The decision connection has changed.");
      source = { path: this.path, key: row.name, digest: row.digest };
      definition = row.definition;
    }
    assertCustomHeaders(headersOf(definition), false);
    const { url, kind } = customDecisionAddress(definition);
    if (/^http:/iu.test(url) && !action.unencryptedApproved)
      throw new CustomApiError("destination");
    const { mode } = await readCustomApiDestination(url, undefined, kind);
    if (
      action.kind === "approve" &&
      (source?.path !== this.path || !this.entries.some((row) => row.revision === action.revision))
    )
      throw new Error("The decision connection has changed.");
    const next = this.saved.filter(
      (row) => !source || source.path !== row.source?.path || source.key !== row.source?.key,
    );
    const replaced = this.saved.filter((row) => !next.includes(row));
    const { headers: _headers, ...publicDefinition } = definition;
    const provider = `custom-decision-${randomUUID()}`;
    const keys = this.keys;
    const headerRefs: NonNullable<Saved["headerRefs"]> = [];
    try {
      const headers = source ? [] : headersOf(definition);
      if (headers.length && keys?.shown()) {
        this.keepingHeaders = true;
        for (const { name, value } of headers) {
          const ref = await keys.keepHidden({
            label: `${definition.name}: ${name}`,
            consumer: DECISION_MODELS_CONSUMER,
            value: Buffer.from(value, "utf8"),
          });
          if (!ref) throw new Error(m.settingsDecisionsKeyNotKept());
          headerRefs.push({ name, ref });
        }
      }
      await this.write([
        ...next,
        {
          provider,
          definition: source || headerRefs.length ? publicDefinition : definition,
          mode,
          source,
          headerRefs,
        },
      ]);
    } catch (error) {
      for (const { ref } of headerRefs) await this.forgetHeader(ref);
      throw error;
    } finally {
      this.keepingHeaders = false;
    }
    return replaced.map((row) => row.provider);
  }

  private async forgetHeader(ref: string): Promise<void> {
    if (!(await this.keys?.forgetHidden(ref).catch(() => false)))
      console.warn(
        "[decisions] Could not forget a custom connection header; Secrets will sweep it when available.",
      );
  }

  model(provider: string, id: string) {
    if (!isCustomDecisionProvider(provider)) return undefined;
    return new ProviderDecisionModel({
      provider,
      model: id,
      connect: "custom",
      classify: async (context, signal, timeoutMs) => {
        // Re-read approval at the request boundary, not at the time the picker opened.
        const connection = this.ready().find((row) => row.provider === provider);
        const model = connection?.definition.models.find((row) => row.id === id);
        if (!connection || !model || signal.aborted) return undefined;
        const { definition, mode, headerRefs } = connection;
        const { url, kind } = customDecisionAddress(definition);
        const send = async (headers: ReturnType<typeof headersOf>) => {
          const transport = createCustomApiTransport({
            baseUrl: url,
            addressKind: kind,
            mode,
            credential: { kind: "local-no-key" },
            headers,
          });
          try {
            const call = await classifyCustomDecision(
              {
                id,
                name: model.name,
                provider,
                type: "classifier",
                api: definition.api,
                baseUrl: url,
                input: ["text"],
                contextWindow: 0,
                cost: { ...model.cost, cacheRead: 0, cacheWrite: 0 },
              },
              context,
              transport,
              signal,
              timeoutMs,
            );
            return {
              ...call,
              usage: call.usage && { ...call.usage, providerName: definition.name },
            };
          } finally {
            transport.close();
          }
        };
        if (!headerRefs?.length) return send(headersOf(definition));
        const keys = this.keys;
        if (!keys) return undefined;
        const call = randomUUID();
        const stands = () => !signal.aborted && this.saved.includes(connection);
        let result: Awaited<ReturnType<typeof send>> | undefined;
        this.pending.set(call, {
          facts: {
            broker: CUSTOM_DECISION_BROKER,
            label: definition.name,
            destination: new URL(url).origin,
            operation: m.settingsDecisionsUseOperation({ model: model.name }),
            inputDigest: sha256(
              canonical({
                endpoint: url,
                ...(definition.endpointUrl && { kind }),
                model: id,
                context,
              }),
            ),
            read: false,
            result: m.settingsDecisionsUseResult(),
            secrets: Object.fromEntries(
              headerRefs.map(({ ref }, index) => [`header${index}`, ref]),
            ),
          },
          stands,
          async run(values) {
            if (!stands()) return;
            const headers = headerRefs.flatMap(({ name }, index) => {
              const value = values[`header${index}`];
              return value ? [{ name, value: value.toString("utf8"), secret: true }] : [];
            });
            if (headers.length !== headerRefs.length) return;
            result = await send(headers);
          },
        });
        try {
          const used = await keys.use({
            id: call,
            reason: m.settingsDecisionsUseReason({ model: model.name }),
            broker: CUSTOM_DECISION_BROKER,
            input: call,
          });
          return used.state === "completed" ? result : undefined;
        } finally {
          this.pending.delete(call);
        }
      },
    });
  }

  private async write(rows: Saved[]): Promise<void> {
    await mkdir(this.directory, { recursive: true, mode: 0o700 });
    await chmod(this.directory, 0o700);
    const pending = join(this.directory, `.${randomUUID()}.pending`);
    try {
      await writeFile(pending, JSON.stringify(rows), { mode: 0o600, flag: "wx" });
      await rename(pending, join(this.directory, "custom.json"));
      this.saved = rows;
    } catch (error) {
      await rm(pending, { force: true }).catch(() => {
        console.warn("[decisions] Could not clean up a pending custom connection save.");
      });
      throw error;
    }
  }
}

function headersOf(definition: CustomDecisionApi) {
  return Object.entries(definition.headers ?? {}).map(([name, value]) => ({
    name,
    value,
    secret: true,
  }));
}
