import * as m from "@shared/i18n/messages.generated";
import type { ProjectAccountOffer } from "@shared/repos";
import { useEffect, useId, useRef, useState } from "react";
import { Button } from "../design";
import { FIRSTMATE_SELECT_STYLE } from "./GeneralTab";

/**
 * The question a folder inside a project that fixed an account asks before it
 * is added (`project-account.md`): which account the new project's work runs
 * on, the holder's preselected when it can serve the new project. Nothing is
 * saved until Add; Escape and Close leave the folder out. `answer` gets the
 * account's key, or null for any account its Use on allows.
 */
export function AddProjectAccountAsk({
  offer,
  busy,
  onAnswer,
  onClose,
}: {
  offer: ProjectAccountOffer;
  busy: boolean;
  onAnswer: (account: string | null) => void;
  onClose: () => void;
}) {
  const id = useId();
  const select = useRef<HTMLSelectElement>(null);
  const { proposed, accounts } = offer;
  const [pick, setPick] = useState(proposed.serves ? proposed.key : "");
  useEffect(() => select.current?.focus(), []);
  return (
    <form
      aria-label={m.settingsAddProjectAccount()}
      data-add-project-account-ask=""
      onSubmit={(event) => {
        event.preventDefault();
        onAnswer(pick || null);
      }}
      onKeyDown={(event) => {
        if (event.key !== "Escape") return;
        // The settings window closes on Escape too; here it only closes the question.
        event.preventDefault();
        event.stopPropagation();
        onClose();
      }}
      style={{
        borderTop: "1px solid var(--line-1)",
        marginTop: "var(--space-3)",
        paddingTop: "var(--space-3)",
      }}
    >
      <p style={{ margin: "0 0 var(--space-2)" }}>
        {(proposed.serves ? m.settingsAddProjectAccountAsk : m.settingsAddProjectAccountAskLeftOut)(
          { account: proposed.name },
        )}
      </p>
      <div
        style={{ display: "flex", alignItems: "center", flexWrap: "wrap", gap: "var(--space-2)" }}
      >
        <label htmlFor={id}>{m.settingsAddProjectAccount()}</label>
        <select
          id={id}
          ref={select}
          value={pick}
          disabled={busy}
          onChange={(event) => setPick(event.target.value)}
          style={{ ...FIRSTMATE_SELECT_STYLE, maxWidth: "min(18rem, 45vw)", minWidth: 0 }}
        >
          {accounts.map(({ key, name }) => (
            <option key={key} value={key}>
              {m.settingsProjectsAccountOnly({ account: name })}
            </option>
          ))}
          <option value="">{m.settingsProjectsAccountAny()}</option>
        </select>
        <Button type="submit" size="sm" disabled={busy}>
          {m.settingsAddProjectAdd()}
        </Button>
        <Button variant="ghost" size="sm" disabled={busy} onClick={onClose}>
          {m.settingsAddProjectClose()}
        </Button>
      </div>
    </form>
  );
}
