import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { MEMBER_DETAIL_HEADING } from '@/agent/consensus';
import { authorChip } from '@/lib/authorChip';
import {
  clipSubtree,
  clipToText,
  cycleStatus,
  indent,
  insertClip,
  insertRoot,
  insertSibling,
  mergeIntoPrev,
  moveNode,
  outdent,
  parseIndentedText,
  removeEmpty,
  removeSubtree,
  toggleCollapse,
  type ClippedLine,
} from '@/outline/ops';
import {
  ancestorIds,
  nextVisible,
  previousVisible,
  searchRows,
  withAuthorsHidden,
} from '@/outline/tree';
import type { OutlineRow } from '@/types/outline';
import type { UseOutlineResult } from '@/hooks/useOutline';

/** Status glyph per line state. Moon phases carry progress; the rest are markers. */
const GLYPH: Record<string, string> = {
  new: '○',
  crescent: '◔',
  quarter: '◑',
  half: '◑',
  gibbous: '◕',
  full: '●',
  done: '✓',
  flag: '⚑',
  note: '·',
  blocked: '✗',
  failed: '✗',
};

export interface OutlineCanvasProps {
  outline: UseOutlineResult;
  /** Author stamped on lines this window creates. */
  author: string;
  /** Model keys switched off in the tray; their nodes are hidden. */
  hiddenAuthors?: ReadonlySet<string>;
  /** Ask the ensemble about a node (⌘Enter). Absent when nothing is reachable. */
  onAsk?: (nodeId: string) => void;
  /** Ask EVERY member the same node (⌘⇧Enter). */
  onAskAll?: (nodeId: string) => void;
  /** Dispatch the node as WORK against a repository (⌘⌥Enter). */
  onWork?: (nodeId: string) => void;
  /** Render the node as an image (⌘I). */
  onImagine?: (nodeId: string) => void;
  /** Nodes waiting on a reply. */
  askPending?: ReadonlySet<string>;
}

/**
 * The OUTLINE projection — bullets that edit like an outliner.
 *
 * Editing grammar comes first; canvas behaviours grow into this space
 * afterwards. Every keystroke maps to a pure op
 * in `@/outline/ops`, so the behaviour under test and the behaviour on screen
 * are the same function.
 */
export function OutlineCanvas({
  outline,
  author,
  hiddenAuthors,
  onAsk,
  onAskAll,
  onWork,
  onImagine,
  askPending,
}: OutlineCanvasProps) {
  const {
    lines,
    loading,
    error,
    dropped,
    editable,
    focusId,
    setFocusId,
    mutate,
    editText,
    undo,
    redo,
    canUndo,
    canRedo,
    liveConnected,
  } = outline;

  const inputs = useRef(new Map<string, HTMLTextAreaElement>());
  const pendingCaret = useRef<{ id: string; at: number } | null>(null);
  /** Internal clipboard — richer than text, so a copy keeps status and shape. */
  const clip = useRef<ClippedLine[]>([]);

  const [query, setQuery] = useState('');
  const [draft, setDraft] = useState('');
  /** Zoom root — WorkFlowy's focus mode; null is the whole outline. */
  const [zoomId, setZoomId] = useState<string | null>(null);

  // The tray's switches narrow the node space before search runs over it.
  const shown = useMemo(
    () => (hiddenAuthors && hiddenAuthors.size ? withAuthorsHidden(lines, hiddenAuthors) : lines),
    [lines, hiddenAuthors],
  );

  const { rows, matched } = useMemo(
    () => searchRows(shown, query, zoomId, focusId),
    [shown, query, zoomId, focusId],
  );

  const trail = useMemo(
    () => (zoomId ? [...ancestorIds(lines, zoomId)].reverse() : []),
    [lines, zoomId],
  );
  const zoomLine = zoomId ? lines.find((l) => l.id === zoomId) ?? null : null;

  // A zoom root that was deleted must not strand the view on an empty screen.
  useEffect(() => {
    if (zoomId && !lines.some((l) => l.id === zoomId)) setZoomId(null);
  }, [lines, zoomId]);

  /**
   * Undo/redo are bound to the DOCUMENT, not to a bullet.
   *
   * They used to live on the textarea's key handler, which meant they died at
   * the exact moment they were most wanted: an undo that removes the focused
   * line leaves focus on <body>, so the next Cmd-Z reached nothing and the
   * outline appeared frozen. Keyboard history must not depend on a line
   * surviving the edit being undone.
   */
  useEffect(() => {
    if (!editable) return;
    const onKey = (e: KeyboardEvent) => {
      // Zooming in is a double-click on a bullet, which leaves focus on <body>.
      // Bound to the textarea, Escape did nothing in precisely the state the
      // user arrives in — while the UI advertised "Esc to zoom out".
      if (e.key === 'Escape') {
        setZoomId((cur) => {
          if (cur) e.preventDefault();
          return null;
        });
        return;
      }
      if (!(e.metaKey || e.ctrlKey)) return;
      if (e.key !== 'z' && e.key !== 'Z') return;
      e.preventDefault();
      void (e.shiftKey ? redo() : undo());
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [editable, redo, undo]);

  useEffect(() => {
    if (!focusId) return;
    const el = inputs.current.get(focusId);
    if (!el) return;
    el.focus();
    const pending = pendingCaret.current;
    if (pending && pending.id === focusId) {
      el.setSelectionRange(pending.at, pending.at);
      pendingCaret.current = null;
    }
  }, [focusId, rows]);

  const doPaste = useCallback(
    async (id: string, e: React.ClipboardEvent<HTMLTextAreaElement>) => {
      const text = e.clipboardData?.getData('text/plain') ?? '';
      const el = e.currentTarget;
      const multiline = /\r|\n/.test(text.trim());
      const emptyLine = el.value === '';

      // A single-line paste into a line with text is ordinary text editing.
      if (!multiline && !emptyLine) return;
      if (!text.trim()) return;

      e.preventDefault();
      const parsed = parseIndentedText(text);
      if (parsed.length === 0) return;

      // Pasting into an empty bullet should fill it, not leave a blank above.
      if (emptyLine && parsed.length >= 1) {
        editText(id, parsed[0].text);
        const rest = parsed.slice(1).map((c) => ({ ...c, depth: Math.max(0, c.depth - 1) }));
        if (rest.length === 0) return;
        const d = insertClip(lines, id, rest, { author });
        await mutate(d, d.firstId ?? id);
        return;
      }

      const d = insertClip(lines, id, parsed, { author });
      await mutate(d, d.firstId ?? id);
    },
    [author, editText, lines, mutate],
  );

  const onKeyDown = useCallback(
    (e: React.KeyboardEvent<HTMLTextAreaElement>, row: OutlineRow) => {
      const { line } = row;
      const el = e.currentTarget;
      const text = el.value;
      const caretAtStart = el.selectionStart === 0 && el.selectionEnd === 0;
      const noSelection = el.selectionStart === el.selectionEnd;
      const mod = e.metaKey || e.ctrlKey;

      // Subtree clipboard, but only when no text is selected — with a selection
      // these belong to the text, which is the rule every outliner follows.
      if (mod && !e.shiftKey && noSelection && ['c', 'x', 'C', 'X'].includes(e.key)) {
        e.preventDefault();
        clip.current = clipSubtree(lines, line.id);
        void navigator.clipboard?.writeText(clipToText(clip.current)).catch(() => {});
        if (e.key.toLowerCase() === 'x') {
          const prev = previousVisible(rows, line.id);
          void mutate(removeSubtree(lines, line.id), prev?.id ?? null);
        }
        return;
      }

      if (mod && !e.shiftKey && noSelection && (e.key === 'v' || e.key === 'V')) {
        // Prefer the internal clip: it carries status and exact shape. With none,
        // fall through so the native paste event handles outside text.
        if (clip.current.length === 0) return;
        e.preventDefault();
        const d = insertClip(lines, line.id, clip.current, { author });
        void mutate(d, d.firstId ?? line.id);
        return;
      }

      // ⌘Enter SENDS the node to the ensemble — the spec's send gesture. Checked
      // before plain Enter, which would otherwise swallow it into a new line.
      // ⌘I draws the node with the image member.
      if (mod && (e.key === 'i' || e.key === 'I')) {
        e.preventDefault();
        onImagine?.(line.id);
        return;
      }

      if (e.key === 'Enter' && mod) {
        e.preventDefault();
        // ⌥ dispatches the node as WORK — a change to a repository, not a
        // question. ⇧ puts it to every member; the comparison is the point.
        if (e.altKey) onWork?.(line.id);
        else if (e.shiftKey) onAskAll?.(line.id);
        else onAsk?.(line.id);
        return;
      }

      if (e.key === 'Enter') {
        e.preventDefault();
        if (text === '' && line.parentId != null) {
          void mutate(outdent(lines, line.id), line.id);
          return;
        }
        const d = insertSibling(lines, line.id, { author });
        void mutate(d, d.newId);
        return;
      }

      if (e.key === 'Tab') {
        e.preventDefault();
        void mutate(e.shiftKey ? outdent(lines, line.id) : indent(lines, line.id), line.id);
        return;
      }

      if (e.key === 'Backspace' && text === '') {
        e.preventDefault();
        const prev = previousVisible(rows, line.id);
        // Land at the END of the line above, ready to keep typing.
        if (prev) pendingCaret.current = { id: prev.id, at: prev.text.length };
        void mutate(removeEmpty(lines, line.id), prev?.id ?? null);
        return;
      }

      if (e.key === 'Backspace' && caretAtStart && noSelection) {
        const d = mergeIntoPrev(lines, line.id);
        if (!d.mergedInto) return;
        e.preventDefault();
        const prevLine = lines.find((l) => l.id === d.mergedInto);
        pendingCaret.current = { id: d.mergedInto, at: prevLine?.text.length ?? 0 };
        void mutate(d, d.mergedInto);
        return;
      }

      if ((e.key === 'ArrowUp' || e.key === 'ArrowDown') && e.altKey && e.shiftKey) {
        e.preventDefault();
        void mutate(moveNode(lines, line.id, e.key === 'ArrowDown' ? 1 : -1), line.id);
        return;
      }

      if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
        // On a line that fits on one row there is nowhere for the caret to go
        // inside it, so the arrow moves between lines at once. It used to wait
        // for the caret to reach the very start or end, which cost a second
        // press almost every time. A wrapped line still moves through its rows.
        const up = e.key === 'ArrowUp';
        if (!noSelection) return;
        if (up ? !caretOnEdgeRow(el, 'first') : !caretOnEdgeRow(el, 'last')) return;
        const target = up ? previousVisible(rows, line.id) : nextVisible(rows, line.id);
        if (!target) return;
        e.preventDefault();
        // Going up lands at the end of the line above, going down at the start
        // of the line below — where reading would continue.
        pendingCaret.current = { id: target.id, at: up ? target.text.length : 0 };
        setFocusId(target.id);
      }
    },
    [author, lines, mutate, onAsk, onAskAll, onImagine, onWork, rows, setFocusId],
  );

  if (!editable) {
    return (
      <div className="outline-empty">
        This adapter serves the roster only — it does not expose the node projection.
      </div>
    );
  }

  return (
    <div className="outline-pane">
      <div className="outline-bar">
        <input
          className="outline-search"
          type="search"
          value={query}
          placeholder="Search nodes…"
          aria-label="Search nodes"
          onChange={(e) => setQuery(e.target.value)}
        />
        {query && (
          <span className="outline-count">
            {matched.size} match{matched.size === 1 ? '' : 'es'}
          </span>
        )}

        <div className="outline-bar-actions">
          <button type="button" onClick={() => void undo()} disabled={!canUndo} title="Undo (⌘Z)">
            undo
          </button>
          <button
            type="button"
            onClick={() => void redo()}
            disabled={!canRedo}
            title="Redo (⌘⇧Z)"
          >
            redo
          </button>
          <span className={`outline-live${liveConnected ? ' outline-live-on' : ''}`}>
            {liveConnected ? 'live' : 'manual refresh'}
          </span>
        </div>
      </div>

      {zoomLine && (
        <div className="outline-trail">
          <button type="button" onClick={() => setZoomId(null)}>
            all
          </button>
          {trail.map((id) => (
            <button key={id} type="button" onClick={() => setZoomId(id)}>
              {(lines.find((l) => l.id === id)?.text ?? id).slice(0, 28) || '—'}
            </button>
          ))}
          <span className="outline-trail-here">{zoomLine.text || '—'}</span>
          <span className="outline-trail-hint">Esc to zoom out</span>
        </div>
      )}

      {error && (
        <div className="error-banner" role="alert">
          <span className="error-banner-text">{error}</span>
        </div>
      )}
      {dropped && dropped.length > 0 && (
        <div className="outline-dropped" role="status">
          The backend refused {dropped.length} line{dropped.length === 1 ? '' : 's'}:{' '}
          {dropped.join(', ')}
        </div>
      )}

      {/* Start a top-level node. Every other gesture is relative to a node you
          already have, so without this there is no way to begin one. */}
      <div className="new-node">
        <span className="new-node-plus" aria-hidden="true">+</span>
        <input
          className="new-node-input"
          value={draft}
          placeholder={
            zoomLine
              ? `New node in “${(zoomLine.text || '—').slice(0, 40)}” — type and press Return`
              : 'New top-line node — type and press Return'
          }
          aria-label="New top-line node"
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => {
            // Handled explicitly rather than by implicit form submission, which
            // depends on browser heuristics about lone inputs and submit buttons
            // and silently did nothing here.
            if (e.key !== 'Enter') return;
            e.preventDefault();
            const text = draft.trim();
            if (!text) return;
            // Inside a zoom the new line goes at the top of what you are looking
            // at; added at the outline's root it vanished from view.
            const d = insertRoot(lines, text, { author }, zoomId);
            if (zoomId) {
              const root = lines.find((l) => l.id === zoomId);
              if (root?.collapsed) d.upsert.push({ ...root, collapsed: false });
            }
            setDraft('');
            void mutate(d, d.newId);
          }}
        />
      </div>

      <div className="outline" role="tree" aria-label="Nodes">
        {loading && rows.length === 0 && <div className="outline-empty">Loading nodes…</div>}
        {!loading && rows.length === 0 && (
          <div className="outline-empty">{query ? 'No matches.' : 'No nodes yet.'}</div>
        )}

        {rows.map((row) => (
          <OutlineRowView
            key={row.line.id}
            row={row}
            focused={focusId === row.line.id}
            isMatch={matched.has(row.line.id)}
            registerInput={(el) => {
              if (el) inputs.current.set(row.line.id, el);
              else inputs.current.delete(row.line.id);
            }}
            onFocus={() => setFocusId(row.line.id)}
            onKeyDown={(e) => onKeyDown(e, row)}
            onPaste={(e) => void doPaste(row.line.id, e)}
            onChange={(text) => editText(row.line.id, text)}
            onToggle={() => void mutate(toggleCollapse(lines, row.line.id), row.line.id)}
            onCycle={() => void mutate(cycleStatus(lines, row.line.id), row.line.id)}
            onZoom={() => setZoomId(row.line.id)}
            onShowMembers={(() => {
              // The row's own child that heads the members' answers. Only an
              // ensemble answer has one, so only an ensemble answer's chip
              // becomes a control — every other author chip stays a label.
              const detail = lines.find(
                (l) => l.parentId === row.line.id && l.text === MEMBER_DETAIL_HEADING,
              );
              return detail
                ? () => void mutate(toggleCollapse(lines, detail.id), detail.id)
                : null;
            })()}
            membersShown={
              !lines.find(
                (l) => l.parentId === row.line.id && l.text === MEMBER_DETAIL_HEADING,
              )?.collapsed
            }
            asking={!!askPending?.has(row.line.id)}
          />
        ))}
      </div>
    </div>
  );
}

interface RowViewProps {
  row: OutlineRow;
  focused: boolean;
  isMatch: boolean;
  registerInput: (el: HTMLTextAreaElement | null) => void;
  onFocus: () => void;
  onKeyDown: (e: React.KeyboardEvent<HTMLTextAreaElement>) => void;
  onPaste: (e: React.ClipboardEvent<HTMLTextAreaElement>) => void;
  onChange: (text: string) => void;
  onToggle: () => void;
  onCycle: () => void;
  onZoom: () => void;
  /**
   * Open the per-member answers for this row, when it has any.
   *
   * Asked for by name: a click on the right, where the ensemble or a model is
   * listed, shows the per-model answers. The right of a row is where the author is named, so
   * that is what you click.
   */
  onShowMembers: (() => void) | null;
  membersShown: boolean;
  asking: boolean;
}

function OutlineRowView({
  row,
  focused,
  isMatch,
  registerInput,
  onFocus,
  onKeyDown,
  onPaste,
  onChange,
  onToggle,
  onCycle,
  onZoom,
  onShowMembers,
  membersShown,
  asking,
}: RowViewProps) {
  const { line, depth, hasChildren } = row;
  const chip = authorChip(line.author);
  const textRef = useRef<HTMLTextAreaElement | null>(null);
  const cycleTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => {
    if (cycleTimer.current) clearTimeout(cycleTimer.current);
  }, []);

  // Where CSS cannot size a textarea to its content (Safari, Firefox), size it
  // here, so a long node is never cut off in the browser build either.
  useLayoutEffect(() => {
    const el = textRef.current;
    if (!el || SIZES_ITSELF) return;
    const fit = () => {
      el.style.height = 'auto';
      el.style.height = `${el.scrollHeight}px`;
    };
    fit();
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(fit);
    ro.observe(el);
    return () => ro.disconnect();
  }, [line.text]);

  return (
    <div
      className={`outline-row${focused ? ' outline-row-focused' : ''}${
        isMatch ? ' outline-row-match' : ''
      }`}
      style={{ paddingLeft: `${depth * 22}px` }}
      role="treeitem"
      aria-level={depth + 1}
      aria-expanded={hasChildren ? !line.collapsed : undefined}
      data-line-id={line.id}
    >
      <button
        type="button"
        className="outline-chevron"
        onClick={onToggle}
        disabled={!hasChildren}
        aria-label={hasChildren ? (line.collapsed ? 'Expand' : 'Collapse') : 'No children'}
        tabIndex={-1}
      >
        {hasChildren ? (line.collapsed ? '▸' : '▾') : ''}
      </button>

      <button
        type="button"
        className="outline-bullet"
        onClick={(e) => {
          // A double-click zooms; its first click must not also change the
          // status. Wait out the double-click window before cycling.
          if (e.detail > 1) return;
          if (cycleTimer.current) clearTimeout(cycleTimer.current);
          cycleTimer.current = setTimeout(() => {
            cycleTimer.current = null;
            onCycle();
          }, DOUBLE_CLICK_MS);
        }}
        onDoubleClick={() => {
          if (cycleTimer.current) clearTimeout(cycleTimer.current);
          cycleTimer.current = null;
          onZoom();
        }}
        title={`${line.status ?? 'new'} — click to advance, double-click to zoom in`}
        aria-label={`Status ${line.status ?? 'new'}`}
        tabIndex={-1}
      >
        {GLYPH[line.status ?? 'new'] ?? '○'}
      </button>

      <textarea
        ref={(el) => {
          textRef.current = el;
          registerInput(el);
        }}
        className="outline-text"
        value={line.text}
        rows={1}
        spellCheck={false}
        aria-label={line.text || 'Empty line'}
        onFocus={onFocus}
        onKeyDown={onKeyDown}
        onPaste={onPaste}
        onChange={(e) => onChange(e.target.value)}
      />

      {typeof (line.meta as { image?: string } | undefined)?.image === 'string' && (
        <img
          className="outline-image"
          src={`file://${(line.meta as { image: string }).image}`}
          alt={line.text}
          loading="lazy"
        />
      )}
      {asking && (
        <span className="outline-asking" title="Waiting on the ensemble">
          asking…
        </span>
      )}
      {onShowMembers ? (
        <button
          type="button"
          className={`outline-author outline-author-button outline-author--${chip.kind}`}
          onClick={onShowMembers}
          title={
            membersShown
              ? 'Hide what each member said'
              : 'Show what each member said'
          }
          aria-label={`${membersShown ? 'Hide' : 'Show'} what each member said about "${line.text.slice(0, 60)}"`}
          aria-expanded={membersShown}
          tabIndex={-1}
        >
          {chip.label ?? line.author}
          <span aria-hidden="true"> {membersShown ? '▾' : '▸'}</span>
        </button>
      ) : chip.label ? (
        <span className={`outline-author outline-author--${chip.kind}`} title={`Written by: ${line.author}`}>
          {chip.label}
        </span>
      ) : null}
    </div>
  );
}

/**
 * Is the caret on the first (or last) visual row of a possibly wrapped line?
 * Measured with an off-screen mirror of the textarea, since a textarea does not
 * report where its caret is drawn.
 */
function caretOnEdgeRow(el: HTMLTextAreaElement, edge: 'first' | 'last'): boolean {
  const at = el.selectionStart;
  if (edge === 'first' && at === 0) return true;
  if (edge === 'last' && at === el.value.length) return true;
  const cs = getComputedStyle(el);
  const lh = parseFloat(cs.lineHeight);
  if (!Number.isFinite(lh) || lh <= 0) return false;
  const mirror = document.createElement('div');
  for (const prop of ['font', 'letterSpacing', 'padding', 'border', 'boxSizing', 'wordSpacing'] as const) {
    mirror.style[prop] = cs[prop];
  }
  Object.assign(mirror.style, {
    position: 'absolute',
    visibility: 'hidden',
    top: '0',
    left: '-9999px',
    width: `${el.clientWidth}px`,
    lineHeight: cs.lineHeight,
    whiteSpace: 'pre-wrap',
    overflowWrap: 'anywhere',
  });
  mirror.textContent = el.value.slice(0, at);
  const mark = document.createElement('span');
  mark.textContent = '\u200b';
  mirror.appendChild(mark);
  mirror.appendChild(document.createTextNode(el.value.slice(at)));
  document.body.appendChild(mirror);
  const caretTop = mark.offsetTop;
  const total = mirror.scrollHeight;
  mirror.remove();
  return edge === 'first' ? caretTop < lh * 0.9 : caretTop + lh * 1.1 >= total;
}

const SIZES_ITSELF =
  typeof CSS !== 'undefined' && typeof CSS.supports === 'function' && CSS.supports('field-sizing', 'content');

/** How long a bullet click waits to learn whether it is half of a double-click. */
const DOUBLE_CLICK_MS = 250;
