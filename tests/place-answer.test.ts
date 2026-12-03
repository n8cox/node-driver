import { describe, expect, it } from 'vitest';
import { placeAnswer } from '@/agent/placeAnswer';
import type { OutlineLine } from '@/types/outline';

const line = (id: string, text: string, parentId: string | null = null): OutlineLine => ({
  id,
  parentId,
  order: 1,
  text,
  author: 'operator',
  collapsed: false,
  sent: false,
  ts: 1,
  status: 'note',
});

const clip = [
  { depth: 0, text: 'Ensemble · The board is fine.' },
  { depth: 1, text: 'all 2 other members approved this wording' },
];

describe('where an answer goes', () => {
  it('lands under the node that asked, when it is still there', () => {
    const lines = [line('q1', 'Is the board fine?')];
    const placed = placeAnswer({ lines, nodeId: 'q1', clip, author: 'Ensemble', question: 'Is the board fine?' });

    expect(placed.rehomed).toBe(false);
    expect(placed.diff.upsert.map((l) => l.text)).toContain('Ensemble · The board is fine.');
    expect(placed.diff.upsert.find((l) => l.text.startsWith('Ensemble · '))?.parentId).toBe('q1');
  });

  it('is NOT dropped when the node that asked has gone', () => {
    // The failure this exists for: insertClip returns an empty diff for a
    // missing anchor, and writing an empty diff is silent. Six calls, a good
    // answer, and nothing on screen.
    const lines = [line('other', 'Some other node')];
    const placed = placeAnswer({
      lines,
      nodeId: 'q1-deleted',
      clip,
      author: 'Ensemble',
      question: 'Is the board fine?',
    });

    expect(placed.rehomed).toBe(true);
    expect(placed.diff.upsert.length).toBeGreaterThan(0);
    expect(placed.diff.upsert.map((l) => l.text)).toContain('Ensemble · The board is fine.');
  });

  it('carries the question with it, so a rehomed answer is still attributable', () => {
    const lines = [line('other', 'Some other node')];
    const placed = placeAnswer({
      lines,
      nodeId: 'gone',
      clip,
      author: 'Ensemble',
      question: 'Is the board fine?',
    });

    expect(placed.diff.upsert.map((l) => l.text)).toContain(
      'Answering a node that is no longer here: Is the board fine?',
    );
  });

  it('keeps the answer nested under that heading rather than scattering it', () => {
    const lines = [line('other', 'Some other node')];
    const placed = placeAnswer({ lines, nodeId: 'gone', clip, author: 'Ensemble', question: 'Q?' });

    const heading = placed.diff.upsert.find((l) => l.text.startsWith('Answering a node'));
    const answer = placed.diff.upsert.find((l) => l.text.startsWith('Ensemble · '));
    expect(answer?.parentId).toBe(heading?.id);
  });

  it('does nothing rash when the outline is completely empty', () => {
    const placed = placeAnswer({ lines: [], nodeId: 'gone', clip, author: 'Ensemble', question: 'Q?' });
    expect(placed.rehomed).toBe(false);
    expect(placed.diff.upsert).toHaveLength(0);
  });
});
