import { describe, expect, it, vi } from 'vitest';
import { EnsembleOfModels } from '@/adapters/EnsembleOfModels';

/**
 * The plain gesture must ask the member the roster puts first.
 *
 * A user typed a question into a node, and `house-model` answered — a nickname
 * for the same 3B already listed as `llama3.2`, folded out of the roster so it
 * could not even be seen. The header said "asks Claude". The interface named one
 * member and a different one replied, which makes every answer in the outline
 * untrustworthy: you cannot tell who said it.
 */
describe('a question with no member named', () => {
  const ensembleWithOrder = (labels: string[]) => {
    const ensemble = new EnsembleOfModels([]);
    // Stand in for discovery: the map's insertion order is the order the model
    // server replied in, which is exactly what used to decide this.
    const asked: string[] = [];
    const http = new Map(
      labels.map((label) => [
        label,
        { label, askModel: async () => { asked.push(label); return { lines: [label], model: label }; } },
      ]),
    );
    Object.assign(ensemble as unknown as Record<string, unknown>, {
      http,
      cli: new Map(),
      discovery: Promise.resolve(),
    });
    return { ensemble, asked };
  };

  it('asks whoever availableModels() ranks first, not whoever was discovered first', async () => {
    const { ensemble, asked } = ensembleWithOrder(['house-model', 'llama3.2']);
    vi.spyOn(ensemble, 'availableModels').mockResolvedValue(['llama3.2']);

    await ensemble.askModel({ nodeId: 'n1', prompt: 'hello', context: [] });

    expect(asked).toEqual(['llama3.2']);
  });

  it('never answers from a member the roster folded away', async () => {
    const { ensemble, asked } = ensembleWithOrder(['house-model', 'llama3.2']);
    vi.spyOn(ensemble, 'availableModels').mockResolvedValue(['llama3.2']);

    await ensemble.askModel({ nodeId: 'n1', prompt: 'hello', context: [] });

    expect(asked).not.toContain('house-model');
  });

  it('says so rather than picking someone when nothing can answer', async () => {
    const { ensemble } = ensembleWithOrder(['house-model']);
    vi.spyOn(ensemble, 'availableModels').mockResolvedValue([]);

    await expect(ensemble.askModel({ nodeId: 'n1', prompt: 'hello', context: [] })).rejects.toThrow();
  });
});
