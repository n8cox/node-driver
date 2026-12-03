/**
 * A member's reply as outline lines.
 *
 * Shared by every member type. Two copies of this used to drift, and both had
 * the same two faults found by reading a real answer in the app:
 *   • a list marker on its own line ("I.", "II.") became a line with no words
 *   • replies were cut at 12 or 14 lines with nothing to say so, so the end of
 *     a long answer disappeared without a trace
 */
export const REPLY_LINE_CAP = 40;

const MARKER = /^(\s*)(?:[-*+•]|\d+[.)]|[ivxlcdm]+[.)]|[a-z][.)])\s+/i;
const BARE_MARKER = /^\s*(?:[-*+•]|\d+[.)]|[ivxlcdm]+[.)]|[a-z][.)]|#{1,6})\s*$/i;

export function replyLines(text: string, cap = REPLY_LINE_CAP): string[] {
  const lines = text
    .split('\n')
    .filter((l) => l.trim() !== '' && !BARE_MARKER.test(l))
    // The node's own bullet carries the list marker; markdown emphasis and
    // heading hashes are presentation an outline line cannot show.
    .map((l) => l.replace(/^(\s*)#{1,6}\s+/, '$1').replace(MARKER, '$1').replace(/\*\*(.+?)\*\*/g, '$1'))
    .filter((l) => l.trim() !== '');
  if (lines.length <= cap) return lines;
  const more = lines.length - (cap - 1);
  return [...lines.slice(0, cap - 1), `… ${more} more line${more === 1 ? '' : 's'} not shown`];
}
