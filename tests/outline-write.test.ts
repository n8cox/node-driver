import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

/**
 * A report written from outside must cost ONE line of screen.
 *
 * Every note an agent wrote arrived fully expanded, so a fifteen-line report
 * put fifteen rows in the outline. The answers the app writes fold; these did
 * not, and the wall rebuilt itself slowly.
 */
const SCRIPT = path.resolve(process.cwd(), 'scripts/outline-write.mjs');

let store = '';
const write = (args: string[], body: string) => {
  store ||= path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'outline-')), 'outline.json');
  execFileSync('node', [SCRIPT, ...args], {
    input: body,
    encoding: 'utf8',
    env: { ...process.env, NODE_DRIVER_OUTLINE: store },
  });
  return JSON.parse(fs.readFileSync(store, 'utf8'));
};

afterEach(() => {
  if (store) fs.rmSync(path.dirname(store), { recursive: true, force: true });
  store = '';
});

describe('a report written from outside', () => {
  const BODY = 'First point\nSecond point\n  A detail under the second\n';

  it('arrives folded, so it costs one visible line', () => {
    const snapshot = write(['--root', 'A report', '--author', 'notes'], BODY);
    const root = snapshot.lines.find((l: { parentId: null }) => !l.parentId);
    expect(root.text).toBe('A report');
    expect(root.collapsed).toBe(true);
  });

  it('hides nothing — every line is still there to open', () => {
    const snapshot = write(['--root', 'A report', '--author', 'notes'], BODY);
    const texts = snapshot.lines.map((l: { text: string }) => l.text);
    expect(texts).toContain('First point');
    expect(texts).toContain('Second point');
    expect(texts).toContain('A detail under the second');
  });

  it('keeps the nesting the body described', () => {
    const snapshot = write(['--root', 'A report', '--author', 'notes'], BODY);
    const byText = (t: string) =>
      snapshot.lines.find((l: { text: string }) => l.text === t);
    expect(byText('A detail under the second').parentId).toBe(byText('Second point').id);
  });

  it('can still be written open when the note is one line anyway', () => {
    const snapshot = write(['--root', 'A one-liner', '--author', 'notes', '--open'], 'Just this.\n');
    const root = snapshot.lines.find((l: { parentId: null }) => !l.parentId);
    expect(root.collapsed).toBe(false);
  });
});

describe('filing a report under a standing heading', () => {
  // Thirty top-level nodes had accumulated — a log of activity rather than
  // something reviewable.
  const BODY = 'A point\nAnother point\n';

  it('puts the report under the heading instead of at the top', () => {
    const snapshot = write(
      ['--section', 'What changed', '--root', 'A report', '--author', 'notes'],
      BODY,
    );
    const heading = snapshot.lines.find((l: { text: string }) => l.text === 'What changed');
    const report = snapshot.lines.find((l: { text: string }) => l.text === 'A report');
    expect(heading.parentId).toBeNull();
    expect(report.parentId).toBe(heading.id);
  });

  it('creates the heading once and reuses it', () => {
    write(['--section', 'What changed', '--root', 'First', '--author', 'notes'], BODY);
    const snapshot = write(
      ['--section', 'What changed', '--root', 'Second', '--author', 'notes'],
      BODY,
    );
    const headings = snapshot.lines.filter((l: { text: string }) => l.text === 'What changed');
    expect(headings).toHaveLength(1);
    const under = snapshot.lines.filter(
      (l: { parentId: string }) => l.parentId === headings[0].id,
    );
    expect(under.map((l: { text: string }) => l.text).sort()).toEqual(['First', 'Second']);
  });

  it('still allows a genuine top-level node when no heading is named', () => {
    const snapshot = write(['--root', 'Top level on purpose', '--author', 'notes'], BODY);
    const node = snapshot.lines.find((l: { text: string }) => l.text === 'Top level on purpose');
    expect(node.parentId).toBeNull();
  });

  it('keeps the report folded, so a heading costs one line and a report costs one more', () => {
    const snapshot = write(
      ['--section', 'What changed', '--root', 'A report', '--author', 'notes'],
      BODY,
    );
    expect(snapshot.lines.find((l: { text: string }) => l.text === 'A report').collapsed).toBe(true);
  });
});
