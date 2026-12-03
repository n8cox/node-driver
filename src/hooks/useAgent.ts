import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { EnsembleAdapter } from '@/adapters/EnsembleAdapter';
import { supportsAgent } from '@/adapters/EnsembleAdapter';
import {
  DEFAULT_BUDGET,
  checkBudget,
  emptyLedger,
  record,
  summarize,
  type Budget,
  type Ledger,
} from '@/agent/budget';
import type { AgentOutcome, AgentReply } from '@/agent/types';
import { clearBlocked, markBlocked } from '@/agent/memberStatus';
import { ENSEMBLE_NAME } from '@/lib/ensembleName';
import { placeAnswer } from '@/agent/placeAnswer';
import {
  buildConsensus,
  blindSubject,
  chooseWording,
  consensusLines,
  draftPrompt,
  headlineOf,
  parseRatification,
  plainSentence,
  ratifyPrompt,
  type MemberAnswer,
  type Ratification,
} from '@/agent/consensus';
import { canDoWork, listWorkspaces, runWork, type Workspace } from '@/agent/work';
import { generateImage, hasImageMember } from '@/adapters/ImageMemberAgent';
import { insertClip, nestUnderHead, parseIndentedText } from '@/outline/ops';
import { ancestorIds } from '@/outline/tree';
import type { OutlineLine } from '@/types/outline';
import type { UseOutlineResult } from '@/hooks/useOutline';
import type { MemberState } from '@/adapters/CliMemberAgent';

export interface UseAgentResult {
  /** The whole ensemble answers, in one plain sentence, working folded under it. */
  askEnsemble: (nodeId: string) => Promise<void>;
  /** The repository ⌘⌥Enter will change, and how to change it. */
  workspaceId: string | null;
  setWorkspaceId: (id: string) => void;
  /** True when a model can actually be reached. */
  available: boolean;
  /** Node ids currently waiting on a reply. */
  pending: ReadonlySet<string>;
  /** Last refusal or error, for the status strip. */
  notice: string | null;
  clearNotice: () => void;
  ledger: Ledger;
  budgetLine: string;
  /** Ask the ensemble about a node; the reply lands under it. */
  ask: (nodeId: string, model?: string) => Promise<AgentOutcome | null>;
  /** Ask every member the same question — the ensemble's actual test. */
  askAll: (nodeId: string) => Promise<void>;
  /** Dispatch a node as WORK against a repository. */
  work: (nodeId: string) => Promise<void>;
  /** Render a node as an image via the diffusion member. */
  imagine: (nodeId: string) => Promise<void>;
  /** True when an image backend is reachable. */
  canImagine: boolean;
  /** Repositories a member may change. Empty means work is unavailable. */
  workspaces: Workspace[];
  /** Member labels that can answer. */
  members: string[];
  /** Every member and whether it can answer — blocked ones included. */
  statuses: {
    id: string;
    label: string;
    state: MemberState;
    detail: string;
    model?: string;
    sharesWeights?: boolean;
    capabilities?: ('chat' | 'work' | 'image' | 'exec')[];
    origin?: 'local' | 'subscription' | 'app';
  }[];
}

/**
 * Dispatch a node to the ensemble, GOVERNED.
 *
 * Order matters and is the whole point: the budget is consulted before the
 * request leaves, a refusal is recorded and surfaced rather than swallowed, and
 * the ledger is updated from the usage the adapter REPORTS rather than from the
 * estimate we guessed. A reply arrives as a subtree under the node that asked,
 * pre-collapsed to its top line so a long answer never buries the outline.
 */
export function useAgent(
  adapter: EnsembleAdapter,
  outline: UseOutlineResult,
  budget: Budget = DEFAULT_BUDGET,
): UseAgentResult {
  const available = useMemo(() => supportsAgent(adapter), [adapter]);

  /**
   * The ledger lives in a REF, and the ref is what decisions read.
   *
   * React state is a snapshot: two asks fired before the first re-render both
   * saw an empty ledger and both passed the budget check — a one-call budget
   * spent two calls. A budget consulted against stale state is not a budget.
   * The ref is updated synchronously, so the second ask sees the first.
   */
  const ledgerRef = useRef<Ledger>(emptyLedger(budget));
  const [ledger, setLedgerView] = useState<Ledger>(ledgerRef.current);
  const seq = useRef(0);

  const commit = useCallback((next: Ledger) => {
    ledgerRef.current = next;
    setLedgerView(next);
  }, []);
  const [pending, setPending] = useState<ReadonlySet<string>>(() => new Set());
  const [notice, setNotice] = useState<string | null>(null);
  const [memberLabels, setMemberLabels] = useState<string[]>([]);
  const [statuses, setStatuses] = useState<UseAgentResult['statuses']>([]);
  const [workspaces, setWorkspaces] = useState<Workspace[]>([]);
  /** Which repository ⌘⌥Enter will change. Chosen, and shown in the header. */
  const [workspaceId, setWorkspaceId] = useState<string | null>(null);

  /**
   * WHO SPEAKS. The ensemble, not whichever member held the weights.
   *
   * A reply headed "house-model · …" addresses the reader as if a 3B were a
   * correspondent. It is not — it is one organ of a body that has a name, and
   * the member is still recorded as the line's author, so provenance is one
   * glance away. What changes is who the sentence comes from.
   */
  //
  // Answers are addressed by the ensemble, not by individual models.
  //
  // This used to take the adapter's identity name, so answers arrived headed
  // "Research Lab Ensemble · …" — which is what the CONFIGURATION is called, not
  // who is talking to the reader. The lab name still describes the ensemble in the
  // header; it is not a correspondent.
  const speaker = ENSEMBLE_NAME;

  useEffect(() => {
    if (!canDoWork()) return;
    let cancelled = false;
    void listWorkspaces().then((w) => {
      if (!cancelled) setWorkspaces(w.filter((x) => x.exists));
    });
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    let cancelled = false;
    if (typeof adapter.availableModels !== 'function') return;
    void adapter.availableModels().then((m) => {
      if (!cancelled) setMemberLabels(m);
    });
    if (typeof adapter.memberStatuses === 'function') {
      void adapter.memberStatuses().then((s) => {
        if (!cancelled) setStatuses(s);
      });
    }
    return () => {
      cancelled = true;
    };
  }, [adapter]);

  /**
   * ONE GOVERNED CALL, with nothing written to the outline.
   *
   * Governance, reservation, reconciliation and failure handling live here so
   * that a single question and a whole ensemble round obey exactly the same
   * rules. When this was inlined in `ask`, anything that needed a call without
   * a write had to restate the budget logic — and a second copy of a budget is
   * a budget that will one day disagree with itself.
   */
  const governedCall = useCallback(
    async (options: {
      nodeId: string;
      prompt: string;
      context: string[];
      model?: string;
      readWorkspace?: string;
    }): Promise<
      { reply: AgentReply } | { refused: true; reason: string; failed?: true }
    > => {
      const { nodeId, prompt, context, model, readWorkspace } = options;
      if (!supportsAgent(adapter)) return { refused: true, reason: 'no model is reachable' };

      const current = ledgerRef.current;
      const verdict = checkBudget(current, undefined);
      if (!verdict.allowed) {
        const reason = verdict.reason ?? 'over budget';
        commit(
          record(current, {
            model: model ?? 'unknown',
            nodeId,
            usage: { tokens: 0, cents: 0 },
            spent: false,
            reason,
          }),
        );
        setNotice(`Refused: ${reason}`);
        return { refused: true, reason };
      }

      const reservationId = `r${(seq.current += 1)}`;
      commit(
        record(current, {
          id: reservationId,
          model: model ?? 'pending',
          nodeId,
          usage: { tokens: 0, cents: current.budget.perCallCents },
          spent: true,
          reason: 'reserved',
        }),
      );
      setNotice(verdict.warn ? 'Budget warning — most of this session is spent.' : null);

      try {
        const reply = await adapter.askModel({ nodeId, prompt, context, model, readWorkspace });

        // A member that just ANSWERED is not blocked, whatever an earlier call
        // said. Failure marked a member blocked and nothing ever cleared it, so
        // one bad call left a ✗ beside a member that was working — the roster
        // lying in the opposite direction to the green dots.
        if (model) setStatuses((prev) => clearBlocked(prev, model));
        commit({
          ...ledgerRef.current,
          entries: ledgerRef.current.entries.map((e) =>
            e.id === reservationId
              ? { ...e, model: reply.model, usage: reply.usage, reason: undefined }
              : e,
          ),
        });
        return { reply };
      } catch (cause) {
        const reason = cause instanceof Error ? cause.message : String(cause);
        commit({
          ...ledgerRef.current,
          entries: ledgerRef.current.entries
            .filter((e) => e.id !== reservationId)
            .concat({
              ts: Date.now(),
              model: model ?? 'unknown',
              nodeId,
              usage: { tokens: 0, cents: 0 },
              spent: false,
              reason,
              failed: true,
            }),
        });
        setNotice(`${model ?? 'The model'} failed: ${reason}`);
        if (model) {
          setStatuses((prev) => markBlocked(prev, model, reason));
        }
        // FAILED, not refused: this member could not answer, but the budget
        // did not stop anything and the others still can.
        return { refused: true, reason, failed: true };
      }
    },
    [adapter, commit],
  );

  const ask = useCallback(
    async (nodeId: string, model?: string): Promise<AgentOutcome | null> => {
      if (!supportsAgent(adapter)) {
        setNotice('No model is reachable from this adapter.');
        return null;
      }

      // Live, not the render snapshot: a later member in the same round must
      // see what the earlier ones already wrote.
      const lines = outline.getLines();
      const node = lines.find((l) => l.id === nodeId);
      if (!node || !node.text.trim()) {
        setNotice('Nothing to ask — the node is empty.');
        return null;
      }

      // GOVERNANCE FIRST, against the ref — nothing leaves before it allows it.
      const current = ledgerRef.current;
      const verdict = checkBudget(current, undefined);
      if (!verdict.allowed) {
        const reason = verdict.reason ?? 'over budget';
        commit(
          record(current, {
            model: model ?? 'unknown',
            nodeId,
            usage: { tokens: 0, cents: 0 },
            spent: false,
            reason,
          }),
        );
        setNotice(`Refused: ${reason}`);
        return { refused: true, reason };
      }

      // RESERVE the worst allowed cost before the request leaves, so a second
      // ask fired in the same tick sees this one and is judged against it.
      const reservationId = `r${(seq.current += 1)}`;
      commit(
        record(current, {
          id: reservationId,
          model: model ?? 'pending',
          nodeId,
          usage: { tokens: 0, cents: current.budget.perCallCents },
          spent: true,
          reason: 'reserved',
        }),
      );

      setPending((p) => new Set(p).add(nodeId));
      setNotice(verdict.warn ? 'Budget warning — most of this session is spent.' : null);

      try {
        const context = ancestorIds(lines, nodeId)
          .map((id) => lines.find((l) => l.id === id)?.text ?? '')
          .filter(Boolean)
          .reverse();

        const reply = await adapter.askModel({ nodeId, prompt: node.text, context, model });

        // Reconcile the reservation with what the model actually reported, so
        // the ledger holds real cost rather than the worst case we held back.
        commit({
          ...ledgerRef.current,
          entries: ledgerRef.current.entries.map((e) =>
            e.id === reservationId
              ? { ...e, model: reply.model, usage: reply.usage, reason: undefined }
              : e,
          ),
        });

        const parsed = parseIndentedText(reply.lines.join('\n'));

        // ONE LABELLED BLOCK PER MEMBER, AND IT SHOWS ITS ANSWER.
        //
        // The head used to be the bare member name and the block arrived
        // folded, so a round produced two nodes reading "house-model" and
        // "llama3.2" with nothing visible under them. The answer was there, but
        // an answer you cannot see is indistinguishable from no answer — which
        // is exactly how it was reported. The head now carries the member AND
        // its opening line, and the block arrives OPEN so the reply is readable
        // the moment it lands. Folding is one click away; invisibility was not.
        const headline = parsed[0]?.text ?? '(empty reply)';
        const clip = [
          { depth: 0, text: `${reply.model} · ${headline}` },
          ...nestUnderHead(parsed.slice(1)),
        ];

        if (clip.length > 0) {
          // Re-read: the reply took seconds to arrive and other members may have
          // written in the meantime.
          const current = outline.getLines();
          const diff = insertClip(current, nodeId, clip, { author: reply.model }, { asChild: true });
          await outline.mutate(diff, null);
        }

        if (reply.estimated) {
          setNotice(`${reply.model} could not report exact usage — charged as an estimate.`);
        }
        return reply;
      } catch (cause) {
        const reason = cause instanceof Error ? cause.message : String(cause);
        // A call that failed cost nothing: release the reservation, and keep the
        // failure visible as a non-spending entry.
        commit({
          ...ledgerRef.current,
          entries: ledgerRef.current.entries
            .filter((e) => e.id !== reservationId)
            .concat({
              ts: Date.now(),
              model: model ?? 'unknown',
              nodeId,
              usage: { tokens: 0, cents: 0 },
              spent: false,
              reason,
              failed: true,
            }),
        });
        setNotice(`${model ?? 'The model'} failed: ${reason}`);

        // A probe can only prove a member ANSWERS ITS PROBE. Grok's login check
        // passes while the agent itself refuses for want of workspace trust, so
        // the tray said READY about a member that could not answer. A real
        // failure is better evidence than a probe, and it updates the badge.
        if (model) {
          setStatuses((prev) => markBlocked(prev, model, reason));
        }

        return { refused: true, reason };
      } finally {
        setPending((p) => {
          const next = new Set(p);
          next.delete(nodeId);
          return next;
        });
      }
    },
    [adapter, commit, outline],
  );

  /**
   * THE ENSEMBLE ANSWERS, AND IT ANSWERS IN ONE SENTENCE.
   *
   * The trouble with the old behaviour was not that the answers were wrong but
   * that nobody could read them. A model's whole reply landed verbatim, in that
   * model's register, at the top level of the outline. Twenty of those is a wall, and a wall is not
   * something you can ask questions of.
   *
   * Three rounds, all governed like any other call:
   *   1. every askable member answers the node
   *   2. the first-ranked member drafts ONE plain sentence from all the answers
   *   3. the other members approve that sentence, or offer their own
   *
   * What lands is one readable line with the working folded underneath it, and
   * the agreement stated as a count. If a member objects, the objection is shown
   * — an ensemble that hides its disagreement is one model with extra steps.
   */
  const askEnsemble = useCallback(
    async (nodeId: string): Promise<void> => {
      if (!supportsAgent(adapter)) {
        setNotice('No model is reachable from this adapter.');
        return;
      }

      const lines = outline.getLines();
      const node = lines.find((l) => l.id === nodeId);
      if (!node || !node.text.trim()) {
        setNotice('Nothing to ask — the node is empty.');
        return;
      }

      const question = node.text.trim();
      const context = ancestorIds(lines, nodeId)
        .map((id) => lines.find((l) => l.id === id)?.text ?? '')
        .filter(Boolean)
        .reverse();

      const labels = memberLabels.length ? memberLabels : [undefined];
      setPending((p) => new Set(p).add(nodeId));

      try {
        // ROUND 1 — everyone answers. Sequential on purpose: the budget is a
        // shared resource and parallel calls would each pass a check none of
        // them had paid for.
        // The app the question is about, if any — members get to READ it while
        // answering instead of recalling what apps usually do.
        const subject = blindSubject(question, workspaces.map((w) => w.label));
        const readWorkspace = subject
          ? workspaces.find((w) => w.label === subject)?.id
          : undefined;

        const answers: MemberAnswer[] = [];
        const couldNot: string[] = [];
        for (const label of labels) {
          const outcome = await governedCall({
            nodeId,
            prompt: question,
            context,
            model: label,
            readWorkspace,
          });
          if ('refused' in outcome) {
            // One member failing used to end the whole round: with Claude's
            // login expired, a reachable llama and Grok were never asked and
            // the node got no answer at all. A failure skips that member; only
            // the budget stops the round.
            if (outcome.failed) {
              couldNot.push(`${label ?? 'a member'} (${outcome.reason.slice(0, 120)})`);
              continue;
            }
            break; // the budget spoke — publish what we have
          }
          answers.push({ member: outcome.reply.model, lines: outcome.reply.lines });
        }
        if (answers.length === 0) return;

        // ROUND 2 — one member turns all of that into a sentence for a person.
        const drafter = answers[0].member;
        const draft = await governedCall({
          nodeId,
          prompt: draftPrompt(question, answers),
          context: [],
          model: drafter,
        });

        // A failed draft must not lose the answers: fall back to the first
        // member's own opening line, cleaned, and say so in the agreement.
        const sentence =
          'refused' in draft ? headlineOf(answers[0]) : plainSentence(draft.reply.lines.join(' '));

        // ROUND 3 — the others ratify. A member that cannot be reached has NOT
        // agreed, and parseRatification treats silence as an objection.
        const ratifications: Ratification[] = [];
        for (const answer of answers.slice(1)) {
          const verdict = await governedCall({
            nodeId,
            prompt: ratifyPrompt(question, sentence),
            context: [],
            model: answer.member,
          });
          ratifications.push(
            'refused' in verdict
              ? { member: answer.member, approved: false, revision: null }
              : parseRatification(answer.member, verdict.reply.lines.join(' ')),
          );
        }

        // A member that offered better wording was being filed as a dissenter and
        // then IGNORED. The plainest sentence anyone produced is the one that
        // gets published — measured, not voted on, so there is no extra opinion
        // to reconcile. The agreement count still describes the DRAFT, because
        // that is what the members were actually asked about.
        const chosen = chooseWording(
          [
            { member: drafter, sentence },
            ...ratifications
              .filter((r) => r.revision)
              .map((r) => ({ member: r.member, sentence: r.revision as string })),
          ],
          question,
        );
        const published = chosen?.sentence ?? sentence;

        const consensus = buildConsensus(
          published,
          drafter,
          ratifications,
          couldNot.map((c) => c.replace(/ \(.*$/, '')),
        );
        const clip = consensusLines({
          speaker,
          consensus,
          drafter,
          answers,
          // Whose words these are, when they are not the drafter's.
          wordingBy: chosen && chosen.member !== drafter ? chosen.member : null,
          // So a member that opens by restating the question is not listed as
          // having said the question.
          question,
          // Members answer in an empty directory: if the question is about one
          // of the apps, none of them could have read it. The app says so
          // itself rather than hoping a member volunteers it.
          // Only when they genuinely could not read it. With a workspace
          // resolved, the members DID read the app, so the old warning would
          // now be the false statement.
          blindTo: readWorkspace ? null : subject,
        });
        if (clip.length === 0) return;

        // Re-read: the round took seconds and the outline may have moved.
        const currentLines = outline.getLines();
        // An answer that cost six calls must never vanish. insertClip returns
        // an EMPTY diff when its anchor is gone, and writing an empty diff is
        // silent — so a round could produce a good answer and leave nothing on
        // screen and nothing in the notice. That was observed once here and
        // could not be explained at the time.
        const placed = placeAnswer({ lines: currentLines, nodeId, clip, author: speaker, question });
        if (placed.rehomed) {
          setNotice(
            'The node that asked was removed while the ensemble was answering — the answer is at the top of the outline.',
          );
        }
        await outline.mutate(placed.diff, null);
        // Later calls clear the notice, so a member skipped in round one
        // would leave no trace. Say who could not answer, and why.
        if (couldNot.length && !placed.rehomed) {
          setNotice(`Answered without ${couldNot.join(', ')}.`);
        }
      } finally {
        setPending((p) => {
          const next = new Set(p);
          next.delete(nodeId);
          return next;
        });
      }
    },
    [adapter, governedCall, memberLabels, outline, speaker, workspaces],
  );

  /**
   * Put the same node to every member, one GOVERNED call each.
   *
   * Deliberately sequential: the budget is a shared resource, and firing the
   * members in parallel would have them all pass a check none of them had yet
   * paid for. Members run in order so the ledger stops the ensemble mid-round
   * rather than after it.
   */
  const askAll = useCallback(
    async (nodeId: string) => {
      const labels = memberLabels.length ? memberLabels : [undefined];
      for (const label of labels) {
        const outcome = await ask(nodeId, label);
        if (outcome && 'refused' in outcome) break; // budget spoke; stop the round
      }
    },
    [ask, memberLabels],
  );

  /**
   * Dispatch a node as WORK: a member edits the repository, then the app reads
   * the disk and runs the workspace's own fixed verification. All three land as
   * nodes, so the claim and its receipt sit together and can disagree.
   */
  const work = useCallback(
    async (nodeId: string) => {
      // The workspace the operator CHOSE, not whichever happened to be listed
      // first. Both repositories were configured and ⌘⌥Enter could only ever
      // reach one of them, so Pulse Board — the app this outline is about — was
      // unreachable from the surface meant to work on it.
      const workspace = workspaces.find((w) => w.id === workspaceId) ?? workspaces[0];
      if (!workspace) {
        setNotice('No workspace is configured for this app to work in.');
        return;
      }

      const lines = outline.getLines();
      const node = lines.find((l) => l.id === nodeId);
      if (!node || !node.text.trim()) {
        setNotice('Nothing to do — the node is empty.');
        return;
      }

      // Work is a model call and is governed like one.
      const current = ledgerRef.current;
      const verdict = checkBudget(current, undefined);
      if (!verdict.allowed) {
        const reason = verdict.reason ?? 'over budget';
        commit(
          record(current, {
            model: 'claude',
            nodeId,
            usage: { tokens: 0, cents: 0 },
            spent: false,
            reason,
          }),
        );
        setNotice(`Refused: ${reason}`);
        return;
      }

      const reservationId = `w${(seq.current += 1)}`;
      commit(
        record(current, {
          id: reservationId,
          model: 'claude',
          nodeId,
          usage: { tokens: 0, cents: current.budget.perCallCents },
          spent: true,
          reason: 'reserved',
        }),
      );

      setPending((p) => new Set(p).add(nodeId));
      setNotice(`Working in ${workspace.label}…`);

      try {
        const result = await runWork('claude', workspace.id, node.text);

        commit({
          ...ledgerRef.current,
          entries: ledgerRef.current.entries.map((e) =>
            e.id === reservationId
              ? { ...e, usage: { tokens: 0, cents: 5 }, reason: undefined }
              : e,
          ),
        });

        if (result.error) {
          setNotice(`Work failed: ${result.error}`);
          return;
        }

        const clip = [
          {
            depth: 0,
            text: `Claude worked in ${workspace.label} — verify ${result.verified ? 'PASS' : 'FAIL'}`,
          },
          { depth: 1, text: 'what it says it did' },
          ...result.summary.map((t) => ({ depth: 2, text: t })),
          { depth: 1, text: 'what changed on disk' },
          ...result.changes.map((t) => ({ depth: 2, text: t })),
          { depth: 1, text: `verification — ${workspace.verify}` },
          ...result.verifyOutput.map((t) => ({ depth: 2, text: t })),
        ];

        const diff = insertClip(
          outline.getLines(),
          nodeId,
          clip,
          { author: 'claude' },
          { asChild: true },
        );
        await outline.mutate(diff, null);
        setNotice(
          result.verified
            ? `${workspace.label}: verification passed.`
            : `${workspace.label}: verification FAILED — read the node.`,
        );
      } catch (cause) {
        const reason = cause instanceof Error ? cause.message : String(cause);
        commit({
          ...ledgerRef.current,
          entries: ledgerRef.current.entries.filter((e) => e.id !== reservationId),
        });
        setNotice(`Work failed: ${reason}`);
      } finally {
        setPending((p) => {
          const next = new Set(p);
          next.delete(nodeId);
          return next;
        });
      }
    },
    [commit, outline, workspaces],
  );

  /**
   * Render a node as a picture.
   *
   * The image lands as a child node carrying the file path in `meta.image`, so
   * the outline holds a reference rather than half a megabyte of base64 in every
   * subsequent write.
   */
  const imagine = useCallback(
    async (nodeId: string) => {
      if (!hasImageMember()) {
        setNotice('No image backend is reachable.');
        return;
      }
      const lines = outline.getLines();
      const node = lines.find((l) => l.id === nodeId);
      if (!node?.text.trim()) {
        setNotice('Nothing to draw — the node is empty.');
        return;
      }

      const current = ledgerRef.current;
      const verdict = checkBudget(current, undefined);
      if (!verdict.allowed) {
        const reason = verdict.reason ?? 'over budget';
        commit(record(current, { model: 'Draw Things', nodeId, usage: { tokens: 0, cents: 0 }, spent: false, reason }));
        setNotice(`Refused: ${reason}`);
        return;
      }

      const reservationId = `i${(seq.current += 1)}`;
      commit(
        record(current, {
          id: reservationId,
          model: 'Draw Things',
          nodeId,
          usage: { tokens: 0, cents: 0 },
          spent: true,
          reason: 'reserved',
        }),
      );
      setPending((p) => new Set(p).add(nodeId));
      setNotice('Drawing…');

      try {
        const image = await generateImage(node.text);
        // Local generation costs electricity, not money; recording a fake price
        // would make the ledger lie in the other direction.
        commit({
          ...ledgerRef.current,
          entries: ledgerRef.current.entries.map((e) =>
            e.id === reservationId ? { ...e, usage: { tokens: 0, cents: 0 }, reason: undefined } : e,
          ),
        });

        const diff = insertClip(
          outline.getLines(),
          nodeId,
          [{ depth: 0, text: `Draw Things · ${node.text.slice(0, 60)}` }],
          { author: 'Draw Things' },
          { asChild: true },
        );
        const withImage = {
          ...diff,
          upsert: diff.upsert.map((l) =>
            l.id === diff.firstId ? { ...l, meta: { ...(l.meta ?? {}), image: image.path } } : l,
          ),
        };
        await outline.mutate(withImage, null);
        setNotice(null);
      } catch (cause) {
        const reason = cause instanceof Error ? cause.message : String(cause);
        commit({
          ...ledgerRef.current,
          entries: ledgerRef.current.entries.filter((e) => e.id !== reservationId),
        });
        setNotice(`Draw Things failed: ${reason}`);
      } finally {
        setPending((p) => {
          const next = new Set(p);
          next.delete(nodeId);
          return next;
        });
      }
    },
    [commit, outline],
  );

  return {
    available,
    askEnsemble,
    workspaceId: workspaceId ?? workspaces[0]?.id ?? null,
    setWorkspaceId,
    askAll,
    work,
    imagine,
    canImagine: hasImageMember(),
    workspaces,
    members: memberLabels,
    statuses,
    pending,
    notice,
    clearNotice: () => setNotice(null),
    ledger,
    budgetLine: summarize(ledger),
    ask,
  };
}

/** Exported for tests: the shape a reply is folded into. */
export type { OutlineLine };
