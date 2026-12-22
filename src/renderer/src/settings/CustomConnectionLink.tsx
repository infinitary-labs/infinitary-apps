import type { CustomApiView } from "@shared/customApi";
import type { CustomLinkCandidate, CustomLinkView } from "@shared/customLink";
import * as m from "@shared/i18n/messages.generated";
import { useCallback, useEffect, useState } from "react";
import { CustomApiDialog } from "../accounts/CustomApiForm";
import { Button } from "../design";

/**
 * One work computer's custom connection's link to a connection on this
 * computer (docs/custom-api.md, "Linked connections"): "Link with this
 * computer's connection" opens a model pairing sheet listing home
 * connections with the same canonical address and protocol; once linked,
 * the block shows what it is linked to, the model pairs and Unlink.
 */
export function CustomConnectionLink({
  deviceId,
  providerId,
  capable,
  view,
}: {
  deviceId: string;
  /** The connection's provider id on that computer. */
  providerId: string;
  /** Whether that computer takes `inf:sign-ins:custom-link` (`custom-link.md`). */
  capable: boolean;
  /** The work computer's connection, for its models. */
  view: CustomApiView;
}) {
  const [state, setState] = useState<CustomLinkView | null>(null);
  const [open, setOpen] = useState(false);
  const [candidateId, setCandidateId] = useState<string | null>(null);
  /** Home model id to the remote model id it pairs with; absent is not linked. */
  const [pairs, setPairs] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const read = useCallback(() => {
    if (!capable || !providerId) return;
    void window.infinitary.accounts.custom.link
      .view(deviceId, providerId)
      .then(setState)
      .catch(() => {});
  }, [capable, deviceId, providerId]);
  useEffect(() => {
    read();
    const offDevices = window.infinitary.devices.onSignIns(() => read());
    const offModels = window.infinitary.models.onChanged(read);
    return () => {
      offDevices();
      offModels();
    };
  }, [read]);
  if (!capable || !providerId) return null;
  const link = state?.link ?? null;
  const candidates: CustomLinkCandidate[] = state?.candidates ?? [];
  const remoteModels = [...new Set(view.models.map((model) => model.id))];
  const choose = (id: string) => {
    const candidate = candidates.find((entry) => entry.homeProviderId === id);
    setCandidateId(id);
    setError("");
    const used = new Set<string>();
    const next: Record<string, string> = {};
    for (const model of candidate?.models ?? []) {
      const match = remoteModels.find((remote) => remote === model.id && !used.has(remote));
      if (match) {
        next[model.id] = match;
        used.add(match);
      }
    }
    setPairs(next);
  };
  const openSheet = () => {
    setError("");
    setOpen(true);
    if (candidates.length === 1 && candidates[0]) choose(candidates[0].homeProviderId);
    else {
      setCandidateId(null);
      setPairs({});
    }
  };
  const save = async () => {
    if (!candidateId) return;
    setBusy(true);
    setError("");
    const models = Object.entries(pairs)
      .filter(([, remoteModelId]) => remoteModelId)
      .map(([homeModelId, remoteModelId]) => ({ homeModelId, remoteModelId }));
    try {
      const result = await window.infinitary.accounts.custom.link.save({
        deviceId,
        remoteProviderId: providerId,
        homeProviderId: candidateId,
        models,
      });
      if (!result.ok) {
        setError(result.text);
        return;
      }
      setOpen(false);
      read();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : m.accountsCustomLinkFailed());
    } finally {
      setBusy(false);
    }
  };
  const unlink = async () => {
    setBusy(true);
    setError("");
    try {
      await window.infinitary.accounts.custom.link.remove(deviceId, providerId);
      read();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : m.accountsCustomLinkUnlinkFailed());
    } finally {
      setBusy(false);
    }
  };
  const candidate = candidates.find((entry) => entry.homeProviderId === candidateId);
  return (
    <div className="fm-custom-link" data-custom-link={link ? "linked" : "unlinked"}>
      {link ? (
        <>
          <p data-custom-link-linked="">
            {m.accountsCustomLinkLinkedTo({ home: state?.homeLabel ?? link.homeProviderId })}
          </p>
          {link.models.length === 0 ? (
            <p className="fm-custom-lock" data-custom-link-empty="">
              {m.accountsCustomLinkNoModels()}
            </p>
          ) : (
            <ul data-custom-link-pairs="">
              {link.models.map((pair) => (
                <li key={pair.homeModelId} data-custom-link-pair={pair.homeModelId}>
                  <span className="fm-custom-mono">{pair.homeModelId}</span>
                  {" ↔ "}
                  <span className="fm-custom-mono">{pair.remoteModelId}</span>
                </li>
              ))}
            </ul>
          )}
          <Button variant="ghost" size="sm" disabled={busy} onClick={() => void unlink()}>
            {m.accountsCustomLinkUnlink()}
          </Button>
        </>
      ) : (
        <Button variant="ghost" size="sm" disabled={busy} onClick={openSheet}>
          {m.accountsCustomLinkButton()}
        </Button>
      )}
      {error && !open && (
        <p role="alert" className="fm-custom-field-error" data-custom-link-error="">
          {error}
        </p>
      )}
      {open && (
        <CustomApiDialog
          label={m.accountsCustomLinkTitle({ name: view.label })}
          onClose={() => setOpen(false)}
        >
          <div className="fm-custom-api">
            <h3>{m.accountsCustomLinkTitle({ name: view.label })}</h3>
            {candidates.length === 0 ? (
              <p data-custom-link-none="">{m.accountsCustomLinkNone()}</p>
            ) : (
              <>
                <fieldset className="fm-custom-box">
                  <legend>{m.accountsCustomLinkPick()}</legend>
                  {candidates.map((entry) => (
                    <label className="fm-custom-choice" key={entry.homeProviderId}>
                      <input
                        type="radio"
                        name="custom-link-candidate"
                        value={entry.homeProviderId}
                        checked={candidateId === entry.homeProviderId}
                        onChange={() => choose(entry.homeProviderId)}
                      />
                      <span>
                        {entry.label}{" "}
                        <span className="fm-custom-mono fm-custom-address">{entry.baseUrl}</span>
                      </span>
                    </label>
                  ))}
                </fieldset>
                {candidate && (
                  <div className="fm-custom-models" data-custom-link-sheet="">
                    <div className="fm-custom-lrow fm-custom-lcols" aria-hidden="true">
                      <span>{m.accountsCustomLinkHomeModel()}</span>
                      <span>{m.accountsCustomLinkRemoteModel()}</span>
                    </div>
                    {candidate.models.map((model) => (
                      <div
                        className="fm-custom-lrow"
                        key={model.id}
                        data-custom-link-row={model.id}
                      >
                        <span className="fm-custom-mono fm-custom-model-id">{model.id}</span>
                        <select
                          aria-label={model.id}
                          value={pairs[model.id] ?? ""}
                          onChange={(event) => {
                            const value = event.target.value;
                            setPairs((current) => {
                              const next = { ...current };
                              if (value) next[model.id] = value;
                              else delete next[model.id];
                              return next;
                            });
                          }}
                        >
                          <option value="">{m.accountsCustomLinkUnpaired()}</option>
                          {remoteModels.map((remote) => {
                            const taken = Object.entries(pairs).some(
                              ([home, paired]) => home !== model.id && paired === remote,
                            );
                            return (
                              <option key={remote} value={remote} disabled={taken}>
                                {remote}
                              </option>
                            );
                          })}
                        </select>
                      </div>
                    ))}
                  </div>
                )}
              </>
            )}
            {error && (
              <p role="alert" className="fm-custom-field-error" data-custom-link-error="">
                {error}
              </p>
            )}
            <div className="fm-custom-acts">
              {candidates.length > 0 && (
                <Button
                  variant="primary"
                  size="sm"
                  disabled={!candidateId}
                  pending={busy}
                  onClick={() => void save()}
                >
                  {m.accountsCustomLinkSave()}
                </Button>
              )}
              <Button variant="ghost" size="sm" onClick={() => setOpen(false)}>
                {m.accountsCustomLinkCancel()}
              </Button>
            </div>
          </div>
        </CustomApiDialog>
      )}
    </div>
  );
}
