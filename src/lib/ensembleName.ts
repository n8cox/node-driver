/**
 * What the ensemble calls itself when it answers.
 *
 * Answers arrive headed "<name> · …" because the ensemble speaks as one voice,
 * not as whichever member drafted. The name is the operator's to choose; a
 * fresh install says plainly what is talking: the ensemble.
 */
export const ENSEMBLE_NAME: string =
  String(import.meta.env.VITE_ENSEMBLE_NAME ?? '').trim() || 'Ensemble';
