import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { METERED_CREDENTIALS, subscriptionOnlyEnv } from '@/agent/subscriptionEnv';

/**
 * The rule: never spend money per call. Only use subscriptions.
 *
 * Every member in this ensemble runs on an account he already pays a flat fee
 * for, or on his own machine. The one way that turns into a bill is a CLI
 * finding an API key in its environment and using it instead. The members used
 * to inherit `process.env` whole, so a shell profile, a parent process, or a
 * different launcher could switch billing on and nothing would say so.
 */
describe('what a member is allowed to inherit', () => {
  it('drops every credential that would bill per token', () => {
    const env = subscriptionOnlyEnv({
      ANTHROPIC_API_KEY: 'sk-should-not-travel',
      ANTHROPIC_AUTH_TOKEN: 'should-not-travel',
      ANTHROPIC_BASE_URL: 'https://api.anthropic.com',
      OPENAI_API_KEY: 'sk-should-not-travel',
      XAI_API_KEY: 'should-not-travel',
      CURSOR_API_KEY: 'should-not-travel',
      PATH: '/usr/bin',
    });

    // Grok's CLI prefers a key in scope over the logged-in plan.
    expect(env.CURSOR_API_KEY).toBeUndefined();

    expect(env.ANTHROPIC_API_KEY).toBeUndefined();
    expect(env.ANTHROPIC_AUTH_TOKEN).toBeUndefined();
    expect(env.ANTHROPIC_BASE_URL).toBeUndefined();
    expect(env.OPENAI_API_KEY).toBeUndefined();
    expect(env.XAI_API_KEY).toBeUndefined();
  });

  it('drops the switches that redirect a CLI onto a metered platform', () => {
    const env = subscriptionOnlyEnv({
      CLAUDE_CODE_USE_BEDROCK: '1',
      CLAUDE_CODE_USE_VERTEX: '1',
      AWS_BEARER_TOKEN_BEDROCK: 'token',
    });

    expect(env.CLAUDE_CODE_USE_BEDROCK).toBeUndefined();
    expect(env.CLAUDE_CODE_USE_VERTEX).toBeUndefined();
    expect(env.AWS_BEARER_TOKEN_BEDROCK).toBeUndefined();
  });

  it('keeps everything a CLI needs to actually run', () => {
    const env = subscriptionOnlyEnv({ PATH: '/usr/bin', HOME: '/Users/someone', LANG: 'en_US.UTF-8' });

    expect(env.PATH).toBe('/usr/bin');
    expect(env.HOME).toBe('/Users/someone');
    expect(env.LANG).toBe('en_US.UTF-8');
  });

  it('does not mutate the environment it was given', () => {
    const source = { ANTHROPIC_API_KEY: 'sk-x', PATH: '/usr/bin' };
    subscriptionOnlyEnv(source);
    expect(source.ANTHROPIC_API_KEY).toBe('sk-x');
  });
});

describe('the Electron copy cannot drift from the source of truth', () => {
  it('lists exactly the same credentials', async () => {
    // The main process cannot import TypeScript, so it keeps a plain-JS copy.
    // Two lists that must agree and nothing checking them is how a credential
    // gets added in one place and keeps travelling from the other.
    // Read as TEXT rather than imported: a .mjs module has no types under this
    // tsconfig, and the point is to compare the two lists, not to run the copy.
    const source = readFileSync(
      path.resolve(process.cwd(), 'electron/subscription-env.mjs'),
      'utf8',
    );
    const copy = {
      METERED_CREDENTIALS: [...source.matchAll(/'([A-Z][A-Z0-9_]+)'/g)].map((m) => m[1]),
    };
    expect([...copy.METERED_CREDENTIALS].sort()).toEqual([...METERED_CREDENTIALS].sort());
  });
});
