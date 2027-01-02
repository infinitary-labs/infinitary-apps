import {
  CUSTOM_DECISION_PROTOCOL_NAME,
  type CustomDecisionAction,
  customDecisionApiSchema,
} from "@shared/customDecisionApi";
import * as m from "@shared/i18n/messages.generated";
import { useId, useState } from "react";
import { Button, Input } from "../design";
import { ConsentDialog } from "../design/core/ConsentDialog";
import { SettingError } from "./settingRows";

const labels = {
  name: m.accountsCustomApiNameLabel,
  address: m.accountsCustomApiAddressLabel,
  id: m.accountsCustomApiModelId,
  model: m.accountsCustomApiPriceName,
  input: m.accountsCustomApiPriceInput,
  output: m.accountsCustomApiPriceOutput,
};

export function CustomDecisionApiForm({
  allowFullUrl,
  save,
  close,
  error,
}: {
  allowFullUrl: boolean;
  save: (action: CustomDecisionAction) => Promise<boolean>;
  close: () => void;
  error?: string | null;
}) {
  const fieldId = useId();
  const [fields, setFields] = useState({
    name: "",
    address: "",
    id: "",
    model: "",
    input: "",
    output: "",
  });
  const [headers, setHeaders] = useState<{ id: number; name: string; value: string }[]>([]);
  const [lastHeader, setLastHeader] = useState(0);
  const [saving, setSaving] = useState(false);
  const [failed, setFailed] = useState(false);
  const [approveHttp, setApproveHttp] = useState(false);
  const [fullUrl, setFullUrl] = useState(false);
  const http = /^http:/iu.test(fields.address.trim());
  const definition = customDecisionApiSchema.safeParse({
    name: fields.name,
    ...(allowFullUrl && fullUrl ? { endpointUrl: fields.address } : { baseUrl: fields.address }),
    api: "typesafe-system-one",
    headers: Object.fromEntries(headers.map(({ name, value }) => [name, value])),
    models: [
      {
        id: fields.id,
        name: fields.model,
        cost: { input: Number(fields.input), output: Number(fields.output) },
      },
    ],
  });
  const duplicate = new Set(headers.map((row) => row.name.toLowerCase())).size !== headers.length;
  const disabled =
    saving ||
    !definition.success ||
    duplicate ||
    !fields.input ||
    !fields.output ||
    (http && !approveHttp);
  const field = (key: keyof typeof labels) => (
    <label
      style={{ display: "grid", gap: "var(--space-1)" }}
      key={key}
      htmlFor={`${fieldId}-${key}`}
    >
      {labels[key]()}
      <Input
        id={`${fieldId}-${key}`}
        value={fields[key]}
        mono={key !== "name" && key !== "model"}
        type={key === "address" ? "url" : key === "input" || key === "output" ? "number" : "text"}
        {...(key === "input" || key === "output" ? { min: 0, step: "any" } : {})}
        onChange={(event) => {
          setFields({ ...fields, [key]: event.target.value });
          if (key === "address") setApproveHttp(false);
        }}
        required
      />
    </label>
  );
  return (
    <ConsentDialog
      title={m.settingsDecisionsAddCustomApi()}
      facts={[[m.settingsUsageConnectionProtocol(), CUSTOM_DECISION_PROTOCOL_NAME]]}
      act={m.accountsCustomApiSave()}
      actDisabled={disabled}
      onClose={close}
      onAct={() => {
        if (!definition.success || disabled) return;
        setSaving(true);
        setFailed(false);
        void save({
          kind: "add",
          definition: definition.data,
          unencryptedApproved: approveHttp,
        }).then((ok) => {
          if (ok) close();
          else setFailed(true);
          setSaving(false);
        });
      }}
    >
      <div style={{ display: "grid", gap: "var(--space-2)", color: "var(--fg-2)" }}>
        {field("name")}
        {field("address")}
        {allowFullUrl && (
          <label style={{ display: "flex", alignItems: "start", gap: "var(--space-2)" }}>
            <input
              type="checkbox"
              checked={fullUrl}
              onChange={(event) => {
                setFullUrl(event.target.checked);
                setApproveHttp(false);
              }}
            />
            {m.settingsDecisionsFullEndpointUrl()}
          </label>
        )}
        {http && (
          <label style={{ display: "flex", alignItems: "start", gap: "var(--space-2)" }}>
            <input
              type="checkbox"
              checked={approveHttp}
              onChange={(event) => setApproveHttp(event.target.checked)}
            />
            {m.settingsDecisionsCustomHttp()}
          </label>
        )}
        {headers.map((row) => (
          <div
            key={row.id}
            style={{
              display: "grid",
              gridTemplateColumns: "minmax(0, 1fr) minmax(0, 1fr) auto",
              alignItems: "end",
              gap: "var(--space-2)",
            }}
          >
            {(["name", "value"] as const).map((key) => (
              <label
                style={{ display: "grid", gap: "var(--space-1)" }}
                key={key}
                htmlFor={`${fieldId}-header-${row.id}-${key}`}
              >
                {key === "name"
                  ? m.accountsCustomApiHeaderName()
                  : m.accountsCustomApiHeaderValue()}
                <Input
                  mono
                  required
                  type={key === "value" ? "password" : "text"}
                  id={`${fieldId}-header-${row.id}-${key}`}
                  value={row[key]}
                  onChange={(event) =>
                    setHeaders(
                      headers.map((old) =>
                        old.id === row.id ? { ...old, [key]: event.target.value } : old,
                      ),
                    )
                  }
                />
              </label>
            ))}
            <Button
              size="sm"
              variant="secondary"
              onClick={() => setHeaders(headers.filter((old) => old.id !== row.id))}
            >
              {m.accountsCustomApiRemoveHeader()}
            </Button>
          </div>
        ))}
        <Button
          size="sm"
          variant="secondary"
          onClick={() => {
            setLastHeader(lastHeader + 1);
            setHeaders([...headers, { id: lastHeader, name: "", value: "" }]);
          }}
        >
          {m.accountsCustomApiAddHeader()}
        </Button>
        {field("id")}
        {field("model")}
        <fieldset
          style={{
            border: 0,
            padding: 0,
            margin: 0,
            display: "grid",
            gridTemplateColumns: "minmax(0, 1fr) minmax(0, 1fr)",
            gap: "var(--space-2)",
          }}
        >
          <legend style={{ padding: 0, marginBlockEnd: "var(--space-1)" }}>
            {m.settingsDecisionsPriceUnit()}
          </legend>
          {field("input")}
          {field("output")}
        </fieldset>
        <SettingError error={failed ? (error ?? m.accountsCustomApiSaveFailed()) : null} />
      </div>
    </ConsentDialog>
  );
}
