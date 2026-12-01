import { refusalKind } from "@shared/authFailure";
import type {
  ClaudeAccountProblem,
  ClaudeAccountRow,
  ClaudeAccountSave,
  ClaudeAccountsView,
  ClaudeAccountTokenFrom,
} from "@shared/claudeAccounts";
import { formatDate } from "@shared/i18n/format";
import * as m from "@shared/i18n/messages.generated";
import { useCallback, useEffect, useId, useRef, useState } from "react";
import { Badge, Button, Input, SecretField } from "../design";
import { focusWithRing } from "../design/focus";
import { SettingError, SettingRow } from "./settingRows";
import "./claudeAccounts.css";

const SECTION = "[data-claude-accounts]";

const PROBLEM_WORDS: Record<ClaudeAccountProblem, () => string> = {
  name: m.claudeAccountsProblemName,
  "name-taken": m.claudeAccountsProblemNameTaken,
  token: m.claudeAccountsProblemToken,
  file: m.claudeAccountsProblemFile,
  program: m.claudeAccountsProblemProgram,
  "no-secrets": m.claudeAccountsProblemNoSecrets,
  "secrets-locked": m.claudeAccountsProblemSecretsLocked,
  "run-settings": m.claudeAccountsProblemRunSettings,
  "claude-refused": m.claudeAccountsProblemClaudeRefusedPlain,
  "claude-unreachable": m.claudeAccountsProblemUnreachable,
};

/** The words for a problem, with what Claude said when it refused. */
export function claudeAccountProblemWords(problem: ClaudeAccountProblem, said?: string): string {
  if (problem === "claude-refused" && said) {
    return m.claudeAccountsProblemClaudeRefused({ reason: refusalWords(said) });
  }
  return PROBLEM_WORDS[problem]();
}

/** A refusal's code in plain words, the code itself when it is not one we know. */
export function refusalWords(code: string): string {
  const kind = refusalKind({ error: code.split(",")[0]?.trim() });
  if (kind === "org") return m.claudeAccountsRefusalOrg();
  if (kind === "billing") return m.claudeAccountsRefusalBilling();
  return code;
}

const SOURCE_WORDS: Record<ClaudeAccountRow["source"], () => string> = {
  "setup-token": m.claudeAccountsSourceSetupToken,
  file: m.claudeAccountsSourceFile,
  program: m.claudeAccountsSourceProgram,
  "sign-in": m.claudeAccountsSourceSignIn,
};

/**
 * One account's refusal, said as the app knows it: the real reason Claude
 * gave, never an allowance line (docs/claude-accounts.md).
 */
export function refusalLine(refused: NonNullable<ClaudeAccountRow["refused"]>): string {
  if (!refused.code) return m.claudeAccountsRefusalPlain();
  const kind = refusalKind({ error: refused.code.split(",")[0]?.trim() });
  if (kind === "org") return m.claudeAccountsRefusalOrg();
  if (kind === "billing") return m.claudeAccountsRefusalBilling();
  return m.claudeAccountsRefusalOther({ reason: refused.code });
}

/**
 * The Claude accounts a person chooses between, in Settings → Intelligence
 * (docs/claude-accounts.md): one row for each setup token and one for the
 * sign-in this computer holds, never merged. Every control is a button or a
 * field in the page's tab order.
 */
export function ClaudeAccountsSection() {
  const [view, setView] = useState<ClaudeAccountsView | undefined>();
  const [adding, setAdding] = useState<{ replace?: ClaudeAccountRow } | undefined>();
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [focusTarget, setFocusTarget] = useState<string | null>(null);
  const refresh = useCallback(() => {
    void window.infinitary.settings
      .getClaudeAccounts()
      .then(setView)
      // A home without the channels answers nothing: the section stays hidden.
      .catch(() => undefined);
  }, []);
  useEffect(refresh, [refresh]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: it runs after each render
  useEffect(() => {
    if (!focusTarget) return;
    const target = document.querySelector<HTMLElement>(`${SECTION} ${focusTarget}`);
    if (target) {
      focusWithRing(target);
      setFocusTarget(null);
    }
  }, [focusTarget, view, adding]);
  if (view === undefined) return null;
  const change = (
    request: Parameters<typeof window.infinitary.settings.changeClaudeAccount>[0],
  ) => {
    setError(null);
    setNote(null);
    void window.infinitary.settings
      .changeClaudeAccount(request)
      .then((done) => {
        setView(done.view);
        if (done.tested?.ok) setNote(m.claudeAccountsTestOk());
        else if (done.tested)
          setError(claudeAccountProblemWords(done.tested.problem, done.tested.said));
      })
      .catch(() => setError(m.claudeAccountsProblemUnreachable()));
  };
  return (
    <SettingRow
      id="claude-accounts"
      title={m.claudeAccountsTitle()}
      error={error}
      description={view.runSettings ? m.claudeAccountsRunSettings() : m.claudeAccountsIntro()}
      detail={
        <div className="fm-claude-accounts" data-claude-accounts="">
          {note ? (
            <output className="fm-claude-accounts-hint" aria-live="polite">
              {note}
            </output>
          ) : null}
          <ul className="fm-claude-accounts-list">
            {view.rows.map((row) => (
              <AccountRow
                key={row.id}
                row={row}
                editable={!view.runSettings && row.origin === "app"}
                canPin={!view.runSettings}
                onPin={() => change({ kind: "pin", id: row.id })}
                onTest={() => change({ kind: "test", id: row.id })}
                onTryAgain={() => change({ kind: "try-again", id: row.id })}
                onReplace={() => {
                  setAdding({ replace: row });
                  setFocusTarget("[data-claude-account-form] input");
                }}
                onRemove={() => change({ kind: "remove", id: row.id })}
              />
            ))}
          </ul>
          {view.runSettings ? null : (
            <label className="fm-claude-accounts-mode">
              <input
                type="checkbox"
                checked={view.mode === "spread"}
                onChange={(event) =>
                  change({ kind: "mode", mode: event.target.checked ? "spread" : "pinned" })
                }
              />
              <span>{m.claudeAccountsModeSpread()}</span>
            </label>
          )}
          {view.mode === "spread" ? (
            <span className="fm-claude-accounts-hint">{m.claudeAccountsSpreadNote()}</span>
          ) : null}
          {adding && !view.runSettings ? (
            <AccountForm
              view={view}
              replace={adding.replace}
              onClose={() => {
                setAdding(undefined);
                setFocusTarget("[data-claude-account-add]");
              }}
              onSaved={(next) => {
                setView(next);
                setAdding(undefined);
                setFocusTarget("[data-claude-account-add]");
              }}
            />
          ) : null}
        </div>
      }
      control={
        view.runSettings || adding ? null : (
          <Button
            variant="secondary"
            size="sm"
            data-claude-account-add=""
            onClick={() => {
              setAdding({});
              setFocusTarget("[data-claude-account-form] input");
            }}
          >
            {m.claudeAccountsAdd()}
          </Button>
        )
      }
    />
  );
}

function AccountRow({
  row,
  editable,
  canPin,
  onPin,
  onTest,
  onTryAgain,
  onReplace,
  onRemove,
}: {
  row: ClaudeAccountRow;
  editable: boolean;
  canPin: boolean;
  onPin: () => void;
  onTest: () => void;
  onTryAgain: () => void;
  onReplace: () => void;
  onRemove: () => void;
}) {
  return (
    <li className="fm-claude-account" data-claude-account={row.id}>
      <div className="fm-claude-account-head">
        <span className="fm-claude-account-name">{row.name}</span>
        {row.plan ? (
          <Badge tone="outline">{m.claudeAccountsPlanShown({ plan: row.plan })}</Badge>
        ) : null}
        <Badge tone="neutral">{SOURCE_WORDS[row.source]()}</Badge>
        {row.expiresAt !== undefined ? (
          <span className="fm-claude-accounts-hint">
            {m.claudeAccountsExpires({ date: formatDate(row.expiresAt) })}
          </span>
        ) : null}
        <span className="fm-claude-account-badges">
          {row.inUse ? (
            <Badge tone="ok" dot>
              {m.claudeAccountsStatusInUse()}
            </Badge>
          ) : null}
          {row.pinned ? <Badge tone="accent">{m.claudeAccountsStatusPinned()}</Badge> : null}
          {row.refused ? (
            <Badge tone="danger" dot>
              {m.claudeAccountsStatusRefused()}
            </Badge>
          ) : null}
          {row.unreadable ? <Badge tone="warn">{m.claudeAccountsStatusUnreadable()}</Badge> : null}
          {!row.measured ? (
            <Badge tone="outline">{m.claudeAccountsStatusNotMeasured()}</Badge>
          ) : null}
        </span>
      </div>
      {row.refused ? (
        <p className="fm-claude-account-refusal" role="status">
          {refusalLine(row.refused)}
          {row.refused.code ? (
            <span className="fm-claude-accounts-hint"> ({row.refused.code})</span>
          ) : null}
        </p>
      ) : null}
      <div className="fm-claude-accounts-acts">
        {canPin && !row.pinned ? (
          <Button variant="secondary" size="sm" onClick={onPin}>
            {m.claudeAccountsUseThis()}
          </Button>
        ) : null}
        {row.refused ? (
          <Button variant="secondary" size="sm" onClick={onTryAgain}>
            {m.claudeAccountsTryAgain()}
          </Button>
        ) : null}
        {row.source !== "sign-in" ? (
          <Button variant="ghost" size="sm" onClick={onTest}>
            {m.claudeAccountsTest()}
          </Button>
        ) : null}
        {editable ? (
          <>
            <Button variant="ghost" size="sm" onClick={onReplace}>
              {m.claudeAccountsReplace()}
            </Button>
            <Button variant="ghost" size="sm" onClick={onRemove}>
              {m.claudeAccountsRemove()}
            </Button>
          </>
        ) : null}
      </div>
    </li>
  );
}

type Source = "paste" | "file" | "program";

function AccountForm({
  view,
  replace,
  onClose,
  onSaved,
}: {
  view: ClaudeAccountsView;
  replace?: ClaudeAccountRow;
  onClose: () => void;
  onSaved: (view: ClaudeAccountsView) => void;
}) {
  const id = useId();
  const [name, setName] = useState(replace?.name ?? "");
  const [plan, setPlan] = useState(replace?.plan ?? "");
  const [expires, setExpires] = useState(
    replace?.expiresAt ? new Date(replace.expiresAt).toISOString().slice(0, 10) : "",
  );
  const [source, setSource] = useState<Source>(view.canPaste ? "paste" : "file");
  const [token, setToken] = useState("");
  const [path, setPath] = useState("");
  const [program, setProgram] = useState("");
  const [saving, setSaving] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const formRef = useRef<HTMLFormElement>(null);
  const from = (): ClaudeAccountTokenFrom =>
    source === "paste"
      ? { kind: "paste", token: token.trim() }
      : source === "file"
        ? { kind: "file", path: path.trim() }
        : {
            kind: "program",
            command: program
              .split("\n")
              .map((part) => part.trim())
              .filter(Boolean),
          };
  const ready =
    name.trim() !== "" &&
    (source === "paste"
      ? token.trim() !== ""
      : source === "file"
        ? path.trim() !== ""
        : program.trim() !== "");
  const save = () => {
    setSaving(true);
    setProblem(null);
    const request: ClaudeAccountSave = {
      ...(replace ? { id: replace.id } : {}),
      name: name.trim(),
      ...(plan.trim() ? { plan: plan.trim() } : {}),
      ...(expires ? { expiresAt: new Date(`${expires}T23:59:59`).getTime() } : {}),
      from: from(),
    };
    void window.infinitary.settings
      .saveClaudeAccount(request)
      .then((saved) => {
        if (saved.ok) onSaved(saved.view);
        else setProblem(claudeAccountProblemWords(saved.problem, saved.said));
      })
      .catch(() => setProblem(m.claudeAccountsProblemUnreachable()))
      .finally(() => setSaving(false));
  };
  return (
    <form
      ref={formRef}
      className="fm-claude-account-form"
      data-claude-account-form=""
      onSubmit={(event) => {
        event.preventDefault();
        save();
      }}
    >
      <div className="fm-claude-accounts-field">
        <label htmlFor={`${id}-name`}>{m.claudeAccountsNameLabel()}</label>
        <Input id={`${id}-name`} value={name} onChange={(event) => setName(event.target.value)} />
      </div>
      <div className="fm-claude-accounts-field">
        <label htmlFor={`${id}-plan`}>{m.claudeAccountsPlanLabel()}</label>
        <Input id={`${id}-plan`} value={plan} onChange={(event) => setPlan(event.target.value)} />
      </div>
      <div className="fm-claude-accounts-field">
        <label htmlFor={`${id}-expires`}>{m.claudeAccountsExpiryLabel()}</label>
        <Input
          id={`${id}-expires`}
          type="date"
          value={expires}
          onChange={(event) => setExpires(event.target.value)}
        />
      </div>
      {source === "paste" ? (
        <div className="fm-claude-accounts-field">
          <label htmlFor={`${id}-token`}>{m.claudeAccountsTokenLabel()}</label>
          <SecretField id={`${id}-token`} value={token} onValue={setToken} />
          <span className="fm-claude-accounts-hint">{m.claudeAccountsProtected()}</span>
        </div>
      ) : source === "file" ? (
        <div className="fm-claude-accounts-field">
          <label htmlFor={`${id}-path`}>{m.claudeAccountsFileLabel()}</label>
          <Input
            id={`${id}-path`}
            value={path}
            spellCheck={false}
            onChange={(event) => setPath(event.target.value)}
          />
        </div>
      ) : (
        <div className="fm-claude-accounts-field">
          <label htmlFor={`${id}-program`}>{m.claudeAccountsProgramLabel()}</label>
          <textarea
            id={`${id}-program`}
            rows={3}
            spellCheck={false}
            value={program}
            onChange={(event) => setProgram(event.target.value)}
          />
        </div>
      )}
      <div className="fm-claude-accounts-acts">
        {source !== "paste" && view.canPaste ? (
          <Button type="button" variant="ghost" size="sm" onClick={() => setSource("paste")}>
            {m.claudeAccountsPasteInstead()}
          </Button>
        ) : null}
        {source !== "file" ? (
          <Button type="button" variant="ghost" size="sm" onClick={() => setSource("file")}>
            {m.claudeAccountsFromFile()}
          </Button>
        ) : null}
        {source !== "program" ? (
          <Button type="button" variant="ghost" size="sm" onClick={() => setSource("program")}>
            {m.claudeAccountsFromProgram()}
          </Button>
        ) : null}
      </div>
      <SettingError error={problem} surface="claude-accounts" />
      <div className="fm-claude-accounts-acts">
        <Button type="submit" variant="primary" size="sm" disabled={saving || !ready}>
          {saving ? m.claudeAccountsSaving() : m.claudeAccountsSave()}
        </Button>
        <Button type="button" variant="ghost" size="sm" onClick={onClose}>
          {m.claudeAccountsCancel()}
        </Button>
      </div>
    </form>
  );
}
