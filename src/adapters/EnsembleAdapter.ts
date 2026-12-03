import type { DriverNode, EnsembleIdentity } from '@/types/ensemble';
import type { AgentReply, AgentRequest } from '@/agent/types';
import type { OutlineDiff, OutlineSnapshot } from '@/types/outline';
import type { MemberState } from '@/adapters/CliMemberAgent';

/** Result of writing a structural change. `rev` is the outline revision after the write. */
export interface OutlineWriteResult {
  rev: number;
  /** Ids the backend refused to write, if any. */
  dropped?: string[];
}

/**
 * Data seam between Node Driver UI and an ensemble backend.
 *
 * TWO PROJECTIONS OF ONE NODE SPACE:
 *   - the ROSTER projection — `getMainDrivers` / `expandNode`
 *   - the OUTLINE projection — `getOutline` / `applyOutlineDiff`
 *
 * The outline pair is optional so an adapter can serve a read-only roster
 * without pretending to be editable. Guard with `supportsOutline`.
 */
export interface EnsembleAdapter {
  /** Ensemble identity for the identity strip. */
  getIdentity(): Promise<EnsembleIdentity>;

  /** Top-level main drivers only — no nested children unless already cached. */
  getMainDrivers(): Promise<DriverNode[]>;

  /**
   * Lazy-load nested activity sub-nodes for a driver.
   * Returns an empty array when the node has no children.
   */
  expandNode(nodeId: string): Promise<DriverNode[]>;

  /** The outline projection: the node space linearized to be read and edited. */
  getOutline?(): Promise<OutlineSnapshot>;

  /** Write a structural change produced by the outline grammar. */
  applyOutlineDiff?(diff: OutlineDiff): Promise<OutlineWriteResult>;

  /**
   * Notify when the outline changed somewhere else. Returns an unsubscribe
   * function. Without this the view can silently show a stale outline.
   */
  onOutlineChanged?(
    listener: (rev: number) => void,
    onStatus?: (connected: boolean) => void,
  ): () => void;

  /**
   * Ask a member of the ensemble about a node.
   *
   * Optional: an adapter with no reachable model simply does not implement it,
   * and the UI says the ensemble is unreachable rather than pretending a reply
   * is coming. Cost is REPORTED back so the caller's ledger reflects what was
   * actually spent, not what was predicted.
   */
  askModel?(request: AgentRequest): Promise<AgentReply>;

  /** Members that can currently answer. Empty means nothing is reachable. */
  availableModels?(): Promise<string[]>;

  /**
   * Every member and whether it can answer, INCLUDING the ones that cannot.
   * A blocked member must be visible: an ensemble that hides them looks healthy
   * while being diminished.
   */
  memberStatuses?(): Promise<
    {
      id: string;
      label: string;
      state: MemberState;
      detail: string;
      /** What the member actually is, when the server can say. */
      model?: string;
      /** Another member runs the same weights — not a second opinion. */
      sharesWeights?: boolean;
      /** What the member has been observed to do. */
      capabilities?: ('chat' | 'work' | 'image' | 'exec')[];
      /** Where it lives: local weights, a subscription, or an app. */
      origin?: 'local' | 'subscription' | 'app';
    }[]
  >;

  /**
   * Ask EVERY member the same question. Failures come back alongside the
   * replies, because one member being down is a fact about the ensemble worth
   * recording rather than a reason to lose the others' answers.
   */
  askAllModels?(request: AgentRequest): Promise<{
    replies: AgentReply[];
    failures: { model: string; reason: string }[];
  }>;
}

/** An adapter that can serve AND write the outline projection. */
export type OutlineCapableAdapter = EnsembleAdapter &
  Required<Pick<EnsembleAdapter, 'getOutline' | 'applyOutlineDiff'>>;

/** True when this adapter can actually reach a model. */
export function supportsAgent(
  adapter: EnsembleAdapter,
): adapter is EnsembleAdapter & Required<Pick<EnsembleAdapter, 'askModel'>> {
  return typeof adapter.askModel === 'function';
}

/** True when this adapter offers the editable outline projection. */
export function supportsOutline(adapter: EnsembleAdapter): adapter is OutlineCapableAdapter {
  return typeof adapter.getOutline === 'function' && typeof adapter.applyOutlineDiff === 'function';
}
