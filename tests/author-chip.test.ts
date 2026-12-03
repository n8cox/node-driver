import { describe, expect, it } from 'vitest';
import { authorChip } from '@/lib/authorChip';

/**
 * The chips on the right show which model wrote which line. Chips for the
 * script's own headings or an agent's notes must not look like more models.
 */
describe('the author chip', () => {
  it('shows the models as voices, by name', () => {
    expect(authorChip('Claude')).toEqual({ label: 'Claude', kind: 'voice' });
    expect(authorChip('Grok')).toEqual({ label: 'Grok', kind: 'voice' });
    expect(authorChip('llama3.2:3b')).toEqual({ label: 'llama3.2:3b', kind: 'voice' });
  });

  it("shows no author on the script's own headings and tallies", () => {
    expect(authorChip('Node Driver')).toEqual({ label: null, kind: 'none' });
  });

  it('says what the other writers are, and does not style them as voices', () => {
    expect(authorChip('verify')).toEqual({ label: 'tests', kind: 'tests' });
    expect(authorChip('notes')).toEqual({ label: 'notes', kind: 'notes' });
    expect(authorChip('agent')).toEqual({ label: 'notes', kind: 'notes' });
    expect(authorChip('operator')).toEqual({ label: 'you', kind: 'voice' });
  });
});

describe('the ensemble itself', () => {
  it('is a voice, never dimmed as notes', () => {
    expect(authorChip('Ensemble')).toEqual({ label: 'Ensemble', kind: 'voice' });
  });
});
