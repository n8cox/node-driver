#!/usr/bin/env node
/**
 * Print one outline section as indented text, with each line's author and
 * status, and the "responds to" links — what the operator sees, in a form a
 * reviewer (human or agent) can read without opening the app.
 *
 *   node scripts/outline-export.mjs "<root text prefix>"
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const STORE =
  process.env.NODE_DRIVER_OUTLINE ??
  path.join(os.homedir(), 'Library', 'Application Support', 'node-driver', 'outline.json');
const prefix = process.argv[2] ?? '';
const s = JSON.parse(fs.readFileSync(STORE, 'utf8'));
const kids = new Map();
for (const l of s.lines) {
  const k = l.parentId ?? '__root';
  if (!kids.has(k)) kids.set(k, []);
  kids.get(k).push(l);
}
for (const list of kids.values()) list.sort((a, b) => (a.order ?? 0) - (b.order ?? 0));
const text = new Map(s.lines.map((l) => [l.id, l.text]));
const links = new Map();
for (const c of s.correlations ?? []) links.set(c.from, c.to);

const roots = (kids.get('__root') ?? []).filter((l) => l.text.startsWith(prefix));
const out = [];
const walk = (l, d) => {
  const to = links.get(l.id);
  const st = l.status && l.status !== 'note' ? ` [${l.status}]` : '';
  out.push(`${'  '.repeat(d)}- ${l.text}  «${l.author}»${st}${to ? `  ↳ responds to: "${String(text.get(to)).slice(0, 70)}"` : ''}`);
  for (const k of kids.get(l.id) ?? []) walk(k, d + 1);
};
for (const r of roots) walk(r, 0);
console.log(out.join('\n'));
