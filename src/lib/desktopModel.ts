/**
 * The desktop escape hatch for model calls.
 *
 * A packaged renderer is a `file://` origin and cannot reach a local model
 * server directly. The main process can, so it relays. This presents that relay
 * as an ordinary `fetch`, which keeps ChatModelAgent identical in the browser
 * and in the app.
 */
interface DesktopModelBridge {
  modelFetch?: (options: {
    path: string;
    method?: string;
    body?: string | null;
  }) => Promise<{ ok: boolean; status: number; body: string; error?: string }>;
  modelBaseUrl?: () => Promise<string>;
}

function bridge(): DesktopModelBridge | null {
  const b = (globalThis as { nodeDriverDesktop?: DesktopModelBridge }).nodeDriverDesktop;
  return b && typeof b.modelFetch === 'function' ? b : null;
}

/** True when model calls must go through the main process. */
export function hasDesktopModelBridge(): boolean {
  return bridge() !== null;
}

/** A `fetch` that relays through the main process; only the path is forwarded. */
export function createModelFetch(): typeof fetch {
  const b = bridge();
  if (!b?.modelFetch) throw new Error('no desktop model bridge available');

  return (async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const raw = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    let path = raw;
    try {
      const parsed = new URL(raw, 'http://bridge.invalid');
      path = `${parsed.pathname}${parsed.search}`;
    } catch {
      /* already a path */
    }

    const result = await b.modelFetch!({
      path,
      method: (init?.method ?? 'GET').toUpperCase(),
      body: typeof init?.body === 'string' ? init.body : null,
    });

    if (!result.ok && result.status === 0) {
      // A transport failure, not an HTTP error — surface it the way fetch does.
      throw new TypeError(result.error ?? 'model bridge request failed');
    }

    return new Response(result.body, {
      status: result.status,
      headers: { 'Content-Type': 'application/json' },
    });
  }) as typeof fetch;
}
