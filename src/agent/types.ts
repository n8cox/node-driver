import type { Usage } from '@/agent/budget';

/** A question put to a model about one node. */
export interface AgentRequest {
  /** The node the question is about — the reply lands under it. */
  nodeId: string;
  /** The node's own text. */
  prompt: string;
  /** Ancestor texts, nearest last, so the model sees where the node sits. */
  context: string[];
  /** Which member to ask; the adapter picks a default when absent. */
  model?: string;
  /**
   * A workspace the member may READ while answering — never edit.
   *
   * Set when the question names one of the configured apps. Without it, members
   * answer about his software from memory, which produced a confident and false
   * answer about Pulse Board's Clear all.
   */
  readWorkspace?: string;
}

/** What a model gave back. */
export interface AgentReply {
  /** Which member actually answered — never assume it was the one requested. */
  model: string;
  /** Reply lines, nesting by leading indent, same grammar as a paste. */
  lines: string[];
  /** What it cost. An adapter that cannot measure must say so, not guess zero. */
  usage: Usage;
  /** Set when the adapter could not measure real usage. */
  estimated?: boolean;
}

/** Why a dispatch did not happen. */
export interface AgentRefusal {
  refused: true;
  reason: string;
}

export type AgentOutcome = AgentReply | AgentRefusal;

export function isRefusal(o: AgentOutcome): o is AgentRefusal {
  return (o as AgentRefusal).refused === true;
}
