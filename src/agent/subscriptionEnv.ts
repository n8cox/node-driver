/**
 * Environment variables that switch a subscription CLI to METERED BILLING.
 *
 * The rule: never spend money per call. Only use subscriptions.
 *
 * Every member of this ensemble runs on an account the user already pays a flat
 * fee for — the Claude Code CLI, the Cursor CLI — or on their own machine. The one way
 * that turns into a bill is a CLI finding an API key in its environment and
 * using it instead. Members used to inherit `process.env` whole, so a shell
 * profile, a parent process, or a different launcher could switch billing on and
 * nothing in the app would say so.
 *
 * The Electron main process keeps a plain-JS copy at electron/subscription-env.mjs
 * because it cannot import TypeScript; a test asserts the two lists agree, so
 * the copy cannot drift.
 */
export const METERED_CREDENTIALS = [
  'ANTHROPIC_API_KEY',
  'ANTHROPIC_AUTH_TOKEN',
  'ANTHROPIC_BASE_URL',
  'OPENAI_API_KEY',
  'OPENAI_BASE_URL',
  'XAI_API_KEY',
  'GEMINI_API_KEY',
  'GOOGLE_API_KEY',
  'AWS_BEARER_TOKEN_BEDROCK',
  'CLAUDE_CODE_USE_BEDROCK',
  'CLAUDE_CODE_USE_VERTEX',
  // The Cursor CLI falls back to a key in scope even after a clean login, and
  // bills the API pool instead of the plan. grok-login strips it for the same
  // reason; the members did not.
  'CURSOR_API_KEY',
  'CURSOR_API_ENDPOINT',
] as const;

/** The environment a member gets: this one, minus anything that bills. */
export function subscriptionOnlyEnv(
  source: Record<string, string | undefined> = {},
): Record<string, string | undefined> {
  const env = { ...source };
  for (const name of METERED_CREDENTIALS) delete env[name];
  return env;
}
