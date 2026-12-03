import { describe, expect, it } from 'vitest';
import {
  DEFAULT_BUDGET,
  callCount,
  checkBudget,
  emptyLedger,
  fmt,
  record,
  spentCents,
  summarize,
  budgetFromStorage,
  type Ledger,
} from '@/agent/budget';

const BUDGET = { sessionCents: 100, perCallCents: 25, maxCalls: 4, warnAt: 0.75 };
const ledger = (): Ledger => emptyLedger(BUDGET);

function spend(l: Ledger, cents: number): Ledger {
  return record(l, { model: 'm', nodeId: 'n', usage: { tokens: 10, cents }, spent: true, ts: 1 });
}

describe('checkBudget — the decision happens BEFORE the spend', () => {
  it('allows a call inside every limit', () => {
    const v = checkBudget(ledger(), { tokens: 10, cents: 5 });
    expect(v.allowed).toBe(true);
    expect(v.remainingCents).toBe(100);
    expect(v.remainingCalls).toBe(4);
  });

  it('refuses a single call over the per-call ceiling', () => {
    const v = checkBudget(ledger(), { tokens: 10, cents: 26 });
    expect(v.allowed).toBe(false);
    expect(v.reason).toContain('per-call limit');
  });

  it('refuses when the call would cross the session ceiling', () => {
    // Three calls, not four: the call ceiling must not be what stops this one,
    // or the test would pass while saying nothing about the money limit.
    let l = ledger();
    l = spend(l, 27);
    l = spend(l, 27);
    l = spend(l, 27); // 81 spent, 3 of 4 calls used
    const v = checkBudget(l, { tokens: 10, cents: 25 });
    expect(v.allowed).toBe(false);
    expect(v.reason).toContain('session budget');
    expect(v.remainingCalls).toBe(1); // calls remained; money did not
  });

  it('refuses on call count even when money remains', () => {
    let l = ledger();
    for (let i = 0; i < 4; i += 1) l = spend(l, 1);
    const v = checkBudget(l, { tokens: 1, cents: 1 });
    expect(v.allowed).toBe(false);
    expect(v.reason).toContain('call limit');
    expect(v.remainingCents).toBeGreaterThan(0); // money left, calls gone
  });

  it('treats an UNKNOWN estimate as the worst allowed cost, never as free', () => {
    let l = ledger();
    l = spend(l, 80);
    // 20 left; an unknown call is assumed to cost the 25c per-call ceiling.
    expect(checkBudget(l, undefined).allowed).toBe(false);
    // ...and a known small call still fits.
    expect(checkBudget(l, { tokens: 1, cents: 10 }).allowed).toBe(true);
  });

  it('warns before it refuses', () => {
    let l = ledger();
    l = spend(l, 70);
    const v = checkBudget(l, { tokens: 1, cents: 5 }); // 75 = the warn line
    expect(v.allowed).toBe(true);
    expect(v.warn).toBe(true);
  });
});

describe('the ledger', () => {
  it('does not charge for refused calls', () => {
    let l = ledger();
    l = record(l, { model: 'm', nodeId: 'n', usage: { tokens: 0, cents: 25 }, spent: false, reason: 'refused', ts: 1 });
    expect(spentCents(l)).toBe(0);
    expect(callCount(l)).toBe(0);
  });

  it('keeps refusals visible rather than dropping them', () => {
    let l = ledger();
    l = spend(l, 10);
    l = record(l, { model: 'm', nodeId: 'n', usage: { tokens: 0, cents: 25 }, spent: false, reason: 'over', ts: 2 });
    expect(l.entries).toHaveLength(2);
    expect(summarize(l)).toContain('1 refused');
  });

  it('summarizes spend, calls and ceiling', () => {
    // The strip counts CALLS, not money: every member is a subscription CLI or a
    // local model, so a dollar figure here would tell the operator that asking a
    // question costs them something. It does not.
    expect(summarize(spend(ledger(), 25))).toBe(
      '1 of 4 calls · subscriptions and local models only',
    );
  });

  it('never shows a money figure, because nothing here is metered', () => {
    expect(summarize(spend(ledger(), 25))).not.toMatch(/\$/);
  });

  it('a spent budget refuses everything afterwards', () => {
    let l = ledger();
    l = spend(l, 100);
    expect(checkBudget(l, { tokens: 1, cents: 1 }).allowed).toBe(false);
    expect(checkBudget(l, { tokens: 1, cents: 1 }).remainingCents).toBe(0);
  });
});

describe('defaults and formatting', () => {
  it('ships a conservative default budget', () => {
    expect(DEFAULT_BUDGET.sessionCents).toBeLessThanOrEqual(500);
    expect(DEFAULT_BUDGET.perCallCents).toBeLessThan(DEFAULT_BUDGET.sessionCents);
  });

  it('formats cents as money', () => {
    expect(fmt(0)).toBe('$0.00');
    expect(fmt(205)).toBe('$2.05');
  });
});

describe('budgetFromStorage — a cap that can be seen to work', () => {
  const store = (value: string | null) => ({ getItem: () => value });

  it('uses the operator’s cap when they set one', () => {
    expect(budgetFromStorage(store('3')).maxCalls).toBe(3);
  });

  it('keeps everything else about the default budget', () => {
    const budget = budgetFromStorage(store('3'));
    expect(budget.perCallCents).toBe(DEFAULT_BUDGET.perCallCents);
    expect(budget.warnAt).toBe(DEFAULT_BUDGET.warnAt);
  });

  it('falls back to the default when nothing is set', () => {
    expect(budgetFromStorage(store(null)).maxCalls).toBe(DEFAULT_BUDGET.maxCalls);
  });

  it('refuses a cap that would disable or freeze the ensemble', () => {
    // 0 would refuse every call; -1 and NaN are not caps at all. Any of them
    // silently taken as the budget is worse than the number nobody chose.
    for (const bad of ['0', '-1', 'lots', '2.5', '']) {
      expect(budgetFromStorage(store(bad)).maxCalls, bad).toBe(DEFAULT_BUDGET.maxCalls);
    }
  });

  it('survives storage that throws instead of answering', () => {
    // Site data can be blocked outright. A budget that cannot be READ is not a
    // reason to run with no budget.
    const throwing = {
      getItem: () => {
        throw new DOMException('The operation is insecure.', 'SecurityError');
      },
    };
    expect(budgetFromStorage(throwing).maxCalls).toBe(DEFAULT_BUDGET.maxCalls);
  });
});
