<picture>
  <source media="(prefers-color-scheme: dark)" srcset="logo/senrin-logo-dark-background.svg">
  <img src="logo/senrin-logo-light-background.svg" alt="Senrin" height="72">
</picture>

**Turn your resolutions into habits, one quarter at a time.**

Senrin is a planner for people who set New Year's resolutions and struggle to keep them. It splits the year into four quarters, helps you turn up to 5 goals into small habits, and tracks them with a daily check-in.

**Launching January 1, 2027.** The product code is private. This repository shows what I built, how it works and a few pieces of the code.

![The Senrin landing page: lanterns rising over water at night](screenshots/landing.jpg)

## How it works

### 1. Look back, then choose goals

Setup starts with three questions about last year and a 1 to 10 rating for eight areas of life. Everything except one goal can be skipped, and answers save as you go.

![Rating the health and fitness area during setup](screenshots/check-in.png)

### 2. Break each goal into habits

Each goal sits in the middle of a grid with up to 8 actions around it. Claude asks a few questions and suggests actions, and you keep, edit or remove them. You can also write your own and skip the AI.

![The goal "Run a 5K" surrounded by eight actions](screenshots/breakdown.png)

### 3. Check in every day

Home puts today's habits in one list, with to-dos, streaks and a weekly score. A missed day ends a streak, but your best streak stays on show.

![Home, with today's habits, to-dos, streaks and the week](screenshots/home.png)

### 4. Follow the quarter

Every goal is a lantern that glows brighter as its weekly score goes up. Three weeks before a quarter starts, Home suggests planning it.

![Quarter 1 with three goals shown as lanterns](screenshots/quarter.png)

<details>
<summary>More screens: goal page, light mode, phone and share card</summary>

![A goal page with its weekly lanterns and habits](screenshots/goal.png)

![Home in light mode](screenshots/home-light.png)

<img src="screenshots/phone-home.png" alt="Home on a phone" width="280"> <img src="screenshots/share-card.png" alt="A share card with the word of the year and three goals" width="280">

</details>

_The screenshots use made-up data._

## Product decisions

- **Quarters instead of a full year.** Three months is short enough to feel urgent and long enough to change something.
- **Limits on purpose.** A quarter holds at most 5 goals, and a goal at most 8 actions, so plans stay realistic.
- **One daily list.** Home used to split habits into morning and evening routines. I cut those for a single list in time order.
- **AI helps, but people decide.** Every suggestion can be edited or removed, and planning still works without AI.
- **Calendar links before calendar sync.** Habits can be added to Google Calendar with a link, which needs no access to anyone's calendar. Two-way sync can come later.
- **People control their data.** They can download everything or delete their account from Settings.

The [product requirements document](docs/PRD.pdf) covers the problem, competitors, success metrics, features, user journey and scope. It is a public version of my working document.

## How it's built

```
Browser (Next.js, React)
  ├── Supabase: sign-in and Postgres, with row-level security on every table
  └── /api/ai (server): checks the user, reserves a call against the limit,
        then calls the Claude API
```

| Layer | Choice |
| --- | --- |
| Frontend | Next.js 16 (App Router), React 19, TypeScript, Tailwind CSS 4 |
| Data and sign-in | Supabase: Postgres, row-level security, Google sign-in |
| AI | Claude API: Sonnet 5.5 for goal breakdowns, Haiku 5.5 for smaller tasks, with Zod checking every request |
| Tests | Vitest, with PGlite running the real migrations in an in-memory Postgres |
| Hosting | Vercel |

[docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) explains the main technical decisions.

## Code samples

| Sample | What it shows |
| --- | --- |
| [AI usage limit](samples/ai-limit) | Capping AI calls per person so that parallel requests can't get past the limit, and falling back when AI isn't available, with tests |
| [Scores and streaks](samples/tracking) | The scoring rules as plain functions, with their tests |
| [Row-level security](samples/row-level-security) | Policies that keep each person to their own rows, and tests that try to break them |

These are excerpts from the private codebase, so they don't run on their own.

## About

Senrin was designed and directed by [Alice Pham](https://github.com/alicep02) and built primarily with Claude Code. If you'd like to see the full codebase, message me and I can give you access.

© 2026 Alice Pham. All rights reserved. The code here is for reading, not for reuse.
