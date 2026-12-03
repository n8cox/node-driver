import type { MemberStatus } from '@/adapters/CliMemberAgent';

/**
 * What a call's outcome does to the roster.
 *
 * A failure marked a member blocked and NOTHING ever cleared it, so one bad call
 * left a ✗ beside a member that was working. Observed for real: Claude drafted
 * the answer on screen while the roster showed it blocked — and the stated
 * reason was a WARNING, "no stdin data received in 3s", not a failure at all.
 *
 * The roster was lying in the opposite direction to the green dots it had been
 * lying with earlier. Both are the same fault: a status more certain than the
 * evidence under it.
 */
export function markBlocked(
  statuses: readonly MemberStatus[],
  label: string,
  reason: string,
): MemberStatus[] {
  return statuses.map((st) =>
    st.label === label ? { ...st, state: 'blocked' as const, detail: reason.slice(0, 120) } : st,
  );
}

/**
 * A member that just ANSWERED is not blocked, whatever an earlier call said.
 *
 * Only a blocked member is touched: a `present` member has not become askable by
 * something else succeeding, and re-marking a ready member would churn the
 * roster for nothing.
 */
export function clearBlocked(
  statuses: readonly MemberStatus[],
  label: string,
): MemberStatus[] {
  return statuses.map((st) =>
    st.label === label && st.state === 'blocked'
      ? { ...st, state: 'ready' as const, detail: 'answered just now' }
      : st,
  );
}
