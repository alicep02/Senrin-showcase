# Architecture

The main technical decisions in Senrin, and the reasons for them.

## The browser talks to the database directly

The app reads and writes a person's own plan straight from the browser through Supabase, so ordinary actions such as checking off a habit need no custom server code. Check-offs appear at once and save in the background.

That is only safe because Postgres enforces access itself. Every table has row-level security, and policies on linked tables check the parent row too, so nobody can attach a goal to someone else's quarter. See the [policies and their tests](../samples/row-level-security).

Server code handles only what the browser can't be trusted with: AI calls, account deletion and a daily request that keeps the database awake.

## Limits live in the database

A quarter holds at most 5 goals and a goal at most 8 actions. The interface checks this so people see a clear message, and database triggers check it again, so the rule holds even if a request skips the app. The trigger [locks the quarter or goal](../samples/row-level-security/policies.sql) before counting, so requests sent together can't slip past the limit.

## AI calls have one door

Every AI feature goes through one server route, `/api/ai`:

1. Check who is signed in.
2. Validate the request with Zod.
3. Work out the person's allowance: 40 calls during setup, then 10 every 24 hours.
4. Reserve a call in the database.
5. Ask the model, then record the model and tokens used.
6. Check and tidy the answer before it reaches the person.

**Reserving comes before calling.** Counting past calls and then making a new one leaves a gap: several requests sent together could all see one call left. The [reserve function](../samples/ai-limit/reserve_ai_call.sql) takes a lock for that person, counts and records in a single step, so requests take turns. If the reservation fails, no model call is made. If the AI service turns a call away, for example because it is overloaded, the call is given back, so an outage doesn't use up anyone's allowance.

**Models match the job.** Sonnet breaks down goals. Haiku drafts schedules and suggests habits, which are shorter, structured tasks. Output length is capped for each kind of request.

**There is always a way forward.** If the model declines or returns something unreadable, the person gets general suggestions with a note saying so. If it fails or their allowance runs out, they get a message and can fill in the step by hand.

## Scoring is plain functions

Weekly scores and streaks are calculated by [functions with no database or interface code](../samples/tracking). Home, the quarter page and the goal page all use them, so their numbers agree, and the awkward cases are easy to test: a quarter that starts mid-week, a habit added halfway through a quarter, a habit done three times a week on any days, or a streak on the last day of a quarter.

There is one known limitation. Only a habit's current schedule is saved, so changing it rescores earlier weeks against the new one. Fixing that needs a saved history of schedules.

## Tests run the real migrations

The database tests load every migration into an in-memory Postgres (PGlite), then act as different signed-in people. They check that one person can't read or write another's rows, that the limits hold, and that deleting an account removes its rows from every table. The one thing kept is a count of AI calls, stored under a one-way hash of the email address, so deleting an account doesn't reset the setup allowance.

Lint, a type check and all tests run on every pull request.

## Measuring without reading

Database triggers record events such as "finished setup" and "checked in", which are enough to measure onboarding and retention. No event holds anything a person wrote, and a person's events are deleted with their account.
