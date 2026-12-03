import { describe, expect, it } from 'vitest';
import { replyLines } from '@/agent/replyLines';

describe('a member reply as outline lines', () => {
  it('drops a list marker that stands alone, and strips markers from the rest', () => {
    const text = 'Check these:\nI.\nIs the market growing?\nII.\n- Are parts sourced?\n2) **Shipping** ready?';
    expect(replyLines(text)).toEqual([
      'Check these:',
      'Is the market growing?',
      'Are parts sourced?',
      'Shipping ready?',
    ]);
  });

  it('says when it shortens an answer instead of cutting it silently', () => {
    const text = Array.from({ length: 50 }, (_, i) => `line ${i + 1}`).join('\n');
    const out = replyLines(text);
    expect(out).toHaveLength(40);
    expect(out[39]).toBe('… 11 more lines not shown');
  });

  it('keeps an ordinary sentence that starts with a word like "I"', () => {
    expect(replyLines('I think so.')).toEqual(['I think so.']);
  });
});
