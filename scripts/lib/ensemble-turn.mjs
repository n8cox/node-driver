/**
 * ONE TURN OF AN ENSEMBLE EXCHANGE, READ INTO THE OUTLINE'S SHAPE.
 *
 * Pure: text in, structure out. The build script (scripts/ensemble-build.mjs)
 * does the calling; this only reads what came back, so it can be tested
 * without a model.
 *
 * Every member is asked to open with `HEADLINE:` and follow with an indented
 * outline. Models do not always comply — they add markdown, bullets, bold, a
 * preamble — so everything here is forgiving about the wrapping and strict
 * about the content: a turn whose headline cannot be found still lands, under
 * its first real line, rather than being dropped.
 */

const DIRECTIVE = /^\s*(HEADLINE|VERDICT|SLICE\s*\d*)\s*:/i;

/** Per-point markers: a finding's weight, a reply's answer, a closing's gap. */
// A qualifier between the tag and the colon is allowed: run 2's only closing
// dispute was written "DISPUTE (implicit): …" and counted as zero.
const STANCE = /^(FIXED|DISAGREE|ACCEPT|HOLD|MUST|NOTE|GAP|DISPUTE|RETRACT|NONE|BELIEVE|DOUBT)\s*(?:\([^)]*\))?\s*:\s*(.+)$/i;

/**
 * "GAP: none found" is the absence of a gap, and was counted as one — the run 2
 * tally said Claude listed 1 gap when Claude had claimed the brief fully met.
 */
export const isNone = (text) => /^(none|no gaps?|nothing|n\/a)\b/i.test(String(text).trim());
/** Kept for callers written before the rule applied to every tag. */
export const isNoneGap = isNone;

/**
 * An answer written with the finding's own tag in front — "NOTE fixed: …",
 * "MUST disagree: …". Run 3's slice-4 reply answered all seven findings, four
 * of them this way, and the tally reported "3 answers to 7 findings".
 */
function normaliseAnswer(bare) {
  return bare.replace(/^(?:MUST|NOTE)\s+(fixed|disagreed?|declined?)\s*(\([^)]*\))?\s*:/i, (_, word) =>
    /^fix/i.test(word) ? 'FIXED:' : 'DISAGREE:',
  );
}

/** Formatting that is not content: fences, emphasis, heading marks. */
function unwrap(line) {
  return line
    .replace(/`([^`]*)`/g, '$1')
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/__([^_]+)__/g, '$1')
    .replace(/^(\s*)#{1,6}\s+/, '$1')
    .replace(/\s+$/, '');
}

/** Leading list markers, kept as indentation rather than as text. */
function stripMarker(line) {
  return line.replace(/^(\s*)(?:[-*+•]|\d+[.)])\s+/, '$1');
}

/** Depths from leading spaces, clamped so a level can never be skipped. */
export function toDepths(rows) {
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

/**
 * Read a member's reply.
 *
 * @returns {{
 *   headline: string,
 *   shaped: boolean,
 *   body: { depth: number, text: string }[],
 *   verdict: 'APPROVE' | 'CHANGES' | null,
 *   slices: { title: string, done: string }[],
 *   stances: { stance: string, text: string }[],
 * }}
 */
export function parseTurn(raw, { maxBody = 40 } = {}) {
  const text = String(raw ?? '')
    .replace(/\r\n?/g, '\n')
    // A fenced block is never the headline, but its lines may be the outline
    // the member was asked for, so the fence marks go and the lines stay.
    .replace(/^\s*```[\w-]*\s*$/gm, '');

  const lines = text.split('\n').map(unwrap).filter((l) => l.trim() !== '');

  let headline = '';
  let verdict = null;
  const slices = [];
  const stances = [];
  const rest = [];

  for (const line of lines) {
    const bare = stripMarker(line).trim();
    const h = /^HEADLINE\s*:\s*(.+)$/i.exec(bare);
    if (h && !headline) {
      headline = h[1].trim();
      continue;
    }
    const v = /^VERDICT\s*:\s*(APPROVE|CHANGES)\b/i.exec(bare);
    if (v) {
      verdict ??= v[1].toUpperCase();
      continue;
    }
    const s = /^SLICE\s*\d*\s*:\s*(.+?)\s*::\s*(.+)$/i.exec(bare);
    if (s) {
      slices.push({ title: s[1].trim(), done: s[2].trim() });
      continue;
    }
    const st = STANCE.exec(normaliseAnswer(bare));
    if (st) stances.push({ stance: st[1].toUpperCase(), text: st[2].trim() });
    if (DIRECTIVE.test(bare)) continue;
    rest.push(stripMarker(line));
  }

  // No HEADLINE line: the first real line stands in, so the turn is never lost.
  // But it is FLAGGED: run 1's first review was one line — "I need approval to
  // run npm install… May I proceed?" — and, standing in as a headline, it read
  // exactly like a review. A reply that ignored the shape is a different thing
  // from a reply, and the caller has to be able to tell.
  const shaped = headline !== '';
  if (!headline) headline = (rest.shift() ?? '').trim() || '(no reply text)';

  return {
    headline,
    shaped,
    body: toDepths(rest).slice(0, maxBody),
    verdict,
    slices,
    stances,
  };
}

/** The last lines of a command's output — what a reader needs from a failure. */
export function tail(text, n = 25) {
  return String(text ?? '')
    .replace(/\x1b\[[0-9;]*m/g, '')
    .split('\n')
    .map((l) => l.replace(/\s+$/, ''))
    .filter((l) => l.trim() !== '')
    .slice(-n);
}

const STOP = new Set('a an the is are was be it its this that of to in on at for with and or but not no so as by from only never page test tests'.split(' '));
const words = (t) =>
  new Set(String(t).toLowerCase().replace(/[^a-z0-9 ]+/g, ' ').split(/\s+/).filter((w) => w.length > 2 && !STOP.has(w)));

/** How much two statements are about the same thing: shared words over the smaller set. */
export function overlap(a, b) {
  const A = words(a);
  const B = words(b);
  if (!A.size || !B.size) return 0;
  let shared = 0;
  for (const w of A) if (B.has(w)) shared += 1;
  return shared / Math.min(A.size, B.size);
}

/**
 * The requirement a gap or answer names, before its evidence.
 *
 * Members are asked for "<requirement> — <evidence>". Run 5: Grok disputed
 * Claude's only gap with the requirement copied word for word, but the two
 * bodies of evidence differed, the whole-line overlap came to 0.38, and the
 * dispute was reported as "never answered".
 */
export const requirementOf = (t) => String(t).split(/\s+[—–-]\s+|\.\s|:\s/)[0];

/** How closely two lines are about the same requirement. */
export const sameness = (a, b) => Math.max(overlap(a, b), overlap(requirementOf(a), requirementOf(b)));

/** Index of the gap this line is about, or -1. */
export function matchGap(text, gaps, threshold = 0.4) {
  let best = -1;
  let bestScore = threshold;
  gaps.forEach((g, i) => {
    const score = sameness(text, g);
    if (score >= bestScore) {
      best = i;
      bestScore = score;
    }
  });
  return best;
}

/**
 * Reconcile the two closing gap lists and the two cross-examinations into ONE
 * list of gaps, each with who raised it and where it stands.
 *
 * Run 4 credited gaps by who typed an ACCEPT line: Grok, cross-examining a
 * Claude who had found nothing, restated its own three gaps as ACCEPT lines,
 * and the Outcome reported six gaps — three of them "raised by Claude", who had
 * raised none. Here a gap exists only because a member LISTED it; the other
 * member's ACCEPT or DISPUTE counts only if it matches one of those gaps; and a
 * gap both members listed is one gap, raised by both.
 *
 * @param {{ Claude: string[], Grok: string[] }} lists  each member's own GAP texts
 * @param {{ Claude: {stance:string,text:string}[], Grok: {stance:string,text:string}[] }} answers
 *        each member's cross-examination stances (about the OTHER member's list)
 */
export function reconcileGaps(lists, answers) {
  const gaps = [];
  for (const [raiser, texts] of Object.entries(lists)) {
    for (const text of texts) {
      // Merge only ACROSS members: a member's own list is taken as it wrote it,
      // and two of its gaps sharing a few words are still two gaps.
      const same = gaps.findIndex((g) => !g.raisedBy.includes(raiser) && sameness(g.text, text) >= 0.6);
      if (same >= 0 && !gaps[same].raisedBy.includes(raiser)) gaps[same].raisedBy.push(raiser);
      else if (same < 0) gaps.push({ text, raisedBy: [raiser], acceptedBy: [], disputedBy: [] });
    }
  }
  for (const [examiner, stances] of Object.entries(answers)) {
    // An examiner's answers are about the OTHER member's gaps only.
    const theirs = gaps.map((g, i) => ({ g, i })).filter(({ g }) => g.raisedBy.some((r) => r !== examiner));
    for (const st of stances) {
      if (st.stance !== 'ACCEPT' && st.stance !== 'DISPUTE') continue;
      const k = matchGap(st.text, theirs.map(({ g }) => g.text));
      if (k < 0) continue;
      const g = theirs[k].g;
      (st.stance === 'ACCEPT' ? g.acceptedBy : g.disputedBy).push(examiner);
    }
  }
  for (const g of gaps) {
    g.status =
      g.raisedBy.length > 1 || g.acceptedBy.length ? 'agreed' : g.disputedBy.length ? 'disputed' : 'unanswered';
  }
  return gaps;
}
