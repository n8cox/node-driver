import type { AgentReply, AgentRequest } from '@/agent/types';
import { replyLines } from '@/agent/replyLines';

export interface ChatModelConfig {
  /** Base URL of an Ollama-style chat endpoint, e.g. http://127.0.0.1:11434 */
  baseUrl: string;
  /** Model name the endpoint knows. */
  model: string;
  /** Label shown in the UI and stamped on reply nodes. */
  label?: string;
  /** Cost per 1000 tokens in cents. Zero for a local model — free, not unmetered. */
  centsPerKToken?: number;
  fetch?: typeof fetch;
}

const SYSTEM = [
  'You are a member of an ensemble working inside an outliner.',
  'Answer as a short nested outline, one point per line.',
  'Indent sub-points with two spaces. No preamble, no markdown bullets, no code fences.',
  'Be concrete and brief: at most 6 lines.',
].join(' ');

/**
 * A real model behind the ensemble seam, speaking the Ollama/OpenAI-style chat
 * shape.
 *
 * It reports token usage from the endpoint's own counters rather than guessing,
 * and marks the reply `estimated` when the endpoint declines to say — the ledger
 * is only as honest as what it is told, so an unmeasured call must announce
 * itself instead of quietly costing nothing.
 */
export class ChatModelAgent {
  private readonly baseUrl: string;
  private readonly model: string;
  readonly label: string;
  private readonly centsPerKToken: number;
  private readonly fetchFn: typeof fetch;

  constructor(config: ChatModelConfig) {
    this.baseUrl = config.baseUrl.replace(/\/$/, '');
    this.model = config.model;
    this.label = config.label ?? config.model;
    this.centsPerKToken = config.centsPerKToken ?? 0;
    this.fetchFn = config.fetch ?? fetch.bind(globalThis);
  }

  /**
   * What this member ACTUALLY is, from the server rather than from its nickname.
   *
   * A tag is a label someone chose; it can be a persona over another model's
   * weights. Reporting the nickname as the model would let two members that
   * share a single set of weights look like two opinions.
   */
  async identify(): Promise<{
    tag: string;
    family?: string;
    params?: string;
    quant?: string;
    baseModel?: string;
    digest?: string;
  }> {
    try {
      const res = await this.fetchFn(`${this.baseUrl}/api/show`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({ model: this.model }),
      });
      if (!res.ok) return { tag: this.model };
      const body = (await res.json()) as {
        details?: {
          family?: string;
          parameter_size?: string;
          quantization_level?: string;
          parent_model?: string;
        };
        modelfile?: string;
      };
      const d = body.details ?? {};
      // The blob a model is built FROM is the thing that decides whether two
      // members are really two models.
      const from = /^FROM\s+.*sha256-([0-9a-f]{12})/m.exec(body.modelfile ?? '');
      return {
        tag: this.model,
        family: d.family,
        params: d.parameter_size,
        quant: d.quantization_level,
        baseModel: d.parent_model || undefined,
        digest: from?.[1],
      };
    } catch {
      return { tag: this.model };
    }
  }

  async availableModels(): Promise<string[]> {
    try {
      const res = await this.fetchFn(`${this.baseUrl}/api/tags`, {
        headers: { Accept: 'application/json' },
      });
      if (!res.ok) return [];
      const body = (await res.json()) as { models?: { name?: string }[] };
      return (body.models ?? []).map((m) => m.name ?? '').filter(Boolean);
    } catch {
      return [];
    }
  }

  async askModel(request: AgentRequest): Promise<AgentReply> {
    const where = request.context.length
      ? `It sits under: ${request.context.join(' › ')}.`
      : 'It is a top-level node.';

    const res = await this.fetchFn(`${this.baseUrl}/api/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({
        model: this.model,
        stream: false,
        messages: [
          { role: 'system', content: SYSTEM },
          { role: 'user', content: `${where}\n\nNode: ${request.prompt}` },
        ],
      }),
    });

    if (!res.ok) {
      throw new Error(`${this.label} returned ${res.status}`);
    }

    const body = (await res.json()) as {
      message?: { content?: string };
      prompt_eval_count?: number;
      eval_count?: number;
    };

    const text = (body.message?.content ?? '').trim();
    if (!text) throw new Error(`${this.label} returned an empty reply`);

    const counted =
      typeof body.prompt_eval_count === 'number' || typeof body.eval_count === 'number';
    const tokens = (body.prompt_eval_count ?? 0) + (body.eval_count ?? 0);

    return {
      model: this.label,
      // Models emit markdown bullets whatever the system prompt says; the
      // marker is presentation, and the node's own bullet already carries it.
      lines: replyLines(text),
      usage: {
        tokens,
        cents: Math.ceil((tokens / 1000) * this.centsPerKToken),
      },
      ...(counted ? {} : { estimated: true }),
    };
  }
}
