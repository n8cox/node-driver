#!/usr/bin/env node
/**
 * Write nodes into Node Driver's outline from outside the app.
 *
 * The node space is where work is meant to be examined, so anything that
 * produces work — a scheduled run, another tool, a second window — needs to be
 * able to report INTO it rather than into a log nobody opens. The app watches
 * this file and picks the nodes up live.
 *
 * Usage:
 *   node scripts/outline-write.mjs --root "Heading" < indented-body.txt
 *   node scripts/outline-write.mjs --under <nodeId> --text "one line"
 *
 * Indentation in the body nests, two spaces per level, the same grammar the app
 * uses when you paste a list into it.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const STORE =
  process.env.NODE_DRIVER_OUTLINE ??
  path.join(os.homedir(), 'Library', 'Application Support', 'node-driver', 'outline.json');

function readStore() {
  try {
    const parsed = JSON.parse(fs.readFileSync(STORE, 'utf8'));
    if (!Array.isArray(parsed?.lines)) throw new Error('shape');
    return parsed;
  } catch {
    return { rev: 0, lines: [], correlations: [] };
  }
}

/** Atomic: a crash mid-write must not truncate the outline. */
function writeStore(snapshot) {
  fs.mkdirSync(path.dirname(STORE), { recursive: true });
  const tmp = `${STORE}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(snapshot, null, 2));
  fs.renameSync(tmp, STORE);
}

/** Depths from leading spaces, clamped so a level can never be skipped. */
export function parseIndented(text) {
  const rows = text.replace(/\r\n?/g, '\n').split('\n').filter((l) => l.trim() !== '');
  if (rows.length === 0) return [];
  const widths = rows.map((l) => (/^[\t ]*/.exec(l)?.[0] ?? '').replace(/\t/g, '  ').length);
  const base = Math.min(...widths);
  const steps = [...new Set(widths.map((w) => w - base))].sort((a, b) => a - b);
  let previous = -1;
  return rows.map((line, i) => {
    const depth = Math.min(steps.indexOf(widths[i] - base), previous + 1);
    previous = depth;
    return { depth, text: line.trim() };
  });
}

const args = process.argv.slice(2);
const opt = (name) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : undefined;
};

const rootText = opt('root');
/**
 * A standing heading to file this report under.
 *
 * Thirty top-level nodes had accumulated — a chronological log of activity
 * rather than something a person could review. Reports go UNDER a heading
 * now; the top level stays a short, stable spine to scan.
 *
 * The heading is created at the top if it does not exist yet.
 */
const section = opt('section');
const under = opt('under');
const inlineText = opt('text');
const author = opt('author') ?? 'agent';
/** Arrive expanded. Default is folded, so a report costs one line of screen. */
const open = args.includes('--open');

const body = inlineText ?? (fs.existsSync('/dev/stdin') ? fs.readFileSync(0, 'utf8') : '');
const clip = parseIndented(body);
if (!rootText && clip.length === 0) {
  console.error('nothing to write: give --root, --text, or pipe an indented body');
  process.exit(1);
}

const snapshot = readStore();

/** The id of the standing heading, creating it at the top if it is new. */
function sectionId(store, name, added) {
  if (!name) return undefined;
  const found = store.lines.find((l) => !l.parentId && l.text === name);
  if (found) return found.id;
  const order = Math.min(0, ...store.lines.filter((l) => !l.parentId).map((l) => l.order ?? 0)) - 1;
  const id = `section-${Date.now()}`;
  added.push({
    id,
    parentId: null,
    order,
    text: name,
    author: 'notes',
    collapsed: false,
    ts: Date.now(),
    status: 'note',
  });
  return id;
}
const now = Date.now();
let seq = 0;
const makeId = () => `agent-${now}-${(seq += 1)}`;

// Place new roots ABOVE existing ones, so the newest report is what you see
// first when you open the app.
const rootOrder = Math.min(0, ...snapshot.lines.filter((l) => !l.parentId).map((l) => l.order ?? 0)) - 1;

const added = [];
const parentAtDepth = new Map();

// `--under` wins if given; otherwise a `--section` heading is the home.
const home = under ?? sectionId(snapshot, section, added) ?? null;

if (rootText) {
  const id = makeId();
  added.push({
    id,
    parentId: home,
    order: home ? now % 1e6 : rootOrder,
    text: rootText,
    author,
    // FOLDED, like an ensemble answer.
    //
    // Every note written from outside used to arrive fully expanded, so a
    // fifteen-line report put fifteen lines on screen. The answers the app
    // itself writes fold; these did not, and the outline filled up again at a
    // slower rate — 291 visible rows, thirteen of the fifteen top-level nodes
    // mine. One visible line per report; open it when you want it.
    //
    // `--open` writes it expanded, for the rare note that is one line anyway.
    collapsed: !open,
    ts: now,
    status: 'note',
  });
  parentAtDepth.set(0, id);
} else if (home) {
  parentAtDepth.set(0, home);
}

clip.forEach((entry, i) => {
  const depth = rootText ? entry.depth + 1 : entry.depth;
  const parentId = parentAtDepth.get(depth) ?? (rootText ? parentAtDepth.get(0) : home);
  const id = makeId();
  added.push({
    id,
    parentId,
    order: i + 1,
    text: entry.text,
    author,
    collapsed: false,
    ts: now + i,
    status: 'note',
  });
  parentAtDepth.set(depth + 1, id);
});

writeStore({
  ...snapshot,
  rev: (snapshot.rev ?? 0) + 1,
  lines: [...snapshot.lines, ...added],
});

console.log(`wrote ${added.length} node(s) to ${STORE}`);
