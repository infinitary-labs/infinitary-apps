import type { AccountView } from "@shared/accounts";
import { daybreakDiscoveryWords, daybreakRequestWords } from "@shared/daybreakWords";
import { formatDateTime } from "@shared/i18n/format";
import * as m from "@shared/i18n/messages.generated";
import { Disclosure } from "../design/panel/Disclosure";
import { ROW_GAP, SectionLabel } from "./settingRows";

export function DaybreakDetails({
  account,
  onToggle,
}: {
  account: AccountView;
  onToggle?: (open: boolean) => void;
}) {
  const policy = account.daybreak;
  if (!policy) return null;
  const request = policy.last;
  const words = request && daybreakRequestWords(request);
  const discovery = policy.discovery;
  return (
    <div data-daybreak-details={account.id}>
      <Disclosure label={m.daybreakDetails()} onToggle={onToggle}>
        <div
          style={{ display: "flex", flexDirection: "column", gap: ROW_GAP, paddingBlock: ROW_GAP }}
        >
          <div>
            <SectionLabel>{m.daybreakSavedChoice()}</SectionLabel>
            <p style={{ margin: 0 }}>{policy.enabled ? m.daybreakSelected() : m.daybreakOff()}</p>
          </div>
          <div>
            <SectionLabel>{m.daybreakLastRequest()}</SectionLabel>
            {request && words ? (
              <>
                <p style={{ margin: 0, fontFamily: "var(--font-mono)", overflowWrap: "anywhere" }}>
                  <bdi>
                    {request.model.provider}/{request.model.id}
                  </bdi>
                </p>
                <dl
                  style={{
                    display: "grid",
                    gridTemplateColumns: "minmax(0, 1fr) minmax(0, 2fr)",
                    gap: "var(--space-2)",
                    marginBlock: ROW_GAP,
                  }}
                >
                  {[
                    [m.daybreakRequested(), words.requested],
                    [m.daybreakSent(), words.sent],
                    [m.daybreakReported(), words.reported],
                  ].map(([label, value]) => (
                    <div key={label} style={{ display: "contents" }}>
                      <dt style={{ color: "var(--fg-2)" }}>{label}</dt>
                      <dd
                        style={{
                          margin: 0,
                          fontFamily: "var(--font-mono)",
                          overflowWrap: "anywhere",
                        }}
                      >
                        <bdi>{value}</bdi>
                      </dd>
                    </div>
                  ))}
                </dl>
                <p style={{ margin: 0, color: request.failure ? "var(--warn)" : "var(--fg-2)" }}>
                  {words.outcome}
                </p>
              </>
            ) : (
              <p style={{ margin: 0, color: "var(--fg-2)" }}>{m.daybreakNoRequest()}</p>
            )}
          </div>
          <div>
            <SectionLabel>{m.daybreakDiscovery()}</SectionLabel>
            <p style={{ margin: 0, color: "var(--fg-2)" }}>{m.daybreakDiscoveryNotEntitlement()}</p>
            {!discovery?.readings.length && <p>{m.daybreakDiscoveryNoRead()}</p>}
            {discovery?.failedAt !== undefined && (
              <p style={{ color: "var(--warn)" }}>
                {m.daybreakFailedAt({
                  when: formatDateTime(discovery.failedAt, {
                    dateStyle: "medium",
                    timeStyle: "short",
                  }),
                })}
              </p>
            )}
            {discovery?.readings.map((reading) => {
              const details = daybreakDiscoveryWords(reading);
              return (
                <div
                  key={reading.modelId}
                  style={{ marginBlockStart: ROW_GAP, overflowWrap: "anywhere" }}
                >
                  <div style={{ fontFamily: "var(--font-mono)" }}>
                    <bdi>{reading.modelId}</bdi>
                  </div>
                  <p style={{ marginBlock: "var(--space-1)" }}>{details.state}</p>
                  {details.programs.length > 0 && (
                    <div style={{ fontFamily: "var(--font-mono)" }}>
                      <bdi>{details.programs.join(", ")}</bdi>
                    </div>
                  )}
                  {details.provenance.map((line) => (
                    <div
                      key={line}
                      style={{
                        color: "var(--fg-3)",
                        fontSize: "var(--text-sm)",
                        fontFamily: "var(--font-mono)",
                      }}
                    >
                      {line}
                    </div>
                  ))}
                </div>
              );
            })}
          </div>
        </div>
      </Disclosure>
    </div>
  );
}
