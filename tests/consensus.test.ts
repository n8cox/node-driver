import { describe, expect, it } from 'vitest';
import {
  blindSubject,
  buildConsensus,
  chooseWording,
  readability,
  sharedSubject,
  consensusClip,
  consensusLines,
  MEMBER_DETAIL_HEADING,
  describeAgreement,
  draftPrompt,
  headlineOf,
  memberLines,
  unverifiedBy,
  parseRatification,
  plainSentence,
  ratifyPrompt,
} from '@/agent/consensus';

/**
 * After a night of the old shape the outline was impenetrable: jargon-filled
 * lines answered with more jargon.
 *
 * These are the rules that stop that happening again, written as tests rather
 * than as an intention.
 */
describe('plainSentence — what actually reaches the outline', () => {
  it('takes one sentence, not a paragraph', () => {
    expect(plainSentence('The board is fine. It has three cards. Nothing is broken.')).toBe(
      'The board is fine.',
    );
  });

  it('drops the preamble a model puts before the answer', () => {
    expect(plainSentence("Sure! Here's a summary: The card was deleted.")).toBe(
      'The card was deleted.',
    );
  });

  it('strips markdown, because the outline is not a markdown renderer', () => {
    expect(plainSentence('**The board** works `fine` now.')).toBe('The board works fine now.');
  });

  it('throws away a code block instead of publishing it as a summary', () => {
    const reply = '```ts\nconst x = 1;\n```\nThe fix was one line.';
    expect(plainSentence(reply)).toBe('The fix was one line.');
  });

  it('drops a list marker so the line does not start with a bullet', () => {
    expect(plainSentence('- The clock now ticks once.')).toBe('The clock now ticks once.');
  });

  it('does not chop a long sentence — length is judged, not amputated', () => {
    // This used to assert the opposite: cut at 28 words and add an ellipsis.
    // That published lines that stopped mid-thought. Length is now scored by
    // `readability`, which lets a SHORTER CANDIDATE WIN instead of mutilating
    // the only one there is. Superseded on purpose, not broken by accident.
    const rambling = `It ${'very '.repeat(60)}long.`;
    const out = plainSentence(rambling);
    expect(out.endsWith('…')).toBe(false);
    expect(out.endsWith('long.')).toBe(true);
  });

  it('survives an empty answer without inventing one', () => {
    expect(plainSentence('')).toBe('');
    expect(plainSentence('   \n  ')).toBe('');
  });
});

describe('the prompts name the reader', () => {
  it('tells the drafter who the sentence is for, not just to summarise', () => {
    const prompt = draftPrompt('Did the save work?', [
      { member: 'Claude', lines: ['The write succeeded.'] },
      { member: 'Grok', lines: ['Storage returned ok.'] },
    ]);

    // "Summarise this" returns a summary in the register of the input, which is
    // exactly how a jargon answer became a jargon summary.
    expect(prompt).toMatch(/does not write\s+software/);
    expect(prompt).toMatch(/No jargon/);
    expect(prompt).toContain('1. Claude said: The write succeeded.');
    expect(prompt).toContain('2. Grok said: Storage returned ok.');
  });

  it('asks for approval in a form that can be read mechanically', () => {
    const prompt = ratifyPrompt('Did the save work?', 'Your card was saved.');
    expect(prompt).toContain('APPROVE');
    expect(prompt).toContain('REVISE:');
    expect(prompt).toContain('Your card was saved.');
  });
});

describe('reading a ratification', () => {
  it('takes APPROVE however it is dressed', () => {
    expect(parseRatification('Grok', 'APPROVE').approved).toBe(true);
    expect(parseRatification('Grok', 'Approved.').approved).toBe(true);
    expect(parseRatification('Grok', 'I approve this wording.').approved).toBe(true);
  });

  it('takes a revision as an objection, and keeps the wording', () => {
    const r = parseRatification('Grok', 'REVISE: Your card was saved to this computer only.');
    expect(r.approved).toBe(false);
    expect(r.revision).toBe('Your card was saved to this computer only.');
  });

  it('does not count silence, or noise, as consent', () => {
    // A member that failed, timed out, or answered with something unreadable has
    // NOT agreed. Treating that as approval is how "the ensemble agreed" gets
    // said about a member that never spoke.
    expect(parseRatification('Grok', '').approved).toBe(false);
    expect(parseRatification('Grok', '???').approved).toBe(false);
  });

  it('treats an empty REVISE as approval, since there is nothing to act on', () => {
    expect(parseRatification('Grok', 'REVISE:').approved).toBe(true);
  });
});

describe('agreement is counted, never implied', () => {
  it('counts the members who were ASKED, not the one who wrote it', () => {
    // Superseded on purpose. This used to read "all 3 members agreed" when two
    // reviewers approved, counting the drafter as a vote for its own draft.
    // Turning two opinions into three is the machinery flattering itself.
    expect(describeAgreement(3, 3)).toBe('all 3 other members approved this wording');
    expect(describeAgreement(2, 3)).toBe('2 of 3 other members approved this wording');
    expect(describeAgreement(0, 2)).toBe('no other member approved this wording (2 asked)');
  });

  it('reads naturally when there was only one reviewer', () => {
    expect(describeAgreement(1, 1)).toBe('the one other member approved this wording');
  });

  it('is honest when there was nobody to ask', () => {
    expect(describeAgreement(0, 0)).toMatch(/nobody else was asked/);
  });

  it('does not count the drafter among the reviewers', () => {
    const consensus = buildConsensus('The card was saved.', 'Claude', [
      { member: 'Grok', approved: true, revision: null },
      { member: 'llama3.2', approved: false, revision: 'It was kept on this computer.' },
    ]);

    expect(consensus.members).toBe(2);
    expect(consensus.approvals).toBe(1);
    expect(consensus.agreement).toBe('1 of 2 other members approved this wording');
    expect(consensus.objections).toHaveLength(1);
  });
});

describe('what lands in the outline', () => {
  const answers = [
    { member: 'Claude', lines: ['The write succeeded.', 'localStorage returned ok'] },
    { member: 'Grok', lines: ['Storage accepted it.'] },
  ];

  it('leads with ONE plain line, and folds everything else under it', () => {
    const consensus = buildConsensus('Your card was saved.', 'Claude', [
      { member: 'Grok', approved: true, revision: null },
    ]);
    const clip = consensusClip({ speaker: 'Ensemble', consensus, drafter: 'Claude', answers });
    const lines = clip.split('\n');

    // The first line is the whole answer for someone scanning the outline.
    expect(lines[0]).toBe('Ensemble · Your card was saved.');
    // And nothing else is at the top level. This is the rule that was broken.
    expect(lines.slice(1).every((l) => l.startsWith('  '))).toBe(true);
  });

  it('names every member and what it said, one level down', () => {
    const consensus = buildConsensus('Your card was saved.', 'Claude', []);
    const clip = consensusClip({ speaker: 'Ensemble', consensus, drafter: 'Claude', answers });

    expect(clip).toContain('  What each member said');
    expect(clip).toContain('    Claude · The write succeeded.');
    expect(clip).toContain('    Grok · Storage accepted it.');
  });

  it('shows a disagreement instead of averaging it away', () => {
    const consensus = buildConsensus('Your card was saved.', 'Claude', [
      { member: 'Grok', approved: false, revision: 'It was kept on this computer only.' },
    ]);
    const clip = consensusClip({ speaker: 'Ensemble', consensus, drafter: 'Claude', answers });

    expect(clip).toContain('Grok would have said: It was kept on this computer only.');
    expect(clip).toContain('no other member approved this wording (1 asked)');
  });

  it('says when a member objected without offering anything better', () => {
    const consensus = buildConsensus('Your card was saved.', 'Claude', [
      { member: 'Grok', approved: false, revision: null },
    ]);
    const clip = consensusClip({ speaker: 'Ensemble', consensus, drafter: 'Claude', answers });

    expect(clip).toContain('Grok did not agree, and gave no wording of its own');
  });

  it('cleans a member headline too, so the nested list is readable as well', () => {
    expect(headlineOf({ member: 'x', lines: ['**Bold** claim. And more.'] })).toBe('Bold claim.');
  });
});

describe('readability — countable, so two candidates can be compared', () => {
  it('punishes jargon hardest, because it is the thing that makes a line unreadable', () => {
    const plain = 'Your cards are saved on this computer.';
    const jargon = 'Card state persists to localStorage on mutation.';
    expect(readability(plain)).toBeLessThan(readability(jargon));
  });

  it('prefers a sentence you can scan over one you have to parse', () => {
    const short = 'Nothing is lost when you turn the computer off.';
    const long =
      'Your cards stay saved on the computer, so turning it off changes nothing — everything comes back exactly as you left it when you start up again.';
    expect(readability(short)).toBeLessThan(readability(long));
  });

  it('does not reward a fragment for being short', () => {
    // "Saved." is not an answer. Length alone would have made it the winner.
    expect(readability('Saved.')).toBeGreaterThan(readability('Your cards are saved.'));
  });

  it('reads shouty machine output as unreadable', () => {
    expect(readability('The write returned OK from the API.')).toBeGreaterThan(
      readability('The card was saved.'),
    );
  });

  it('has nothing to say about an empty string except that it is worst', () => {
    expect(readability('')).toBe(Number.POSITIVE_INFINITY);
  });
});

describe('chooseWording — a better revision is USED, not just recorded', () => {
  it('publishes the plainest wording anyone offered', () => {
    // The objector's wording used to be filed as dissent and thrown away, so a
    // member could offer a plainer sentence and the app would publish the worse
    // one. That is the opposite of refining toward the best available wording.
    const winner = chooseWording([
      { member: 'Claude', sentence: 'Card state persists to localStorage across sessions.' },
      { member: 'Grok', sentence: 'Your cards are still there when you come back.' },
    ]);
    expect(winner?.member).toBe('Grok');
  });

  it('keeps the drafter’s wording when a revision is merely different', () => {
    const winner = chooseWording([
      { member: 'Claude', sentence: 'Your cards are saved on this computer.' },
      { member: 'Grok', sentence: 'Your cards are stored on this computer.' },
    ]);
    // Equal scores: the draft holds, so a revision has to be BETTER to win.
    expect(winner?.member).toBe('Claude');
  });

  it('ignores an empty candidate rather than letting it win on brevity', () => {
    const winner = chooseWording([
      { member: 'Claude', sentence: 'Your cards are saved.' },
      { member: 'Grok', sentence: '   ' },
    ]);
    expect(winner?.member).toBe('Claude');
  });

  it('says so when nobody offered anything', () => {
    expect(chooseWording([])).toBeNull();
  });
});

describe('plainSentence no longer mutilates a long answer', () => {
  it('lets a long sentence finish instead of chopping it mid-thought', () => {
    const long = `It ${'very '.repeat(40)}long indeed.`;
    const out = plainSentence(long);
    // Truncating at a word count produced a line ending in an ellipsis, which is
    // worse than a sentence that runs on. Length is handled by readability now,
    // where a shorter candidate can win instead.
    expect(out.endsWith('…')).toBe(false);
    expect(out.endsWith('long indeed.')).toBe(true);
  });
});

describe('the prompts ask for what the measure rewards', () => {
  it('gives the drafter the same limits readability scores against', () => {
    // A prompt that asks for one thing and a measure that rewards another is how
    // two real rounds came back at 27 and 29 words across three and four
    // clauses while nominally obeying "under 28 words".
    const prompt = draftPrompt('Q?', [{ member: 'a', lines: ['x'] }]);
    expect(prompt).toContain('under 18 words');
    expect(prompt).toMatch(/at most one comma or dash/i);
    expect(prompt).toMatch(/do not restate it/i);
  });

  it('tells a reviser that longer is not an improvement', () => {
    // Grok's revision in a real round was 39 words and more detailed. It lost,
    // correctly — but it was written because nothing told it what "better" meant.
    const prompt = ratifyPrompt('Q?', 'An answer.');
    expect(prompt).toMatch(/only revise if yours is genuinely simpler/i);
    expect(prompt).toMatch(/will be discarded/i);
  });
});

describe('what a fold actually contains', () => {
  // Every case here is taken from a real round read out of the running app,
  // not invented. The fold is where jargon survived the summary.
  const QUESTION = 'If I delete a card by accident, is it gone forever?';

  it('does not list a member as having said the question back', () => {
    // Observed: Grok's reply opened by restating the prompt, so the fold read
    // "Grok · If I delete a card by accident, is it gone forever?" — a member
    // apparently answering with the question.
    const answer = {
      member: 'Grok',
      lines: [QUESTION, 'No — deletes are recoverable, not permanent erasure'],
    };
    expect(headlineOf(answer, QUESTION)).toBe(
      'No — deletes are recoverable, not permanent erasure',
    );
  });

  it('spots an echo that is reworded rather than identical', () => {
    const answer = {
      member: 'Grok',
      lines: ['If I delete a card by accident is it gone forever', 'No, you can restore it.'],
    };
    expect(headlineOf(answer, QUESTION)).toBe('No, you can restore it.');
  });

  it('still answers when the member said nothing but the question', () => {
    // One placeholder for both empty-handed cases — echoed the prompt, or said
    // nothing usable. Two different strings for "this member contributed
    // nothing" would be a distinction the reader has to decode.
    expect(headlineOf({ member: 'Grok', lines: [QUESTION] }, QUESTION)).toBe('(nothing usable)');
  });

  it('cleans the supporting lines, which used to pass through raw', () => {
    const answer = {
      member: 'Claude',
      lines: ['Deleted cards go to Trash.', '- **Trash** holds them 30 days.', '`Restore` works.'],
    };
    expect(memberLines(answer, QUESTION)).toEqual([
      'Trash holds them 30 days.',
      'Restore works.',
    ]);
  });

  it('caps a member that answers with a wall, and COUNTS what it held back', () => {
    // A real member returned eight supporting lines. A fold that quietly
    // truncates is a fold you cannot trust to hold the whole answer, so the
    // remainder is stated.
    const answer = {
      member: 'Claude',
      lines: ['Head.', ...Array.from({ length: 9 }, (_, i) => `Point ${i + 1}.`)],
    };
    const lines = memberLines(answer, QUESTION);
    expect(lines).toHaveLength(7);
    expect(lines[6]).toBe('…and 3 more lines from this member');
  });

  it('says "line" not "lines" when it held back exactly one', () => {
    const answer = {
      member: 'Claude',
      lines: ['Head.', ...Array.from({ length: 7 }, (_, i) => `Point ${i + 1}.`)],
    };
    expect(memberLines(answer, QUESTION).at(-1)).toBe('…and 1 more line from this member');
  });

  it('does not repeat the headline in the lines beneath it', () => {
    const answer = { member: 'Claude', lines: ['Deleted cards go to Trash.', 'It is reversible.'] };
    expect(memberLines(answer, QUESTION)).toEqual(['It is reversible.']);
  });
});

describe('uncertainty survives the summary', () => {
  // From a real round. Asked what Pulse Board's red badge means, Claude said it
  // could not check, and the published line asserted the answer flatly. An easy
  // sentence that overstates what the ensemble knows is worse than a hard one.
  const CLAUDE_UNSURE = {
    member: 'Claude',
    lines: [
      'Red FAIL badge on a Pulse Board card — cannot confirm; no Pulse Board source is present',
      'So any specific meaning I give would be invented, not read from the code',
    ],
  };
  const GROK_SURE = { member: 'Grok', lines: ['Red FAIL badge means the card status is red.'] };

  it('spots a member saying it could not check', () => {
    expect(unverifiedBy([CLAUDE_UNSURE, GROK_SURE])).toEqual(['Claude']);
  });

  it('recognises each phrase on its own, not just in company', () => {
    // The first version of this suite used one member whose answer contained
    // TWO hedges, so deleting either pattern from the list changed nothing and
    // a mutation run reported the whole check as unguarded. Each phrase is a
    // separate promise and each is checked separately.
    const phrases = [
      'cannot confirm this without the source',
      'I cannot verify that here',
      'this is unverified',
      'any answer would be invented',
      'that is not read from the code',
      'I am guessing at this',
      'assuming the usual setup',
      'I do not know the answer',
      'without seeing the file I cannot say',
    ];
    for (const line of phrases) {
      expect(unverifiedBy([{ member: 'X', lines: [line] }]), line).toEqual(['X']);
    }
  });

  it('does not mistake an ordinary confident sentence for a hedge', () => {
    for (const line of [
      'The card was saved to this computer.',
      'Clear all asks you to confirm first.',
      'Deleting a card moves it to the trash.',
    ]) {
      expect(unverifiedBy([{ member: 'X', lines: [line] }]), line).toEqual([]);
    }
  });

  it('says nothing when every member answered from something it could check', () => {
    expect(unverifiedBy([GROK_SURE])).toEqual([]);
  });

  it('tells the drafter not to state a guess as fact', () => {
    const prompt = draftPrompt('What does the badge mean?', [CLAUDE_UNSURE, GROK_SURE]);
    expect(prompt).toMatch(/could NOT verify/);
    expect(prompt).toMatch(/Do not state it as fact/);
    expect(prompt).toContain('Claude');
  });

  it('does not caution the drafter when nobody was unsure', () => {
    expect(draftPrompt('Q?', [GROK_SURE])).not.toMatch(/could NOT verify/);
  });

  it('warns under the answer too, so an ignored instruction still shows', () => {
    // Belt and braces on purpose: the caution in the prompt is advice a model
    // can disregard. This line is written by the app and cannot be argued with.
    const consensus = buildConsensus('The badge means the item is failing.', 'Claude', []);
    const clip = consensusClip({
      speaker: 'Ensemble',
      consensus,
      drafter: 'Claude',
      answers: [CLAUDE_UNSURE, GROK_SURE],
    });
    expect(clip).toContain('Claude said they could not check this, so treat it as a best guess');
  });

  it('names every unsure member, not just the first', () => {
    const grokUnsure = { member: 'Grok', lines: ['I do not know without seeing the code.'] };
    const consensus = buildConsensus('Something.', 'Claude', []);
    const clip = consensusClip({
      speaker: 'Ensemble',
      consensus,
      drafter: 'Claude',
      answers: [CLAUDE_UNSURE, grokUnsure],
    });
    expect(clip).toContain('Claude and Grok said they could not check this');
  });
});

describe('a member that said nothing usable', () => {
  const QUESTION = 'What does the badge mean?';

  it('does not print a single character as a member answer', () => {
    // Observed in a real round: the fold read "llama3.2:3b · I". One character
    // presented as what a member contributed.
    expect(headlineOf({ member: 'llama3.2:3b', lines: ['I'] }, QUESTION)).toBe('(nothing usable)');
  });

  it('skips the fragment and takes the next real line', () => {
    expect(
      headlineOf({ member: 'llama3.2:3b', lines: ['I', 'The badge means the check failed.'] }, QUESTION),
    ).toBe('The badge means the check failed.');
  });

  it('says so plainly when there is nothing at all', () => {
    expect(headlineOf({ member: 'x', lines: [] }, QUESTION)).toBe('(nothing usable)');
    expect(headlineOf({ member: 'x', lines: ['', '  '] }, QUESTION)).toBe('(nothing usable)');
  });
});

describe('an answer about an app nobody could read', () => {
  // The sharpest failure of the day. Asked "In Pulse Board, what happens if I
  // click Clear all?", the ensemble published "It deletes all cards on the board
  // without prompting." Clear all is confirm-guarded and two acceptance criteria
  // pin it, so that is simply false — and all three members approved it.
  const APPS = ['Node Driver', 'Pulse Board'];

  it('spots the app the question is about', () => {
    expect(blindSubject('In Pulse Board, what happens if I click Clear all?', APPS)).toBe(
      'Pulse Board',
    );
  });

  it('does not care about capitalisation, because a question is typed by a person', () => {
    expect(blindSubject('does pulse board keep my cards?', APPS)).toBe('Pulse Board');
  });

  it('stays quiet about a question that is not about an app', () => {
    expect(blindSubject('What is the capital of France?', APPS)).toBeNull();
  });

  it('says so under the answer, whether or not any member admitted it', () => {
    // The uncertainty check reads the members' wording and found nothing here —
    // they were confidently wrong. This line does not depend on a member
    // volunteering its own limits.
    const consensus = buildConsensus('It deletes all cards without prompting.', 'Claude', []);
    const clip = consensusClip({
      speaker: 'Ensemble',
      consensus,
      drafter: 'Claude',
      answers: [{ member: 'Claude', lines: ['It just deletes them.'] }],
      blindTo: 'Pulse Board',
    });
    expect(clip).toContain(
      'No member could read Pulse Board — this is general knowledge, not read from the app',
    );
  });

  it('adds nothing when the question was not about an app', () => {
    const consensus = buildConsensus('Paris.', 'Claude', []);
    const clip = consensusClip({
      speaker: 'Ensemble',
      consensus,
      drafter: 'Claude',
      answers: [{ member: 'Claude', lines: ['Paris is the capital.'] }],
      blindTo: null,
    });
    expect(clip).not.toContain('No member could read');
  });
});

describe('the measure can tell an answer from an evasion', () => {
  // Found by scoring deliberate non-answers against real ones: every case below
  // scored 0 — identical to a good, specific answer. The measure rewarded short,
  // plain, jargon-free text and could not see whether anything was said.
  const QUESTION = 'In Pulse Board, what happens if I click Clear all?';
  const GOOD = 'Clear all asks you to confirm before it deletes anything.';

  it('scores a specific answer better than a fluent non-answer', () => {
    for (const evasion of [
      'It depends on how your board is set up.',
      'That varies depending on the situation.',
      'There are a few things to consider here.',
    ]) {
      expect(readability(evasion, QUESTION), evasion).toBeGreaterThan(
        readability(GOOD, QUESTION),
      );
    }
  });

  it('penalises a sentence that shares no subject with the question', () => {
    expect(readability('The weather today is quite pleasant.', QUESTION)).toBeGreaterThan(
      readability(GOOD, QUESTION),
    );
  });

  it('counts a shared subject through ordinary word endings', () => {
    // "delete" and "deleted" are the same subject; a crude stem is enough and a
    // real stemmer would be a dependency for no gain here.
    expect(sharedSubject('No, deleted cards can be restored.', 'If I delete a card, is it gone?')).toBeGreaterThan(0);
  });

  it('judges nothing about topic when no question is given', () => {
    // Every existing caller that passes no question must keep its old score,
    // otherwise this quietly re-ranks answers it was never meant to judge.
    expect(readability(GOOD)).toBe(readability(GOOD, undefined));
  });

  it('does not penalise a short true answer for sharing few words', () => {
    // "No." shares nothing with the question and is still the right answer. The
    // fragment floor already handles it; this must not double-punish.
    const q = 'Is my work lost?';
    expect(readability('No, your work is saved.', q)).toBeLessThan(
      readability('It depends on the situation.', q),
    );
  });
});

describe('who each line belongs to', () => {
  // Expanding an ensemble answer should reveal the different models and how
  // they participated, not the ensemble's name all the way down.
  //
  // The whole block was authored by the ensemble, so opening it showed who
  // wrote the SUMMARY rather than who contributed what — and filtering the
  // outline by a model hid nothing, because no line was ever attributed to one.
  const answers = [
    { member: 'Claude', lines: ['Cards go to the trash.', 'They can be restored.'] },
    { member: 'Grok', lines: ['Nothing is lost.'] },
  ];
  const lines = () =>
    consensusLines({
      speaker: 'Ensemble',
      consensus: buildConsensus('Nothing is lost.', 'Claude', [
        { member: 'Grok', approved: true, revision: null },
      ]),
      drafter: 'Claude',
      answers,
    });

  const authorOf = (startsWith: string) =>
    lines().find((l) => l.text.startsWith(startsWith))?.author;

  it('leaves the ensemble’s own answer as the ensemble’s', () => {
    expect(authorOf('Ensemble · ')).toBeUndefined(); // falls back to the block author
  });

  it('leaves the agreement count as the ensemble’s', () => {
    expect(authorOf('the one other member approved')).toBeUndefined();
  });

  it('gives each member’s headline to that member', () => {
    expect(authorOf('Claude · ')).toBe('Claude');
    expect(authorOf('Grok · ')).toBe('Grok');
  });

  it('gives a member’s supporting lines to that member too', () => {
    // This is the line that made the whole column read the ensemble's name.
    expect(authorOf('They can be restored.')).toBe('Claude');
  });

  it('does not leak one member’s name onto the next member’s lines', () => {
    const all = lines();
    const grokIndex = all.findIndex((l) => l.text.startsWith('Grok · '));
    expect(all[grokIndex].author).toBe('Grok');
    expect(all.slice(grokIndex).every((l) => l.author !== 'Claude')).toBe(true);
  });

  it('returns to the ensemble for the heading above the members', () => {
    expect(authorOf(MEMBER_DETAIL_HEADING)).toBeUndefined();
  });
});
