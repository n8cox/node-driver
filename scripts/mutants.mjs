#!/usr/bin/env node
/**
 * MUTATION SMOKE TEST — break the code on purpose and require the tests to fail.
 *
 * 223 tests pass here. That number says nothing on its own: in one day I wrote
 * TWO tests that could not fail. One fed a component the new value as a prop, so
 * reverting the code it was written for left it green. The other asserted a
 * layout claim through textContent, which returns the full string whatever the
 * layout does to it — the roster was rendering "Grok Bot" as "G" and every test
 * passed.
 *
 * A test that has never been seen to fail is a decoration. This runs each
 * behaviour's tests against deliberately broken source and requires them to
 * notice.
 *
 * A mutant that SURVIVES is a test that proves nothing.
 *
 * Deliberately NOT part of `npm test`: it rewrites source files and runs a
 * filtered suite once per mutant. It is a periodic audit OF the tests.
 *
 *   npm run mutants
 *   npm run mutants -- --json
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const json = process.argv.includes('--json');

/**
 * One plausible edit each — the kind a refactor makes by accident — aimed at
 * exactly the behaviour the named tests are about.
 */
const MUTANTS = [
  {
    id: 'ask-route',
    what: 'a plain ask goes back to whoever was discovered first',
    file: 'src/adapters/EnsembleOfModels.ts',
    find: '    const [first] = await this.availableModels();\n    if (!first) return undefined;\n    return this.http.get(first) ?? this.cli?.get(first);',
    replace: '    return this.http.values().next().value ?? this.cli?.values().next().value;',
    tests: 'a question with no member named',
  },
  {
    id: 'no-spend',
    what: 'a billing credential travels to a member again',
    file: 'src/agent/subscriptionEnv.ts',
    find: "  'ANTHROPIC_API_KEY',\n",
    replace: '',
    tests: 'what a member is allowed to inherit',
  },
  {
    id: 'plain-text',
    what: 'markdown stops being stripped from a published line',
    file: 'src/agent/consensus.ts',
    find: "    .replace(/[*_#]+/g, '')",
    replace: '    .replace(/(?!)/g, \'\')',
    tests: 'plainSentence',
  },
  {
    id: 'evasion',
    what: 'a fluent non-answer scores as well as a real one',
    file: 'src/agent/consensus.ts',
    find: '    evasive * 15 +',
    replace: '    evasive * 0 +',
    tests: 'the measure can tell an answer from an evasion',
  },
  {
    id: 'agreement',
    what: 'the drafter counts as a vote for its own draft again',
    file: 'src/agent/consensus.ts',
    find: '  const members = ratifications.length;\n  const approvals = ratifications.filter((r) => r.approved).length;',
    replace: '  const members = ratifications.length + 1;\n  const approvals = 1 + ratifications.filter((r) => r.approved).length;',
    tests: 'agreement is counted, never implied',
  },
  {
    id: 'blind',
    what: 'the app stops saying no member could read the app asked about',
    file: 'src/agent/consensus.ts',
    find: '  return appNames.find((name) => name && asked.includes(name.toLowerCase())) ?? null;',
    replace: '  return asked ? null : null;',
    tests: 'an answer about an app nobody could read',
  },
  {
    id: 'uncertainty',
    what: "a member's own 'cannot confirm' stops reaching the summary",
    file: 'src/agent/consensus.ts',
    find: '  /cannot confirm/i,\n',
    replace: '',
    tests: 'uncertainty survives the summary',
  },
  {
    id: 'echo',
    what: 'a member echoing the question is listed as having answered it',
    file: 'src/agent/consensus.ts',
    find: '  return a === b || (a.length > 12 && (b.includes(a) || a.includes(b)));',
    replace: '  return false;',
    tests: 'what a fold actually contains',
  },
  {
    id: 'fold-cap',
    what: 'a member that answers with a wall buries the fold again',
    file: 'src/agent/consensus.ts',
    find: '  if (rest.length <= limit) return rest;',
    replace: '  if (rest.length >= 0) return rest;',
    tests: 'what a fold actually contains',
  },
  {
    id: 'presence',
    what: 'a member that cannot be asked is called ready again',
    file: 'src/adapters/CliMemberAgent.ts',
    find: "      state: (m.running ? 'present' : 'blocked') as MemberState,",
    replace: "      state: (m.running ? 'ready' : 'blocked') as MemberState,",
    tests: 'discoverPresenceMembers',
  },
  {
    id: 'folded-note',
    what: 'a report written from outside arrives expanded again',
    file: 'scripts/outline-write.mjs',
    find: '    collapsed: !open,',
    replace: '    collapsed: false,',
    tests: 'a report written from outside',
  },
  {
    id: 'cap',
    what: 'a nonsense call cap is taken literally',
    file: 'src/agent/budget.ts',
    find: '  if (!Number.isInteger(maxCalls) || maxCalls < 1) return DEFAULT_BUDGET;',
    replace: '  if (Number.isNaN(maxCalls)) return DEFAULT_BUDGET;',
    tests: 'budgetFromStorage',
  },
  {
    id: 'image',
    what: 'an image node stops showing its picture',
    file: 'src/components/OutlineCanvas.tsx',
    find: '          src={`file://${(line.meta as { image: string }).image}`}',
    replace: "          src={''}",
    tests: 'an image node',
  },
  {
    id: 'roster-recover',
    what: 'a member that answers stays marked blocked forever',
    file: 'src/agent/memberStatus.ts',
    find: "    st.label === label && st.state === 'blocked'",
    replace: '    false && st.label === label',
    tests: 'what a successful call does to it',
  },
  {
    id: 'answer-lost',
    what: 'an answer is silently dropped when its node has gone',
    file: 'src/agent/placeAnswer.ts',
    find: '  if (direct.upsert.length > 0) return { diff: direct, rehomed: false };',
    replace: '  return { diff: direct, rehomed: false };',
    tests: 'where an answer goes',
  },
  {
    id: 'attribution',
    what: "every line in a block is authored by the ensemble again",
    file: 'src/agent/consensus.ts',
    find: '      if (named) current = named;',
    replace: '      if (named) current = undefined;',
    tests: 'who each line belongs to',
  },
  {
    id: 'roster-filter',
    what: 'clicking a member in the roster does nothing again',
    file: 'src/components/ModelTray.tsx',
    find: '                        onClick={() => onToggleHidden(key)}',
    replace: '                        onClick={() => {}}',
    tests: 'clicking a member in the roster',
  },
  {
    id: 'member-chip',
    what: 'every author becomes a button, so the chip means nothing',
    file: 'src/components/OutlineCanvas.tsx',
    find: '      {onShowMembers ? (',
    replace: '      {true ? (',
    tests: 'author',
  },
];

const results = [];

for (const mutant of MUTANTS) {
  const file = path.join(ROOT, mutant.file);
  const original = fs.readFileSync(file, 'utf8');

  if (!original.includes(mutant.find)) {
    // Reported loudly: a mutation whose target has moved is no audit at all,
    // and silence would look exactly like a pass.
    results.push({ ...mutant, verdict: 'STALE', detail: `target not found in ${mutant.file}` });
    continue;
  }

  try {
    fs.writeFileSync(file, original.replace(mutant.find, mutant.replace));

    let verdict = '';
    let detail = '';
    let out = '';
    try {
      out = execFileSync('npx', ['vitest', 'run', '-t', mutant.tests], {
        cwd: ROOT,
        encoding: 'utf8',
        stdio: 'pipe',
        timeout: 300_000,
      });
      verdict = 'SURVIVED';
      detail = 'the tests still passed with the code broken';
    } catch (e) {
      out = `${e.stdout ?? ''}${e.stderr ?? ''}`;
      verdict = 'KILLED';
      detail = (/Tests\s+(\d+ failed[^\n]*)/.exec(out)?.[1] ?? 'tests failed').trim();
    }

    // A name filter matching NOTHING leaves vitest exiting 0 with everything
    // skipped, which would read as SURVIVED — a verdict about tests that never
    // ran. That is the exact fault this tool exists to catch, and it appeared
    // inside the equivalent runner in the other repo on its first extension.
    const ran =
      Number(/Tests\s+(?:(\d+)\s+failed[^\n]*?\|\s*)?(\d+)\s+passed/.exec(out)?.[2] ?? 0) +
      Number(/Tests\s+(\d+)\s+failed/.exec(out)?.[1] ?? 0);
    if (ran === 0) {
      verdict = 'NO TESTS';
      detail = `-t "${mutant.tests}" selected no test`;
    }

    results.push({ ...mutant, verdict, detail });
  } finally {
    // Always. A crash here would leave the working tree broken.
    fs.writeFileSync(file, original);
  }
}

const survived = results.filter((r) => r.verdict !== 'KILLED');

if (json) {
  console.log(JSON.stringify({ pass: survived.length === 0, results }, null, 2));
} else {
  console.log('\n  NODE DRIVER — mutation smoke test\n');
  for (const r of results) {
    const mark = { KILLED: '✓', SURVIVED: '✗', STALE: '!', 'NO TESTS': '?' }[r.verdict];
    console.log(`  ${mark} ${r.id.padEnd(13)} ${r.what.padEnd(56)} ${r.verdict}`);
    if (r.verdict !== 'KILLED') console.log(`      ${r.detail}`);
  }
  console.log(
    survived.length === 0
      ? `\n  ALL MUTANTS KILLED — ${results.length} behaviours have tests that actually notice\n`
      : `\n  ${survived.length} NOT KILLED: ${survived.map((r) => r.id).join(', ')}\n`,
  );
}

process.exit(survived.length === 0 ? 0 : 1);
