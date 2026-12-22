// From supabase/tests/schema.test.ts. The full file runs every migration in an in-memory Postgres (PGlite) first.
// Earlier tests in that file already created a year for ALICE.

/** Runs SQL as a signed-in user, with row-level security applied. */
async function as<T>(user: string, sql: string, params: unknown[] = []) {
  await db.exec(`set role authenticated; select set_config('request.jwt.sub', '${user}', false);`);
  try {
    return await db.query<T>(sql, params);
  } finally {
    await db.exec("reset role;");
  }
}

async function makeQuarter(user: string) {
  const year = await as<{ id: string }>(user, "insert into years (start_date) values ('2027-01-01') returning id");
  const q = await as<{ id: string }>(user, "insert into quarters (year_id, number, start_date, end_date) values ($1, 1, '2027-01-01', '2027-04-01') returning id", [year.rows[0].id]);
  return q.rows[0].id;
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

  describe("with a full plan on each side", () => {
    /** A goal, action, habit, check-in and to-do for one person. */
    async function makePlan(user: string) {
      const quarter = await makeQuarter(user);
      const one = async (sql: string, params: unknown[]) => (await as<{ id: string }>(user, `${sql} returning id`, params)).rows[0].id;
      const goal = await one("insert into goals (quarter_id, title) values ($1, 'Run')", [quarter]);
      const action = await one("insert into actions (goal_id, title) values ($1, 'Run twice a week')", [goal]);
      const habit = await one("insert into habits (goal_id, action_id, title) values ($1, $2, 'Run')", [goal, action]);
      const checkIn = await one("insert into check_ins (habit_id, date) values ($1, '2027-01-04')", [habit]);
      const todo = await one("insert into todos (title, date) values ($1, '2027-01-04')", ["Buy shoes"]);
      return { quarters: quarter, goals: goal, actions: action, habits: habit, check_ins: checkIn, todos: todo };
    }
    let mine: Awaited<ReturnType<typeof makePlan>>;
    let bobs: Awaited<ReturnType<typeof makePlan>>;
    beforeAll(async () => {
      mine = await makePlan(ALICE);
      bobs = await makePlan(BOB);
    });

    it("stops reading, changing or deleting someone else's rows", async () => {
      for (const [table, id] of Object.entries(bobs)) {
        const read = await as(ALICE, `select id from ${table} where id = $1`, [id]);
        const changed = await as(ALICE, `update ${table} set created_at = now() where id = $1 returning id`, [id]);
        const deleted = await as(ALICE, `delete from ${table} where id = $1 returning id`, [id]);
        expect({ table, read: read.rows, changed: changed.rows, deleted: deleted.rows }).toEqual({ table, read: [], changed: [], deleted: [] });
        // Bob still has the row, so the checks above weren't passing on a missing one.
        expect((await as(BOB, `select id from ${table} where id = $1`, [id])).rows).toHaveLength(1);
      }
    });

    it("stops adding actions, habits or check-ins to someone else's plan", async () => {
      await expect(as(ALICE, "insert into actions (goal_id, title) values ($1, 'Sneaky')", [bobs.goals])).rejects.toThrow(/row-level security/);
      await expect(as(ALICE, "insert into habits (goal_id, title) values ($1, 'Sneaky')", [bobs.goals])).rejects.toThrow(/row-level security/);
      await expect(as(ALICE, "insert into habits (goal_id, action_id, title) values ($1, $2, 'Sneaky')", [mine.goals, bobs.actions])).rejects.toThrow(/row-level security/);
      await expect(as(ALICE, "insert into check_ins (habit_id, date) values ($1, '2027-01-05')", [bobs.habits])).rejects.toThrow(/row-level security/);
    });

    it("stops moving your own rows into someone else's plan or account", async () => {
      await expect(as(ALICE, "update goals set quarter_id = $2 where id = $1", [mine.goals, bobs.quarters])).rejects.toThrow(/row-level security/);
      await expect(as(ALICE, "update habits set goal_id = $2 where id = $1", [mine.habits, bobs.goals])).rejects.toThrow(/row-level security/);
      await expect(as(ALICE, "update check_ins set habit_id = $2 where id = $1", [mine.check_ins, bobs.habits])).rejects.toThrow(/row-level security/);
      for (const [table, id] of Object.entries(mine)) await expect(as(ALICE, `update ${table} set user_id = '${BOB}' where id = $1`, [id])).rejects.toThrow(/row-level security/);
    });
  });
});
