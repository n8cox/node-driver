import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
// @ts-expect-error — plain JS module shared with the build script
import { isNone, parseTurn, reconcileGaps } from '../scripts/lib/ensemble-turn.mjs';
// @ts-expect-error — plain JS module shared with the Electron main process
import { CLI_MEMBERS, WORK_ARGS } from '../electron/members.mjs';

/**
 * The point is to engage the ensemble so the back and forth between the
 * models can be examined, not to have one voice write nearly every node.
 */
describe('reading a member turn', () => {
  it('finds the headline, verdict and slices through the markdown models add', () => {
    const t = parseTurn(
      [
        'Sure! Here is my take:',
        '**HEADLINE:** Keep storage behind one module.',
        '```',
        '- VERDICT: changes',
        '- the reducer is fine',
        '  - but storage is read twice',
        '```',
        'SLICE 1: Scaffold :: npm test and npm run build pass',
        '2. SLICE: Cards :: cards can be added and edited',
      ].join('\n'),
    );
    expect(t.headline).toBe('Keep storage behind one module.');
    expect(t.verdict).toBe('CHANGES');
    expect(t.slices).toEqual([
      { title: 'Scaffold', done: 'npm test and npm run build pass' },
      { title: 'Cards', done: 'cards can be added and edited' },
    ]);
    // Directives are structure, not outline lines.
    expect(t.body.map((b: { text: string }) => b.text)).not.toContain('VERDICT: changes');
    expect(t.body.find((b: { text: string }) => b.text === 'but storage is read twice')?.depth).toBe(1);
  });

  it('never drops a turn that ignored the requested shape', () => {
    const t = parseTurn('I think the plan is too big.\n  Cut slice four.');
    expect(t.headline).toBe('I think the plan is too big.');
    expect(t.body).toEqual([{ depth: 0, text: 'Cut slice four.' }]);
    expect(parseTurn('').headline).toBe('(no reply text)');
  });

  it('reads each stance in a reply and a rejoinder', () => {
    const t = parseTurn('HEADLINE: two of three\nFIXED: focus\nDISAGREE: the timer, one is enough\nHOLD: still two');
    expect(t.stances.map((s: { stance: string }) => s.stance)).toEqual(['FIXED', 'DISAGREE', 'HOLD']);
  });

  it('does not count "nothing" as a retraction, and reads an answer written with its finding\'s tag', () => {
    // Run 3: "RETRACT: nothing — …" counted as a retraction; "NOTE fixed: …" counted as no answer.
    const t = parseTurn('HEADLINE: x\nRETRACT: nothing — both gaps stand\nNOTE fixed: duplicate names\nMUST declined: no');
    expect(t.stances.map((s: { stance: string }) => s.stance)).toEqual(['RETRACT', 'FIXED', 'DISAGREE']);
    expect(isNone(t.stances[0].text)).toBe(true);
  });

  it('credits a gap only to the member who listed it, and counts a shared gap once', () => {
    const grok = [
      'Cards and the archive survive a page reload — App.test.tsx plants a saved board and never adds a card via the page',
      'A full or blocked store is said plainly on the page — only an unreadable save is planted',
      'The page states what counts as stale — the test only checks the words fresh for 24 hours',
    ];
    // Run 4 exactly: Claude listed none; Claude accepted all three of Grok's;
    // Grok, with nothing of Claude's to answer, restated its own three as ACCEPTs.
    const accepts = grok.map((text) => ({ stance: 'ACCEPT', text }));
    const r = reconcileGaps({ Claude: [], Grok: grok }, { Claude: accepts, Grok: accepts });
    expect(r).toHaveLength(3);
    expect(r.every((g: { raisedBy: string[]; acceptedBy: string[] }) => g.raisedBy.join() === 'Grok' && g.acceptedBy.join() === 'Claude')).toBe(true);

    // The same gap in both lists is ONE gap, raised by both.
    const both = reconcileGaps({ Claude: [grok[0].replace('App.test.tsx', 'the page tests')], Grok: grok }, { Claude: [], Grok: [] });
    expect(both).toHaveLength(3);
    expect(both[0].raisedBy).toEqual(['Claude', 'Grok']);
    expect(both[0].status).toBe('agreed');
  });

  it('matches an answer to a gap by the requirement it names, whatever the evidence', () => {
    // Run 5, verbatim: Grok disputed Claude's only gap; the evidence differed, the
    // requirement did not, and the dispute was reported as "never answered".
    const gap = 'Future or unreadable time reads as stale on the card. The rule in age.ts is tested (age.test.ts). CardShell.tsx applies it to the page, and the only page-level test is for an edited card going from stale to fresh (App.crud.test.tsx). No test puts a future or unreadable time on a card and checks that the page says "stale".';
    const dispute = { stance: 'DISPUTE', text: 'Future or unreadable time reads as stale on the card — the age check already fails if either counts as fresh, and every card prints that same flag, which the two-hour card test already shows as the word stale.' };
    const [g] = reconcileGaps({ Claude: [gap], Grok: [] }, { Claude: [], Grok: [dispute] });
    expect(g.status).toBe('disputed');
    expect(g.disputedBy).toEqual(['Grok']);
  });

  it('takes the first verdict, not a later quoted one', () => {
    expect(parseTurn('VERDICT: APPROVE\n  they wrote "VERDICT: CHANGES" earlier').verdict).toBe('APPROVE');
  });
});

describe('who can work', () => {
  it('lets Grok change a repository, not only Claude', () => {
    // The table that let only Claude build is why one voice wrote everything.
    expect(Object.keys(WORK_ARGS).sort()).toEqual(['claude', 'grok']);
  });

  it('runs the model it names', () => {
    const grok = CLI_MEMBERS.grok.workArgs('x', 'grok-4.7-high');
    expect(grok[grok.indexOf('--model') + 1]).toBe('grok-4.7-high');
    const claude = CLI_MEMBERS.claude.readArgs('x', 'claude-sonnet-5');
    expect(claude[claude.indexOf('--model') + 1]).toBe('claude-sonnet-5');
  });

  it("starts Claude without the operator's hooks, and never on metered billing", () => {
    for (const mode of ['ask', 'readArgs', 'workArgs'] as const) {
      const args: string[] = CLI_MEMBERS.claude[mode]('x');
      expect(args[args.indexOf('--setting-sources') + 1]).toBe('project,local');
      expect(args).toContain('--strict-mcp-config');
      // --bare skips the stored login and falls back to an API key.
      expect(args).not.toContain('--bare');
    }
  });

  it('keeps a reading member read-only', () => {
    expect(CLI_MEMBERS.grok.readArgs('x')).toEqual(expect.arrayContaining(['--mode', 'ask']));
    const claude: string[] = CLI_MEMBERS.claude.readArgs('x');
    expect(claude.slice(claude.indexOf('--allowedTools') + 1)).toEqual(['Read', 'Glob', 'Grep']);
  });
});

type Line = { id: string; author: string; text: string; status?: string; parentId: string | null; meta?: { model?: string } };

/** One whole fake run: the outline it wrote, and the git log of what it built. */
function fakeRun(extraEnv: Record<string, string> = {}, args: string[] = []) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ensemble-'));
  const store = path.join(tmp, 'outline.json');
  const workspace = path.join(tmp, 'ws');
  execFileSync(
    'node',
    [path.resolve('scripts/ensemble-build.mjs'), '--fake', '--workspace', workspace, '--resume', `test-${Date.now()}`, ...args],
    { env: { ...process.env, NODE_DRIVER_OUTLINE: store, NODE_DRIVER_RUNS: path.join(tmp, 'runs'), ...extraEnv }, encoding: 'utf8' },
  );
  const out = JSON.parse(fs.readFileSync(store, 'utf8')) as { lines: Line[]; correlations: { from: string; to: string }[] };
  const log = execFileSync('/usr/bin/git', ['log', '--format=%an%n%b'], { cwd: workspace, encoding: 'utf8' });
  const find = (re: RegExp) => out.lines.filter((l) => re.test(l.text));
  return { out, log, find };
}

describe('the exchange, end to end with stub members', () => {
  it('writes every turn under the member that took it, and links each reply to what it answers', () => {
    const { out, log } = fakeRun();
    const tops = out.lines.filter((l) => l.meta?.model);
    const by = (name: string) => tops.filter((l) => l.author === name).length;

    // Both members speak, and in comparable measure.
    expect(by('Claude')).toBeGreaterThanOrEqual(4);
    expect(by('Grok')).toBeGreaterThanOrEqual(4);
    // Nothing is written as a model that was not one.
    expect(new Set(out.lines.map((l) => l.author))).toEqual(new Set(['Node Driver', 'Claude', 'Grok', 'verify']));
    // Every critique, review, reply and rejoinder points at what it answers.
    expect(out.correlations.length).toBeGreaterThanOrEqual(8);
    const ids = new Set(out.lines.map((l) => l.id));
    for (const c of out.correlations) expect(ids.has(c.from) && ids.has(c.to)).toBe(true);
    // Each slice was committed under the member that built it.
    expect(log).toMatch(/^Grok \(/m);
    expect(log).toMatch(/^Claude \(/m);
  }, 60_000);

  it('asks again when a review has no verdict, and marks the empty one', () => {
    const { find } = fakeRun();
    // The stub's first review is "I need approval… May I proceed?" — run 1's real reply.
    const hollow = find(/^Reviews — I need approval/);
    expect(hollow.length).toBeGreaterThan(0);
    expect(hollow[0].status).toBe('flag');
    expect(find(/asked again, the first reply gave no verdict/).length).toBeGreaterThan(0);
  }, 60_000);

  it('never records a review that did not happen as "reviewed"', () => {
    const { find, log } = fakeRun({ NODE_DRIVER_FAKE_SILENT: '1' });
    expect(find(/gave no verdict twice — this counts as NOT reviewed/).length).toBeGreaterThan(0);
    const commit = find(/^Committed .* as Grok/)[0];
    expect(commit.text).toMatch(/NOT reviewed — Claude gave no verdict/);
    expect(commit.status).toBe('failed');
    expect(log).toMatch(/Not reviewed: Claude/);
    expect(log).not.toMatch(/Reviewed-by: Claude/);
  }, 60_000);

  it('answers findings made under APPROVE, not only under CHANGES', () => {
    const { out, find } = fakeRun();
    // Slice 2 is built by Claude and APPROVED by Grok with a NOTE; it must still get a reply.
    const slice2 = find(/^5 · Slice 2/)[0];
    const kids = out.lines.filter((l) => l.parentId === slice2.id);
    expect(kids.some((l) => l.text.startsWith('Reviews —') && l.author === 'Grok')).toBe(true);
    expect(kids.some((l) => l.text.startsWith('Answers the review') && l.author === 'Claude')).toBe(true);
  }, 60_000);

  it('keeps building fair: an even number of slices, and the first builder can alternate', () => {
    // The stub proposes three slices; one member would build two. It is cut to two.
    const { find } = fakeRun({}, ['--first', 'claude']);
    expect(find(/^Agreed: 2 build slices, builder alternating, Claude first/).length).toBe(1);
    expect(find(/^4 · Slice 1: .* — Claude builds, Grok reviews/).length).toBe(1);
  }, 60_000);

  it("makes each member answer the other's closing list of gaps, and counts the exchange", () => {
    const { find } = fakeRun();
    expect(find(/^On Grok's list of gaps/)[0].author).toBe('Claude');
    expect(find(/^On Claude's list of gaps/)[0].author).toBe('Grok');
    const tally = find(/The exchange in numbers/)[0];
    expect(tally.text).toMatch(/— 5 findings, 3 pushed back, 3 held$/);
  }, 60_000);

  it('does not count "GAP: none found" as a gap, and counts a qualified dispute and a retraction', () => {
    const { find } = fakeRun();
    // Run 2's tally said Claude "listed 1" gap when Claude had claimed the brief fully met.
    expect(find(/^Closing gaps:/)[0].text).toBe('Closing gaps: Claude listed 0 · Grok listed 2');
    // "DISPUTE (implicit):" was run 2's only closing dispute, and it counted as zero.
    expect(find(/^Cross-examination:/)[0].text).toMatch(/Claude accepted 1 of Grok's, disputed 1, took back 1 of their own/);
    // Run 4: Grok restated its OWN gaps as ACCEPT lines and they were credited to Claude.
    expect(find(/^Cross-examination:/)[0].text).toMatch(/Grok accepted 0 of Claude's, disputed 0, .*doubted Claude's "no gaps"/);
    expect(find(/^Agreed \(Claude raised/).length).toBe(0);
  }, 60_000);

  it('repairs what both members agree is wrong, and is not "done" until it lands', () => {
    // Run 3: both closings agreed the app white-screens when storage is blocked,
    // nothing acted on it, and the run was marked done.
    const { find } = fakeRun();
    const repair = find(/^7 · Repair — Grok fixes the 1 gap both agreed on, Claude reviews/)[0];
    expect(repair).toBeTruthy();
    // The stub reviewer HOLDS a dispute on the repair, so it did not land.
    expect(repair.status).toBe('flag');
    const outcome = find(/^8 · Outcome — 1 agreed gap NOT repaired, 2 left open, 1 taken back/)[0];
    expect(outcome.status).toBe('flag');
    expect(find(/^Pulse Board, built from empty/)[0].status).toBe('flag');
    expect(find(/^Still disputed \(Grok raised, Claude disputes\) — left for the operator/).length).toBe(1);
    expect(find(/^Grok doubts Claude's "no gaps" — left for the operator/).length).toBe(1);
  }, 60_000);

  it('counts a repair the reviewer approved as landed, even with a note held afterwards', () => {
    // Run 5: Claude approved the repair — "all four gaps are fixed" — then held one
    // wording NOTE, and the Outcome said the repair "did not land".
    const { find } = fakeRun({ NODE_DRIVER_FAKE_LENIENT: '1' });
    const outcome = find(/· Outcome —/)[0];
    expect(outcome.text).toMatch(/agreed gaps? repaired/);
    expect(outcome.text).not.toMatch(/NOT repaired/);
    expect(find(/· Repair —/)[0].status).toBe('done');
  }, 60_000);

  it('never passes a failed turn on as an answer', () => {
    // Run 2: Grok's closing timed out and Claude was told Grok "say the app meets the brief".
    const { find } = fakeRun({ NODE_DRIVER_FAKE_FAIL: 'close-grok' });
    const failed = find(/^Closing assessment — NOT ANSWERED/)[0];
    expect(failed.author).toBe('Grok');
    expect(failed.status).toBe('failed');
    expect(find(/^Closing gaps:/)[0].text).toMatch(/Grok's assessment FAILED — no list/);
    expect(find(/^Failed turn: close-grok/).length).toBe(1);
  }, 60_000);

  it('tells the cross-examiner the truth about a failed closing', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ensemble-'));
    const runs = path.join(tmp, 'runs');
    execFileSync(
      'node',
      [path.resolve('scripts/ensemble-build.mjs'), '--fake', '--workspace', path.join(tmp, 'ws'), '--resume', 'r'],
      { env: { ...process.env, NODE_DRIVER_OUTLINE: path.join(tmp, 'o.json'), NODE_DRIVER_RUNS: runs, NODE_DRIVER_FAKE_FAIL: 'close-grok' } },
    );
    const prompt = fs.readFileSync(path.join(runs, 'r', 'cross-claude.claude.txt'), 'utf8');
    expect(prompt).toMatch(/closing assessment FAILED to complete/);
    expect(prompt).not.toMatch(/meets the brief|reported NO gaps/);
  }, 60_000);
});
