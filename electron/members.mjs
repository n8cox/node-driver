import os from 'node:os';

/**
 * THE SUBSCRIPTION MEMBERS — one definition, shared by the app and the scripts.
 *
 * A WHITELIST, not a command runner: a caller names a member id and passes a
 * prompt, and this table decides what binary runs and with which flags. The
 * renderer can never choose the executable, so a compromised page cannot turn
 * this into arbitrary code execution on the machine.
 *
 * It lives in its own file because the ensemble build (scripts/ensemble-build.mjs)
 * drives the same two members from outside the app. Two copies of this table is
 * how Grok ended up able to answer and unable to work: the app's work table only
 * ever had a Claude row, so every build task went to Claude, and nearly every
 * node in the outline was written by one voice.
 *
 * These members bill a subscription rather than tokens, so they cannot report
 * usage — every reply from one is marked ESTIMATED and charged the member's
 * declared per-call cost. A subscription is not free, it is just not metered
 * per call, and the ledger must not pretend otherwise.
 */

/**
 * The model each member runs, PINNED.
 *
 * Grok used to be launched with no --model, so "Grok" meant whatever the Cursor
 * CLI's saved default happened to be. That default is Grok 4.7 today; it is one
 * menu click from being a different vendor, and the roster would still say
 * Grok. A member's name should be a fact about who answered.
 */
export const GROK_MODEL = process.env.NODE_DRIVER_GROK_MODEL ?? 'grok-4.7-medium';
/** Unset means the CLI's own default, which is how the app has always asked Claude. */
export const CLAUDE_MODEL = process.env.NODE_DRIVER_CLAUDE_MODEL ?? null;

const withModel = (model) => (model ? ['--model', model] : []);

/**
 * A Claude member starts CLEAN — none of the operator's own Claude Code setup.
 *
 * The CLI loads the user's settings by default, and on this machine those hold
 * eighteen hooks for a different project: a startup hook that injects ~380KB of
 * that project's context, a read-aloud hook, handoff writers, stop gates. Every
 * member call ran all of them. A member asked "what is your model?" answered by
 * flagging the injected context as a prompt injection — which is the correct
 * reading, and means the member was not answering the question it was asked.
 *
 * `project,local` drops the user settings (and with them the hooks); strict MCP
 * drops the user's connectors; the home CLAUDE.md is an ancestor of every
 * workspace under it and describes that other project, so it is excluded.
 * Probed: with these flags the member reports no hooks, memory or CLAUDE.md.
 *
 * NOT `--bare`: that also stops the CLI reading the stored login, which would
 * push it onto an API key — metered billing.
 */
export const CLAUDE_ISOLATION = [
  '--setting-sources', 'project,local',
  '--strict-mcp-config',
  '--settings', JSON.stringify({ claudeMdExcludes: [`${os.homedir()}/CLAUDE.md`] }),
];

/**
 * Set on every member process. The Cursor CLI also runs the operator's Claude
 * Code hooks and has no flag to stop it, so the hooks themselves must be able
 * to tell a member from the operator — this is how they can.
 */
export const MEMBER_ENV_FLAG = 'NODE_DRIVER_MEMBER';

export const CLI_MEMBERS = {
  claude: {
    label: 'Claude',
    bin: `${os.homedir()}/.local/bin/claude`,
    ask: (prompt, model = CLAUDE_MODEL) => ['-p', prompt, ...withModel(model), ...CLAUDE_ISOLATION],
    // Reading only. No Edit, no Write, no Bash — a member answering a question
    // has no business changing anything, and the work seam is where changes
    // happen with a verification behind them.
    readArgs: (prompt, model = CLAUDE_MODEL) => [
      '-p', prompt,
      ...withModel(model),
      ...CLAUDE_ISOLATION,
      '--permission-mode', 'acceptEdits',
      '--allowedTools', 'Read', 'Glob', 'Grep',
    ],
    // Edit tools plus npm, and nothing else on the shell. npm is there so a
    // member can install what it adds and run the suite while it works; the
    // verdict still comes from the caller's fixed verification afterwards.
    workArgs: (prompt, model = CLAUDE_MODEL) => [
      '-p', prompt,
      ...withModel(model),
      ...CLAUDE_ISOLATION,
      '--permission-mode', 'acceptEdits',
      '--allowedTools', 'Read', 'Edit', 'Write', 'Glob', 'Grep', 'Bash(npm:*)', 'Bash(npx:*)',
    ],
    // `--version` proves the binary runs; it does not prove there is quota.
    probe: ['--version'],
    centsPerCall: 3,
  },
  grok: {
    label: 'Grok',
    bin: `${os.homedir()}/.local/bin/cursor-agent`,
    // `--trust` only silences the workspace-trust prompt, which was blocking
    // every call. Deliberately NOT --force/--yolo.
    ask: (prompt, model = GROK_MODEL) => [
      '-p', prompt, ...withModel(model), '--output-format', 'text', '--trust',
    ],
    // `--mode ask` is the CLI's read-only mode: it explains, it does not edit.
    readArgs: (prompt, model = GROK_MODEL) => [
      '-p', prompt, ...withModel(model), '--output-format', 'text', '--trust', '--mode', 'ask',
    ],
    // The Cursor CLI cannot be given edit tools without a shell the way Claude
    // can: print mode "has access to all tools, including write and shell".
    // The sandbox is what bounds it. Probed both ways, with Grok
    // told to try: writing INTO ~/Developer from a workspace elsewhere was
    // refused by the write tool and by the shell ("operation not permitted").
    // /tmp is NOT confined — both routes wrote a file there. So the boundary is
    // "the workspace plus the system temp folder", which is what to assume.
    workArgs: (prompt, model = GROK_MODEL) => [
      '-p', prompt, ...withModel(model), '--output-format', 'text', '--trust', '--sandbox', 'enabled',
    ],
    probe: ['status'],
    centsPerCall: 2,
  },
};

/** The members that can change a repository — every member with work flags. */
export const WORK_ARGS = Object.fromEntries(
  Object.entries(CLI_MEMBERS)
    .filter(([, m]) => typeof m.workArgs === 'function')
    .map(([id, m]) => [id, m.workArgs]),
);
