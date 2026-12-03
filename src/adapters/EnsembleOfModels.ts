import { ChatModelAgent, type ChatModelConfig } from '@/adapters/ChatModelAgent';
import {
  discoverCliMembers,
  discoverPresenceMembers,
  type CliMemberAgent,

  type MemberStatus,
} from '@/adapters/CliMemberAgent';
import { imageMemberStatus } from '@/adapters/ImageMemberAgent';
import type { AgentReply, AgentRequest } from '@/agent/types';

/**
 * Several members behind one seam — local endpoints and subscription CLIs alike.
 *
 * A member that cannot answer is LISTED WITH ITS REASON rather than omitted. An
 * ensemble that silently drops its blocked members looks healthy while being
 * diminished, and the operator cannot tell the difference between "Grok agreed"
 * and "Grok was never asked".
 */
export class EnsembleOfModels {
  private readonly http: Map<string, ChatModelAgent>;
  private cli: Map<string, CliMemberAgent> | null = null;
  private cliStatuses: MemberStatus[] = [];
  private presenceStatuses: MemberStatus[] = [];
  private imageStatus: MemberStatus | null = null;
  private discovery: Promise<void> | null = null;

  private readonly template: Omit<ChatModelConfig, 'model' | 'label'> | null;

  constructor(configs: ChatModelConfig[], template?: Omit<ChatModelConfig, 'model' | 'label'>) {
    this.http = new Map(
      configs.map((c) => {
        const agent = new ChatModelAgent(c);
        return [agent.label, agent];
      }),
    );
    this.template = template ?? null;
  }

  /**
   * Find the local models actually installed on this machine.
   *
   * Only runs when nothing was configured explicitly. The ensemble should be
   * what is here, not what a build-time variable remembered — a config file that
   * does not travel with the repo produced an empty ensemble on any other
   * machine, including a fresh clone of this one.
   */
  private async discoverLocal(): Promise<void> {
    if (this.http.size > 0 || !this.template) return;
    const probe = new ChatModelAgent({ ...this.template, model: 'probe', label: 'probe' });
    const tags = await probe.availableModels();
    for (const tag of tags) {
      // A short, readable label; the true model is resolved and shown separately.
      const label = tag.replace(/:latest$/, '');
      this.http.set(label, new ChatModelAgent({ ...this.template, model: tag, label }));
    }
  }

  /** Discover CLI members once; concurrent callers share the same probe. */
  private ensureDiscovered(): Promise<void> {
    if (!this.discovery) {
      this.discovery = this.discoverLocal()
        .catch(() => {})
        .then(() =>
          Promise.all([discoverCliMembers(), discoverPresenceMembers(), imageMemberStatus()]),
        )
        .then(([found, presence, image]) => {
          this.cli = new Map(found.map((f) => [f.agent.label, f.agent]));
          this.cliStatuses = found.map((f) => f.status);
          this.presenceStatuses = presence;
          this.imageStatus = image;
        })
        .catch(() => {
          this.cli = new Map();
          this.cliStatuses = [];
          this.presenceStatuses = [];
        });
    }
    return this.discovery;
  }

  /**
   * Every member and whether it can answer — including the ones that cannot,
   * and WHAT each one actually is.
   *
   * Local members are described by the model the server reports, not by the tag
   * someone typed. Members sharing one set of weights are marked as such: two
   * personas over the same 3B are not two opinions, and an ensemble that
   * presented them as two would be overstating its own diversity.
   */
  async memberStatuses(): Promise<MemberStatus[]> {
    await this.ensureDiscovered();

    const identities = await Promise.all(
      [...this.http.entries()].map(async ([label, agent]) => ({ label, id: await agent.identify() })),
    );

    // A digest shared by more than one member means shared weights.
    const digestCounts = new Map<string, number>();
    for (const { id } of identities) {
      if (id.digest) digestCounts.set(id.digest, (digestCounts.get(id.digest) ?? 0) + 1);
    }

    // Fold aliases together: two tags over one model are one member with two
    // names, and listing both implies a second view that does not exist.
    //
    // Keyed on the RESOLVED model rather than a blob digest: the digest has to
    // be parsed out of a modelfile the server does not always return, and a
    // dedupe that silently stops deduping is worse than one that never claimed
    // to. The resolved model is already known for every local member.
    const resolvedOf = new Map<string, string>();
    for (const { label, id } of identities) {
      resolvedOf.set(label, id.baseModel && id.baseModel !== id.tag ? id.baseModel : id.tag);
    }
    const primaryFor = new Map<string, string>();
    for (const [label, resolved] of resolvedOf) {
      // Prefer the label that names the model itself over a nickname for it.
      const current = primaryFor.get(resolved);
      if (!current || (resolved.startsWith(label) && !resolved.startsWith(current))) {
        primaryFor.set(resolved, label);
      }
    }

    const local: MemberStatus[] = identities.flatMap(({ label, id }) => {
      const base = id.baseModel && id.baseModel !== id.tag ? id.baseModel : id.tag;
      const specs = [id.params, id.quant].filter(Boolean).join(' · ');
      const shared = id.digest && (digestCounts.get(id.digest) ?? 0) > 1;

      // Only the primary alias is listed; the others are named in its detail,
      // so nothing is hidden and nothing is counted twice.
      const resolved = resolvedOf.get(label)!;
      if (primaryFor.get(resolved) !== label) return [];

      const aliases = [...resolvedOf.entries()]
        .filter(([other, r]) => r === resolved && other !== label)
        .map(([other]) => other);

      const parts = [base];
      if (specs) parts.push(specs);
      if (aliases.length) parts.push(`also installed as ${aliases.join(', ')}`);

      return [
        {
          id: label,
          label,
          model: base,
          state: 'ready' as const,
          detail: parts.join(' · '),
          sharesWeights: aliases.length > 0 || !!shared,
          // A local 3B is useful and cheap, and it is not the member you want
          // answering by default when a frontier one is reachable.
          rank: 10,
          origin: 'local' as const,
          capabilities: ['chat' as const],
        },
      ];
    });

    return [
      ...local,
      ...this.cliStatuses,
      ...(this.imageStatus ? [this.imageStatus] : []),
      ...this.presenceStatuses,
    ];
  }

  /**
   * Members that can answer, STRONGEST FIRST, and at most ONE PER SET OF WEIGHTS.
   *
   * Two tags over the same blob are one model wearing two names: asking both
   * spends twice and returns one model's opinion twice, while the roster implies
   * a second view. Configuration should not be able to inflate the ensemble by
   * accident, so the duplicate is dropped here rather than merely labelled.
   *
   * The plainest gesture asks the first of these. Ordering by discovery order
   * meant it asked whichever member happened to be configured first — a local
   * 3B — while a frontier member sat reachable and unused, which is exactly how
   * an ensemble ends up feeling like its weakest member.
   */
  async availableModels(): Promise<string[]> {
    const statuses = await this.memberStatuses();
    const askable = statuses
      // Ask whoever can answer. This reads a member's OBSERVED abilities rather
      // than its category, so a member gains a place here by being able to do
      // the thing, and loses none by being unlike the others.
      .filter((s) => s.state === 'ready' && (s.capabilities ?? []).includes('chat'))
      .sort((a, b) => (b.rank ?? 0) - (a.rank ?? 0));

    const seenModel = new Set<string>();
    return askable
      .filter((s) => {
        // Only local members carry a resolved model; CLI members are distinct.
          if (s.origin !== 'local' || !s.model) return true;
        if (seenModel.has(s.model)) return false;
        seenModel.add(s.model);
        return true;
      })
      .map((s) => s.label);
  }

  /**
   * The member for a request — and for a request that NAMES NO MEMBER, the same
   * one the roster says is first.
   *
   * This used to return `http.values().next().value`: whichever local model the
   * server happened to list first. So the plain gesture went to a 3B nicknamed
   * copy of another 3B, while the roster — which ranks, and folds nicknames
   * together — showed neither of those things, and the header said "asks
   * Claude". The interface named one member and a different one answered.
   *
   * There is one order now, and it is the roster's.
   */
  private async agentFor(label?: string) {
    await this.ensureDiscovered();
    if (label) return this.http.get(label) ?? this.cli?.get(label);
    const [first] = await this.availableModels();
    if (!first) return undefined;
    return this.http.get(first) ?? this.cli?.get(first);
  }

  async askModel(request: AgentRequest): Promise<AgentReply> {
    const agent = await this.agentFor(request.model);
    if (!agent) {
      const presence = this.presenceStatuses.find((p) => p.label === request.model);
      if (presence) {
        throw new Error(
          `${presence.label} is a presence, not a callable member — ${presence.detail}`,
        );
      }
      throw new Error(`no member named ${request.model ?? '(default)'}`);
    }
    return agent.askModel(request);
  }

  /**
   * Ask every ANSWERABLE member the same question. Failures are returned beside
   * the replies: one member being down is a fact about the ensemble worth
   * recording, not a reason to lose the answers the others gave.
   */
  async askAll(
    request: AgentRequest,
  ): Promise<{ replies: AgentReply[]; failures: { model: string; reason: string }[] }> {
    const labels = await this.availableModels();
    const settled = await Promise.allSettled(
      labels.map((label) => this.askModel({ ...request, model: label })),
    );

    const replies: AgentReply[] = [];
    const failures: { model: string; reason: string }[] = [];
    settled.forEach((r, i) => {
      if (r.status === 'fulfilled') replies.push(r.value);
      else
        failures.push({
          model: labels[i],
          reason: r.reason instanceof Error ? r.reason.message : String(r.reason),
        });
    });

    return { replies, failures };
  }
}
