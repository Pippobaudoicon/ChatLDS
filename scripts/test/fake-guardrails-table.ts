/** The `guardrails` table in memory, behind the fetch that Neon's driver sends its SQL with. */
type Row = Record<string, string | boolean | null>;

const COLUMNS = { id: 25, title: 25, prompt: 25, enabled: 16, updated_at: 1184 }; // Postgres type ids

export function fakeGuardrailsTable() {
  process.env.DATABASE_URL = "postgresql://u:p@db.test/db";
  const table = {
    rows: new Map<string, Row>(),
    queries: 0,
    answer: "ok" as "ok" | "fails" | "never" | "late",
    finish: () => {}, // lets a "late" answer go, with the rows of when it was asked
    set: (id: string, row: Row) =>
      void table.rows.set(id, { id, title: null, prompt: null, enabled: true, updated_at: new Date().toISOString(), ...table.rows.get(id), ...row }),
  };
  const { fetch } = globalThis;
  globalThis.fetch = async (url, init) => {
    if (!String(url).endsWith("/sql")) return fetch(url, init);
    table.queries += 1;
    if (table.answer === "never") return new Promise(() => {});
    if (table.answer === "fails") return Response.json({ message: 'relation "guardrails" does not exist', code: "42P01" }, { status: 400 });
    const { query, params } = JSON.parse(String(init?.body)) as { query: string; params: string[] };
    if (!query.includes('"guardrails"')) throw new Error(`not this table: ${query}`);
    if (query.startsWith("delete")) table.rows.delete(params[0]);
    if (query.startsWith("insert")) {
      const set = [...query.split("do update set")[1].matchAll(/"(\w+)" = \$(\d+)/g)];
      table.set(params[0], Object.fromEntries(set.map(([, column, n]) => [column, params[Number(n) - 1]])));
    }
    const rows = query.startsWith("select") ? [...table.rows.values()] : [];
    const answer = Response.json({
      command: query.split(" ")[0].toUpperCase(),
      rowCount: rows.length,
      fields: Object.entries(COLUMNS).map(([name, dataTypeID]) => ({ name, dataTypeID })),
      rows: rows.map((row) => Object.keys(COLUMNS).map((name) => (row[name] === null ? null : name === "enabled" ? (String(row[name]) === "true" ? "t" : "f") : row[name]))),
    });
    if (table.answer === "late") await new Promise<void>((resolve) => (table.finish = resolve));
    return answer;
  };
  return table;
}
