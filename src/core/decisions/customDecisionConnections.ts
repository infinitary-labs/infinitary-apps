import { randomUUID } from "node:crypto";
import { chmod, mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import {
  type CustomDecisionAction,
  type CustomDecisionApi,
  customDecisionApiSchema,
  type customDecisionConnectionSchema,
  isCustomDecisionProvider,
} from "@shared/customDecisionApi";
import { z } from "zod";
import { assertCustomHeaders, CustomApiError } from "../pi/customApiPolicy";
import { createCustomApiTransport, readCustomApiDestination } from "../pi/customApiTransport";
import { classifyCustomDecision } from "../pi/decisionModels";
import { ProviderDecisionModel } from "./providerDecisionModel";

const savedConnection = z.object({
  provider: z.string().regex(/^custom-decision-[a-f0-9-]{36}$/u),
  definition: customDecisionApiSchema,
  mode: z.enum(["local", "private", "public"]),
  source: z.object({ path: z.string(), key: z.string() }).optional(),
});
type Saved = z.infer<typeof savedConnection>;
type FileEntry = { name: string; definition?: CustomDecisionApi };

export class CustomDecisionConnections {
  private writing: Promise<void> = Promise.resolve();
  private path: string | null = null;
  private entries: (FileEntry & { revision: string })[] = [];

  private constructor(
    private readonly directory: string,
    private saved: Saved[],
  ) {}

  static async open(directory: string): Promise<CustomDecisionConnections> {
    let stored: unknown;
    try {
      stored = JSON.parse(await readFile(join(directory, "custom.json"), "utf8"));
    } catch (error) {
      if (!(error instanceof SyntaxError) && (error as NodeJS.ErrnoException).code !== "ENOENT")
        throw error;
    }
    return new CustomDecisionConnections(
      directory,
      z.array(savedConnection).safeParse(stored).data ?? [],
    );
  }

  applyFile(path: string | null, entries: readonly FileEntry[]): void {
    const prior = this.path === path ? this.entries : [];
    this.path = path;
    this.entries = entries.map((entry) => {
      const old = prior.find((row) => row.name === entry.name);
      return {
        ...entry,
        revision:
          old && isDeepStrictEqual(old.definition, entry.definition) ? old.revision : randomUUID(),
      };
    });
  }

  private ready(): Saved[] {
    return this.saved.filter(
      ({ source, definition }) =>
        !source ||
        (source.path === this.path &&
          this.entries.some(
            (row) => row.name === source.key && isDeepStrictEqual(row.definition, definition),
          )),
    );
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
        baseUrl: definition.baseUrl,
        state: "ready" as const,
      })),
      ...this.entries.flatMap<z.infer<typeof customDecisionConnectionSchema>>(
        ({ name, definition, revision }) => {
          if (ready.some((row) => row.source?.key === name)) return [];
          return definition
            ? [
                {
                  name: definition.name,
                  baseUrl: definition.baseUrl,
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
    if (action.kind === "remove") {
      const remaining = this.saved.filter((row) => row.provider !== action.provider);
      if (remaining.length === this.saved.length) return [];
      await this.write(remaining);
      return [action.provider];
    }
    let source: Saved["source"];
    let definition: CustomDecisionApi;
    if (action.kind === "add") {
      definition = action.definition;
    } else {
      const row = this.entries.find((row) => row.revision === action.revision);
      if (!this.path || !row?.definition) throw new Error("The decision connection has changed.");
      source = { path: this.path, key: row.name };
      definition = row.definition;
    }
    assertCustomHeaders(headersOf(definition), false);
    if (/^http:/iu.test(definition.baseUrl) && !action.unencryptedApproved)
      throw new CustomApiError("destination");
    const { mode } = await readCustomApiDestination(definition.baseUrl);
    if (
      action.kind === "approve" &&
      (source?.path !== this.path || !this.entries.some((row) => row.revision === action.revision))
    )
      throw new Error("The decision connection has changed.");
    const next = this.saved.filter((row) => !source || !isDeepStrictEqual(source, row.source));
    const replaced = this.saved.filter((row) => !next.includes(row));
    await this.write([
      ...next,
      { provider: `custom-decision-${randomUUID()}`, definition, mode, source },
    ]);
    return replaced.map((row) => row.provider);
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
        const { definition, mode } = connection;
        const transport = createCustomApiTransport({
          baseUrl: definition.baseUrl,
          mode,
          credential: { kind: "local-no-key" },
          headers: headersOf(definition),
        });
        try {
          return await classifyCustomDecision(
            {
              id,
              name: model.name,
              provider,
              type: "classifier",
              api: definition.api,
              baseUrl: definition.baseUrl,
              input: ["text"],
              contextWindow: 0,
              cost: { ...model.cost, cacheRead: 0, cacheWrite: 0 },
            },
            context,
            transport,
            signal,
            timeoutMs,
          );
        } finally {
          transport.close();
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
    } finally {
      await rm(pending, { force: true });
    }
    this.saved = rows;
  }
}

function headersOf(definition: CustomDecisionApi) {
  return Object.entries(definition.headers ?? {}).map(([name, value]) => ({
    name,
    value,
    secret: true,
  }));
}
