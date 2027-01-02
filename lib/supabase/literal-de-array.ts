// PostgREST accepts a PostgreSQL array literal. Quoting each element keeps
// commas, quotes, backslashes and the text "null" inside the value.
export function literalDeArray(valores: readonly string[]): string {
  const aspas = (v: string) => `"${v.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
  return `{${valores.map(aspas).join(",")}}`;
}
