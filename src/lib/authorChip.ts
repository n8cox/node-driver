import { ENSEMBLE_NAME } from '@/lib/ensembleName';

/**
 * What the chip at the right of an outline line says about who wrote it.
 *
 * Every line carries an author, and the chip used to print it raw. Beside
 * "Claude" and "Grok" that put "Node Driver", "verify" and "notes" — and a
 * reader of a night of Claude-and-Grok exchanges could fairly ask what those
 * were. They are not voices: the first is the build script's own scaffolding
 * (headings, tallies, commit notes), the second a test run, the third notes
 * from an agent working outside the ensemble. Printed in the
 * same style as the models, they read as three more participants.
 *
 * So the chip says what the author IS, and only a voice is shown as one:
 *
 *   voice  — a model or a person taking part (Claude, Grok, a local model, you)
 *   tests  — a command's result, not an opinion
 *   notes  — an agent's notes about the work, dimmed (VITE_NOTES_AUTHORS adds names)
 *   (none) — the script's own structure: a heading needs no author
 */
export type ChipKind = 'voice' | 'tests' | 'notes' | 'none';

export interface Chip {
  label: string | null;
  kind: ChipKind;
}

const STRUCTURE = new Set(['node driver']);
const TESTS = new Set(['verify']);
const NOTES = new Set([
  'notes',
  'agent',
  ...String(import.meta.env.VITE_NOTES_AUTHORS ?? '')
    .split(',')
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean),
]);

export function authorChip(author: string | undefined): Chip {
  const raw = String(author ?? '').trim();
  const key = raw.toLowerCase();
  if (!raw || STRUCTURE.has(key)) return { label: null, kind: 'none' };
  if (TESTS.has(key)) return { label: 'tests', kind: 'tests' };
  // The ensemble's own answers are a voice. Checked before NOTES: when the
  // ensemble and the notes shared a name, every answer was dimmed as "notes".
  if (key === ENSEMBLE_NAME.toLowerCase()) return { label: ENSEMBLE_NAME, kind: 'voice' };
  if (NOTES.has(key)) return { label: 'notes', kind: 'notes' };
  // The operator's own lines are theirs; "operator" is a role name, not a person.
  if (key === 'operator') return { label: 'you', kind: 'voice' };
  return { label: raw, kind: 'voice' };
}
