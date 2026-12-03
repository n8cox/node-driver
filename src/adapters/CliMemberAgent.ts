import type { AgentReply, AgentRequest } from '@/agent/types';
import { replyLines } from '@/agent/replyLines';

export interface PresenceMember {
  id: string;
  label: string;
  role: string;
  running: boolean;
  note: string;
}

export interface CliMemberBridge {
  listPresenceMembers?: () => Promise<PresenceMember[]>;
  listCliMembers?: () => Promise<{ id: string; label: string; centsPerCall: number }[]>;
  cliMemberStatus?: (id: string) => Promise<{ id: string; state: string; detail: string }>;
  askCliMember?: (o: { id: string; prompt: string; readWorkspace?: string }) => Promise<{
    ok: boolean;
    out: string;
    error: string | null;
  }>;
}

/**
 * What a member can do RIGHT NOW.
 *
 * `present` exists because presence members were reported as `ready`, the same
 * word as Claude and Grok. Five green dots in the roster read as five things
 * that can answer; three could chat, one could draw, and Grok Bot could do
 * nothing at all on request — asking it throws "is a presence, not a callable
 * member". Running is not the same as answerable, and the status word should
 * not say it is.
 */
export type MemberState = 'ready' | 'present' | 'blocked' | 'unknown';

/** An observed ability. New kinds are added here as they are discovered. */
export type MemberCapability = 'chat' | 'work' | 'image' | 'exec';

export interface MemberStatus {
  id: string;
  label: string;
  state: MemberState;
  detail: string;
  /** What the member actually is, when the server can say. */
  model?: string;
  /** True when another member runs the same weights — not a second opinion. */
  sharesWeights?: boolean;
  /**
   * What this member has been OBSERVED to do — discovered, not assigned.
   *
   *   chat  — answers a question
   *   work  — changes files in a repository
   *   image — makes a picture
   *   exec  — executes work dispatched from elsewhere
   *
   * An empty list means no interface has been found YET. That is an open
   * question about our knowledge, not a verdict on the member: a category that
   * forbids a thing from ever gaining an ability is a cage built out of an
   * analogy, and this list exists so members are described rather than confined.
   */
  capabilities?: MemberCapability[];
  /**
   * Rough ordering for picking a default, highest first. Not a benchmark and
   * not a hierarchy of worth — only a way to keep the plainest gesture off the
   * weakest member while a stronger one sits reachable and unused.
   */
  rank?: number;
  /** Where the member lives, for grouping in the roster. */
  origin?: 'local' | 'subscription' | 'app';
}

function bridge(): CliMemberBridge | null {
  const b = (globalThis as { nodeDriverDesktop?: CliMemberBridge }).nodeDriverDesktop;
  return b && typeof b.askCliMember === 'function' ? b : null;
}

export function hasCliMembers(): boolean {
  return bridge() !== null;
}

const SHAPE = [
  'Answer as a short nested outline, one point per line.',
  'Indent sub-points with two spaces. No preamble, no markdown bullets, no code fences.',
  'At most 8 lines. Be concrete.',
].join(' ');

/**
 * A subscription-backed member reached through its own CLI.
 *
 * These bill a plan, not tokens, so they CANNOT report per-call usage. Every
 * reply is therefore marked `estimated` and charged the member's declared
 * per-call cost: a subscription is not free, it is unmetered, and a ledger that
 * recorded zero for it would understate the ensemble's real cost to the point
 * of being a lie.
 */
export class CliMemberAgent {
  constructor(
    readonly id: string,
    readonly label: string,
    private readonly centsPerCall: number,
  ) {}

  async status(): Promise<MemberStatus> {
    const b = bridge();
    if (!b?.cliMemberStatus) {
      return { id: this.id, label: this.label, state: 'unknown', detail: 'no desktop bridge' };
    }
    const r = await b.cliMemberStatus(this.id);
    const state: MemberState =
      r.state === 'ready' ? 'ready' : r.state === 'blocked' ? 'blocked' : 'unknown';
    return { id: this.id, label: this.label, state, detail: r.detail };
  }

  async askModel(request: AgentRequest): Promise<AgentReply> {
    const b = bridge();
    if (!b?.askCliMember) throw new Error(`${this.label} is not reachable from here`);

    const where = request.context.length
      ? `It sits under: ${request.context.join(' › ')}.`
      : 'It is a top-level node.';
    const prompt = `${SHAPE}\n\n${where}\n\nNode: ${request.prompt}`;

    const r = await b.askCliMember({
      id: this.id,
      prompt,
      readWorkspace: request.readWorkspace,
    });
    if (!r.ok) throw new Error(r.error ?? `${this.label} failed`);

    const text = r.out.trim();
    if (!text) throw new Error(`${this.label} returned an empty reply`);

    return {
      model: this.label,
      lines: replyLines(text),
      usage: { tokens: 0, cents: this.centsPerCall },
      estimated: true,
    };
  }
}

/**
 * Members that are present as applications.
 *
 * Reported with whatever they have been observed to do. Grok Bot, for instance,
 * runs a Cloud Agent worker — it EXECUTES work dispatched to this machine, which
 * is a real ability and not a lesser one. What it lacks here is a discovered
 * interface for us to drive it through, which is a gap in our knowledge and a
 * thing that can change, not a property of the member.
 */
export async function discoverPresenceMembers(): Promise<MemberStatus[]> {
  const b = bridge();
  if (!b?.listPresenceMembers) return [];
  try {
    const listed = await b.listPresenceMembers();
    return listed.map((m) => ({
      id: m.id,
      label: m.label,
      // `present`, never `ready`: this member is here, and cannot be asked.
      state: (m.running ? 'present' : 'blocked') as MemberState,
      detail: m.running ? m.note : `${m.note} — not running`,
      model: m.role,
      capabilities: m.running ? (['exec'] as MemberCapability[]) : [],
      rank: 40,
      origin: 'app' as const,
    }));
  } catch {
    return [];
  }
}

/** Build the CLI members this machine offers, with their live status. */
export async function discoverCliMembers(): Promise<
  { agent: CliMemberAgent; status: MemberStatus }[]
> {
  const b = bridge();
  if (!b?.listCliMembers) return [];
  const listed = await b.listCliMembers();
  return Promise.all(
    listed.map(async (m) => {
      const agent = new CliMemberAgent(m.id, m.label, m.centsPerCall);
      const status = await agent.status();
      // Subscription-backed frontier members outrank a local 3B for reasoning.
      // Observed of the CLI members: they answer, and their print mode has
      // write and shell access, so they can also change a repository.
      return {
        agent,
        status: {
          ...status,
          rank: 100,
          origin: 'subscription' as const,
          capabilities: (status.state === 'ready' ? ['chat', 'work'] : []) as MemberCapability[],
        },
      };
    }),
  );
}
