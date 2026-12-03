import { afterEach, describe, expect, it } from 'vitest';
import { discoverPresenceMembers } from '@/adapters/CliMemberAgent';

/**
 * A presence member is RUNNING and CANNOT BE ASKED.
 *
 * It used to be reported as 'ready' — the same word as Claude and Grok — so the
 * roster showed five green dots when three could answer, one could draw, and
 * Grok Bot could do nothing on request at all: askModel throws "is a presence,
 * not a callable member".
 *
 * This test exercises the ADAPTER, not the tray. A first attempt passed
 * state:'present' straight into the component as a prop, so reverting the
 * adapter left it green — a test that could not fail about the very line it was
 * written for.
 */
const withBridge = async (running: boolean) => {
  (globalThis as unknown as { nodeDriverDesktop?: unknown }).nodeDriverDesktop = {
    // bridge() only accepts an object that also exposes askCliMember, so the
    // stub has to look like the real bridge rather than only the part used here.
    askCliMember: async () => ({ ok: true, out: '', error: null }),
    listPresenceMembers: async () => [
      { id: 'grok-bot', label: 'Grok Bot', role: 'Cloud Agent worker', running, note: 'runs a worker' },
    ],
  };
  return discoverPresenceMembers();
};

afterEach(() => {
  delete (globalThis as unknown as { nodeDriverDesktop?: unknown }).nodeDriverDesktop;
});

describe('discoverPresenceMembers', () => {
  it('reports a running presence member as present, never as ready', async () => {
    const [member] = await withBridge(true);
    expect(member.state).toBe('present');
    expect(member.state).not.toBe('ready');
  });

  it('reports one that is not running as blocked, and says so', async () => {
    const [member] = await withBridge(false);
    expect(member.state).toBe('blocked');
    expect(member.detail).toMatch(/not running/);
  });

  it('never claims a presence member can chat', async () => {
    // The capability list is what the roster reads to decide who gets asked.
    const [member] = await withBridge(true);
    expect(member.capabilities ?? []).not.toContain('chat');
  });
});
