import { insertClip, type ClippedLine } from '@/outline/ops';
import type { OutlineDiff, OutlineLine } from '@/types/outline';

export interface Placement {
  diff: OutlineDiff & { firstId: string | null };
  /** True when the node that asked was gone and the answer was rehomed. */
  rehomed: boolean;
}

/**
 * Put an answer where it belongs — or, if that place is gone, somewhere it can
 * still be read.
 *
 * insertClip returns an EMPTY diff when its anchor is missing, and writing an
 * empty diff is silent. So a round could spend six calls on three members,
 * produce a good answer, and leave nothing on screen and nothing in the notice.
 * That was observed once and could not be explained at the time.
 *
 * An answer that cost six calls must never vanish. If the node that asked has
 * gone, the answer goes to the top of the outline carrying its question with it,
 * so it is still attributable to something.
 */
export function placeAnswer(options: {
  lines: readonly OutlineLine[];
  nodeId: string;
  clip: ClippedLine[];
  author: string;
  question: string;
}): Placement {
  const { lines, nodeId, clip, author, question } = options;

  const direct = insertClip(lines, nodeId, clip, { author }, { asChild: true });
  if (direct.upsert.length > 0) return { diff: direct, rehomed: false };

  const anchor = lines[0];
  if (!anchor) return { diff: direct, rehomed: false };

  return {
    diff: insertClip(
      lines,
      anchor.id,
      [
        { depth: 0, text: `Answering a node that is no longer here: ${question}` },
        ...clip.map((l) => ({ ...l, depth: l.depth + 1 })),
      ],
      { author },
      { asChild: false },
    ),
    rehomed: true,
  };
}
