/**
 * ONE ANSWER FROM THE ENSEMBLE, IN PLAIN ENGLISH, WITH THE WORKING UNDERNEATH.
 *
 * A question used to go to a single member and its whole reply landed in the
 * outline verbatim — headed by the member's name, at whatever length and in
 * whatever register that model happened to produce. A night of that read as
 * jargon answering jargon: impenetrable.
 *
 * So the shape changed. Every askable member answers; ONE member drafts a single
 * plain sentence from all the answers; the others have to APPROVE that sentence
 * before it is published as the ensemble's. Objections are recorded beside it
 * rather than averaged away — an ensemble that hides its disagreement is just
 * one model with extra steps.
 *
 * Everything here is pure: prompts in, text out. The calls themselves live in
 * useAgent, so this can be tested without a model.
 */

/** What one member said when asked the question. */
export interface MemberAnswer {
  member: string;
  lines: string[];
}

/** What one member said when shown the draft summary. */
export interface Ratification {
  member: string;
  approved: boolean;
  /** The member's own wording, when it did not approve. */
  revision: string | null;
}

export interface Consensus {
  /** The line published as the ensemble's answer. */
  sentence: string;
  /** "3 of 3 members agreed" — the count, stated, never implied. */
  agreement: string;
  approvals: number;
  members: number;
  objections: Ratification[];
}

/**
 * Longest a published summary should be.
 *
 * Was 28. Two real rounds came back at 27 and 29 words across three and four
 * clauses, both saying the same thing twice — "changes nothing" and "comes back
 * exactly as you left it" in one sentence. A budget models will spend all of is
 * a budget set too high, so it is set at what a scannable line actually is.
 */
export const MAX_WORDS = 18;

/** More than this and the sentence is doing two jobs. */
export const MAX_CLAUSES = 2;

/**
 * A single plain sentence, whatever the model wrapped it in.
 *
 * Models return code fences, bullet markers, "Sure! Here's a summary:", bold
 * markup and three paragraphs when asked for one line. None of that is the
 * answer, and all of it is what made the outline unreadable.
 */
export function plainSentence(raw: string): string {
  let text = String(raw ?? '')
    // Fenced blocks are never the one-line answer.
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/`([^`]*)`/g, '$1')
    // Emphasis and headings are formatting, not content.
    .replace(/[*_#]+/g, '')
    .replace(/\r/g, '')
    .trim();

  // Preambles, stripped REPEATEDLY. Models stack them — "Sure! Here's a
  // summary: …" is two, and removing one left "Sure!" as the published answer.
  // The terminator has to include ! and . as well as a colon for the same
  // reason.
  const preamble =
    /^(?:sure|certainly|of course|absolutely|happy to help|here(?:'s| is)[^:.!]*|in short|in summary|summary|answer|tl;dr)\s*[:,.!-]+\s*/i;
  for (let i = 0; i < 4 && preamble.test(text); i += 1) text = text.replace(preamble, '');

  // Leading list markers, and the label a prompt asked for.
  text = text.replace(/^\s*(?:[-*•]|\d+[.)])\s*/, '').replace(/^\s*ANSWER\s*[:\-]\s*/i, '');

  // First line only, then first sentence.
  text = text.split('\n').map((l) => l.trim()).filter(Boolean)[0] ?? '';
  const firstSentence = /^(.*?[.!?])(?:\s|$)/.exec(text);
  if (firstSentence) text = firstSentence[1];

  // Deliberately NOT truncated. Chopping at a word count produces a line that
  // stops mid-thought with an ellipsis, which is worse than a slightly long
  // sentence that finishes. Length is handled where it belongs — in `readability`
  // below, which lets a shorter candidate WIN rather than mutilating a long one.
  return text.trim().split(/\s+/).filter(Boolean).join(' ');
}

/**
 * Words that are the reader's problem, not the answer's.
 *
 * Not a style opinion: each of these appeared in a real round's output and each
 * makes a sentence unreadable to someone who does not write software. The list
 * is short and specific on purpose — a long banned-words list starts rejecting
 * plain sentences that happen to contain a normal word.
 */
const JARGON = [
  'localstorage', 'api', 'repo', 'repository', 'commit', 'async', 'json', 'cache',
  'runtime', 'instantiate', 'persist', 'persistence', 'serialize', 'deserialize',
  'idempotent', 'mutation', 'state', 'render', 'component', 'dom', 'ram',
  'backend', 'frontend', 'endpoint', 'schema', 'boolean', 'null', 'undefined',
];

/**
 * Phrases that fill a sentence without answering it.
 *
 * Found by scoring deliberate evasions against real answers: "That varies
 * depending on the situation." and "There are a few things to consider here."
 * both scored 0 — identical to "No, deleted cards go to the trash and can be
 * restored." The measure rewarded short, plain, jargon-free text and could not
 * tell substance from its absence, so a fluent non-answer was indistinguishable
 * from a good one.
 */
const EVASIONS = [
  /\bit depends\b/i,
  /\bdepend(?:s|ing) on (?:the|your) (?:situation|setup|case|context)\b/i,
  /\bvaries\b/i,
  /\ba few things to consider\b/i,
  /\bthere are several\b/i,
  /\bin most cases\b/i,
  /\bgenerally speaking\b/i,
  /\bas you (?:would )?expect\b/i,
  /\bmore information (?:is|would be) (?:needed|required)\b/i,
];

/** Words too common to count as shared subject matter. */
const STOPWORDS = new Set([
  'a','an','the','is','are','was','were','be','been','it','its','this','that','these','those',
  'i','you','your','my','me','we','they','them','he','she','of','to','in','on','at','for','with',
  'and','or','but','if','so','do','does','did','can','will','would','should','may','might','not',
  'what','when','where','which','who','why','how','there','here','from','by','as','all','any',
]);

/** Crude stem so "delete" and "deleted" count as the same subject. */
const stem = (w: string) => w.toLowerCase().replace(/[^a-z]/g, '').replace(/(?:ing|ed|es|s)$/, '');

/** Content words a sentence and a question share. */
export function sharedSubject(sentence: string, question: string): number {
  const words = (t: string) =>
    new Set(
      t.split(/\s+/).map(stem).filter((w) => w.length > 2 && !STOPWORDS.has(w)),
    );
  const q = words(question);
  const a = words(sentence);
  let shared = 0;
  for (const w of a) if (q.has(w)) shared += 1;
  return shared;
}

/**
 * How readable a candidate sentence is, LOWER IS BETTER.
 *
 * Every term is something that can be counted, so two candidates can be compared
 * without asking a model which it prefers — which would be one more opinion to
 * reconcile rather than a decision. The weights say what matters: jargon is
 * disqualifying, length past a scannable line hurts steadily, and a sentence
 * with three clauses is doing two jobs.
 */
export function readability(sentence: string, question?: string): number {
  const words = sentence.trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) return Number.POSITIVE_INFINITY;

  const bare = (w: string) => w.replace(/[^a-z]/gi, '').toLowerCase();
  const jargon = words.filter((w) => JARGON.includes(bare(w))).length;
  // ALL-CAPS runs and things like "v1.2" read as machine output to a person.
  const shouty = words.filter((w) => /^[A-Z]{2,}$/.test(w.replace(/[^A-Za-z]/g, ''))).length;
  const long = words.filter((w) => bare(w).length > 9).length;
  const clauses = sentence.split(/[,;:—]/).filter((c) => c.trim()).length;
  const over = Math.max(0, words.length - MAX_WORDS);
  const under = words.length < 4 ? 6 : 0; // a fragment is not an answer either

  // An evasion is not a readable answer, it is a readable nothing.
  const evasive = EVASIONS.filter((re) => re.test(sentence)).length;

  // A sentence that shares no subject with the question is probably not
  // answering it. Only judged when there IS a question and it has content words
  // of its own — otherwise every answer would be penalised for nothing.
  const offTopic =
    question && sharedSubject(question, question) > 0 && sharedSubject(sentence, question) === 0
      ? 10
      : 0;

  return (
    jargon * 12 +
    evasive * 15 +
    offTopic +
    shouty * 8 +
    long * 2 +
    Math.max(0, clauses - MAX_CLAUSES) * 3 +
    over * 2 +
    under
  );
}

/**
 * The plainest wording anyone offered.
 *
 * A ratifying member that says "REVISE: <better sentence>" was being recorded as
 * a dissenter and then IGNORED — the draft got published even when the objector's
 * wording was plainer. That is the opposite of "refined until all models agree
 * the wording is the best available for a human reader": it collected better
 * wording and threw it away.
 *
 * Ties go to the earlier candidate, which is the drafter's, so a revision has to
 * be genuinely better to displace the draft rather than merely different.
 */
export function chooseWording(
  candidates: { member: string; sentence: string }[],
  question?: string,
): { member: string; sentence: string; score: number } | null {
  const scored = candidates
    .filter((c) => c.sentence.trim())
    .map((c) => ({ ...c, score: readability(c.sentence, question) }));
  if (scored.length === 0) return null;
  return scored.reduce((best, c) => (c.score < best.score ? c : best));
}

/** How many of a member's own lines are shown before the rest are counted. */
export const MEMBER_LINE_LIMIT = 6;

/** Two strings are the same question if their words are, ignoring punctuation. */
function echoesQuestion(line: string, question?: string): boolean {
  if (!question) return false;
  const words = (t: string) =>
    t.toLowerCase().replace(/[^a-z0-9\s]/g, ' ').split(/\s+/).filter(Boolean).join(' ');
  const a = words(line);
  const b = words(question);
  if (!a || !b) return false;
  return a === b || (a.length > 12 && (b.includes(a) || a.includes(b)));
}

/**
 * The first line of an answer that is actually an ANSWER.
 *
 * Observed in a real round: Grok's reply opened by restating the question, so
 * the fold listed "Grok · If I delete a card by accident, is it gone forever?"
 * — a member apparently saying the question back. An echoed prompt is not a
 * contribution, so it is skipped and the next real line is used.
 */
export function headlineOf(answer: MemberAnswer, question?: string): string {
  const usable = (l: string) => {
    const clean = plainSentence(l);
    // Observed: llama3.2 answered with a single character and the fold listed
    // "llama3.2:3b · I" as its contribution.
    //
    // The floor is deliberately at the FLOOR. A first attempt required four
    // words and threw away "The write succeeded." and "Bold claim." — real
    // answers, rejected for being short. A member's headline only has to be
    // more than a stray letter; "No." is a perfectly good thing for a member to
    // have said.
    return clean.replace(/[^A-Za-z0-9]/g, '').length >= 2 ? clean : '';
  };

  for (const line of answer.lines) {
    if (!line.trim() || echoesQuestion(line, question)) continue;
    const clean = usable(line);
    if (clean) return clean;
  }
  return '(nothing usable)';
}

/**
 * A member's supporting lines, cleaned and capped.
 *
 * The headline was being cleaned and everything under it was passed through raw,
 * so opening a fold still showed markdown, bullet markers and telegraphic
 * fragments. And a member that answers with twenty bullets buried the fold it
 * was supposed to explain.
 *
 * Nothing is silently dropped: what does not fit is COUNTED, because a fold that
 * quietly truncates is a fold you cannot trust to hold the whole answer.
 */
export function memberLines(
  answer: MemberAnswer,
  question?: string,
  limit = MEMBER_LINE_LIMIT,
): string[] {
  const headline = headlineOf(answer, question);
  const rest = answer.lines
    .map((l) => plainSentence(l))
    .filter((l) => l && l !== headline && !echoesQuestion(l, question));

  if (rest.length <= limit) return rest;
  const shown = rest.slice(0, limit);
  const hidden = rest.length - limit;
  return [...shown, `…and ${hidden} more line${hidden === 1 ? '' : 's'} from this member`];
}

/**
 * Phrases a member uses when it is telling you it does not actually know.
 *
 * Observed in a real round: asked what Pulse Board's red badge means, Claude
 * answered "cannot confirm; no Pulse Board source is present" and "any specific
 * meaning I give would be invented, not read from the code". The published
 * summary was "A red FAIL badge means that card's item is currently failing or
 * down." — flat, confident, and with the drafter's own doubt removed.
 *
 * That is worse than jargon. Jargon is hard to read; this is easy to read and
 * overstates what the ensemble knows.
 */
const UNCERTAINTY = [
  /cannot confirm/i,
  /can(?:'|no)t verify/i,
  /unverified/i,
  /would be invented/i,
  /not read from the (?:code|source)/i,
  /no .{0,30}source is present/i,
  /\bguess(?:ing|work)?\b/i,
  /\bassuming\b/i,
  /i (?:do not|don't) (?:know|have)/i,
  /without (?:seeing|access to)/i,
];

/**
 * The app the question is about, when the members could not read it.
 *
 * The sharpest failure of the day: asked "In Pulse Board, what happens if I
 * click Clear all?", the ensemble published "It deletes all cards on the board
 * without prompting." That is FALSE — Clear all is confirm-guarded, and two
 * acceptance criteria pin it. No member hedged, so the uncertainty check found
 * nothing, and three members approved a confident fiction.
 *
 * Members answer in an empty directory by design, so they cannot have read the
 * app. That is not something to infer from their wording — it is something the
 * app KNOWS, and can say without asking anyone.
 */
export function blindSubject(question: string, appNames: string[]): string | null {
  const asked = question.toLowerCase();
  return appNames.find((name) => name && asked.includes(name.toLowerCase())) ?? null;
}

/** Members that said, in their own answer, that they could not verify this. */
export function unverifiedBy(answers: MemberAnswer[]): string[] {
  return answers
    .filter((a) => a.lines.some((l) => UNCERTAINTY.some((re) => re.test(l))))
    .map((a) => a.member);
}

/**
 * Ask one member to turn everyone's answers into a single readable sentence.
 *
 * The instruction is deliberately concrete about the READER. "Summarise this"
 * gets a summary in the register of the input, which is how a jargon question
 * produced a jargon answer that produced a jargon summary.
 */
export function draftPrompt(question: string, answers: MemberAnswer[]): string {
  const numbered = answers
    .map((a, i) => `${i + 1}. ${a.member} said: ${a.lines.join(' ').trim()}`)
    .join('\n');

  const unsure = unverifiedBy(answers);
  const caution = unsure.length
    ? [
        '',
        `IMPORTANT: ${unsure.join(' and ')} said they could NOT verify this — they`,
        'were reasoning from general knowledge, not from anything they could check.',
        'Your sentence must say so plainly. Do not state it as fact.',
      ]
    : [];

  return [
    `Question: ${question}`,
    '',
    'Answers from the other members:',
    numbered,
    ...caution,
    '',
    'Write ONE sentence answering the question, for someone who does not write',
    'software.',
    '',
    `Hard limits: under ${MAX_WORDS} words. At most one comma or dash — no`,
    'semicolons, no lists. Say the thing once; do not restate it in other words.',
    'No jargon, no abbreviations, no code, no markdown, no preamble.',
    '',
    'Answer the question and stop. A short true sentence beats a complete one.',
    'Reply with that sentence and nothing else.',
  ].join('\n');
}

/** Ask a member whether the draft is fit to publish as the ensemble's answer. */
export function ratifyPrompt(question: string, sentence: string): string {
  return [
    `Question: ${question}`,
    `Proposed answer: ${sentence}`,
    '',
    'Is this the PLAINEST and SHORTEST true answer for a reader who does not',
    'write software? Only revise if yours is genuinely simpler — a longer or',
    'more detailed rewrite is not an improvement and will be discarded.',
    'Reply with exactly one line:',
    'APPROVE',
    'or',
    `REVISE: <a shorter, plainer replacement, under ${MAX_WORDS} words>`,
  ].join('\n');
}

/** Read a ratification reply without being fussy about how it was formatted. */
export function parseRatification(member: string, raw: string): Ratification {
  const text = String(raw ?? '').trim();
  // Matches "REVISE:" even with nothing after it — a member that objects and
  // offers no wording still has to be counted as an objection, and the earlier
  // pattern required content, so a bare "REVISE:" fell through to the approval
  // branch and was read as consent.
  const revise = /revise\s*[:\-]?\s*(.*)/is.exec(text);
  if (revise) {
    const revision = plainSentence(revise[1]);
    // "REVISE:" with nothing after it is not an objection anyone can act on.
    return revision
      ? { member, approved: false, revision }
      : { member, approved: true, revision: null };
  }
  // Anything that says approve, and nothing that says otherwise, is an approval.
  if (/\bapprove(d|s)?\b/i.test(text)) return { member, approved: true, revision: null };
  // An unreadable answer is NOT an approval. Silence must not count as consent:
  // that is how "the ensemble agreed" gets said about a member that never spoke.
  return { member, approved: false, revision: null };
}

/**
 * Who actually approved, out of who was actually ASKED.
 *
 * This used to count the drafter as one of the agreeing members: with two
 * reviewers both approving, it read "all 3 members agreed on this wording". The
 * drafter never approved anything — it wrote the thing. Counting an author's own
 * work as a vote for it turns two opinions into three, which is the machinery
 * making a claim look better supported than it is.
 *
 * It now counts reviewers, and names them as reviewers.
 */
export function describeAgreement(
  approvals: number,
  reviewers: number,
  /** Members who were asked and could not answer — not the same as not asked. */
  unable: readonly string[] = [],
): string {
  const base = agreementOf(approvals, reviewers, unable);
  return unable.length && reviewers > 0 ? `${base} · ${unable.join(' and ')} could not answer` : base;
}

function agreementOf(approvals: number, reviewers: number, unable: readonly string[]): string {
  if (reviewers <= 0 && unable.length)
    return `${unable.join(' and ')} could not answer — this is one member's wording`;
  if (reviewers <= 0) return 'nobody else was asked — this is one member\'s wording';
  if (approvals === reviewers) {
    return reviewers === 1
      ? 'the one other member approved this wording'
      : `all ${reviewers} other members approved this wording`;
  }
  if (approvals === 0) return `no other member approved this wording (${reviewers} asked)`;
  return `${approvals} of ${reviewers} other members approved this wording`;
}

export function buildConsensus(
  sentence: string,
  drafter: string,
  ratifications: Ratification[],
  unable: readonly string[] = [],
): Consensus {
  // The drafter counts as agreeing with its own draft; the others are asked.
  // Reviewers only. The drafter is the author, not a vote.
  const members = ratifications.length;
  const approvals = ratifications.filter((r) => r.approved).length;
  return {
    sentence: plainSentence(sentence),
    agreement: describeAgreement(approvals, members, unable),
    approvals,
    members,
    objections: ratifications.filter((r) => !r.approved),
    ...{ drafter },
  } as Consensus & { drafter: string };
}

/** The heading the members' own answers sit under. Named once, used by both. */
export const MEMBER_DETAIL_HEADING = 'What each member said';

/**
 * The outline block as depth-tagged lines, with the working ARRIVING FOLDED.
 *
 * consensusClip below renders the same thing as indented text, which is easier
 * to assert against; this is what actually reaches the outline, because text
 * cannot carry the fold.
 */
export function consensusLines(options: {
  speaker: string;
  consensus: Consensus;
  drafter: string;
  answers: MemberAnswer[];
  wordingBy?: string | null;
  question?: string;
  blindTo?: string | null;
}): { depth: number; text: string; collapsed?: boolean; author?: string }[] {
  const memberNames = options.answers.map((a) => a.member);

  /**
   * WHO SAID THIS LINE.
   *
   * The whole block used to be authored by the ensemble, so the author column
   * read the ensemble's name all the way down: opening a block showed who wrote the summary
   * rather than who contributed what, and filtering the outline by a model hid
   * nothing, because no line was ever attributed to a model.
   *
   * A member's own lines carry that member's name. Everything the ensemble
   * itself says — the answer, the agreement count, the headings — stays the
   * ensemble's.
   */
  let current: string | undefined;

  return consensusClip(options)
    .split('\n')
    .map((line) => {
      const depth = Math.floor((/^ */.exec(line)?.[0].length ?? 0) / 2);
      const text = line.trim();

      // "Claude · …" at the members' depth opens that member's own lines.
      const named = memberNames.find((m) => text.startsWith(`${m} · `));
      if (named) current = named;
      else if (depth <= 1) current = undefined; // back out to the ensemble's own lines

      // Everything under this heading is evidence, not the answer. It is one
      // click away rather than in the way.
      const collapsed = text === MEMBER_DETAIL_HEADING ? true : undefined;
      return { depth, text, ...(collapsed ? { collapsed } : {}), ...(current ? { author: current } : {}) };
    })
    .filter((l) => l.text !== '');
}

/**
 * The outline block: a plain top line, with everything else FOLDED UNDER IT.
 *
 * Two spaces per level, the same grammar a pasted list uses. The top line is
 * what the reader sees in a scan of the outline; the rest is there on opening it,
 * which is the difference between a record and a wall.
 */
export function consensusClip(options: {
  speaker: string;
  consensus: Consensus;
  drafter: string;
  answers: MemberAnswer[];
  /** Set when the published wording came from a reviser, not the drafter. */
  wordingBy?: string | null;
  /** The node's own text, so a member echoing it back can be spotted. */
  question?: string;
  /** An app the question is about that no member was able to read. */
  blindTo?: string | null;
}): string {
  const { speaker, consensus, drafter, answers, wordingBy, question, blindTo } = options;
  const out: string[] = [`${speaker} · ${consensus.sentence}`];

  if (wordingBy) {
    // The approvals above were given to the DRAFT. The published line is a
    // revision that arrived after them, so nobody approved the words on screen.
    // Reporting the draft's approval count beside a different sentence is the
    // same laundering in miniature.
    out.push(`  the published wording is ${wordingBy}'s revision, which nobody was asked to approve`);
    out.push(`  ${consensus.agreement} — but that was about ${drafter}'s draft, not this line`);
  } else {
    out.push(`  ${consensus.agreement} — drafted by ${drafter}`);
  }

  // Stated first, because it is the strongest thing known about the answer.
  if (blindTo) {
    out.push(
      `  No member could read ${blindTo} — this is general knowledge, not read from the app`,
    );
  }

  const unsure = unverifiedBy(answers);
  if (unsure.length) {
    out.push(
      `  ${unsure.join(' and ')} said they could not check this, so treat it as a best guess`,
    );
  }

  for (const objection of consensus.objections) {
    out.push(
      objection.revision
        ? `  ${objection.member} would have said: ${objection.revision}`
        : `  ${objection.member} did not agree, and gave no wording of its own`,
    );
  }

  out.push(`  ${MEMBER_DETAIL_HEADING}`);
  for (const answer of answers) {
    out.push(`    ${answer.member} · ${headlineOf(answer, question)}`);
    for (const line of memberLines(answer, question)) {
      out.push(`      ${line}`);
    }
  }

  return out.join('\n');
}
