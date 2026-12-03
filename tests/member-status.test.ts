import { describe, expect, it } from 'vitest';
import { clearBlocked, markBlocked } from '@/agent/memberStatus';
import type { MemberStatus } from '@/adapters/CliMemberAgent';

const roster = (): MemberStatus[] => [
  { id: 'claude', label: 'Claude', state: 'ready', detail: '' },
  { id: 'grok', label: 'Grok', state: 'ready', detail: '' },
  { id: 'bot', label: 'Grok Bot', state: 'present', detail: 'Cloud Agent worker' },
];

describe('what a failed call does to the roster', () => {
  it('marks only the member that failed', () => {
    const after = markBlocked(roster(), 'Claude', 'timed out');
    expect(after.find((m) => m.label === 'Claude')?.state).toBe('blocked');
    expect(after.find((m) => m.label === 'Grok')?.state).toBe('ready');
  });

  it('keeps the reason short enough to read in a tray', () => {
    const after = markBlocked(roster(), 'Claude', 'x'.repeat(400));
    expect(after.find((m) => m.label === 'Claude')?.detail?.length).toBeLessThanOrEqual(120);
  });
});

describe('what a successful call does to it', () => {
  it('clears a blocked mark, because a member that answered is not blocked', () => {
    // Observed for real: Claude drafted the answer on screen while the roster
    // showed ✗ beside it, and the stated reason was a WARNING — "no stdin data
    // received in 3s" — not a failure at all. Nothing ever cleared the mark.
    const blocked = markBlocked(roster(), 'Claude', 'no stdin data received in 3s');
    const after = clearBlocked(blocked, 'Claude');
    expect(after.find((m) => m.label === 'Claude')?.state).toBe('ready');
    expect(after.find((m) => m.label === 'Claude')?.detail).toBe('answered just now');
  });

  it('does not promote a member that was never blocked', () => {
    // A present member has not become askable because something else worked.
    const after = clearBlocked(roster(), 'Grok Bot');
    expect(after.find((m) => m.label === 'Grok Bot')?.state).toBe('present');
  });

  it('leaves a ready member exactly as it was', () => {
    const before = roster();
    const after = clearBlocked(before, 'Grok');
    expect(after.find((m) => m.label === 'Grok')).toEqual(before.find((m) => m.label === 'Grok'));
  });

  it('touches nobody else', () => {
    const blocked = markBlocked(roster(), 'Claude', 'boom');
    const after = clearBlocked(blocked, 'Claude');
    expect(after.find((m) => m.label === 'Grok')?.state).toBe('ready');
    expect(after.find((m) => m.label === 'Grok Bot')?.state).toBe('present');
  });
});
