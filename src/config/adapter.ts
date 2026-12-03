import { EnsembleOfModels } from '@/adapters/EnsembleOfModels';
import { hasCliMembers } from '@/adapters/CliMemberAgent';
import { FileOutlineStore, hasOutlineStore } from '@/adapters/FileOutlineStore';
import { createModelFetch, hasDesktopModelBridge } from '@/lib/desktopModel';
import type { EnsembleAdapter } from '@/adapters/EnsembleAdapter';
import { HttpAdapter } from '@/adapters/HttpAdapter';
import { SampleAdapter } from '@/adapters/SampleAdapter';
import type { AdapterKind } from '@/types/ensemble';

function resolveKind(): AdapterKind {
  const raw = import.meta.env.VITE_ADAPTER ?? 'sample';
  return raw === 'http' ? 'http' : 'sample';
}

/**
 * Attach a real model to whatever adapter is serving the nodes.
 *
 * Kept as composition rather than inheritance so the node store and the model
 * are independent: demo nodes with a real model, or real nodes with none, are
 * both valid and neither requires a new adapter class.
 */
function withModel(adapter: EnsembleAdapter): EnsembleAdapter {
  // In the packaged app the main process owns the model origin, so the renderer
  // uses bare paths and the relay supplies the host.
  const desktop = hasDesktopModelBridge();
  const baseUrl = desktop ? '' : import.meta.env.VITE_MODEL_URL;
  /**
   * Local members are DISCOVERED, not configured.
   *
   * The member list used to come from VITE_MODEL_NAME, baked in at build time
   * from a gitignored file — so a fresh clone had an empty ensemble and the app
   * only worked on the machine it was built on. The ensemble should be whatever
   * is actually installed here; an env var remains only as an override for
   * someone who wants a subset.
   */
  const configured = String(import.meta.env.VITE_MODEL_NAME ?? '')
    .split(',')
    .map((n) => n.trim())
    .filter(Boolean);

  // A local endpoint is reachable either directly or through the desktop relay.
  const hasLocal = !!(baseUrl || desktop);
  const cents = Number(import.meta.env.VITE_MODEL_CENTS_PER_KTOKEN ?? 0) || 0;
  const hasCli = hasCliMembers();
  if (!hasLocal && !hasCli) return adapter;

  const template = hasLocal
    ? {
        baseUrl,
        centsPerKToken: cents,
        ...(desktop ? { fetch: createModelFetch() } : {}),
      }
    : undefined;

  const agent = new EnsembleOfModels(
    (hasLocal ? configured : []).map((entry) => {
      const [model, label] = entry.split('=');
      return { ...template!, model, label: label || model };
    }),
    template,
  );

  return {
    ...adapter,
    getIdentity: () => adapter.getIdentity(),
    getMainDrivers: () => adapter.getMainDrivers(),
    expandNode: (id: string) => adapter.expandNode(id),
    ...(adapter.getOutline ? { getOutline: () => adapter.getOutline!() } : {}),
    ...(adapter.applyOutlineDiff
      ? { applyOutlineDiff: (d) => adapter.applyOutlineDiff!(d) }
      : {}),
    askModel: (req) => agent.askModel(req),
    askAllModels: (req) => agent.askAll(req),
    availableModels: () => agent.availableModels(),
    memberStatuses: () => agent.memberStatuses(),
  };
}

/** Factory — selects adapter from VITE_ADAPTER env (default: sample). */
/** What a brand-new outline starts with — replaced the moment anything is written. */
const SEED_OUTLINE = [
  {
    id: 'seed-1',
    parentId: null,
    order: 1,
    text: 'Start here — type a node above, then ⌘Enter to ask, ⌘⌥Enter to build, ⌘I to draw',
    author: 'operator',
    status: 'note' as const,
  },
];

/** The one roster entry that is always true locally: you. */
const LOCAL_OPERATOR = {
  id: 'local-operator',
  name: 'Operator',
  purpose: 'You — the lines you wrote yourself',
  role: 'human' as const,
  bodyState: { state: 'present', driving: false, activityLine: '' },
  hasChildren: false,
};

/**
 * Give an adapter a DURABLE outline when the desktop store is available.
 *
 * The sample outline is a demo; anything written into it vanished on restart.
 * Work that is meant to be returned to has to survive being closed.
 */
function withDurableOutline(adapter: EnsembleAdapter): EnsembleAdapter {
  if (!hasOutlineStore()) return adapter;
  const store = new FileOutlineStore(SEED_OUTLINE);
  return {
    ...adapter,
    // With a durable outline the work is real, so the header must not go on
    // describing the demo ("Research Lab Ensemble", "1 driving", "sample
    // adapter") and the rail must not list demo bots beside the real members.
    getIdentity: async () => ({
      id: 'local-outline',
      name: 'Your outline',
      description: 'Saved on this Mac. The ensemble is whoever is installed here.',
      storage: 'saved on this Mac',
    }),
    getMainDrivers: async () => [LOCAL_OPERATOR],
    expandNode: async () => [],
    getOutline: () => store.getOutline(),
    applyOutlineDiff: (d) => store.applyOutlineDiff(d),
    // The same live channel the remote backend uses, so a write from anywhere
    // else shows up here instead of being quietly overwritten.
    onOutlineChanged: (listener) => store.onChanged(() => listener(0)),
  };
}

export function createAdapter(): EnsembleAdapter {
  const kind = resolveKind();

  if (kind === 'http') {
    const baseUrl = import.meta.env.VITE_HTTP_BASE_URL ?? 'http://localhost:8787';
    const token = import.meta.env.VITE_HTTP_TOKEN;
    return withModel(withDurableOutline(new HttpAdapter({ baseUrl, token })));
  }

  return withModel(withDurableOutline(new SampleAdapter()));
}

export function getAdapterKind(): AdapterKind {
  return resolveKind();
}
