/**
 * WORK — a node dispatched as a change to a repository, not a question.
 *
 * The shape of the loop, and the reason it is three steps rather than one:
 *   1. the member edits, with file tools and no shell
 *   2. the app reads what actually changed on disk
 *   3. the app runs the workspace's OWN fixed verification
 *
 * A member that could both make the change and choose the proof would be
 * grading its own homework, which is the failure this whole app keeps finding.
 * So the member never runs the check, and the check never moves.
 */
export interface Workspace {
  id: string;
  label: string;
  path: string;
  /** The fixed command that decides whether the work is good. */
  verify: string;
  exists: boolean;
}

export interface WorkResult {
  /** What the member said it did. */
  summary: string[];
  /** What actually changed on disk — porcelain status and a diffstat. */
  changes: string[];
  /** Whether the workspace's own verification passed, and its tail. */
  verified: boolean;
  verifyOutput: string[];
  /** Set when the member could not run at all. */
  error?: string;
}

interface WorkBridge {
  listWorkspaces?: () => Promise<Workspace[]>;
  runWork?: (o: { memberId: string; workspaceId: string; prompt: string }) => Promise<{
    ok: boolean;
    out: string;
    error: string | null;
  }>;
  workChanges?: (id: string) => Promise<{ ok: boolean; out: string; error: string | null }>;
  verifyWork?: (id: string) => Promise<{ ok: boolean; out: string; error: string | null }>;
}

function bridge(): WorkBridge | null {
  const b = (globalThis as { nodeDriverDesktop?: WorkBridge }).nodeDriverDesktop;
  return b && typeof b.runWork === 'function' ? b : null;
}

export function canDoWork(): boolean {
  return bridge() !== null;
}

export async function listWorkspaces(): Promise<Workspace[]> {
  const b = bridge();
  if (!b?.listWorkspaces) return [];
  try {
    return await b.listWorkspaces();
  } catch {
    return [];
  }
}

const lines = (text: string, cap = 40): string[] =>
  text
    .split('\n')
    .map((l) => l.replace(/^(\s*)(?:[-*+•]|\d+[.)])\s+/, '$1'))
    .filter((l) => l.trim() !== '')
    .slice(0, cap);

/** Run one task: edit, then read the disk, then run the fixed check. */
export async function runWork(
  memberId: string,
  workspaceId: string,
  prompt: string,
): Promise<WorkResult> {
  const b = bridge();
  if (!b?.runWork) {
    return { summary: [], changes: [], verified: false, verifyOutput: [], error: 'no work bridge' };
  }

  const ran = await b.runWork({ memberId, workspaceId, prompt });
  if (!ran.ok && !ran.out) {
    return {
      summary: [],
      changes: [],
      verified: false,
      verifyOutput: [],
      error: ran.error ?? 'the member could not run',
    };
  }

  // Read the disk BEFORE the verification, so the record shows what was changed
  // even when the change turns out to be wrong.
  const changed = (await b.workChanges?.(workspaceId)) ?? { ok: false, out: '', error: null };
  const verified = (await b.verifyWork?.(workspaceId)) ?? { ok: false, out: '', error: null };

  return {
    summary: lines(ran.out),
    changes: changed.out ? lines(changed.out, 25) : ['(no files changed)'],
    verified: verified.ok,
    verifyOutput: lines(verified.out || verified.error || '(no output)', 14),
  };
}
