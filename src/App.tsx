import { useCallback, useMemo, useState } from 'react';
import { IdentityStrip } from '@/components/IdentityStrip';
import { ModelTray } from '@/components/ModelTray';
import { OutlineCanvas } from '@/components/OutlineCanvas';
import { createAdapter } from '@/config/adapter';
import { supportsOutline } from '@/adapters/EnsembleAdapter';
import { useEnsemble } from '@/hooks/useEnsemble';
import { useKeyboardRefresh } from '@/hooks/useKeyboardRefresh';
import { useAgent } from '@/hooks/useAgent';
import { useOutline } from '@/hooks/useOutline';
import { countByAuthor } from '@/outline/tree';
import { countMainDriving } from '@/lib/rosterSummary';
import { budgetFromStorage } from '@/agent/budget';

/**
 * NODES is the working surface — the node graph linearized so it can be read
 * and edited. The model tray on the left is the roster, kept as a LENS on the
 * same node space rather than a separate page: switching a model off hides its
 * nodes here instead of sending you to another screen to look at it.
 */
export function App() {
  const adapter = useMemo(() => createAdapter(), []);
  const editable = useMemo(() => supportsOutline(adapter), [adapter]);

  const [hidden, setHidden] = useState<ReadonlySet<string>>(() => new Set());
  const [trayCollapsed, setTrayCollapsed] = useState(false);

  const {
    identity,
    drivers,
    loading,
    error,
    expandedIds,
    expandingIds,
    expandErrors,
    toggleExpand,
    refresh,
  } = useEnsemble(adapter);
  const outline = useOutline(adapter);
  // The cap the operator set, if any — see budgetFromStorage.
  const agent = useAgent(adapter, outline, budgetFromStorage());

  const drivingCount = useMemo(() => countMainDriving(drivers), [drivers]);
  const counts = useMemo(() => countByAuthor(outline.lines), [outline.lines]);

  useKeyboardRefresh(() => {
    void refresh();
    void outline.refresh();
  }, !loading);

  const toggleAuthor = useCallback((key: string) => {
    setHidden((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }, []);

  return (
    <div className="app">
      <IdentityStrip
        identity={identity}
        loading={loading}
        drivingCount={drivingCount}
        onRefresh={() => {
          void refresh();
          void outline.refresh();
        }}
      />

      {error && (
        <div className="error-banner" role="alert">
          <span className="error-banner-text">{error}</span>
          <button
            type="button"
            className="error-retry-btn"
            onClick={() => void refresh()}
            disabled={loading}
          >
            retry
          </button>
        </div>
      )}

      <div className="agent-bar">
        <span className={`agent-state${agent.available ? ' agent-state-on' : ''}`}>
          {agent.available ? 'ensemble reachable' : 'no model reachable'}
        </span>
        <span className="agent-hint">
          {/* The label used to name one member — "asks Claude" — while the code
              asked whoever was discovered first. Now it says what actually
              happens, and what happens is the ensemble. */}
          ⌘Enter asks the ensemble
          {agent.members.length > 1 ? ` (${agent.members.length} members)` : ''} · ⌘⇧Enter
          asks each separately
          {agent.workspaces.length > 0 && (
            <>
              {' · ⌘⌥Enter works in '}
              {/* A picker, not a label. Both repositories were configured and
                  ⌘⌥Enter could only ever reach the first, so the app this
                  outline is about could not be worked on from it. */}
              <select
                className="workspace-picker"
                aria-label="Repository that ⌘⌥Enter will change"
                value={agent.workspaceId ?? agent.workspaces[0].id}
                onChange={(e) => agent.setWorkspaceId(e.target.value)}
              >
                {agent.workspaces.map((w) => (
                  <option key={w.id} value={w.id}>
                    {w.label}
                  </option>
                ))}
              </select>
            </>
          )}
          {agent.canImagine && ' · ⌘I draws it'}
        </span>
        <span className="agent-budget" title="Calls this session. Every member is a subscription or a local model — nothing here is billed.">
          {agent.budgetLine}
        </span>
      </div>

      {agent.notice && (
        <div className="agent-notice" role="status">
          <span>{agent.notice}</span>
          <button type="button" onClick={agent.clearNotice}>
            dismiss
          </button>
        </div>
      )}

      <div className="workspace">
        <ModelTray
          drivers={drivers}
          loading={loading}
          hidden={hidden}
          onToggleHidden={toggleAuthor}
          counts={counts}
          expandedIds={expandedIds}
          expandingIds={expandingIds}
          expandErrors={expandErrors}
          onToggleExpand={(id, has) => void toggleExpand(id, has)}
          members={agent.statuses}
          collapsed={trayCollapsed}
          onToggleCollapsed={() => setTrayCollapsed((c) => !c)}
        />

        <main className="main">
          {editable ? (
            <OutlineCanvas
              outline={outline}
              author="operator"
              hiddenAuthors={hidden}
              // ⌘Enter is THE gesture, so it runs the ensemble: everyone
              // answers, one member drafts a plain sentence, the others approve
              // it. It used to send the node to whichever member came first.
              onAsk={agent.available ? (id) => void agent.askEnsemble(id) : undefined}
              onAskAll={agent.available ? (id) => void agent.askAll(id) : undefined}
              onWork={agent.workspaces.length ? (id) => void agent.work(id) : undefined}
              onImagine={agent.canImagine ? (id) => void agent.imagine(id) : undefined}
              askPending={agent.pending}
            />
          ) : (
            <div className="outline-empty">
              This adapter serves the roster only — it does not expose the node projection.
            </div>
          )}
        </main>
      </div>

      <footer className="footer">
        <span>Machine Intelligence Ensembles — Node Driver v0.3</span>
        <span className="footer-sep">·</span>
        <span>Nodes + models: two projections of one node space</span>
      </footer>
    </div>
  );
}
