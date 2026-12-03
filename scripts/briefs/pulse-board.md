# Pulse Board — the brief

A small status board an operator keeps open to track a handful of things they watch: services, jobs, people, anything with a state. Build it from an empty repository.

## What it must do

- A card has a title (required, at most 80 characters), a status, a one-line note, and the time it was last updated.
- Three statuses: green, amber, red — shown in words as OK, WARN and FAIL, never by colour alone.
- Add a card, edit a card, and remove a card. Editing refreshes the card's time.
- The board is ordered newest first, and says so on the page.
- Each card shows how old its last update is, and the page states what counts as fresh and what counts as stale. A time that cannot be read, or lies in the future, reads as stale — never as fresh.
- Removing is undoable: a removed card goes to an archive and can be restored. Only "delete forever", from the archive, destroys a card, and it asks first. "Clear all" asks first and archives everything.
- Cards and archive survive a page reload (browser storage). If storage is full, unreadable or blocked, the board keeps working and says plainly what it could not keep — it never white-screens and never silently deletes data it could not read.
- Usable by keyboard and screen reader: every control has a unique accessible name, focus is visible, and focus lands somewhere sensible after a card is removed or an edit closes.
- A header that tells the truth: how many cards, in correct English ("1 card", "3 cards"), and how many are in each status, worst first.

## How it must be built

- React, TypeScript and Vite. Vitest for tests.
- `npm test` and `npm run build` must both pass on a clean clone. No private or local-path dependencies.
- A dark, dense tool look: near-black background, legible text (WCAG AA contrast), compact cards.
- Tests for each behaviour above — tests that would fail if the behaviour broke, not tests that only run the code.
- A README with how to run it.

## Out of scope

Accounts, servers, syncing between machines, notifications.
