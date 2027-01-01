import * as m from "@shared/i18n/messages.generated";
import { INTEGRATIONS_MCP_WORDS, type IntegrationView } from "@shared/integrations";
import { SECRETS_WORDS, type SecretsView, type SecretUsedBy } from "@shared/secrets";
import { useState, useSyncExternalStore } from "react";
import { openSecret } from "../app/shellCommands";
import { Button } from "../design";
import { ConsentDialog } from "../design/core/ConsentDialog";
import { windowReads } from "../plugins/reads/oneTime";
import { sayInWindow } from "./useSettingSave";
import "./keyInSecrets.css";

/**
 * A connection's key as the secret it is (docs/secrets.md, "One key for a
 * connection and your crewmates"): every row in Settings whose key a person
 * types names its secret and opens it, says when the secret was forgotten, and
 * offers, as the connection is removed, to delete the secret too.
 */

/** Where each kind of typed key is used, as Secrets names it. */
export const KEY_PLACE = {
  cloud: "cloud-sandboxes",
  discord: "discord",
  mcp: "mcp",
  webSearch: "web-search",
  decisions: "decision-model",
  liveVoice: "live-voice",
  reporting: "person-connection",
} as const;

/** Which connection, as Secrets names what uses a key. */
export type KeyUse = Pick<SecretUsedBy, "place" | "id">;
type Entry = SecretsView["entries"][number];

/** Secrets' view for these rows, read while one shows and again when Secrets or the window's home changes. */
class SecretsRead {
  private view: SecretsView | null = null;
  private readonly rows = new Set<() => void>();
  private stops: (() => void)[] = [];

  readonly follow = (row: () => void): (() => void) => {
    this.rows.add(row);
    if (this.rows.size === 1) {
      this.stops = [
        window.infinitary.secrets.onChange(() => void this.read()),
        windowReads.follow(() => this.read()),
      ];
      void this.read();
    }
    return () => {
      this.rows.delete(row);
      if (this.rows.size > 0) return;
      for (const stop of this.stops) stop();
      this.stops = [];
    };
  };

  readonly now = (): SecretsView | null => this.view;

  private async read(): Promise<void> {
    // A computer whose Secrets cannot be read names no key, and every row works as before.
    this.view = await window.infinitary.secrets.view().catch(() => null);
    for (const row of this.rows) row();
  }
}

const secrets = new SecretsRead();

const same = (use: KeyUse) => (one: KeyUse) => one.place === use.place && one.id === use.id;

/** The secrets this connection uses, whether one was forgotten, and those nothing else uses. */
export function useKeysInSecrets(use: KeyUse): {
  keys: Entry[];
  missing: boolean;
  deletable: Entry[];
} {
  return keysOf(useSecretsView(), use);
}

/** The view itself, for a list whose rows each have their own key. */
export const useSecretsView = () => useSyncExternalStore(secrets.follow, secrets.now, secrets.now);

/** An integration's key, for the kinds whose key a person types. */
export function keyUseOf(integration: IntegrationView): KeyUse | undefined {
  const { id, kind } = integration;
  if (integration.cloud) return { place: KEY_PLACE.cloud, id };
  return kind === "discord" || kind === "mcp" ? { place: KEY_PLACE[kind], id } : undefined;
}

export function keysOf(
  view: Pick<SecretsView, "entries" | "missingKeys"> | null,
  use: KeyUse,
): ReturnType<typeof useKeysInSecrets> {
  const keys = (view?.entries ?? []).filter((entry) => entry.usedBy?.some(same(use)));
  return {
    keys,
    missing: view?.missingKeys?.some(same(use)) ?? false,
    deletable: keys.filter((entry) => entry.usedBy?.every(same(use))),
  };
}

/** Which secret holds this connection's key, or that it was forgotten; nothing where Secrets names none. */
export function KeyLine({
  use,
  saidAbove = false,
}: {
  use: KeyUse;
  /** The row's own field for another key says it was forgotten. */
  saidAbove?: boolean;
}) {
  const { keys, missing } = useKeysInSecrets(use);
  if (missing && saidAbove) return null;
  if (missing)
    return (
      <p className="fm-key-in-secrets" data-tone="warn" data-key-missing={use.id}>
        {m.secretsKeyMissing()}
      </p>
    );
  if (keys.length === 0) return null;
  return (
    <p className="fm-key-in-secrets" data-key-in-secrets={use.id}>
      <span>{m.secretsKeyIn()}</span>
      {keys.map((key) => (
        <Button
          key={key.ref}
          variant="ghost"
          size="sm"
          title={m.settingsSecretsRowOfferTitle({ secret: key.label })}
          data-key-open={key.ref}
          onClick={() => openSecret(key.ref)}
        >
          {key.label}
        </Button>
      ))}
    </p>
  );
}

/** The tick beside a connection's removal; absent while another connection uses the key too. */
function DeleteKeyToo({
  deletable,
  ticked,
  onTick,
}: {
  deletable: readonly Entry[];
  ticked: boolean;
  onTick: (ticked: boolean) => void;
}) {
  if (deletable.length === 0) return null;
  return (
    <label className="fm-key-delete-too">
      <input
        type="checkbox"
        data-key-delete-too=""
        checked={ticked}
        onChange={(event) => onTick(event.target.checked)}
      />
      <span>{m.secretsKeyDeleteToo()}</span>
    </label>
  );
}

/** Deletes each secret nothing else came to use; what stays says so in the window's own line. */
async function deleteKeys(keys: readonly Entry[]): Promise<void> {
  for (const { ref, version, revision } of keys) {
    try {
      const view = await window.infinitary.secrets.action({
        kind: "forget-unused",
        ref,
        version,
        revision,
      });
      if (view.entries.some((entry) => entry.ref === ref))
        sayInWindow(view.message ?? SECRETS_WORDS.unavailable);
    } catch {
      sayInWindow(SECRETS_WORDS.unavailable);
    }
  }
}

/** A removal's tick, and the removal with what was ticked: the secret goes only once the connection did. */
export function useKeyRemoval(use: KeyUse) {
  const { deletable } = useKeysInSecrets(use);
  const [ticked, setTicked] = useState(false);
  return {
    tick: <DeleteKeyToo deletable={deletable} ticked={ticked} onTick={setTicked} />,
    remove: async (remove: () => Promise<boolean>) => {
      const going = ticked ? deletable : [];
      if (await remove()) await deleteKeys(going);
    },
  };
}

/** The question before a connection in Integrations goes, where its key could go too. */
export function KeyRemoveConfirm({
  integration,
  use,
  onRemove,
  onCancel,
}: {
  integration: IntegrationView;
  use: KeyUse;
  onRemove: () => Promise<boolean>;
  onCancel: () => void;
}) {
  const removal = useKeyRemoval(use);
  return (
    <div className="fm-connect-aside fm-forges-aside" data-integration-remove={integration.id}>
      <p className="fm-integrations-notice-lead">
        {m.secretsKeyRemoveWords({ name: integration.name })}
      </p>
      {removal.tick}
      <div className="fm-forges-aside-actions">
        <Button variant="danger" size="sm" onClick={() => void removal.remove(onRemove)}>
          {INTEGRATIONS_MCP_WORDS.remove}
        </Button>
        <Button variant="ghost" size="sm" autoFocus onClick={onCancel}>
          {m.integrationsSignInCancel()}
        </Button>
      </div>
    </div>
  );
}

/** The same question for a key removed from a menu in Intelligence. */
export function KeyRemoveDialog({
  title,
  use,
  onRemove,
  onClose,
}: {
  title: string;
  use: KeyUse;
  onRemove: () => Promise<boolean>;
  onClose: () => void;
}) {
  const removal = useKeyRemoval(use);
  return (
    <ConsentDialog
      title={title}
      facts={[]}
      act={INTEGRATIONS_MCP_WORDS.remove}
      onAct={() => {
        void removal.remove(onRemove);
        onClose();
      }}
      onClose={onClose}
    >
      {removal.tick}
    </ConsentDialog>
  );
}
