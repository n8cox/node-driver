import type { DriverNode } from '@/types/ensemble';
import type { MemberState } from '@/adapters/CliMemberAgent';

export interface EnsembleMemberStatus {
  id: string;
  label: string;
  state: MemberState;
  detail: string;
  /** What the member actually is — the model, not the nickname. */
  model?: string;
  /** Another member runs the same weights, so this is not a second opinion. */
  sharesWeights?: boolean;
  /** What the member has been observed to do — discovered, not assigned. */
  capabilities?: ('chat' | 'work' | 'image' | 'exec')[];
  origin?: 'local' | 'subscription' | 'app';
}

export interface ModelTrayProps {
  drivers: DriverNode[];
  loading: boolean;
  /** Author keys whose nodes are filtered out of the node view. */
  hidden: ReadonlySet<string>;
  onToggleHidden: (authorKey: string) => void;
  /** How many nodes each author owns in the node view. */
  counts: ReadonlyMap<string, number>;
  /** Driver ids expanded to show that model's own nodes. */
  expandedIds: ReadonlySet<string>;
  expandingIds: ReadonlySet<string>;
  expandErrors: ReadonlyMap<string, string>;
  onToggleExpand: (id: string, hasChildren: boolean) => void;
  collapsed: boolean;
  onToggleCollapsed: () => void;
  /** Real ensemble members and whether each can answer. */
  members?: EnsembleMemberStatus[];
}

/** A driver's name reduced to the key an outline line carries as its author. */
export function authorKeyFor(name: string): string {
  return name.trim().toLowerCase().split(/[\s·/]+/)[0] ?? name.toLowerCase();
}

/**
 * The model tray — the roster as a left rail rather than a separate page.
 *
 * Two controls per member, because "show/hide the nodes of each model" means
 * both things and they are not the same:
 *   • the dot FILTERS that model's nodes out of the node view
 *   • the chevron EXPANDS the model to display its own nodes here in the tray
 * Keeping the roster as a rail makes it a lens on the node space instead of a
 * second screen you have to leave the work to consult.
 */
export function ModelTray({
  drivers,
  loading,
  hidden,
  onToggleHidden,
  counts,
  expandedIds,
  expandingIds,
  expandErrors,
  onToggleExpand,
  collapsed,
  onToggleCollapsed,
  members = [],
}: ModelTrayProps) {
  return (
    <aside className={`tray${collapsed ? ' tray-collapsed' : ''}`} aria-label="Models">
      <button
        type="button"
        className="tray-handle"
        onClick={onToggleCollapsed}
        title={collapsed ? 'Show models' : 'Hide models'}
        aria-label={collapsed ? 'Show models' : 'Hide models'}
        aria-expanded={!collapsed}
      >
        {collapsed ? '›' : '‹'}
      </button>

      {!collapsed && (
        <>
          {members.length > 0 && (
            <>
              <div className="tray-title">Ensemble</div>
              <ul className="tray-list">
                {members.map((m) => {
                  const key = authorKeyFor(m.label);
                  const owned = counts.get(key) ?? 0;
                  const filteredOut = hidden.has(key);
                  return (
                  <li key={m.id}>
                    <div
                      className={`tray-member tray-member-${m.state}${filteredOut ? ' tray-member-filtered' : ''}`}
                      title={m.detail}
                    >
                      {/* Clicking a member FILTERS the outline to hide its
                          lines. It was a plain dot before: clickable-looking
                          and inert, which is worse than not looking clickable
                          at all. It also could not have worked — every line an
                          ensemble round wrote was authored by the ensemble, so there
                          was nothing of Claude's to hide. */}
                      <button
                        type="button"
                        className="tray-member-dot tray-member-dot-button"
                        onClick={() => onToggleHidden(key)}
                        aria-pressed={!filteredOut}
                        title={
                          owned === 0
                            ? `${m.label} has said nothing in this view`
                            : `${filteredOut ? 'Show' : 'Hide'} ${owned} line${owned === 1 ? '' : 's'} from ${m.label}`
                        }
                      >
                        {filteredOut
                          ? '◌'
                          : m.state === 'ready'
                            ? '●'
                            : m.state === 'present'
                              ? '○'
                              : m.state === 'blocked'
                                ? '✗'
                                : '?'}
                      </button>
                      <span className="tray-member-id">
                        <span className="tray-name">{m.label}</span>
                        {/* The model, not the nickname — a tag can be a persona
                            over someone else's weights. */}
                        {/* The sub-line says what it IS and what it can DO.
                            Abilities used to sit in the narrow right column,
                            where "chat · work · exec" was clipped to "CHAT · W…". */}
                        {((m.model && m.model !== m.label) || (m.state === 'ready' && (m.capabilities ?? []).length > 0)) && (
                          <span className="tray-member-model">
                            {[
                              m.model && m.model !== m.label ? m.model : null,
                              m.state === 'ready' ? (m.capabilities ?? []).join(' · ') : null,
                            ]
                              .filter(Boolean)
                              .join(' — ')}
                          </span>
                        )}
                      </span>
                      {m.sharesWeights && (
                        <span className="tray-member-warn" title="Another member runs the same weights">
                          same weights
                        </span>
                      )}
                      {/* What it can do, not what it is. A member with nothing
                          listed has no interface we have found YET — an open
                          question, not a verdict. */}
                      <span
                        className="tray-member-state"
                        // The name keeps the room, so this can be clipped —
                        // which means the full text has to be reachable.
                        title={
                          m.state === 'present'
                            ? 'This member is running, and there is no way to ask it anything.'
                            : (m.capabilities ?? []).join(' · ') || m.state
                        }
                      >
                        {/* A present member is here but cannot be asked, so it
                            says so rather than listing abilities that only
                            describe what it does on its own. */}
                        {m.state === 'present'
                          ? 'cannot be asked'
                          : m.state === 'ready'
                            ? (m.capabilities ?? []).length > 0
                              ? ''
                              : 'no interface yet'
                            : m.state}
                      </span>
                      {owned > 0 && <span className="tray-count">{owned}</span>}
                    </div>
                  </li>
                  );
                })}
              </ul>
            </>
          )}

          {/* Locally the only roster entry that is always true is you; calling
              that list "Models" put a person under a heading for software. */}
          <div className="tray-title">
            {drivers.length > 0 && drivers.every((d) => d.role === 'human') ? 'You' : 'Models'}
          </div>

          {loading && drivers.length === 0 && <div className="tray-empty">loading…</div>}
          {!loading && drivers.length === 0 && <div className="tray-empty">no members</div>}

          <ul className="tray-list">
            {drivers.map((driver) => {
              const key = authorKeyFor(driver.name);
              const filteredOut = hidden.has(key);
              const owned = counts.get(key) ?? 0;
              const open = expandedIds.has(driver.id);
              const busy = expandingIds.has(driver.id);
              const failed = expandErrors.get(driver.id);

              return (
                <li key={driver.id} className="tray-entry">
                  <div className={`tray-item${filteredOut ? ' tray-item-off' : ''}`}>
                    <button
                      type="button"
                      className="tray-expand"
                      onClick={() => onToggleExpand(driver.id, driver.hasChildren !== false)}
                      aria-expanded={open}
                      aria-label={`${open ? 'Hide' : 'Show'} nodes of ${driver.name}`}
                    >
                      {busy ? '⋯' : open ? '▾' : '▸'}
                    </button>

                    <button
                      type="button"
                      className="tray-dot"
                      onClick={() => onToggleHidden(key)}
                      aria-pressed={!filteredOut}
                      title={
                        owned === 0
                          ? `${driver.name} owns no nodes in this view`
                          : `${filteredOut ? 'Show' : 'Hide'} ${owned} node${owned === 1 ? '' : 's'} from ${driver.name}`
                      }
                    >
                      {filteredOut ? '◌' : '●'}
                    </button>

                    <span className="tray-name" title={driver.purpose}>
                      {driver.name}
                    </span>
                    {owned > 0 && <span className="tray-count">{owned}</span>}
                    {driver.bodyState.driving && <span className="tray-driving">driving</span>}
                  </div>

                  {open && (
                    <ul className="tray-children">
                      {failed && <li className="tray-child tray-child-error">{failed}</li>}
                      {!failed && !busy && (driver.children?.length ?? 0) === 0 && (
                        <li className="tray-child tray-child-empty">no nodes</li>
                      )}
                      {(driver.children ?? []).map((child) => (
                        <li key={child.id} className="tray-child" title={child.bodyState.activityLine}>
                          {child.name}
                        </li>
                      ))}
                    </ul>
                  )}
                </li>
              );
            })}
          </ul>
        </>
      )}
    </aside>
  );
}
