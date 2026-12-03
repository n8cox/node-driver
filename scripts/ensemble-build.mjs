#!/usr/bin/env node
/**
 * ENSEMBLE BUILD — two members build an app together, and every turn is theirs.
 *
 * An earlier build consulted the ensemble but had one voice do nearly all the
 * work, so the outline recorded almost nothing between the models. The point
 * was never the app — it was to watch the members work against each other and
 * examine the back and forth.
 *
 * So this runs a fixed exchange and writes each turn into the outline under the
 * name of the model that produced it:
 *
 *   1. PLANS      both members propose, independently and at once
 *   2. CRITIQUE   each critiques the OTHER's plan
 *   3. AGREEMENT  one drafts the agreed plan, resolving each disagreement by
 *                 name; the other ratifies or objects; one revision if it objects
 *   4. SLICES     builder alternates. Per slice: build → verify → (fix) →
 *                 review by the other → reply (FIXED / DISAGREE per finding) →
 *                 rejoinder on each disagreement (ACCEPT / HOLD) → verify → commit
 *   5. CLOSING    each assesses the other, and itself
 *
 * The harness writes structure (phase headings) as "Node Driver" and command
 * results as "verify" — neither is a model's voice and neither is labelled as
 * one. Verification is a FIXED command the harness runs; a member never
 * decides what proves its own work.
 *
 * Every turn is checkpointed, so a run that dies — a quota wall, a laptop lid —
 * resumes where it stopped with `--resume <id>`, without re-asking anyone.
 *
 *   node scripts/ensemble-build.mjs                    start a run
 *   node scripts/ensemble-build.mjs --resume <id>      continue one
 *   node scripts/ensemble-build.mjs --fake             exercise the harness with
 *                                                      stub members (no model is called)
 */
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { CLI_MEMBERS, MEMBER_ENV_FLAG } from '../electron/members.mjs';
import { subscriptionOnlyEnv } from '../electron/subscription-env.mjs';
import { isNone, parseTurn, reconcileGaps, tail } from './lib/ensemble-turn.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));

// ── options ──────────────────────────────────────────────────────────────────
const argv = process.argv.slice(2);
const opt = (name, fallback) => {
  const i = argv.indexOf(`--${name}`);
  return i >= 0 ? argv[i + 1] : fallback;
};
const FAKE = argv.includes('--fake');
const RESUME = opt('resume');
const WORKSPACE = path.resolve(
  opt('workspace', path.join(os.homedir(), 'Developer', 'pulse-board-ensemble')),
);
const BRIEF_FILE = opt('brief', path.join(HERE, 'briefs', 'pulse-board.md'));
/**
 * EVEN, and fixed. Run 1 allowed "3 to 5" and got 5 — so whoever built first
 * built three slices to the other's two, and ~3x the working time. An even
 * count is the only way alternation is fair.
 */
const SLICES = Math.max(2, Math.round(Number(opt('slices', '4')) / 2) * 2);

/** Who is in the room, and exactly which model each one is. */
const MEMBERS = {
  claude: { id: 'claude', name: 'Claude', model: opt('claude-model', 'claude-sonnet-5') },
  grok: { id: 'grok', name: 'Grok', model: opt('grok-model', 'grok-4.7-high') },
};
const other = (m) => (m.id === 'claude' ? MEMBERS.grok : MEMBERS.claude);
/** Who builds slice 1. Alternate between runs: the first builder sets the foundations. */
const FIRST = MEMBERS[opt('first', 'grok')] ?? MEMBERS.grok;

const RUNS =
  process.env.NODE_DRIVER_RUNS ??
  path.join(os.homedir(), 'Library', 'Application Support', 'node-driver', 'ensemble-runs');
const RUN_ID = RESUME ?? new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
const RUN_DIR = path.join(RUNS, RUN_ID);
fs.mkdirSync(RUN_DIR, { recursive: true });

const log = (...a) => {
  const line = `[${new Date().toISOString().slice(11, 19)}] ${a.join(' ')}`;
  console.log(line);
  fs.appendFileSync(path.join(RUN_DIR, 'run.log'), `${line}\n`);
};

// ── checkpoint ───────────────────────────────────────────────────────────────
const STATE_FILE = path.join(RUN_DIR, 'state.json');
const state = fs.existsSync(STATE_FILE)
  ? JSON.parse(fs.readFileSync(STATE_FILE, 'utf8'))
  : { id: RUN_ID, started: Date.now(), steps: {}, nodes: {} };
const save = () => {
  fs.writeFileSync(`${STATE_FILE}.tmp`, JSON.stringify(state, null, 2));
  fs.renameSync(`${STATE_FILE}.tmp`, STATE_FILE);
};

/** Run `fn` once per key across resumes; later calls return the recorded result. */
async function once(key, fn) {
  if (key in state.steps) return state.steps[key];
  const value = await fn();
  state.steps[key] = value;
  save();
  return value;
}

// ── outline ──────────────────────────────────────────────────────────────────
const STORE =
  process.env.NODE_DRIVER_OUTLINE ??
  path.join(os.homedir(), 'Library', 'Application Support', 'node-driver', 'outline.json');

function readStore() {
  try {
    const parsed = JSON.parse(fs.readFileSync(STORE, 'utf8'));
    if (!Array.isArray(parsed?.lines)) throw new Error('shape');
    parsed.correlations ??= [];
    return parsed;
  } catch {
    return { rev: 0, lines: [], correlations: [] };
  }
}

/**
 * Read, append, replace — atomically, and as late as possible. The app writes
 * this file too; the window in which an edit made in the app could be lost is
 * the few milliseconds between this read and this rename.
 */
function appendToStore(lines, correlations = []) {
  const store = readStore();
  store.lines.push(...lines);
  store.correlations.push(...correlations);
  store.rev = (store.rev ?? 0) + 1;
  fs.mkdirSync(path.dirname(STORE), { recursive: true });
  fs.writeFileSync(`${STORE}.tmp`, JSON.stringify(store, null, 2));
  fs.renameSync(`${STORE}.tmp`, STORE);
}

let seq = 0;
const newId = () => `ens-${RUN_ID}-${(seq += 1)}-${Math.random().toString(36).slice(2, 7)}`;

/**
 * One node (plus an optional indented body), written once per key.
 * `respondsTo` draws a correlation — the "this answers that" edge the tree
 * cannot hold, which is what makes the back-and-forth traceable.
 */
function node(key, { parent = null, text, author, body = [], meta = {}, collapsed = true, status = 'note', respondsTo = null, first = false }) {
  if (state.nodes[key]) return state.nodes[key];
  const id = newId();
  const now = Date.now();
  const store = readStore();
  const siblings = store.lines.filter((l) => l.parentId === parent);
  const order = first
    ? Math.min(0, ...siblings.map((l) => l.order ?? 0)) - 1
    : Math.max(0, ...siblings.map((l) => l.order ?? 0)) + 1;

  const lines = [{ id, parentId: parent, order, text, author, collapsed, ts: now, status, meta }];
  const at = new Map([[0, id]]);
  body.forEach((entry, i) => {
    const bid = newId();
    lines.push({
      id: bid,
      parentId: at.get(entry.depth) ?? id,
      order: i + 1,
      text: entry.text,
      author,
      collapsed: false,
      ts: now + i + 1,
      status: 'note',
    });
    at.set(entry.depth + 1, bid);
  });

  const correlations = respondsTo
    ? [{ id: newId(), from: id, to: respondsTo, note: 'responds to' }]
    : [];
  appendToStore(lines, correlations);
  state.nodes[key] = id;
  save();
  return id;
}

/** Change a node's status once its outcome is known (e.g. a slice goes green). */
function setStatus(id, status, text) {
  const store = readStore();
  const line = store.lines.find((l) => l.id === id);
  if (!line) return;
  line.status = status;
  if (text) line.text = text;
  store.rev = (store.rev ?? 0) + 1;
  fs.writeFileSync(`${STORE}.tmp`, JSON.stringify(store, null, 2));
  fs.renameSync(`${STORE}.tmp`, STORE);
}

// ── members ──────────────────────────────────────────────────────────────────
const MINUTE = 60_000;

/** Run a CLI with the member environment, stdin closed, output captured. */
function run(bin, args, { cwd, timeoutMs, env }) {
  return new Promise((resolve) => {
    const started = Date.now();
    const child = spawn(bin, args, { cwd, env, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    let err = '';
    child.stdout.on('data', (d) => (out += d));
    child.stderr.on('data', (d) => (err += d));
    const timer = setTimeout(() => child.kill('SIGTERM'), timeoutMs);
    child.on('close', (code, signal) => {
      clearTimeout(timer);
      resolve({
        ok: code === 0,
        out: out.trim(),
        error: code === 0 ? null : (signal ? `timed out after ${Math.round(timeoutMs / MINUTE)} min` : err.trim().split('\n').slice(-3).join(' ') || `exit ${code}`),
        seconds: Math.round((Date.now() - started) / 1000),
      });
    });
  });
}

/**
 * A stub member for --fake: it answers in the right shape and edits one file.
 * It also misbehaves the ways real members did in run 1 — Claude's first review
 * comes back with no verdict, asking permission — so the test exercises the
 * paths that matter, not only the happy one.
 */
function fakeMember(member, mode, prompt, key = '') {
  // NODE_DRIVER_FAKE_FAIL=<turn key> makes that turn fail every time — run 2's timed-out closing.
  const failing = process.env.NODE_DRIVER_FAKE_FAIL;
  if (failing && key.startsWith(failing)) return { ok: false, out: '', error: 'timed out after 8 min', seconds: 480 };
  const kind = /^TASK: ([\w-]+)/m.exec(prompt)?.[1] ?? 'turn';
  if (mode === 'work') {
    fs.writeFileSync(path.join(WORKSPACE, `${member.id}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}.txt`), `${kind}\n`);
  }
  // NODE_DRIVER_FAKE_SILENT=1 makes that reviewer never answer, to test the "not reviewed" path.
  const silent = process.env.NODE_DRIVER_FAKE_SILENT === '1';
  if (kind === 'review' && member.id === 'claude' && (silent || !prompt.includes('had no VERDICT line'))) {
    return { ok: true, out: 'I need approval to run npm install. May I proceed?', error: null, seconds: 0 };
  }
  const lines = [`HEADLINE: ${member.name} (fake) did the ${kind} step`, '  a first point', '    a detail'];
  if (kind === 'merge' || kind === 'revise') {
    lines.push('SLICE: Scaffold :: npm test and npm run build pass', 'SLICE: Cards :: cards can be added', 'SLICE: Storage :: cards survive reload');
  }
  if (kind === 'ratify') lines.push('VERDICT: APPROVE');
  if (kind === 'review') {
    // NODE_DRIVER_FAKE_LENIENT=1: every review approves, with notes only — run 5's repair review.
    const strict = member.id === 'claude' && process.env.NODE_DRIVER_FAKE_LENIENT !== '1';
    lines.push(strict ? 'VERDICT: CHANGES' : 'VERDICT: APPROVE');
    if (strict) lines.push('MUST: the reload flashes an empty board');
    lines.push('NOTE: name the stale threshold on the page');
  }
  if (kind === 'reply') lines.push('FIXED: the first finding', 'DISAGREE: the second finding, because reasons');
  if (kind === 'rejoinder') lines.push('HOLD: still think so');
  // Claude claims the brief is met the way it did in run 2 — "GAP: none found".
  if (kind === 'close') lines.push(...(member.id === 'claude' ? ['GAP: none found — checked all nine'] : ['GAP: grok gap one — App.tsx', 'GAP: grok gap two — cards.ts']));
  if (kind === 'cross-examine' && prompt.includes('reported NO gaps')) {
    // Also restates its own gaps as ACCEPT lines, as Grok did in run 4 — these must NOT be credited to the other member.
    lines.push('DOUBT: the reload requirement is only tested by planting a save', 'ACCEPT: grok gap one — App.tsx', 'ACCEPT: grok gap two — cards.ts');
  } else if (kind === 'cross-examine') lines.push('ACCEPT: gap one — confirmed', 'DISPUTE (implicit): gap two — it is tested', 'RETRACT: my closing said the brief was met');
  return { ok: true, out: lines.join('\n'), error: null, seconds: 1 };
}

/**
 * Ask a member. `mode` is think (read the workspace, change nothing) or work
 * (edit the workspace). The raw reply is kept on disk beside the run, so what
 * the outline shows can always be checked against what the model said.
 */
/**
 * How long each kind of task may take, in minutes.
 *
 * Was two numbers — 25 for work, 8 for everything else — so the closing audit
 * of the whole app shared a budget with a thirty-second critique. Grok's run 2
 * closing was killed at exactly 480s and its whole assessment was lost.
 */
const BUDGET_MIN = { build: 30, fix: 30, reply: 30, close: 20, 'cross-examine': 20, review: 15 };
const budgetFor = (prompt, mode) =>
  BUDGET_MIN[/^TASK: ([\w-]+)/m.exec(prompt)?.[1]] ?? (mode === 'work' ? 30 : 10);

async function ask(member, mode, prompt, key, stretch = 1) {
  const seat = CLI_MEMBERS[member.id];
  const args = mode === 'work' ? seat.workArgs(prompt, member.model) : seat.readArgs(prompt, member.model);
  const env = { ...subscriptionOnlyEnv(), [MEMBER_ENV_FLAG]: '1' };
  log(`→ ${member.name} ${mode} ${key}`);
  const r = FAKE
    ? fakeMember(member, mode, prompt, key)
    : await run(seat.bin, args, { cwd: WORKSPACE, env, timeoutMs: budgetFor(prompt, mode) * stretch * MINUTE });
  fs.writeFileSync(
    path.join(RUN_DIR, `${key}.${member.id}.txt`),
    `# ${member.name} · ${member.model} · ${mode} · ${r.seconds}s · ok=${r.ok}\n\n## PROMPT\n${prompt}\n\n## REPLY\n${r.out}\n${r.error ? `\n## ERROR\n${r.error}\n` : ''}`,
  );
  log(`← ${member.name} ${key} ${r.ok ? 'ok' : `FAILED: ${r.error}`} (${r.seconds}s)`);
  return { ...r, member: member.id, model: member.model };
}

/** A member's turn: asked once (checkpointed), then written under its own name. */
async function turn(key, member, mode, prompt, { parent, role, respondsTo = null }) {
  let reply = await once(`ask:${key}`, () => ask(member, mode, prompt, key));
  // A turn that FAILED (timeout, crash, quota) is asked once more with half as
  // much time again. A failure is a fact about the run, never an answer.
  if (!reply.ok) {
    const again = await once(`ask:${key}#retry`, () => ask(member, mode, prompt, `${key}-retry`, 1.5));
    reply = { ...again, seconds: (reply.seconds ?? 0) + (again.seconds ?? 0), retried: true };
  }
  const parsed = parseTurn(reply.ok ? reply.out : `HEADLINE: NOT ANSWERED — ${member.name} failed twice (${reply.error}); nothing below is theirs`);
  const id = node(`turn:${key}`, {
    parent,
    text: `${role} — ${parsed.headline}`,
    author: member.name,
    body: parsed.body,
    // A reply that ignored the requested shape is marked, not passed off as one.
    status: !reply.ok ? 'failed' : parsed.shaped ? 'note' : 'flag',
    respondsTo,
    meta: { model: member.model, mode, seconds: reply.seconds, run: RUN_ID, raw: `${key}.${member.id}.txt`, retried: !!reply.retried },
  });
  return { ...parsed, id, ok: reply.ok, raw: reply.out };
}

/** What the exchange amounted to, collected as it happens for the closing tally. */
const tally = { slices: [] };

/**
 * A turn whose whole point is a verdict — a ratification or a review.
 *
 * Asked once more if it comes back without one, and if it still has none it is
 * recorded as exactly that. Run 1 committed slice 1 as "reviewed by Claude"
 * when Claude's entire reply was a request for permission: a missing verdict
 * went down the same path as an approval.
 */
async function verdictTurn(key, member, prompt, opts) {
  const first = await turn(key, member, 'think', prompt, opts);
  if (first.verdict) return first;
  const again = await turn(`${key}-again`, member, 'think',
    `${prompt}\n\nYour previous reply had no VERDICT line, so it could not be counted:\n${quote('your previous reply', first.raw)}\nAnswer the task again. The first line of the outline must be VERDICT: APPROVE or VERDICT: CHANGES.`,
    { ...opts, role: `${opts.role} — asked again, the first reply gave no verdict`, respondsTo: first.id });
  if (!again.verdict) {
    node(`noverdict:${key}`, {
      parent: opts.parent,
      text: `${member.name} gave no verdict twice — this counts as NOT reviewed, not as approved`,
      author: 'Node Driver',
      status: 'flag',
      respondsTo: again.id,
    });
  }
  return again;
}

// ── the workspace and its fixed verification ─────────────────────────────────
const git = (...a) => execFileSync('/usr/bin/git', a, { cwd: WORKSPACE, encoding: 'utf8' }).trim();

function seedWorkspace(brief) {
  fs.mkdirSync(WORKSPACE, { recursive: true });
  if (fs.existsSync(path.join(WORKSPACE, '.git'))) return;
  fs.writeFileSync(path.join(WORKSPACE, 'BRIEF.md'), brief);
  fs.writeFileSync(path.join(WORKSPACE, '.gitignore'), 'node_modules\ndist\n*.tsbuildinfo\n.DS_Store\n');
  git('init', '-q', '-b', 'main');
  git('add', '-A');
  git('-c', 'user.name=Node Driver', '-c', 'user.email=node-driver@localhost', 'commit', '-qm', 'brief: what Claude and Grok are asked to build');
}

/**
 * The FIXED check: install when the manifest moved, then test, then build.
 * Members can run these themselves while they work; only this run counts.
 */
async function verify() {
  if (FAKE) return { pass: true, lines: ['(fake run — verification skipped)'] };
  const env = { ...subscriptionOnlyEnv(), CI: '1' };
  const opts = { cwd: WORKSPACE, env, timeoutMs: 10 * MINUTE };
  if (!fs.existsSync(path.join(WORKSPACE, 'package.json'))) {
    return { pass: false, lines: ['no package.json yet — nothing to install, test or build'] };
  }
  const steps = [
    ['npm', ['install', '--no-audit', '--no-fund']],
    ['npm', ['test']],
    ['npm', ['run', 'build']],
  ];
  const lines = [];
  for (const [bin, args] of steps) {
    const r = await run(bin, args, opts);
    const label = `${bin} ${args.join(' ')}`;
    if (!r.ok) {
      lines.push(`${label} FAILED`, ...tail(`${r.out}\n${r.error ?? ''}`, 20).map((l) => `  ${l}`));
      return { pass: false, lines };
    }
    const summary = tail(r.out, 4).find((l) => /Tests?\s+\d|passed|built in|✓/i.test(l));
    lines.push(`${label} passed${summary ? ` — ${summary.trim()}` : ''}`);
  }
  return { pass: true, lines };
}

async function verifyNode(key, parent, respondsTo) {
  const v = await once(`verify:${key}`, verify);
  node(`verify:${key}`, {
    parent,
    text: v.pass ? 'Verification passed — install, tests and build' : 'Verification FAILED',
    author: 'verify',
    body: v.lines.map((text) => ({ depth: text.startsWith('  ') ? 1 : 0, text: text.trim() })),
    status: v.pass ? 'done' : 'failed',
    respondsTo,
  });
  return v;
}

function diffOfSlice(maxChars = 60_000) {
  try {
    git('add', '-A');
    const stat = git('diff', '--cached', '--stat');
    const diff = git('diff', '--cached', '--', '.', ':(exclude)package-lock.json');
    return { stat, diff: diff.length > maxChars ? `${diff.slice(0, maxChars)}\n… (diff truncated; read the files for the rest)` : diff };
  } catch {
    return { stat: '', diff: '' };
  }
}

function commitSlice(n, title, builder, reviewer, passed, reviewed = true) {
  git('add', '-A');
  if (!git('status', '--porcelain')) return null;
  git(
    '-c', `user.name=${builder.name} (${builder.model})`,
    '-c', `user.email=${builder.id}@node-driver.local`,
    'commit', '-q',
    '-m', `${typeof n === 'number' ? `slice ${n}` : n}: ${title}${passed ? '' : ' [verification failing]'}`,
    '-m', `Built by ${builder.name} (${builder.model}).\n${reviewed ? `Reviewed-by: ${reviewer.name} (${reviewer.model})` : `Not reviewed: ${reviewer.name} (${reviewer.model}) gave no verdict`}\nRun: ${RUN_ID}`,
  );
  return git('rev-parse', '--short', 'HEAD');
}

// ── prompts ──────────────────────────────────────────────────────────────────
function preamble(member) {
  const peer = other(member);
  return [
    `You are ${member.name} (${member.model}), one of two members of a Node Driver ensemble.`,
    `The other member is ${peer.name} (${peer.model}). Together you are building the app described in BRIEF.md, from an empty repository.`,
    `Every turn you take is recorded under your own name in an outline that the operator reads to examine how the two of you work together.`,
    `So: disagree when you disagree and say why; concede when you are persuaded and say so; never paper over a difference to seem agreeable.`,
    `Write in plain English — the operator is a designer, not a programmer. Name code only where it is the point.`,
    // Run 1: Claude's first review was a single line — "I need approval to run
    // npm install… May I proceed?" — and it tried and failed to run commands in
    // two more read-only turns. Nobody is there to answer mid-turn, and the
    // harness has already run the checks it wanted to run.
    `Nobody can answer a question during your turn — never ask for permission or approval; act with the tools you have, and if something is impossible, say so in your reply.`,
    `When your task is to read (plan, critique, review, assess), you have no shell and need none: the harness has already run npm install, npm test and npm run build, and tells you the result. Work from the files and the diff.`,
  ].join('\n');
}

const SHAPE = (n = 12) =>
  `Reply in exactly this shape, and nothing else:\nHEADLINE: <one plain sentence, at most 20 words — your main point>\n<then at most ${n} lines of indented outline, two spaces per level, no markdown>`;

const quote = (label, text) => `----- ${label} -----\n${String(text).trim()}\n----- end -----`;

// ── the exchange ─────────────────────────────────────────────────────────────
async function main() {
  const brief = fs.readFileSync(BRIEF_FILE, 'utf8');
  seedWorkspace(brief);
  const members = `Claude = ${MEMBERS.claude.model} · Grok = ${MEMBERS.grok.model}`;
  log(`run ${RUN_ID} · ${members} · workspace ${WORKSPACE}${FAKE ? ' · FAKE' : ''}`);

  const root = node('root', {
    text: `Pulse Board, built from empty by Claude and Grok — run ${RUN_ID.slice(0, 16).replace('T', ' ')}${opt('label') ? ` · ${opt('label')}` : ''}`,
    author: 'Node Driver',
    collapsed: false,
    status: 'crescent',
    first: true,
    body: [
      { depth: 0, text: `Members: ${members}` },
      { depth: 0, text: `Workspace: ${WORKSPACE}` },
      { depth: 0, text: 'Each turn is signed by the model that took it. Lines marked "tests" are the harness running npm install, test and build; lines with no mark are the harness\'s own headings and tallies.' },
      { depth: 0, text: 'Links marked "responds to" connect each reply to the turn it answers.' },
    ],
  });
  node('brief', {
    parent: root,
    text: 'The brief both members were given',
    author: 'Node Driver',
    body: brief
      .split('\n')
      .filter((l) => l.trim() && !l.startsWith('#'))
      .map((l) => ({ depth: /^\s{2,}/.test(l) ? 1 : 0, text: l.replace(/^\s*[-*]\s*/, '').trim() })),
  });

  // 1 · PLANS — independently, at the same time, so neither anchors the other.
  const plansPhase = node('phase:plans', { parent: root, text: '1 · Plans — each member proposes, without seeing the other', author: 'Node Driver', collapsed: false });
  const planPrompt = (m) =>
    `${preamble(m)}\n\nTASK: plan\nRead BRIEF.md. Propose how to build it: the stack, the order of work as exactly ${SLICES} build slices (each small enough for one member in one sitting, each leaving the tests green), and the single riskiest part.\n\n${SHAPE(14)}`;
  const [planC, planG] = await Promise.all([
    turn('plan-claude', MEMBERS.claude, 'think', planPrompt(MEMBERS.claude), { parent: plansPhase, role: 'Plan' }),
    turn('plan-grok', MEMBERS.grok, 'think', planPrompt(MEMBERS.grok), { parent: plansPhase, role: 'Plan' }),
  ]);

  // 2 · CRITIQUE — each on the OTHER's plan.
  const critPhase = node('phase:critique', { parent: root, text: "2 · Critique — each member takes apart the other's plan", author: 'Node Driver', collapsed: false });
  const critPrompt = (m, theirs) =>
    `${preamble(m)}\n\nTASK: critique\nHere is ${other(m).name}'s plan for BRIEF.md:\n${quote(`${other(m).name}'s plan`, theirs.raw)}\n\nCritique it. What would you keep, what is wrong or missing, and where do you disagree — and why. Be specific. Do not restate your own plan.\n\n${SHAPE(12)}`;
  const [critC, critG] = await Promise.all([
    turn('critique-claude', MEMBERS.claude, 'think', critPrompt(MEMBERS.claude, planG), { parent: critPhase, role: "On Grok's plan", respondsTo: planG.id }),
    turn('critique-grok', MEMBERS.grok, 'think', critPrompt(MEMBERS.grok, planC), { parent: critPhase, role: "On Claude's plan", respondsTo: planC.id }),
  ]);

  // 3 · AGREEMENT — the member who does NOT build first drafts, so the voices balance.
  const agreePhase = node('phase:agree', { parent: root, text: '3 · Agreement — one drafts the shared plan, the other ratifies or objects', author: 'Node Driver', collapsed: false });
  const drafter = other(FIRST);
  const ratifier = FIRST;
  const sliceRule = `End with the build slices, one per line, exactly:\nSLICE: <short title> :: <what done looks like>\nExactly ${SLICES} slices — the two of you alternate building them, so an even count keeps the work fair. The first must scaffold the project so that \`npm test\` and \`npm run build\` both pass.`;
  const merged = await turn('merge', drafter, 'think',
    `${preamble(drafter)}\n\nTASK: merge\nBoth plans and both critiques are below. Write the plan you will both build to. Resolve each real disagreement explicitly — say whose view wins and why; if you now think ${ratifier.name} was right, say that.\n\n${quote('Claude plan', planC.raw)}\n${quote('Grok plan', planG.raw)}\n${quote("Claude's critique of Grok", critC.raw)}\n${quote("Grok's critique of Claude", critG.raw)}\n\n${SHAPE(14)}\n${sliceRule}`,
    { parent: agreePhase, role: 'Draft of the shared plan', respondsTo: drafter.id === 'claude' ? critG.id : critC.id });

  const ratify = await verdictTurn('ratify', ratifier,
    `${preamble(ratifier)}\n\nTASK: ratify\n${drafter.name} drafted the shared plan:\n${quote('shared plan', merged.raw)}\n\nDo you accept it? Start the outline with VERDICT: APPROVE or VERDICT: CHANGES. If CHANGES, list each objection concretely. Approve only what you would actually build.\n\n${SHAPE(10)}`,
    { parent: agreePhase, role: 'Ratification', respondsTo: merged.id });

  let slices = merged.slices;
  let finalPlan = merged.raw;
  if (ratify.verdict !== 'APPROVE') {
    const revised = await turn('revise', drafter, 'think',
      `${preamble(drafter)}\n\nTASK: revise\n${ratifier.name} objected to your shared plan:\n${quote(`${ratifier.name}'s objections`, ratify.raw)}\n${quote('your draft', merged.raw)}\n\nRevise the plan. For each objection, accept it or keep your position with a reason — after the headline, one line per objection starting with ACCEPT: or HOLD:.\n\n${SHAPE(12)}\n${sliceRule}`,
      { parent: agreePhase, role: 'Revised shared plan', respondsTo: ratify.id });
    if (revised.slices.length) {
      slices = revised.slices;
      finalPlan = revised.raw;
    }
  }
  if (slices.length === 0) {
    node('no-slices', { parent: agreePhase, text: 'The shared plan named no build slices, so nothing can be built from it — stopping', author: 'Node Driver', status: 'failed' });
    throw new Error('no slices in the agreed plan');
  }
  // An odd list is trimmed to even rather than letting one member build more.
  if (slices.length % 2 === 1 && slices.length > 1) slices = slices.slice(0, slices.length - 1);
  slices = slices.slice(0, SLICES);
  const builderOf = (i) => (i % 2 === 0 ? FIRST : other(FIRST));
  node('slices', {
    parent: agreePhase,
    text: `Agreed: ${slices.length} build slices, builder alternating, ${FIRST.name} first`,
    author: 'Node Driver',
    status: 'done',
    body: slices.map((s, i) => ({ depth: 0, text: `${i + 1}. ${s.title} — built by ${builderOf(i).name} — done when: ${s.done}` })),
  });

  // 4 · SLICES
  const history = [];
  /**
   * One unit of work: build → verify → (fix) → review → answers → rejoinder →
   * verify → commit. Used for every slice, and for the repair after closing —
   * the same scrutiny whether the work was planned or found.
   */
  async function runSlice(tag, n, slice, builder, heading, task) {
    const reviewer = other(builder);
    const sp = node(`phase:${tag}`, {
      parent: root,
      text: heading,
      author: 'Node Driver',
      collapsed: false,
      status: 'half',
    });
    const context = `${quote('the agreed plan', finalPlan)}\n${history.length ? `Slices already built:\n${history.join('\n')}` : 'No slices built yet — the repository holds only BRIEF.md.'}`;
    const harnessNote = 'After you finish, the harness itself runs `npm install`, `npm test` and `npm run build` and records the result; only that run counts. Do not commit — the harness commits. Add or update tests for what you build.';

    const built = await turn(`${tag}-build`, builder, 'work',
      `${preamble(builder)}\n\nTASK: build\n${task}\n\n${context}\n\n${harnessNote}\n\nWhen finished, report what you built and any decision ${reviewer.name} should look at.\n${SHAPE(12)}`,
      { parent: sp, role: 'Builds' });
    let v = await verifyNode(`${tag}-a`, sp, built.id);

    if (!v.pass) {
      const fix = await turn(`${tag}-fix`, builder, 'work',
        `${preamble(builder)}\n\nTASK: fix\nThe harness verification of your work failed:\n${quote('verification', v.lines.join('\n'))}\nFix it. ${harnessNote}\n${SHAPE(8)}`,
        { parent: sp, role: 'Fixes the failing check', respondsTo: state.nodes[`verify:${tag}-a`] });
      v = await verifyNode(`${tag}-b`, sp, fix.id);
    }

    const { stat, diff } = await once(`diff:${tag}`, async () => diffOfSlice());
    const review = await verdictTurn(`${tag}-review`, reviewer,
      `${preamble(reviewer)}\n\nTASK: review\nReview ${builder.name}'s work on: ${task} Harness verification: ${v.pass ? 'passing' : 'FAILING'}.\nYou can read every file in the repository. The change:\n${quote('diffstat', stat)}\n${quote('diff', diff)}\n\nThe first line of the outline must be VERDICT: APPROVE or VERDICT: CHANGES.\nThen list each finding on its own line, tagged:\n  MUST: <a real problem that blocks approval — where it is, what to change>\n  NOTE: <worth doing, but does not block>\nVERDICT is CHANGES if and only if there is at least one MUST. Every finding you tag will be answered by ${builder.name}, so tag everything you would want answered — a finding left untagged is lost. No style nits. If you would have built it differently, say so once as a NOTE.\n${SHAPE(14)}`,
      { parent: sp, role: 'Reviews', respondsTo: built.id });

    // Every tagged finding gets an answer — not only the ones under CHANGES.
    // Run 1 lost a real bug (the empty board painted before the saved cards
    // load) because it was written as a remark under APPROVE and nothing
    // routed it anywhere.
    const findings = review.stances.filter((st) => st.stance === 'MUST' || st.stance === 'NOTE');
    let reply = null;
    let rejoinder = null;
    if (review.verdict === 'CHANGES' || findings.length) {
      reply = await turn(`${tag}-reply`, builder, 'work',
        `${preamble(builder)}\n\nTASK: reply\n${reviewer.name} reviewed your work:\n${quote(`${reviewer.name}'s review`, review.raw)}\n\nAnswer EVERY MUST and NOTE: fix it, or push back with a reason. You may decline a NOTE; you should only decline a MUST if you are sure it is wrong. After the headline, give one line per finding, in order, starting with FIXED: or DISAGREE:. ${harnessNote}\n${SHAPE(14)}`,
        { parent: sp, role: 'Answers the review', respondsTo: review.id });

      const disputes = reply.stances.filter((st) => st.stance === 'DISAGREE');
      if (disputes.length) {
        rejoinder = await turn(`${tag}-rejoinder`, reviewer, 'think',
          `${preamble(reviewer)}\n\nTASK: rejoinder\n${builder.name} pushed back on your review:\n${disputes.map((d) => `DISAGREE: ${d.text}`).join('\n')}\n\nFor each, either concede or hold your position. After the headline, one line per point starting with ACCEPT: or HOLD:, with the reason. Read the files to check their claim.\n${SHAPE(8)}`,
          { parent: sp, role: 'Rejoinder', respondsTo: reply.id });
      }
      v = await verifyNode(`${tag}-c`, sp, reply.id);
    }

    const reviewed = review.verdict !== null;
    const hash = await once(`commit:${tag}`, async () => commitSlice(n, slice.title, builder, reviewer, v.pass, reviewed));
    node(`commit:${tag}`, {
      parent: sp,
      text: hash
        ? `Committed ${hash} as ${builder.name}, ${reviewed ? `reviewed by ${reviewer.name}` : `NOT reviewed — ${reviewer.name} gave no verdict`}${v.pass ? '' : ' — verification still failing'}`
        : 'Nothing changed on disk, so nothing was committed',
      author: 'Node Driver',
      status: v.pass && reviewed ? 'done' : 'failed',
    });
    setStatus(sp, v.pass && reviewed ? 'done' : 'failed');
    tally.slices.push({
      n,
      builder: builder.name,
      reviewer: reviewer.name,
      verdict: review.verdict,
      must: findings.filter((f) => f.stance === 'MUST').length,
      note: findings.filter((f) => f.stance === 'NOTE').length,
      answered: reply ? reply.stances.filter((st) => st.stance === 'FIXED' || st.stance === 'DISAGREE').length : 0,
      fixed: reply ? reply.stances.filter((st) => st.stance === 'FIXED').length : 0,
      disagree: reply ? reply.stances.filter((st) => st.stance === 'DISAGREE').length : 0,
      accept: rejoinder ? rejoinder.stances.filter((st) => st.stance === 'ACCEPT').length : 0,
      hold: rejoinder ? rejoinder.stances.filter((st) => st.stance === 'HOLD').length : 0,
      pass: v.pass,
      reviewSeconds: (state.steps[`ask:${tag}-review`]?.seconds ?? 0) + (state.steps[`ask:${tag}-review-again`]?.seconds ?? 0),
    });
    history.push(`  ${n}. ${slice.title} — built by ${builder.name}, reviewed by ${reviewer.name} (${review.verdict ?? 'NO VERDICT — not reviewed'}; ${findings.length} findings), verification ${v.pass ? 'passing' : 'FAILING'}${hash ? `, commit ${hash}` : ''}`);
    return tally.slices[tally.slices.length - 1];
  }

  for (const [i, slice] of slices.entries()) {
    const n = i + 1;
    const builder = builderOf(i);
    await runSlice(`s${n}`, n, slice, builder,
      `${3 + n} · Slice ${n}: ${slice.title} — ${builder.name} builds, ${other(builder).name} reviews`,
      `Build slice ${n}: "${slice.title}". Done when: ${slice.done}`);
  }

  // 5 · CLOSING — each assesses, then each answers the other's list of gaps.
  const closePhase = node('phase:close', { parent: root, text: `${4 + slices.length} · Closing — each assesses the build, then answers the other's list of gaps`, author: 'Node Driver', collapsed: false });
  const finalV = await verifyNode('final', closePhase, null);
  const log2 = git('log', '--format=%h %an — %s');
  const closePrompt = (m) =>
    `${preamble(m)}\n\nTASK: close\nThe build is finished. Final harness verification: ${finalV.pass ? 'passing' : 'FAILING'}.\n${quote('git log', log2)}\n${quote('how it went', history.join('\n'))}\n\nAssess honestly, for the operator: where ${other(m).name} was right and you were wrong; where ${other(m).name} was wrong; and whether working as a pair beat what you would have built alone.\nThen CHECK THE APP AGAINST BRIEF.md by reading the code and tests — do not trust the history above. List every requirement that is missing, wrong, or only superficially tested, one per line:\n  GAP: <requirement> — <evidence: file, and what it does instead>\nFor every requirement you call met, you must be able to name the test that would fail if it broke — a requirement whose only evidence is that the code looks right is only superficially tested, and is a GAP.\nIf you checked every requirement and found nothing, write one line NONE: <how you checked> instead. Your headline must agree with your list.\n${SHAPE(16)}`;
  const [closeC, closeG] = await Promise.all([
    turn('close-claude', MEMBERS.claude, 'think', closePrompt(MEMBERS.claude), { parent: closePhase, role: 'Closing assessment' }),
    turn('close-grok', MEMBERS.grok, 'think', closePrompt(MEMBERS.grok), { parent: closePhase, role: 'Closing assessment' }),
  ]);

  // Run 1: Claude reported "gaps against BRIEF.md: none found" while Grok named
  // two real ones in the same app. Two unread lists side by side leave the
  // reconciling to the operator; here each member has to answer the other's.
  const gapsOf = (t) => t.stances.filter((st) => st.stance === 'GAP' && !isNone(st.text));
  const ownOf = (m) => (m.id === 'claude' ? closeC : closeG);
  /**
   * What the OTHER member said — including when they said nothing.
   *
   * Run 2: Grok's closing timed out, and this prompt told Claude that Grok
   * "listed these gaps: (none — they say the app meets the brief)". A crash
   * was handed on as agreement, and the tally repeated it.
   */
  const theirList = (theirs, name) => {
    if (!theirs.ok) return `${name}'s closing assessment FAILED to complete, so they produced no list. Do not treat that as agreement — check the brief yourself and list what you find as GAP: lines.`;
    const gaps = gapsOf(theirs);
    return gaps.length
      ? `${name} checked the finished app against BRIEF.md and listed these gaps:\n${gaps.map((g) => `GAP: ${g.text}`).join('\n')}`
      : `${name} checked the finished app against BRIEF.md and reported NO gaps.`;
  };
  const crossPrompt = (m, theirs) => {
    const mine = ownOf(m);
    const myGaps = gapsOf(mine);
    const retract = `If checking changes your view of your OWN closing — something you called met is not, or a gap you listed is not real — say so on a line starting RETRACT: <what you now take back>. Your headline must agree with your lines.`;
    // Run 4: shown "Claude reported NO gaps" beside its own three, Grok answered
    // by restating its own gaps as ACCEPT lines — which were then credited to
    // Claude. When there is no list to answer, the question is different.
    if (theirs.ok && gapsOf(theirs).length === 0) {
      return `${preamble(m)}\n\nTASK: cross-examine\n${other(m).name} checked the finished app against BRIEF.md and reported NO gaps: "${theirs.headline}".\n\nDo you believe that? Your own gaps are already recorded — do not restate them. Answer on one line: BELIEVE: <why> or DOUBT: <the requirement you think is not met, and the evidence>.\n${retract}\n${SHAPE(8)}`;
    }
    return `${preamble(m)}\n\nTASK: cross-examine\n${theirList(theirs, other(m).name)}\n\nYour own closing said: "${mine.headline}", with ${myGaps.length ? `these gaps:\n${myGaps.map((g) => `GAP: ${g.text}`).join('\n')}` : 'no gaps'}.\n\nRead the code and check each of THEIR gaps — not yours. After the headline, one line per gap of theirs: ACCEPT: <gap> — <what you found> or DISPUTE: <gap> — <evidence it is not a gap>.\n${retract}\n${SHAPE(12)}`;
  };
  const [crossC, crossG] = await Promise.all([
    turn('cross-claude', MEMBERS.claude, 'think', crossPrompt(MEMBERS.claude, closeG), { parent: closePhase, role: "On Grok's list of gaps", respondsTo: closeG.id }),
    turn('cross-grok', MEMBERS.grok, 'think', crossPrompt(MEMBERS.grok, closeC), { parent: closePhase, role: "On Claude's list of gaps", respondsTo: closeC.id }),
  ]);

  // 6 · REPAIR — what both members agree is wrong gets fixed before "done".
  //
  // Run 3: both closings found that the app reads browser storage before any
  // guard exists, so a browser that blocks storage white-screens — exactly what
  // the brief forbids. Both agreed it was real. Nothing acted on it, and the run
  // was marked done. Finding a gap is half of the job.
  const real = (t, stance) => (t.ok ? t.stances.filter((st) => st.stance === stance && !isNone(st.text)) : []);
  const reconciled = reconcileGaps(
    { Claude: closeC.ok ? gapsOf(closeC).map((g) => g.text) : [], Grok: closeG.ok ? gapsOf(closeG).map((g) => g.text) : [] },
    { Claude: real(crossC, 'ACCEPT').concat(real(crossC, 'DISPUTE')), Grok: real(crossG, 'ACCEPT').concat(real(crossG, 'DISPUTE')) },
  );
  const who = (g) => (g.raisedBy.length > 1 ? 'both raised' : `${g.raisedBy[0]} raised${g.acceptedBy.length ? `, ${g.acceptedBy.join(' and ')} accepted` : ''}`);
  const agreed = reconciled.filter((g) => g.status === 'agreed');
  const disputed = reconciled.filter((g) => g.status === 'disputed');
  const unanswered = reconciled.filter((g) => g.status === 'unanswered');
  // "No gaps" doubted by the other member is a dispute about a claim, not a gap list.
  const doubts = [
    ...real(crossC, 'DOUBT').map((st) => ({ text: st.text, by: 'Claude', of: 'Grok' })),
    ...real(crossG, 'DOUBT').map((st) => ({ text: st.text, by: 'Grok', of: 'Claude' })),
  ];
  const retracted = [
    ...real(crossC, 'RETRACT').map((st) => ({ text: st.text, by: 'Claude' })),
    ...real(crossG, 'RETRACT').map((st) => ({ text: st.text, by: 'Grok' })),
  ];
  let repair = null;
  let phaseNo = 5 + slices.length;
  if (agreed.length) {
    // The alternation continues: whoever did not build the last slice repairs.
    const repairer = other(builderOf(slices.length - 1));
    repair = await runSlice('repair', 'repair', { title: 'Repair the agreed gaps', done: 'each agreed gap fixed, with a test that fails without the fix' }, repairer,
      `${phaseNo} · Repair — ${repairer.name} fixes the ${agreed.length} gap${agreed.length === 1 ? '' : 's'} both agreed on, ${other(repairer).name} reviews`,
      `Fix these gaps against BRIEF.md. Each was raised by one member and accepted by the other after both checked the finished app:\n${agreed.map((g) => `GAP: ${g.text}`).join('\n')}\nDone when: each is fixed and has a test that would fail without the fix.`);
    phaseNo += 1;
  }
  // Repaired means: verification green, and a reviewer who APPROVED it — or who
  // asked for changes and held no dispute afterwards. Run 5's reviewer approved
  // the repair ("all four gaps are fixed") and then held one non-blocking NOTE
  // about wording; the old rule counted any hold, and reported that the repair
  // "did not land".
  const repaired = !repair || (repair.pass && (repair.verdict === 'APPROVE' || (repair.verdict === 'CHANGES' && repair.hold === 0)));
  const finalPass = repair ? repair.pass : finalV.pass;
  // The repair's own heading must agree with the outcome: a held dispute means it did not land.
  if (repair) setStatus(state.nodes['phase:repair'], !repair.pass ? 'failed' : repaired ? 'done' : 'flag');

  node('outcome', {
    parent: root,
    text: `${phaseNo} · Outcome — ${agreed.length ? `${agreed.length} agreed gap${agreed.length === 1 ? '' : 's'} ${repaired ? 'repaired' : 'NOT repaired'}` : 'no agreed gaps'}, ${disputed.length + unanswered.length + doubts.length} left open, ${retracted.length} taken back`,
    author: 'Node Driver',
    collapsed: false,
    status: !finalPass ? 'failed' : repaired ? 'done' : 'flag',
    body: [
      ...agreed.map((g) => ({ depth: 0, text: `Agreed (${who(g)}) — ${repaired ? 'repaired' : 'repair did not land'}: ${g.text}` })),
      ...disputed.map((g) => ({ depth: 0, text: `Still disputed (${g.raisedBy[0]} raised, ${g.disputedBy.join(' and ')} disputes) — left for the operator: ${g.text}` })),
      ...unanswered.map((g) => ({ depth: 0, text: `Raised by ${g.raisedBy[0]}, never answered by the other — left for the operator: ${g.text}` })),
      ...doubts.map((d) => ({ depth: 0, text: `${d.by} doubts ${d.of}'s "no gaps" — left for the operator: ${d.text}` })),
      ...retracted.map((g) => ({ depth: 0, text: `Taken back by ${g.by}: ${g.text}` })),
      { depth: 0, text: `Tests and build at the end: ${finalPass ? 'green' : 'RED'}` },
    ],
  });
  phaseNo += 1;

  // 7 · THE EXCHANGE IN NUMBERS — what the operator would otherwise have to count.
  const secondsBy = { Claude: 0, Grok: 0 };
  const turnsBy = { Claude: 0, Grok: 0 };
  for (const [k, v2] of Object.entries(state.steps)) {
    if (!k.startsWith('ask:') || !v2?.member) continue;
    const name = MEMBERS[v2.member].name;
    secondsBy[name] += v2.seconds ?? 0;
    turnsBy[name] += 1;
  }
  const sum = (key) => tally.slices.reduce((a, t) => a + t[key], 0);
  // "RETRACT: nothing" is not a retraction (run 3 counted it as one).
  const count = (t, stance) => t.stances.filter((st) => st.stance === stance && !isNone(st.text)).length;
  // Acceptances and disputes are counted from the RECONCILED gaps — an ACCEPT
  // that matches none of the other member's gaps is not an acceptance of them.
  const judged = (examiner, list) => reconciled.filter((g) => list(g).includes(examiner)).length;
  const failedTurns = Object.entries(state.steps)
    .filter(([k, v2]) => k.startsWith('ask:') && !k.endsWith('#retry') && v2 && !v2.ok && !(state.steps[`${k}#retry`]?.ok))
    .map(([k]) => k.slice(4));
  const noVerdict = tally.slices.filter((t) => t.verdict === null).length;
  const planned = tally.slices.filter((t) => typeof t.n === 'number');
  const repairRow = tally.slices.find((t) => t.n === 'repair');
  const lopsided = tally.slices.some((t) => t.disagree && t.accept + t.hold !== t.disagree);
  const mins = (x) => `${Math.round(x / 60)} min`;
  node('tally', {
    parent: root,
    text: `${phaseNo} · The exchange in numbers — ${sum('must') + sum('note')} findings, ${sum('disagree')} pushed back, ${sum('hold')} held${lopsided ? ' (⚠ some rulings do not match their disputes)' : ''}`,
    author: 'Node Driver',
    collapsed: false,
    status: 'note',
    body: [
      // Time first: equal turn counts hid a 3x difference in who did the work.
      { depth: 0, text: `Working time: Claude ${mins(secondsBy.Claude)} over ${turnsBy.Claude} turns · Grok ${mins(secondsBy.Grok)} over ${turnsBy.Grok} turns` },
      { depth: 0, text: `Slices built: Claude ${planned.filter((t) => t.builder === 'Claude').length} · Grok ${planned.filter((t) => t.builder === 'Grok').length}${repairRow ? ` · plus the repair, by ${repairRow.builder}` : ''}` },
      { depth: 0, text: `Reviews: ${tally.slices.filter((t) => t.verdict === 'APPROVE').length} approved · ${tally.slices.filter((t) => t.verdict === 'CHANGES').length} asked for changes · ${noVerdict} gave no verdict${noVerdict ? ' (those slices count as NOT reviewed)' : ''}` },
      { depth: 0, text: `Findings: ${sum('must')} blocking · ${sum('note')} non-blocking → ${sum('fixed')} fixed · ${sum('disagree')} disputed by the builder` },
      { depth: 0, text: `Disputes settled: ${sum('accept')} conceded by the reviewer · ${sum('hold')} held${sum('disagree') === 0 ? ' — no disagreement reached this stage, so the rejoinder step went unused' : ''}${lopsided ? ` (⚠ ${sum('accept') + sum('hold')} rulings on ${sum('disagree')} disputes — a reviewer split disputes into several points; see the slices)` : ''}` },
      { depth: 0, text: `Closing gaps: ${[['Claude', closeC], ['Grok', closeG]].map(([n2, t]) => (t.ok ? `${n2} listed ${gapsOf(t).length}` : `${n2}'s assessment FAILED — no list`)).join(' · ')}` },
      { depth: 0, text: `Cross-examination: ${[['Claude', crossC, 'Grok'], ['Grok', crossG, 'Claude']].map(([n2, t, o]) => (t.ok ? `${n2} accepted ${judged(n2, (g) => g.acceptedBy)} of ${o}'s, disputed ${judged(n2, (g) => g.disputedBy)}, took back ${count(t, 'RETRACT')} of their own${count(t, 'DOUBT') ? `, doubted ${o}'s "no gaps"` : ''}${count(t, 'BELIEVE') ? `, believed ${o}'s "no gaps"` : ''}` : `${n2}'s cross-examination FAILED`)).join(' · ')}` },
      ...['Claude', 'Grok'].map((r) => {
        const mine = tally.slices.filter((t) => t.reviewer === r);
        const avg = mine.length ? mins(mine.reduce((a, t) => a + t.reviewSeconds, 0) / mine.length) : '—';
        return { depth: 0, text: `${r} as reviewer: ${mine.length} review${mine.length === 1 ? '' : 's'}, ${mine.filter((t) => t.verdict === 'CHANGES').length} blocked, ${mine.reduce((a, t) => a + t.must, 0)} blocking findings, about ${avg} each` };
      }),
      ...failedTurns.map((k) => ({ depth: 0, text: `Failed turn: ${k} — it produced no answer, and nothing downstream treated it as one` })),
      ...tally.slices.map((t) => ({ depth: 0, text: `${typeof t.n === 'number' ? `Slice ${t.n}` : 'Repair'} (${t.builder} → ${t.reviewer}): ${t.verdict ?? 'no verdict'}, ${t.must} must / ${t.note} note → ${t.fixed} fixed, ${t.disagree} disputed${t.answered !== t.must + t.note ? ` (⚠ ${t.answered} answers to ${t.must + t.note} findings — not one per finding)` : ''}, ${t.accept} conceded / ${t.hold} held${t.disagree && t.accept + t.hold !== t.disagree ? ` (⚠ ${t.accept + t.hold} rulings on ${t.disagree} disputes)` : ''}, tests ${t.pass ? 'green' : 'RED'}` })),
    ],
  });

  // Green tests are not "done" while an agreed gap is still open.
  setStatus(root, !finalPass ? 'failed' : repaired ? 'done' : 'flag');
  log(`done · final verification ${finalPass ? 'PASS' : 'FAIL'} · agreed gaps ${agreed.length} ${repaired ? 'repaired' : 'NOT repaired'} · ${RUN_DIR}`);
}

main().catch((e) => {
  log(`STOPPED: ${e.message} — resume with: node scripts/ensemble-build.mjs --resume ${RUN_ID}`);
  process.exitCode = 1;
});
