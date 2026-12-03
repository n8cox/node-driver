import { describe, expect, it } from 'vitest';
import { CliMemberAgent } from '@/adapters/CliMemberAgent';

/**
 * A member may READ the app it is asked about, and only read it.
 *
 * Asked "In Pulse Board, what happens if I click Clear all?", the ensemble
 * published "It deletes all cards without prompting." Clear all is
 * confirm-guarded and two acceptance criteria pin it, so that was simply false —
 * and nobody hedged, because nobody knew they were guessing. Members answered in
 * an empty directory, recalling what apps usually do.
 */
const bridgeWith = (calls: unknown[]) => {
  (globalThis as unknown as { nodeDriverDesktop?: unknown }).nodeDriverDesktop = {
    askCliMember: async (o: unknown) => {
      calls.push(o);
      return { ok: true, out: 'An answer.', error: null };
    },
    cliMemberStatus: async () => ({ id: 'claude', state: 'ready', detail: '' }),
    listPresenceMembers: async () => [],
  };
};

describe('reading the app a question is about', () => {
  it('passes the workspace through so the member can read it', async () => {
    const calls: unknown[] = [];
    bridgeWith(calls);
    const member = new CliMemberAgent('claude', 'Claude', 3);

    await member.askModel({
      nodeId: 'n1',
      prompt: 'In Pulse Board, what happens if I click Clear all?',
      context: [],
      readWorkspace: 'pulse-board',
    });

    expect((calls[0] as { readWorkspace?: string }).readWorkspace).toBe('pulse-board');
  });

  it('sends nothing when the question is not about an app', async () => {
    const calls: unknown[] = [];
    bridgeWith(calls);
    const member = new CliMemberAgent('claude', 'Claude', 3);

    await member.askModel({ nodeId: 'n1', prompt: 'What is the capital of France?', context: [] });

    // Undefined, not an empty string: the main process treats any value as a
    // workspace id to look up, and an unknown one is refused outright.
    expect((calls[0] as { readWorkspace?: string }).readWorkspace).toBeUndefined();
  });
});
