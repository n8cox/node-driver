import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { OutlineCanvas } from '@/components/OutlineCanvas';
import { useAgent } from '@/hooks/useAgent';
import { useOutline } from '@/hooks/useOutline';
import { SampleAdapter } from '@/adapters/SampleAdapter';
import type { EnsembleAdapter } from '@/adapters/EnsembleAdapter';
import type { AgentRequest } from '@/agent/types';
import type { Budget } from '@/agent/budget';

afterEach(() => {
  cleanup();
});

function Harness({ adapter, budget }: { adapter: EnsembleAdapter; budget?: Budget }) {
  const outline = useOutline(adapter);
  const agent = useAgent(adapter, outline, budget);
  return (
    <div>
      <div data-testid="budget">{agent.budgetLine}</div>
      <div data-testid="notice">{agent.notice ?? ''}</div>
      <OutlineCanvas
        outline={outline}
        author="operator"
        // ⌘Enter runs the ENSEMBLE, exactly as App.tsx wires it. The harness
        // pointed at the single-member `ask`, so a test of the app's primary
        // gesture was exercising a path the app no longer uses.
        onAsk={(id) => void agent.askEnsemble(id)}
        onAskAll={(id) => void agent.askAll(id)}
        askPending={agent.pending}
      />
    </div>
  );
}

const texts = () =>
  Array.from(document.querySelectorAll('.outline-text')).map(
    (n) => (n as HTMLTextAreaElement).value,
  );

const nodeFor = (v: string) =>
  Array.from(document.querySelectorAll('.outline-text')).find(
    (n) => (n as HTMLTextAreaElement).value === v,
  ) as HTMLTextAreaElement;

describe('asking the ensemble', () => {
  it('⌘Enter lands an answer that SAYS SOMETHING the moment it arrives', async () => {
    render(<Harness adapter={new SampleAdapter()} />);
    await waitFor(() => expect(screen.getByText('Ensemble priorities')).toBeTruthy());

    fireEvent.keyDown(nodeFor('Land the outline projection'), { key: 'Enter', metaKey: true });

    // The rule this protects has outlived two rewrites of what lands: whatever
    // arrives, the visible line must carry the answer. The first version wrote a
    // bare member name with everything folded under it, and a block that says
    // nothing reads as nothing having happened.
    await waitFor(
      () => expect(texts().some((t) => t.startsWith('Ensemble · '))).toBe(true),
      { timeout: 4000 },
    );
    const head = texts().find((t) => t.startsWith('Ensemble · '))!;
    expect(head.replace('Ensemble · ', '').length).toBeGreaterThan(10);
  });

  it('reserves the worst case, then settles to what the model REPORTED', async () => {
    render(<Harness adapter={new SampleAdapter()} />);
    await waitFor(() => expect(screen.getByText('Ensemble priorities')).toBeTruthy());
    expect(screen.getByTestId('budget').textContent).toContain('0 of 40 calls');

    fireEvent.keyDown(nodeFor('Land the outline projection'), { key: 'Enter', metaKey: true });

    // While in flight the ledger holds the per-call ceiling, so a concurrent ask
    // is judged against the worst case rather than against nothing. The strip
    // reports this as a CALL, not as money: every member is a subscription CLI
    // or a model on this machine, and a dollar figure would say otherwise.
    await waitFor(() =>
      expect(screen.getByTestId('budget').textContent).toContain('1 of 40 calls'),
    );

    // Once the model reports, the reservation is RECONCILED rather than added
    // to: one question is one call, not a reservation plus a settlement. The
    // usage figures themselves are checked in budget.test.ts; what the strip has
    // to get right is the count a person reads.
    await waitFor(() =>
      expect(screen.getByTestId('budget').textContent).toContain('1 of 40 calls'),
    );
    expect(screen.getByTestId('budget').textContent).not.toContain('2 of 40');
  });

  it('REFUSES when the budget is spent, and nothing is dispatched', async () => {
    let calls = 0;
    const base = new SampleAdapter();
    const counted: EnsembleAdapter = {
      getIdentity: () => base.getIdentity(),
      getMainDrivers: () => base.getMainDrivers(),
      expandNode: (id: string) => base.expandNode(id),
      getOutline: () => base.getOutline(),
      applyOutlineDiff: (d) => base.applyOutlineDiff(d),
      askModel: (r: AgentRequest) => {
        calls += 1;
        return base.askModel(r);
      },
    };

    // One call allowed, and the per-call ceiling is what an unknown estimate costs.
    const budget: Budget = { sessionCents: 1, perCallCents: 1, maxCalls: 1, warnAt: 0.9 };
    render(<Harness adapter={counted} budget={budget} />);
    await waitFor(() => expect(screen.getByText('Ensemble priorities')).toBeTruthy());

    fireEvent.keyDown(nodeFor('Land the outline projection'), { key: 'Enter', metaKey: true });
    await waitFor(() => expect(calls).toBe(1));

    // The second ask must never reach the model.
    fireEvent.keyDown(nodeFor('Keep the roster as a view of the same node space'), {
      key: 'Enter',
      metaKey: true,
    });
    await waitFor(() =>
      expect(screen.getByTestId('notice').textContent).toContain('Refused'),
    );
    expect(calls).toBe(1); // the refusal happened BEFORE the request left
    expect(screen.getByTestId('budget').textContent).toContain('1 refused');
  });

  it('holds the budget when two asks are fired in the same tick', async () => {
    let calls = 0;
    const base = new SampleAdapter();
    const counted: EnsembleAdapter = {
      getIdentity: () => base.getIdentity(),
      getMainDrivers: () => base.getMainDrivers(),
      expandNode: (id: string) => base.expandNode(id),
      getOutline: () => base.getOutline(),
      applyOutlineDiff: (d) => base.applyOutlineDiff(d),
      askModel: (r: AgentRequest) => {
        calls += 1;
        return base.askModel(r);
      },
    };

    const budget: Budget = { sessionCents: 1, perCallCents: 1, maxCalls: 1, warnAt: 0.9 };
    render(<Harness adapter={counted} budget={budget} />);
    await waitFor(() => expect(screen.getByText('Ensemble priorities')).toBeTruthy());

    // No await between them: the second must be judged against the first's
    // reservation, not against a ledger React has not re-rendered yet.
    fireEvent.keyDown(nodeFor('Land the outline projection'), { key: 'Enter', metaKey: true });
    fireEvent.keyDown(nodeFor('Keep the roster as a view of the same node space'), {
      key: 'Enter',
      metaKey: true,
    });

    await waitFor(() => expect(screen.getByTestId('notice').textContent).toContain('Refused'));
    expect(calls).toBe(1);
    expect(screen.getByTestId('budget').textContent).toContain('1 of 1 calls');
  });

  it('surfaces a model failure instead of silently doing nothing', async () => {
    const base = new SampleAdapter();
    const broken: EnsembleAdapter = {
      getIdentity: () => base.getIdentity(),
      getMainDrivers: () => base.getMainDrivers(),
      expandNode: (id: string) => base.expandNode(id),
      getOutline: () => base.getOutline(),
      applyOutlineDiff: (d) => base.applyOutlineDiff(d),
      askModel: async () => {
        throw new Error('model unreachable');
      },
    };

    render(<Harness adapter={broken} />);
    await waitFor(() => expect(screen.getByText('Ensemble priorities')).toBeTruthy());

    fireEvent.keyDown(nodeFor('Land the outline projection'), { key: 'Enter', metaKey: true });

    await waitFor(() =>
      expect(screen.getByTestId('notice').textContent).toContain('model unreachable'),
    );
    // A failed call costs nothing.
    expect(screen.getByTestId('budget').textContent).toContain('0 of 40 calls');
  });

  it('says so plainly when no model is reachable', async () => {
    const base = new SampleAdapter();
    const noAgent: EnsembleAdapter = {
      getIdentity: () => base.getIdentity(),
      getMainDrivers: () => base.getMainDrivers(),
      expandNode: (id: string) => base.expandNode(id),
      getOutline: () => base.getOutline(),
      applyOutlineDiff: (d) => base.applyOutlineDiff(d),
    };
    render(<Harness adapter={noAgent} />);
    await waitFor(() => expect(screen.getByText('Ensemble priorities')).toBeTruthy());

    fireEvent.keyDown(nodeFor('Land the outline projection'), { key: 'Enter', metaKey: true });
    await waitFor(() =>
      expect(screen.getByTestId('notice').textContent).toContain('No model is reachable'),
    );
  });
});

describe('several members writing into the same node', () => {
  it('still answers when the FIRST member fails — the others are asked', async () => {
    // Found driving the app: Claude's CLI login had expired, Claude was first,
    // and the round returned at once, so a reachable llama and Grok were never
    // asked and the node got no answer at all.
    const base = new SampleAdapter();
    const asked: string[] = [];
    const adapter: EnsembleAdapter = {
      getIdentity: () => base.getIdentity(),
      getMainDrivers: () => base.getMainDrivers(),
      expandNode: (id: string) => base.expandNode(id),
      getOutline: () => base.getOutline(),
      applyOutlineDiff: (d) => base.applyOutlineDiff(d),
      availableModels: async () => ['broken', 'alpha', 'beta'],
      askModel: async (r: AgentRequest) => {
        asked.push(r.model!);
        if (r.model === 'broken') throw new Error('Failed to authenticate: OAuth session expired');
        if (/Proposed answer:/.test(r.prompt)) return { model: r.model!, lines: ['APPROVE'], usage: { tokens: 1, cents: 0 } };
        if (/Answers from the other members/.test(r.prompt))
          return { model: r.model!, lines: ['Check the venue first.'], usage: { tokens: 1, cents: 0 } };
        return { model: r.model!, lines: [`${r.model} answer`], usage: { tokens: 1, cents: 0 } };
      },
    };

    render(<Harness adapter={adapter} />);
    await waitFor(() => expect(screen.getByText('Ensemble priorities')).toBeTruthy());
    fireEvent.keyDown(nodeFor('Land the outline projection'), { key: 'Enter', metaKey: true });

    await waitFor(
      () => expect(texts().some((t) => t === 'Ensemble · Check the venue first.')).toBe(true),
      { timeout: 4000 },
    );
    expect(asked).toContain('alpha');
    expect(asked).toContain('beta');
    // Asked-and-failed is not "nobody else was asked".
    expect(texts().some((t) => /broken could not answer/.test(t))).toBe(true);
    // The failure is still reported, with the reason the member gave.
    await waitFor(() =>
      expect(screen.getByTestId('notice').textContent).toContain('Answered without broken (Failed to authenticate: OAuth session expired)'),
    );
  });

  it('⌘Enter lands ONE plain line, with every member folded underneath it', async () => {
    // The old shape was unreadable and too long: output belongs nested under a
    // one-line summary.
    const base = new SampleAdapter();
    const three: EnsembleAdapter = {
      getIdentity: () => base.getIdentity(),
      getMainDrivers: () => base.getMainDrivers(),
      expandNode: (id: string) => base.expandNode(id),
      getOutline: () => base.getOutline(),
      applyOutlineDiff: (d) => base.applyOutlineDiff(d),
      availableModels: async () => ['alpha', 'beta'],
      askModel: async (r: AgentRequest) => {
        if (/Proposed answer:/.test(r.prompt)) return { model: r.model!, lines: ['APPROVE'], usage: { tokens: 1, cents: 0 } };
        if (/Answers from the other members/.test(r.prompt))
          return { model: r.model!, lines: ['Your board is fine and nothing was lost.'], usage: { tokens: 1, cents: 0 } };
        return {
          model: r.model!,
          lines: [`${r.model} technical answer`, `  ${r.model} detail`],
          usage: { tokens: 1, cents: 0 },
        };
      },
    };

    render(<Harness adapter={three} />);
    await waitFor(() => expect(screen.getByText('Ensemble priorities')).toBeTruthy());

    fireEvent.keyDown(nodeFor('Land the outline projection'), { key: 'Enter', metaKey: true });

    // ONE line carries the answer, and it is the ensemble speaking.
    await waitFor(
      () =>
        expect(
          texts().some(
            (t) => t === 'Ensemble · Your board is fine and nothing was lost.',
          ),
        ).toBe(true),
      { timeout: 4000 },
    );

    // The working is present but FOLDED. Nesting alone was not enough: a real
    // round landed 24 rows on screen at once, which is the same wall one level
    // in.
    expect(texts().some((t) => t === 'What each member said')).toBe(true);
    expect(texts().some((t) => t.startsWith('alpha · '))).toBe(false);

    const heading = Array.from(document.querySelectorAll('.outline-row')).find(
      (r) => (r.querySelector('.outline-text') as HTMLTextAreaElement).value === 'What each member said',
    );
    expect(heading?.getAttribute('aria-expanded')).toBe('false');

    // And one click opens it, so nothing is hidden — only folded.
    fireEvent.click(heading!.querySelector('button')!);
    await waitFor(() => expect(texts().some((t) => t.startsWith('alpha · '))).toBe(true));
    expect(texts().some((t) => t.startsWith('beta · '))).toBe(true);

    // The agreement is a COUNT, and it counts the members who were ASKED — the
    // drafter wrote the line, so it is not one of them.
    expect(texts().some((t) => /the one other member approved this wording/.test(t))).toBe(true);
  });

  it('publishes a reviser\'s plainer wording, and says whose it is', async () => {
    // A member that offered better wording was recorded as a dissenter and then
    // ignored — the jargon draft got published while a plain sentence sat unused
    // in the objection. That is the opposite of refining toward the best wording
    // available.
    const base = new SampleAdapter();
    const revising: EnsembleAdapter = {
      getIdentity: () => base.getIdentity(),
      getMainDrivers: () => base.getMainDrivers(),
      expandNode: (id: string) => base.expandNode(id),
      getOutline: () => base.getOutline(),
      applyOutlineDiff: (d) => base.applyOutlineDiff(d),
      availableModels: async () => ['alpha', 'beta'],
      askModel: async (r: AgentRequest) => {
        if (/Proposed answer:/.test(r.prompt))
          return {
            model: r.model!,
            lines: ['REVISE: Your cards are still there when you come back.'],
            usage: { tokens: 1, cents: 0 },
          };
        if (/Answers from the other members/.test(r.prompt))
          return {
            model: r.model!,
            lines: ['Card state persists to localStorage across sessions.'],
            usage: { tokens: 1, cents: 0 },
          };
        return { model: r.model!, lines: [`${r.model} said this`], usage: { tokens: 1, cents: 0 } };
      },
    };

    render(<Harness adapter={revising} />);
    await waitFor(() => expect(screen.getByText('Ensemble priorities')).toBeTruthy());
    fireEvent.keyDown(nodeFor('Land the outline projection'), { key: 'Enter', metaKey: true });

    await waitFor(
      () =>
        expect(
          texts().some(
            (t) => t === 'Ensemble · Your cards are still there when you come back.',
          ),
        ).toBe(true),
      { timeout: 4000 },
    );

    // The jargon draft is not what got published.
    expect(texts().some((t) => t.includes('localStorage'))).toBe(false);
    // And the credit is explicit — these are beta's words, not alpha's.
    expect(
      texts().some((t) => /the published wording is beta's revision/.test(t)),
    ).toBe(true);
    // Nobody approved the line on screen: the approvals were given to the DRAFT,
    // and beta's revision arrived after them. Printing an approval count beside
    // a sentence nobody approved is the same laundering in miniature.
    expect(texts().some((t) => /nobody was asked to approve/.test(t))).toBe(true);
    expect(texts().some((t) => /not this line/.test(t))).toBe(true);
  });

  it('the author chip on the right opens the per-member answers', async () => {
    // A click on the right, where the ensemble or a model is listed, shows the
    // per-model answers.
    const base = new SampleAdapter();
    const two: EnsembleAdapter = {
      getIdentity: () => base.getIdentity(),
      getMainDrivers: () => base.getMainDrivers(),
      expandNode: (id: string) => base.expandNode(id),
      getOutline: () => base.getOutline(),
      applyOutlineDiff: (d) => base.applyOutlineDiff(d),
      availableModels: async () => ['alpha', 'beta'],
      askModel: async (r: AgentRequest) => {
        if (/Proposed answer:/.test(r.prompt)) return { model: r.model!, lines: ['APPROVE'], usage: { tokens: 1, cents: 0 } };
        if (/Answers from the other members/.test(r.prompt))
          return { model: r.model!, lines: ['Nothing was lost.'], usage: { tokens: 1, cents: 0 } };
        return { model: r.model!, lines: [`${r.model} said this`], usage: { tokens: 1, cents: 0 } };
      },
    };

    render(<Harness adapter={two} />);
    await waitFor(() => expect(screen.getByText('Ensemble priorities')).toBeTruthy());
    fireEvent.keyDown(nodeFor('Land the outline projection'), { key: 'Enter', metaKey: true });

    await waitFor(
      () => expect(texts().some((t) => t.startsWith('Ensemble · '))).toBe(true),
      { timeout: 4000 },
    );
    expect(texts().some((t) => t.startsWith('alpha · '))).toBe(false);

    // The chip on the answer's row — not the chevron, not the heading.
    const answerRow = Array.from(document.querySelectorAll('.outline-row')).find((r) =>
      (r.querySelector('.outline-text') as HTMLTextAreaElement).value.startsWith(
        'Ensemble · ',
      ),
    )!;
    const chip = answerRow.querySelector('.outline-author-button') as HTMLButtonElement;
    expect(chip).toBeTruthy();
    expect(chip.getAttribute('aria-expanded')).toBe('false');

    fireEvent.click(chip);
    await waitFor(() => expect(texts().some((t) => t.startsWith('alpha · '))).toBe(true));

    // And it closes again, so the chip is a toggle rather than a one-way door.
    const reopened = Array.from(document.querySelectorAll('.outline-row')).find((r) =>
      (r.querySelector('.outline-text') as HTMLTextAreaElement).value.startsWith(
        'Ensemble · ',
      ),
    )!;
    fireEvent.click(reopened.querySelector('.outline-author-button') as HTMLButtonElement);
    await waitFor(() => expect(texts().some((t) => t.startsWith('alpha · '))).toBe(false));
  });

  it('leaves an ordinary row\'s author as a label, not a button', async () => {
    render(<Harness adapter={new SampleAdapter()} />);
    await waitFor(() => expect(screen.getByText('Ensemble priorities')).toBeTruthy());

    // Only a row that HAS per-member answers gets a control. Turning every
    // author into a button would make the whole right edge look clickable and
    // mean nothing.
    const plainRow = Array.from(document.querySelectorAll('.outline-row')).find(
      (r) => (r.querySelector('.outline-text') as HTMLTextAreaElement).value === 'Ensemble priorities',
    )!;
    expect(plainRow.querySelector('.outline-author-button')).toBeNull();
    expect(plainRow.querySelector('.outline-author')).toBeTruthy();
  });

  it('shows an objection instead of publishing agreement that did not happen', async () => {
    const base = new SampleAdapter();
    const dissenting: EnsembleAdapter = {
      getIdentity: () => base.getIdentity(),
      getMainDrivers: () => base.getMainDrivers(),
      expandNode: (id: string) => base.expandNode(id),
      getOutline: () => base.getOutline(),
      applyOutlineDiff: (d) => base.applyOutlineDiff(d),
      availableModels: async () => ['alpha', 'beta'],
      askModel: async (r: AgentRequest) => {
        if (/Proposed answer:/.test(r.prompt))
          return { model: r.model!, lines: ['REVISE: It only saved on this computer.'], usage: { tokens: 1, cents: 0 } };
        if (/Answers from the other members/.test(r.prompt))
          return { model: r.model!, lines: ['It saved.'], usage: { tokens: 1, cents: 0 } };
        return { model: r.model!, lines: [`${r.model} said something`], usage: { tokens: 1, cents: 0 } };
      },
    };

    render(<Harness adapter={dissenting} />);
    await waitFor(() => expect(screen.getByText('Ensemble priorities')).toBeTruthy());

    fireEvent.keyDown(nodeFor('Land the outline projection'), { key: 'Enter', metaKey: true });

    await waitFor(() =>
      expect(
        texts().some((t) => /no other member approved this wording \(1 asked\)/.test(t)),
      ).toBe(true),
    );
    expect(
      texts().some((t) => t === 'beta would have said: It only saved on this computer.'),
    ).toBe(true);
  });

  it('each members reply nests under the node, not beside the previous one', async () => {
    const base = new SampleAdapter();
    const two: EnsembleAdapter = {
      getIdentity: () => base.getIdentity(),
      getMainDrivers: () => base.getMainDrivers(),
      expandNode: (id: string) => base.expandNode(id),
      getOutline: () => base.getOutline(),
      applyOutlineDiff: (d) => base.applyOutlineDiff(d),
      availableModels: async () => ['alpha', 'beta'],
      askModel: async (r: AgentRequest) => ({
        model: r.model ?? 'alpha',
        lines: [`${r.model} head`, `  ${r.model} child`],
        usage: { tokens: 1, cents: 0 },
      }),
    };

    render(<Harness adapter={two} />);
    await waitFor(() => expect(screen.getByText('Ensemble priorities')).toBeTruthy());

    // Both members answer the SAME node, one after the other.
    fireEvent.keyDown(nodeFor('Land the outline projection'), {
      key: 'Enter',
      metaKey: true,
      shiftKey: true,
    });

    await waitFor(() => {
      const heads = texts().filter((t) => t.startsWith('alpha · ') || t.startsWith('beta · '));
      expect(heads).toHaveLength(2);
    });

    // The second member must not have been placed against a stale tree: both
    // heads sit at the same depth, directly under the node that asked.
    const rows = Array.from(document.querySelectorAll('.outline-row'));
    const depthOf = (prefix: string) =>
      rows
        .filter((r) =>
          ((r.querySelector('.outline-text') as HTMLTextAreaElement).value ?? '').startsWith(prefix),
        )
        .map((r) => Number(r.getAttribute('aria-level')));
    expect(depthOf('alpha · ')).toEqual(depthOf('beta · '));
  });
});

describe('a member that fails is marked blocked', () => {
  it('downgrades the badge from ready when the ask actually fails', async () => {
    const base = new SampleAdapter();
    const flaky: EnsembleAdapter = {
      getIdentity: () => base.getIdentity(),
      getMainDrivers: () => base.getMainDrivers(),
      expandNode: (id: string) => base.expandNode(id),
      getOutline: () => base.getOutline(),
      applyOutlineDiff: (d) => base.applyOutlineDiff(d),
      availableModels: async () => ['flaky'],
      memberStatuses: async () => [
        { id: 'flaky', label: 'flaky', state: 'ready' as const, detail: 'probe said ok' },
      ],
      askModel: async () => {
        throw new Error('workspace trust required');
      },
    };

    function StatusHarness() {
      const outline = useOutline(flaky);
      const agent = useAgent(flaky, outline);
      return (
        <div>
          <div data-testid="states">
            {agent.statuses.map((s) => `${s.label}:${s.state}`).join(',')}
          </div>
          <OutlineCanvas outline={outline} author="operator" onAsk={(id) => void agent.ask(id, 'flaky')} />
        </div>
      );
    }

    render(<StatusHarness />);
    await waitFor(() => expect(screen.getByTestId('states').textContent).toBe('flaky:ready'));
    // The statuses resolve before the nodes do; wait for the node as well.
    await waitFor(() => expect(screen.getByText('Ensemble priorities')).toBeTruthy());

    fireEvent.keyDown(nodeFor('Land the outline projection'), { key: 'Enter', metaKey: true });

    // The probe said ready; the ask proved otherwise, and the badge follows the
    // stronger evidence.
    await waitFor(() => expect(screen.getByTestId('states').textContent).toBe('flaky:blocked'));
  });
});

describe('one member per set of weights', () => {
  it('does not ask the same model twice under two names', async () => {
    const asked: string[] = [];
    const base = new SampleAdapter();
    const twins: EnsembleAdapter = {
      getIdentity: () => base.getIdentity(),
      getMainDrivers: () => base.getMainDrivers(),
      expandNode: (id: string) => base.expandNode(id),
      getOutline: () => base.getOutline(),
      applyOutlineDiff: (d) => base.applyOutlineDiff(d),
      // Two tags, one blob — exactly the house-model/llama3.2 case.
      memberStatuses: async () => [
        { id: 'nickname', label: 'nickname', state: 'ready' as const, detail: '', model: 'llama3.2:3b', kind: 'local' as const, rank: 10 },
        { id: 'llama3.2', label: 'llama3.2', state: 'ready' as const, detail: '', model: 'llama3.2:3b', kind: 'local' as const, rank: 10 },
        { id: 'Claude', label: 'Claude', state: 'ready' as const, detail: '', kind: 'reasoning' as const, rank: 100 },
      ],
      availableModels: async () => ['Claude', 'llama3.2'],
      askModel: async (r: AgentRequest) => {
        asked.push(r.model ?? '(default)');
        return { model: r.model ?? 'x', lines: ['ok'], usage: { tokens: 1, cents: 0 } };
      },
    };

    render(<Harness adapter={twins} />);
    await waitFor(() => expect(screen.getByText('Ensemble priorities')).toBeTruthy());

    fireEvent.keyDown(nodeFor('Land the outline projection'), {
      key: 'Enter',
      metaKey: true,
      shiftKey: true,
    });

    await waitFor(() => expect(asked.length).toBe(2));
    // The frontier member first, and the duplicate weights asked once.
    expect(asked).toEqual(['Claude', 'llama3.2']);
  });
});
