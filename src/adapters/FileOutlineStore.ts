import { applyDiff } from '@/outline/ops';
import type { Correlation, OutlineDiff, OutlineLine, OutlineSnapshot } from '@/types/outline';

interface OutlineBridge {
  onOutlineChanged?: (listener: () => void) => () => void;
  readOutline?: () => Promise<OutlineSnapshot | null>;
  writeOutline?: (s: OutlineSnapshot) => Promise<{ ok: boolean; error: string | null }>;
  outlinePath?: () => Promise<string>;
}

function bridge(): OutlineBridge | null {
  const b = (globalThis as { nodeDriverDesktop?: OutlineBridge }).nodeDriverDesktop;
  return b && typeof b.writeOutline === 'function' ? b : null;
}

export function hasOutlineStore(): boolean {
  return bridge() !== null;
}

/**
 * The outline, kept on disk.
 *
 * Writes are SERIALISED and always send the whole snapshot the store believes
 * in, never a diff applied to whatever happened to be on disk. Two edits landing
 * together used to be able to interleave a read and a write and lose one; a
 * queue of one makes the last write win deterministically instead of by luck.
 */
export class FileOutlineStore {
  private snapshot: OutlineSnapshot | null = null;
  private queue: Promise<unknown> = Promise.resolve();

  constructor(private readonly seed: OutlineLine[] = []) {}

  async getOutline(): Promise<OutlineSnapshot> {
    // ALWAYS re-read. Trusting a cached snapshot would silently overwrite
    // whatever another writer put in the file since we last looked.
    const b = bridge();
    const stored = b?.readOutline ? await b.readOutline() : null;
    if (stored?.lines?.length) {
      this.snapshot = stored;
    } else if (!this.snapshot) {
      this.snapshot = { rev: 1, lines: [...this.seed], correlations: [] };
      await this.persist();
    }
    return {
      rev: this.snapshot.rev,
      lines: this.snapshot.lines.map((l) => ({ ...l })),
      correlations: this.snapshot.correlations.map((c: Correlation) => ({ ...c })),
    };
  }

  async applyOutlineDiff(diff: OutlineDiff): Promise<{ rev: number }> {
    await this.getOutline();
    const next = {
      ...this.snapshot!,
      rev: this.snapshot!.rev + 1,
      lines: applyDiff(this.snapshot!.lines, diff),
    };
    this.snapshot = next;
    await this.persist();
    return { rev: next.rev };
  }

  private persist(): Promise<unknown> {
    const b = bridge();
    if (!b?.writeOutline || !this.snapshot) return Promise.resolve();
    // Chained, so writes cannot overlap.
    this.queue = this.queue.then(() => b.writeOutline!(this.snapshot!)).catch(() => {});
    return this.queue;
  }

  /** Notify when the file changes underneath us. */
  onChanged(listener: () => void): () => void {
    return bridge()?.onOutlineChanged?.(listener) ?? (() => {});
  }

  async path(): Promise<string> {
    return (await bridge()?.outlinePath?.()) ?? '(in memory)';
  }
}
