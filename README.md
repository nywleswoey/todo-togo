# Togo

A single-user, voice-driven todo PWA: capture todos by speaking, and close them
out by voice too. Built with Next.js (App Router), Neon Postgres, and Gemini.

## Development

Copy `.env.example` to `.env.local` and fill it in — it is the authoritative
list of the environment variables the app reads, with notes on each. Then apply
the database schema with `npm run migrate` and start the dev server.

| Script | What it does |
| --- | --- |
| `npm run dev` | Start the Next.js dev server |
| `npm run build` | Production build |
| `npm run start` | Serve the production build |
| `npm run lint` | ESLint over the repo |
| `npm run typecheck` | `tsc --noEmit` — types only, no emit |
| `npm run knip` | Knip: unused files, dependencies and exports |
| `npm test` | Run the Vitest suite once |
| `npm run test:watch` | Vitest in watch mode |
| `npm run migrate` | Apply the schema to the `DATABASE_URL` Postgres (idempotent) |
| `npm run icons` | Regenerate the PWA icons in `public/icons` |

`npm run lint` runs the ESLint CLI against the flat config in
`eslint.config.mjs`, which extends `next/core-web-vitals`, `next/typescript`
and typescript-eslint's type-checked recommended rules, plus the `no-unsafe-*`
rules. That config replaced `next lint`, which Next 16 removes and which could
not run non-interactively in CI.

The type-checked rules' baseline of existing violations is cleared, so
`eslint-suppressions.json` is empty. CI fails on any lint violation. Fix the
code instead of adding an entry to that file to hide one.

## Outside sources

A signed-in session can connect Google Calendar. The app reads the primary calendar of whichever account signs in, every 15 minutes, and never creates, edits or deletes events. An event whose title starts with `Todo:` becomes a task; moving that event moves the task. A repeating `Todo:` event becomes a task only once that instance is within the next 7 days. A one-off `Todo:` event is unchanged. A one-off timed event gets a prep task one hour before, once that slot is within the next 7 days. Repeating, all-day and past events do not. If a sync fails, the calendar line shows the last error. Needs-attention items from inbox-zero become linked tasks, and a Gmail message's task has an Open email link; and marking one done in either app closes both. Once an email has its task, todo-togo marks it so inbox-zero moves it to In todos. A chore said once by voice, such as paying rent on the 1st, comes back on that schedule. A finance job can file a dated card bill task through `POST /api/bills`, gated by `CARD_BILLS_KEY`: one task per bill key, and a repeat updates it only while it is open and never reopens a done one.

## Analytics

`docs/analytics-events.md` is the authoritative reference for the PostHog events
and error-tracking payloads this app sends, including the client, Node server,
and Edge middleware paths. Event and property names are a contract with PostHog
dashboards — change them there and here together.
