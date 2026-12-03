/**
 * USAGE GOVERNANCE — the gate every model call passes through before it costs
 * anything.
 *
 * The rule this encodes: a budget that is only checked AFTER the spend is not a
 * budget, it is a receipt. So the decision is made from the ledger BEFORE the
 * request leaves, it is refusable, and the refusal says which limit stopped it
 * and by how much. Nothing here talks to a network — governance must be
 * decidable without spending anything to decide.
 */

/** What a single call is expected, or turned out, to cost. */
export interface Usage {
  /** Tokens in + out. */
  tokens: number;
  /** Cost in whole cents, to keep the ledger in integers. */
  cents: number;
}

export interface Budget {
  /** Hard ceiling for the whole session. */
  sessionCents: number;
  /** Ceiling for any single call — stops one runaway request. */
  perCallCents: number;
  /** Ceiling on calls per session, independent of cost. */
  maxCalls: number;
  /** Warn once spend crosses this fraction of the session ceiling. */
  warnAt: number;
}

/** A conservative default: enough to work, small enough that a bug is cheap. */
export const DEFAULT_BUDGET: Budget = {
  sessionCents: 200,
  perCallCents: 25,
  maxCalls: 40,
  warnAt: 0.75,
};

export interface LedgerEntry {
  /** Stable handle so a reservation can be reconciled once the real cost lands. */
  id?: string;
  ts: number;
  model: string;
  nodeId: string;
  usage: Usage;
  /** False when the call was refused; refusals are recorded, not hidden. */
  spent: boolean;
  reason?: string;
  /** The member was asked and could not answer — not a budget refusal. */
  failed?: boolean;
}

export interface Ledger {
  budget: Budget;
  entries: LedgerEntry[];
}

/** Where an operator-set call cap is kept, so it survives a relaunch. */
export const MAX_CALLS_KEY = 'node-driver:max-calls';

/**
 * The session's budget, with the call cap the operator chose.
 *
 * The cap existed and had never been WATCHED to refuse anything in the real app
 * — only in a unit test with a budget of one. Proving it needed either forty
 * calls or a way to set the cap low, and a hardcoded 40 offered neither.
 *
 * So the cap is readable from storage. That makes the refusal observable, and it
 * also answers a question the app could not: 40 was a number nobody chose, and
 * now it is a number that can be changed.
 */
export function budgetFromStorage(store?: Pick<Storage, 'getItem'>): Budget {
  let raw: string | null = null;
  try {
    raw = (store ?? globalThis.localStorage)?.getItem(MAX_CALLS_KEY) ?? null;
  } catch {
    // Storage can throw outright when site data is blocked. A budget that
    // cannot be read is not a reason to have no budget.
    return DEFAULT_BUDGET;
  }
  const maxCalls = Number(raw);
  // A cap has to be a positive whole number. Anything else is the default,
  // because a cap of 0, -1 or NaN would silently disable or freeze the ensemble.
  if (!Number.isInteger(maxCalls) || maxCalls < 1) return DEFAULT_BUDGET;
  return { ...DEFAULT_BUDGET, maxCalls };
}

export function emptyLedger(budget: Budget = DEFAULT_BUDGET): Ledger {
  return { budget, entries: [] };
}

/** Cents actually spent — refused calls cost nothing and must not count. */
export function spentCents(ledger: Ledger): number {
  return ledger.entries.reduce((sum, e) => (e.spent ? sum + e.usage.cents : sum), 0);
}

/** Calls actually made. */
export function callCount(ledger: Ledger): number {
  return ledger.entries.filter((e) => e.spent).length;
}

export interface BudgetVerdict {
  allowed: boolean;
  /** Present when refused: which limit, and by how much. */
  reason?: string;
  /** True when this call is allowed but crosses the warning line. */
  warn?: boolean;
  remainingCents: number;
  remainingCalls: number;
}

/**
 * Decide BEFORE spending. `estimate` is what the call is expected to cost; an
 * unknown estimate is treated as the per-call ceiling rather than as zero,
 * because an unmeasured call is the one most likely to blow the budget.
 */
export function checkBudget(ledger: Ledger, estimate?: Usage): BudgetVerdict {
  const { budget } = ledger;
  const spent = spentCents(ledger);
  const calls = callCount(ledger);
  const remainingCents = Math.max(0, budget.sessionCents - spent);
  const remainingCalls = Math.max(0, budget.maxCalls - calls);

  // Unknown cost is assumed to be the worst allowed cost, never free.
  const cost = estimate?.cents ?? budget.perCallCents;

  const refuse = (reason: string): BudgetVerdict => ({
    allowed: false,
    reason,
    remainingCents,
    remainingCalls,
  });

  if (remainingCalls <= 0) {
    return refuse(`call limit reached — ${budget.maxCalls} calls this session`);
  }
  if (cost > budget.perCallCents) {
    return refuse(
      `single call would cost ${fmt(cost)}, over the ${fmt(budget.perCallCents)} per-call limit`,
    );
  }
  if (spent + cost > budget.sessionCents) {
    return refuse(
      `would exceed the session budget — ${fmt(spent)} spent of ${fmt(budget.sessionCents)}, this call needs ${fmt(cost)}`,
    );
  }

  const warn = spent + cost >= budget.sessionCents * budget.warnAt;
  return { allowed: true, ...(warn ? { warn } : {}), remainingCents, remainingCalls };
}

/** Record an outcome. Refusals are appended too, so the ledger shows what was stopped. */
export function record(
  ledger: Ledger,
  entry: Omit<LedgerEntry, 'ts'> & { ts?: number },
): Ledger {
  return {
    ...ledger,
    entries: [...ledger.entries, { ts: entry.ts ?? Date.now(), ...entry }],
  };
}

/** "$1.23" from whole cents. */
export function fmt(cents: number): string {
  return `$${(cents / 100).toFixed(2)}`;
}

/**
 * A one-line summary for the status strip.
 *
 * It used to lead with "$0.00 of $2.00", which was a lie of implication: every
 * member here is a subscription CLI or a model running on this machine, so no
 * call is metered and no dollar is spent. A money figure in the header makes the
 * operator think each question costs, and they stop asking.
 *
 * What is genuinely limited is CALLS — a guard against a loop firing hundreds of
 * requests at accounts with their own rate limits. So that is what it says.
 */
export function summarize(ledger: Ledger): string {
  // A member that failed was not refused: "2 refused" after two expired logins
  // read as the budget stopping calls that it never stopped.
  const refused = ledger.entries.filter((e) => !e.spent && !e.failed).length;
  const failed = ledger.entries.filter((e) => !e.spent && e.failed).length;
  let line = `${callCount(ledger)} of ${ledger.budget.maxCalls} calls · subscriptions and local models only`;
  if (failed > 0) line += ` · ${failed} failed`;
  if (refused > 0) line += ` · ${refused} refused`;
  return line;
}
