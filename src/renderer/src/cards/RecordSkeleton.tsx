import "./recordSkeleton.css";

/** Bars where a record's words go until they arrive, one line of the surrounding text each. */
export function RecordSkeleton({ widths }: { widths: readonly string[] }) {
  return (
    <div className="fm-record-skeleton" data-record-skeleton="" aria-hidden="true">
      {widths.map((width) => (
        <span key={width} style={{ width }} />
      ))}
    </div>
  );
}
