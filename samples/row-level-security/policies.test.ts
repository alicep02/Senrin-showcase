// From supabase/tests/schema.test.ts. The full file runs every migration in an in-memory Postgres (PGlite) first.

/** Runs SQL as a signed-in user, with row-level security applied. */
async function as<T>(user: string, sql: string, params: unknown[] = []) {
  await db.exec(`set role authenticated; select set_config('request.jwt.sub', '${user}', false);`);
  try {
    return await db.query<T>(sql, params);
  } finally {
    await db.exec("reset role;");
  }
}

describe("row-level security", () => {
  it("hides other people's rows", async () => {
    await makeQuarter(BOB);
    const mine = await as<{ user_id: string }>(ALICE, "select user_id from years");
    expect(mine.rows.length).toBeGreaterThan(0);
    expect(mine.rows.every((r) => r.user_id === ALICE)).toBe(true);
  });

  it("stops adding a goal to someone else's quarter", async () => {
    const bobs = await makeQuarter(BOB);
    await expect(as(ALICE, "insert into goals (quarter_id, title) values ($1, 'Sneaky')", [bobs])).rejects.toThrow(/row-level security/);
  });

  it("stops writing as someone else", async () => {
    await expect(as(ALICE, `insert into years (user_id, start_date) values ('${BOB}', '2027-01-01')`)).rejects.toThrow(/row-level security/);
  });
});
