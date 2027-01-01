export function Stats({ values }: { values: [string, string, string?][] }) {
  return (
    <div className="stats">
      {values.map(([title, value, hint]) => (
        <div key={title}>
          <span>{title}</span>
          <strong dir="ltr">{value}</strong>
          {hint && <small>{hint}</small>}
        </div>
      ))}
    </div>
  );
}
export function stamp(date: string) {
  return date.slice(0, 16).replace("T", " ") + " UTC";
}
