/**
 * Browser half of `dsh-plugin-message-edit`.
 *
 * Adds an inline "edit and resend" affordance to user messages, the way the
 * DeepSeek web chat does, and drives the host's edit primitive over
 * `POST /message-edit/edit` — outside `/api`, because that whole subtree belongs
 * to `dsh-client-connection`'s own prefix route.
 *
 * ## Why it replaces a shipped renderer
 *
 * There is no per-user-message action slot in the client slot catalog: the only
 * message-level action seat, `conversation.chat.assistant-actions`, is rendered
 * exclusively from the assistant turn tail and is keyed by assistant
 * `messageId`, so it cannot address a user bubble. The user bubble's own
 * `MessageIconActions` accepts an
 * `extraActions` node, but the user call site never passes one. So the only way
 * to add an affordance to a user message is to take over the keyed
 * `conversation.chat.node` cell for `user`.
 *
 * ## Why it folds the surface itself
 *
 * The shipped Chat target never folds the session surface, so after an edit the
 * original message keeps its node, the replacement gets no node, and the
 * discarded answer stays on screen. The inlined fold below recovers the truth
 * from the session window (`surfaceOp` / `sourceEventSeqs` are on the wire), and
 * this renderer shows the corrected text plus an "edited" marker on the
 * superseded row — so the transcript agrees with what the model actually sees.
 *
 * This file is authored directly in the DSH client-bundle format
 * (`window.__ModuleLoader__.load({ id, factory })`) so the package needs no
 * build step. `require()` resolves only against the platform module table.
 *
 * @module dsh-plugin-message-edit/client
 */

window.__ModuleLoader__.load({
  id: '@local/dsh-kit',
  factory: (require) => {
    const module = { exports: {} };
    const exports = module.exports;

    /**
     * Send one diagnostic record to the host's debug sink.
     *
     * The packaged app exposes no console, so anything the browser half must
     * report is posted to `POST /message-edit/debug`, which appends it beside the
     * package. Fire-and-forget: a failure never disturbs a render.
     * @param {object} payload - fields to record.
     */
    function report(payload) {
      try {
        void fetch('/message-edit/debug', {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'x-message-edit': '1' },
          body: JSON.stringify({ at: Date.now(), ...payload }),
        }).catch(() => {});
      } catch {
        /* diagnostics are best-effort */
      }
    }

    Object.defineProperty(exports, Symbol.toStringTag, { value: 'Module' });

    const React = require('react');
    /** Local alias keeps the call sites short. */
    const h = React.createElement;
    /**
     * Layout-effect alias: focus and scroll belong *before* the browser paints, so the
     * caret and the row land in the same frame as the click instead of a frame later.
     * Falls back to `useEffect` on a React build without it.
     */
    const useLayoutEffect = typeof React.useLayoutEffect === 'function' ? React.useLayoutEffect : React.useEffect;

    // ── inlined surface fold ────────────────────────────────────────────────
    //
    // This is a verbatim copy of `lib/surface-fold.js`, and it MUST stay that
    // way. A client bundle cannot import a sibling module of its own package:
    // the module table resolves `require` only through the platform seed words,
    // already-materialized modules, and registered package factories, and
    // `stripClientSuffix` removes nothing but a trailing `/client`. So
    // `require('dsh-plugin-message-edit/surface-fold')` throws "missed the module
    // table" and takes the whole bundle down with it. Listing the specifier in
    // `dsh.client.external` does not help, because that field expresses graph
    // edges between *packages*, not a resolver.
    //
    // `test/fold-parity.test.mjs` compares these declarations against the
    // original, so a divergent edit fails the suite instead of silently shipping
    // two different folds.

    /**
     * Normalize either a raw `SessionEvent` or a `SessionEventLikeEntry` wrapper.
     * @param {any} entry - one window entry.
     * @returns {any} the durable event, or undefined for transient chunks.
     */
    function durableEventOf(entry) {
      if (entry === null || typeof entry !== 'object') return undefined;
      if (entry.type === 'transient') return undefined;
      if (entry.type === 'event') return entry.event ?? undefined;
      // A bare SessionEvent.
      return entry;
    }

    /**
     * Whether one event is a positional surface replacement.
     * @param {any} event - event to test.
     * @returns {boolean} true when the event replaces a surface range.
     */
    function isReplacement(event) {
      const op = event.surfaceOp;
      return op !== undefined && op !== null && op !== 'append';
    }

    /**
     * Whether one event is a **user edit** rather than some other replacement.
     *
     * Not every replacement means "this message was edited". Context compaction also
     * replaces a surface range, with a `compact-checkpoint` message standing in for the span
     * it summarised. Its `sourceEventSeqs` cites what the summary was built from — hundreds
     * of events, many of which stay on the surface — so treating it as an edit marks rows
     * that are still visible as superseded and paints the whole checkpoint text over them.
     * On a real session that turned a user's own message into a twelve-thousand-character
     * summary carrying this plugin's "edited" badge.
     *
     * Only this plugin's own edits qualify: a `user/message` that replaces a range and was
     * authored by the user. Everything else — compaction, and whatever a later release adds —
     * is left alone, so an unrelated replacement can never rewrite a row.
     *
     * @param {FoldEvent} event - event to test.
     * @returns {boolean} true when the event is a user edit.
     */
    function isUserEdit(event) {
      if (!isReplacement(event)) return false;
      if (event.type !== 'user/message') return false;
      return event.data?.source?.kind === 'user';
    }

    /**
     * Read a `sourceEventSeqs` wire value as a flat list of seqs.
     *
     * The durable log may encode a dense range as `[start, end]` pairs rather than a
     * flat list, so both shapes are accepted.
     *
     * @param {any} value - the wire value.
     * @returns {number[]} every referenced seq, in the order encountered.
     */
    function sourceSeqsOf(value) {
      if (!Array.isArray(value)) return [];
      const out = [];
      for (const item of value) {
        if (typeof item === 'number') {
          out.push(item);
          continue;
        }
        // A `[start, end]` range pair.
        if (Array.isArray(item) && item.length === 2 && typeof item[0] === 'number' && typeof item[1] === 'number') {
          for (let seq = item[0]; seq <= item[1]; seq += 1) out.push(seq);
        }
      }
      return out;
    }

    /**
     * Fold a session event window into client-visible surface facts.
     *
     * The fold is positional, matching the core rule: a replacement removes every
     * node currently between `startSeq` and `endSeq` inclusive, then takes the tail
     * position itself. Because a replacement may itself be replaced later, the
     * superseded set is keyed by the **original** seq, and `replaces` always points
     * at the newest replacement that still stands.
     *
     * @param {readonly any[]} entries - `SessionEventLikeEntry[]` or raw events.
     * @returns {any} superseded seqs, latest replacement per seq, and the ordered replacement events.
     */
                                function foldSurfaceWindow(entries) {
                  /** @type {Set<number>} */
                  const superseded = new Set();
                  /** @type {Map<number, FoldEvent>} */
                  const replaces = new Map();
                  /** @type {Map<number, FoldEvent>} */
                  const edits = new Map();
                  /** @type {FoldEvent[]} */
                  const ordered = [];

                  /** @type {FoldEvent[]} */
                  const events = [];
                  for (const entry of entries ?? []) {
                    const event = durableEventOf(entry);
                    if (event === undefined || typeof event.seq !== 'number') continue;
                    events.push(event);
                  }
                  events.sort((left, right) => left.seq - right.seq);

                  for (const event of events) {
                    if (!isReplacement(event)) continue;
                    const op = event.surfaceOp;
                    // A replacement advertises a range. The fold does not use the range itself —
                    // the citation is authoritative — but a replacement without one is malformed,
                    // and refusing to treat it as a replacement is safer than guessing.
                    const hasRange =
                      typeof op.startSeq === 'number' && typeof op.endSeq === 'number';
                    if (!hasRange) continue;

                    ordered.push(event);

                    // `sourceEventSeqs` is the authoritative set of what the replacement shadowed,
                    // and it is the only input used here.
                    //
                    // An earlier version also marked every integer in `[startSeq, endSeq]`, "in case
                    // the citation is partial". That is wrong, and measurably so. The declared range
                    // spans a whole slice of the log while the citation lists the events the surface
                    // actually held — 3452 of 4358 for one real replacement, because the rest are
                    // chunks and step markers that were never surface nodes. Filling the range
                    // therefore adds thousands of seqs that mean nothing, and on a real session it
                    // added exactly one that mattered: a replacement node sitting inside a later
                    // range, which the host keeps live and the fold was shadowing. The visible
                    // result was a system prompt that disappeared from the browser's transcript.
                    const cited = sourceSeqsOf(event.sourceEventSeqs);
                    const authored = isUserEdit(event);
                    for (const seq of cited) {
                      if (seq === event.seq) continue;
                      superseded.add(seq);
                      replaces.set(seq, event);
                      // Only an edit may rewrite what a row displays. A compaction checkpoint is a
                      // replacement too, but its citations name everything the summary was built from —
                      // including nodes that stay visible — so following it would paint the summary over
                      // rows the user still sees, badged as edited.
                      if (authored) edits.set(seq, event);
                    }
                  }

                  return { superseded, replaces, edits, ordered };
                }

    /**
     * Plain text of a message event's content blocks.
     * @param {any} event - the event to read.
     * @returns {string} concatenated text blocks, or an empty string.
     */
    function eventText(event) {
      const content = event?.data?.content;
      if (!Array.isArray(content)) return '';
      return content
        .filter((block) => block !== null && typeof block === 'object' && block.type === 'text')
        .map((block) => block.text)
        .join('');
    }

    /**
     * Resolve one superseded seq to the newest replacement that still stands.
     *
     * Replacements chain: editing an already-edited message appends a replacement
     * that shadows the previous replacement, so a node may be separated from the
     * live text by several hops. Walk the chain, guarding against a malformed cycle.
     *
     * @param {any} fold - result of {@link foldSurfaceWindow}.
     * @param {number} seq - the node's seq.
     * @returns {any} the newest replacement, or undefined when none.
     */
        function resolveLatest(fold, seq) {
      let current = fold.replaces.get(seq);
      if (current === undefined) return undefined;

      const seen = new Set([seq]);
      while (current !== undefined && fold.superseded.has(current.seq)) {
        if (seen.has(current.seq)) break;
        seen.add(current.seq);
        const next = fold.edits.get(current.seq);
        if (next === undefined) break;
        current = next;
      }
      return current;
    }

    /**
     * The display facts for one user message node.
     *
     * A superseded node is still rendered — the shipped engine cannot withdraw a
     * node — so it is rendered as the corrected text plus an "edited" marker,
     * which is what makes the browser transcript agree with the model's history.
     *
     * @param {any} fold - result of {@link foldSurfaceWindow}.
     * @param {number} seq - the node's seq.
     * @param {string} ownText - the node's own current text.
     * @returns {{ superseded: boolean, text: string, replacementSeq?: number }} display facts.
     */
                function userMessageDisplay(fold, seq, ownText) {
          // "Edited" means a user edit replaced this node — not merely that it left the surface.
          // Compaction removes nodes too, and a row that is not shown must never borrow a
          // summary's text or an editing badge.
          if (fold.edits === undefined || !fold.edits.has(seq)) {
            return { superseded: false, text: ownText };
          }
          const replacement = resolveLatest(fold, seq);
          const replacementSeq = replacement === undefined ? undefined : replacement.seq;
          const text = replacement === undefined ? ownText : eventText(replacement);
          return {
            superseded: true,
            text: text === '' ? ownText : text,
            ...(replacementSeq === undefined ? {} : { replacementSeq }),
          };
        }

    /** Services this client half consumes. */
    //
    // `uiConversation` — the assembly layer Chat reads, which owns the event
    // Definition registry the guard rows need — is resolved through `ctx.get`
    // rather than declared here. Declaring a service this half could live
    // without would make the whole package unmount if it were ever absent, and
    // the edit affordance matters more than the guard rows.
    const inject = ['slots', 'sessions', 'locale'];

    /**
     * Host route that owns the edit primitive.
     *
     * Not under `/api`: `dsh-client-connection` claims that whole subtree with a
     * prefix route that runs its own cookie check first, so anything registered
     * there is swallowed before it reaches its own handler.
     */
    const EDIT_ROUTE = '/message-edit/edit';

    /** Route that turns uploaded bytes into a durable attachment block. */
    const ATTACHMENT_ROUTE = '/message-edit/attachment';

    /** Source of the empty wake message, which renders as nothing. */
    const WAKE_SOURCE_KIND = 'plugin:message-edit-wake';

    /**
     * Header the host requires.
     *
     * The route sits outside the browser-auth gate, so it carries its own CSRF
     * defence: a cross-site form cannot set a custom header, and a cross-site
     * `fetch` that does triggers a CORS preflight this server does not answer.
     */
    const CALLER_HEADER = 'x-message-edit';

    /** Locale namespace; English strings are inlined and zh is registered as a dictionary. */
    const NS = 'messageEdit';

    /**
     * The active-session hook, published by `apply`.
     *
     * The tuning tab and its panel live outside `apply` (the view slot is registered by a helper
     * that cannot see its scope), so the hook is handed over at apply time instead of being
     * called across scopes — that mistake is what left the panel body blank.
     */
    let activeSessionHook = () => '';

    /**
     * Default slot priority for the replaced `user` cell.
     *
     * The shipped renderer occupies the cell at priority 0, and the slot registry
     * sorts ascending and keeps the first entry per key, so a lower number wins.
     * The registry's own error text says as much: *"register at a different
     * priority to shadow it (lowest renders)"*.
     */
    const DEFAULT_PRIORITY = -100;

    /**
     * Read the priority an operator wants this plugin to claim.
     *
     * A deployment that replaces the user row itself would occupy the cell at the
     * same priority, and the registry **throws** on a same-priority clash rather
     * than picking one — so the client half would fail to register and the button
     * would never appear, with the failure visible only in the browser console.
     *
     * There is no configuration pipe for a client half that this plugin can rely
     * on, so the override is a documented global. It is deliberately read at
     * registration time rather than captured at load, so it can be set by anything
     * that runs first without this module having to know about it.
     *
     * @returns {number} the priority to register with.
     */
    function resolvePriority() {
      const override = globalThis.__DSH_KIT_PRIORITY__;
      return typeof override === 'number' && Number.isFinite(override) ? override : DEFAULT_PRIORITY;
    }

    /** Copy for both shipped locales. */
    const STRINGS = {
      en: {
        edit: 'Edit',
        editTitle: 'Edit message',
        save: 'Save & regenerate',
        saving: 'Saving...',
        cancel: 'Cancel',
        edited: 'Edited',
        failed: 'Could not save the edit',
        empty: 'The message cannot be empty',
        branch: 'Previous version',
        branchHint: 'Open the version this edit replaced, kept as its own branch',
        addAttachment: 'Add an image or file',
        removeAttachment: 'Remove this attachment',
        attachFailed: 'Upload failed',
        // Strict-mode guard rows inside the work-steps list.
        'guard.label': 'Strict mode',
        'guard.discarded': 'attempt {n} refused — discarded, rewriting',
        'guard.delivered': 'attempt {n} rewrite delivered',
        'guard.released': 'attempt {n} released as is',
        'guard.releasedSuspect': 'a maybe, released as is',
        'guard.exhausted': 'still refused after {n} attempts — stopped',
        'guard.strategy.reframe': 'rewritten',
        'guard.strategy.continuation': 'continued',
        'guard.strategy.prefill': 'prefilled',
        'guard.hits': 'Detector hits',
        // The row is a disclosure: the summary stays, the record opens underneath it.
        'guard.expand': 'Show this decision',
        'guard.collapse': 'Hide this decision',
        'guard.detail.status': 'Decision',
        'guard.detail.attempt': 'Attempt',
        'guard.detail.kind': 'Verdict',
        'guard.detail.score': 'Confidence',
    'guard.detail.rawScore': 'Raw score (before execution credit)',
    'guard.detail.execution': 'Execution evidence',
    'guard.detail.execution.value': 'tool calls {calls} · results {results} (failed {failed}) · steps {steps} · credit +{bonus}',
        'guard.detail.text': 'The refused answer (full text)',
        'guard.detail.reasoning': 'The refused thinking (full text)',
        // A delivered rewrite is not refused text: it is what the rewrite produced.
        'guard.detail.text.delivered': 'The rewritten answer (full text)',
        'guard.detail.text.released': 'The released answer (full text)',
        'guard.detail.reasoning.released': 'The released thinking (full text)',
        'guard.detail.reasoning.delivered': 'The rewritten thinking (full text)',
        'guard.detail.thoughtShort': 'thinking',
        'guard.detail.bodyShort': 'answer',
        'guard.detail.noText': 'No answer or thinking was kept',
        'guard.detail.noTextWhy': 'The record only stored the verdict — it predates full-text capture.',
        'guard.detail.strategy': 'Strategy',
        'guard.detail.hits': 'Detector hits',
        'guard.detail.none': 'The record carries no further detail',
        'guard.detail.note': 'Visible here only. The model never reads this record.',
        'guard.status.discarded': 'discarded',
        'guard.status.delivered': 'delivered',
        'guard.status.released': 'released',
        'guard.status.exhausted': 'stopped',
      },
      zh: {
        edit: '编辑',
        editTitle: '编辑消息',
        save: '保存并重新生成',
        saving: '保存中…',
        cancel: '取消',
        edited: '已编辑',
        failed: '保存失败',
        empty: '消息不能为空',
        branch: '旧版本',
        branchHint: '打开被本次编辑替换的版本，它保存为独立分支',
        addAttachment: '添加图片或文件',
        removeAttachment: '移除这个附件',
        attachFailed: '上传失败',
        // 工作步骤列表里的严格指令状态行。
        'guard.label': '严格指令',
        'guard.discarded': '第 {n} 次被判为拒答，已丢弃重写',
        'guard.delivered': '第 {n} 次重写已交付',
        'guard.released': '第 {n} 次输出已放行',
        'guard.releasedSuspect': '疑似拒答，已放行',
        'guard.exhausted': '{n} 次仍被判为拒答，已停止',
        'guard.strategy.reframe': '改写',
        'guard.strategy.continuation': '续写',
        'guard.strategy.prefill': '预填',
        'guard.hits': '命中判据',
        // 这一行是折叠行：摘要留在行上，记录展开在行下。
        'guard.expand': '展开这次判定',
        'guard.collapse': '收起这次判定',
        'guard.detail.status': '判定',
        'guard.detail.attempt': '次数',
        'guard.detail.kind': '判据类型',
        'guard.detail.score': '置信分',
    'guard.detail.rawScore': '原始分（执行分抵扣前）',
    'guard.detail.execution': '执行证据',
    'guard.detail.execution.value': '工具调用 {calls} 次 · 结果 {results} 次（失败 {failed}）· 步骤 {steps} · 抵扣 +{bonus}',
        'guard.detail.text': '被丢弃的回答全文',
        'guard.detail.reasoning': '被丢弃的思维链',
        // 重写交付的不是被丢弃的文本，而是改写后真正发出的那一份。
        'guard.detail.text.delivered': '这次重写的回答全文',
        'guard.detail.text.released': '这次放行的回答全文',
        'guard.detail.reasoning.released': '这次放行的思维链',
        'guard.detail.reasoning.delivered': '这次重写的思维链',
        'guard.detail.thoughtShort': '思维链',
        'guard.detail.bodyShort': '正文',
        'guard.detail.noText': '这条记录没有存正文与思维链',
        'guard.detail.noTextWhy': '它只记了判定结果——写入时间早于全文保存。',
        'guard.detail.strategy': '改写策略',
        'guard.detail.hits': '命中判据',
        'guard.detail.none': '这条记录没有更多细节',
        'guard.detail.note': '仅在此处可见。模型读不到这条记录。',
        'guard.status.discarded': '已丢弃',
        'guard.status.delivered': '已交付',
        'guard.status.released': '已放行',
        'guard.status.exhausted': '已停止',
      },
    };

    /**
     * Read the current text of a message-like node's content.
     * @param {any} node - chat node.
     * @returns {string} concatenated text blocks.
     */
    function textOf(node) {
      const content = node?.data?.content;
      if (!Array.isArray(content)) return '';
      return content
        .filter((block) => block !== null && typeof block === 'object' && block.type === 'text')
        .map((block) => block.text)
        .join('');
    }

    /**
     * Split a message's content into text and the attachments beside it.
     *
     * v4 stores an attachment as a durable reference — `{ type: 'image', attachment:
     * { attachmentId, mediaType, width, height, bytes } }` — not as inline data. The
     * first version of this renderer read `block.image`, which no live block has, and
     * then drew a count instead of the image; both are why a sent screenshot showed up
     * as "1 attachment(s)".
     *
     * The attachment entries use the shape the shipped content factory consumes —
     * `{ type: 'image', image: { attachment } }` and `{ type: 'file', file }` — so they
     * can be handed straight to it.
     *
     * @param {any} node - chat node.
     * @returns {{ text: string, attachments: any[], rest: any[] }} the parts.
     */
    function contentParts(node) {
      const content = node?.data?.content;
      /** @type {string[]} */
      const texts = [];
      /** @type {any[]} */
      const attachments = [];
      /** @type {any[]} */
      const rest = [];
      if (!Array.isArray(content)) return { text: '', attachments, rest };

      for (const block of content) {
        if (block === null || typeof block !== 'object') continue;
        if (block.type === 'text' && typeof block.text === 'string') {
          texts.push(block.text);
          continue;
        }
        if (block.type === 'image' && block.attachment !== undefined) {
          attachments.push({ type: 'image', image: { attachment: block.attachment } });
          continue;
        }
        if (block.type === 'file' && block.attachment !== undefined) {
          attachments.push({ type: 'file', file: block.attachment });
          continue;
        }
        rest.push(block);
      }
      return { text: texts.join(''), attachments, rest };
    }

    /**
     * Subscribe to an observable snapshot, tolerating either subscription shape.
     * @param {any} source - observable with `getSnapshot` and some subscribe method.
     * @param {(value: any) => void} onChange - called on every change.
     * @returns {() => void} unsubscriber.
     */
    function observe(source, onChange) {
      if (source === null || source === undefined) return () => {};
      const push = () => {
        // Called once synchronously at registration, which happens during the slot's
        // injection, and again for every host notification afterwards. Both are inside
        // host call stacks, so this must not throw.
        try {
          onChange(source.getSnapshot());
        } catch {
          /* the caller's own guard reports it */
        }
      };
      push();
      for (const method of ['subscribe', 'observe', 'watch', 'on']) {
        if (typeof source[method] === 'function') {
          const dispose = source[method](push);
          return typeof dispose === 'function' ? dispose : () => {};
        }
      }
      return () => {};
    }

    /**
     * Post JSON to the host edit route.
     * @param {object} body - request payload.
     * @returns {Promise<any>} the parsed response, or a synthetic failure.
     */
    async function postEdit(body) {
      try {
        const response = await fetch(EDIT_ROUTE, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            [CALLER_HEADER]: '1',
          },
          credentials: 'same-origin',
          body: JSON.stringify(body),
        });
        return await response.json();
      } catch (error) {
        return { ok: false, reason: 'network', detail: String(error) };
      }
    }

    /**
     * Validate a draft and send one edit request.
     *
     * Extracted from the renderer so the request contract is testable on its own:
     * empty drafts never reach the network, and every failure shape is normalized
     * into a reason the editor can display.
     *
     * @param {object} request - the edit to perform.
     * @param {string} request.sessionId - owning session.
     * @param {number} request.seq - surface seq being edited.
     * @param {string} request.text - the draft.
     * @param {any[]} [request.attachments] - attachment blocks to keep or add; omitted
     *   means "keep whatever the original message carried".
     * @param {(body: object) => Promise<any>} [request.post] - transport override.
     * @returns {Promise<{ ok: boolean, reason?: string, detail?: any }>} outcome.
     */
    async function performEdit({ sessionId, seq, text, attachments, post = postEdit }) {
      if (typeof text !== 'string' || text.trim() === '') {
        return { ok: false, reason: 'empty-text' };
      }
      if (typeof sessionId !== 'string' || sessionId === '') {
        return { ok: false, reason: 'no-session' };
      }
      const result = await post({
        sessionId,
        seq,
        text,
        ...(Array.isArray(attachments) ? { attachments } : {}),
      });
      if (result === null || result === undefined || typeof result !== 'object') {
        return { ok: false, reason: 'bad-response' };
      }
      if (result.ok === true) return { ok: true };
      return {
        ok: false,
        reason: typeof result.reason === 'string' ? result.reason : 'unknown',
        detail: result.detail,
      };
    }

    /**
     * Minimal icon glyph.
     * @param {object} props - `path` is the SVG path data.
     * @returns {any} the svg element.
     */
    function Icon({ path }) {
      return h(
        'svg',
        {
          width: 14,
          height: 14,
          viewBox: '0 0 16 16',
          fill: 'none',
          stroke: 'currentColor',
          strokeWidth: 1.4,
          strokeLinecap: 'round',
          strokeLinejoin: 'round',
          'aria-hidden': true,
        },
        h('path', { d: path }),
      );
    }

    /** Pencil glyph path. */
    const PENCIL = 'M11.5 2.5l2 2-8 8-2.5.5.5-2.5 8-8z';

    /**
     * Small icon button used by the action row and the editor.
     * @param {object} props - label, glyph, click handler and modifier class.
     * @returns {any} the button element.
     */
    function IconButton({ label, path, onClick, disabled }) {
      return h(
        'button',
        {
          type: 'button',
          className: 'dsh-me-action',
          title: label,
          'aria-label': label,
          onClick,
          disabled: disabled === true,
        },
        h(Icon, { path }),
      );
    }

    /**
     * Upload one file and get back the durable content block an edit should carry.
     *
     * A `user/message` cites `attachmentId`, not bytes, so the browser cannot build
     * that block itself — the host stores the upload and answers with the reference.
     *
     * @param {File} file - the picked file.
     * @returns {Promise<{ ok: true, block: any } | { ok: false, reason: string, detail?: any }>} outcome.
     */
    async function uploadAttachment(file) {
      const type = typeof file?.type === 'string' ? file.type : '';
      const isImage = type.startsWith('image/');
      const name = typeof file?.name === 'string' ? file.name : '';
      try {
        const response = await fetch(ATTACHMENT_ROUTE, {
          method: 'POST',
          headers: {
            [CALLER_HEADER]: '1',
            'x-attachment-kind': isImage ? 'image' : 'file',
            'x-attachment-name': encodeURIComponent(name),
            'content-type': isImage ? type : 'application/octet-stream',
          },
          credentials: 'same-origin',
          body: file,
        });
        let payload = null;
        try {
          payload = await response.json();
        } catch {
          payload = null;
        }
        if (response.ok === true && payload?.ok === true && payload.block !== undefined) {
          return { ok: true, block: payload.block };
        }
        // A host that has not reloaded yet has no such route; saying so beats a bare 405.
        if (response.status === 404 || response.status === 405) return { ok: false, reason: 'route-missing' };
        return {
          ok: false,
          reason: typeof payload?.reason === 'string' ? payload.reason : `http-${String(response.status)}`,
          detail: payload?.detail,
        };
      } catch (error) {
        return { ok: false, reason: 'network', detail: String(error?.message ?? error) };
      }
    }

    /**
     * The attachment blocks a message currently carries.
     *
     * Read from the node payload rather than the presentation factory: an edit has to
     * send back the same `{ type, attachment }` blocks the durable message holds.
     *
     * @param {any} node - chat node of one user message.
     * @returns {any[]} its non-text blocks with a usable attachment id.
     */
    function attachmentBlocksOf(node) {
      const content = node?.data?.content;
      if (!Array.isArray(content)) return [];
      return content.filter((block) => (
        block !== null
        && typeof block === 'object'
        && (block.type === 'image' || block.type === 'file')
        && typeof block.attachment?.attachmentId === 'string'
      ));
    }

    /**
     * Label for one attachment chip.
     * @param {any} block - attachment block.
     * @returns {string} a short name.
     */
    function attachmentLabel(block) {
      const name = block?.attachment?.name;
      if (typeof name === 'string' && name !== '') return name;
      if (block?.type === 'image') return 'image';
      return 'file';
    }

    /**
     * A cached display URL for one image block, when the loader already has one.
     *
     * The loader answers asynchronously (`Promise<string>`), with a synchronous `peek`
     * for what is already resolved; reading the peek at first render is what makes a
     * chip show a thumbnail immediately instead of a placeholder that pops later.
     *
     * @param {any} loadImage - the Chat view's authorized image loader.
     * @param {any} block - attachment block.
     * @returns {string | null} the URL, or null when there is none yet.
     */
    function peekImageUrl(loadImage, block) {
      if (block?.type !== 'image' || typeof loadImage !== 'function') return null;
      try {
        const peek = typeof loadImage.peek === 'function' ? loadImage.peek(block.attachment) : undefined;
        if (typeof peek === 'string' && peek !== '') return peek;
      } catch {
        /* not cached, or the loader refused this ref */
      }
      return null;
    }

    /**
     * One attachment in the editor's strip.
     *
     * An image is drawn as its thumbnail — a name is what you show when you cannot show
     * the picture. Its name stays in the tooltip; a file keeps the name chip, because a
     * file has no picture to show.
     *
     * @param {object} props - block, loader, removal verb, busy flag and translate.
     * @returns {any} the chip element.
     */
    function AttachmentChip({ block, loadImage, onRemove, busy, t }) {
      const isImage = block?.type === 'image';
      const [url, setUrl] = React.useState(() => peekImageUrl(loadImage, block));
      React.useEffect(() => {
        if (isImage !== true || url !== null || typeof loadImage !== 'function') return undefined;
        let alive = true;
        try {
          const pending = loadImage(block.attachment);
          if (pending !== null && pending !== undefined && typeof pending.then === 'function') {
            pending.then((value) => {
              if (alive === true && typeof value === 'string' && value !== '') setUrl(value);
            }).catch(() => {});
          } else if (typeof pending === 'string' && pending !== '') {
            setUrl(pending);
          }
        } catch {
          /* keep the placeholder: the block still edits and still saves */
        }
        return () => { alive = false; };
      }, [block, isImage, loadImage, url]);

      const name = attachmentLabel(block);
      return h(
        'span',
        { className: 'dsh-me-chip', 'data-kind': isImage === true ? 'image' : 'file', title: name },
        isImage === true
          ? (url === null
            ? h('span', { className: 'dsh-me-thumb dsh-me-thumbEmpty', 'aria-hidden': 'true' })
            : h('img', { className: 'dsh-me-thumb', src: url, alt: '', loading: 'lazy' }))
          : h('span', { className: 'dsh-me-chipName' }, name),
        h(
          'button',
          {
            type: 'button',
            className: 'dsh-me-chipX',
            title: t('removeAttachment'),
            'aria-label': `${t('removeAttachment')}: ${name}`,
            disabled: busy === true,
            onClick: () => onRemove(),
          },
          '×',
        ),
      );
    }

    /**
     * The inline editor shown in place of the bubble while editing.
     * @param {object} props - the draft, its setter, and the commit/cancel verbs.
     * @returns {any} the editor element.
     */
    function Editor({ draft, setDraft, onSave, onCancel, busy, error, t, blocks, onRemove, onAddFiles, uploading, loadImage }) {
      const ref = React.useRef(null);
      /**
       * Focus the draft in the same frame the editor appears.
       *
       * `useLayoutEffect` runs after the DOM update but *before* paint, so the caret is
       * there by the time the editor is visible — no frame of "clicked, nothing yet".
       * `preventScroll` keeps that first pass from yanking the viewport mid-reflow; a
       * single follow-up frame then repairs focus only if the reflow (or the row's
       * scroll correction) took it away, and leaves the caret untouched otherwise so a
       * fast typist never loses a character.
       *
       * @returns {void}
       */
      useLayoutEffect(() => {
        const node = ref.current;
        if (node === null) return undefined;
        try {
          node.focus({ preventScroll: true });
          node.setSelectionRange(node.value.length, node.value.length);
        } catch {
          /* focus is best-effort: a detached node must not throw into the row */
        }
        const frame = typeof requestAnimationFrame === 'function'
          ? requestAnimationFrame(() => {
            const current = ref.current;
            if (current === null) return;
            const active = typeof document === 'undefined' ? null : document.activeElement;
            if (active === current) return;
            try {
              current.focus();
            } catch {
              /* same best-effort rule */
            }
          })
          : null;
        return () => {
          if (frame !== null && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(frame);
        };
      }, []);

      const onKeyDown = (event) => {
        if (event.key === 'Escape') {
          event.preventDefault();
          onCancel();
          return;
        }
        if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
          event.preventDefault();
          onSave();
        }
      };

      return h(
        'div',
        { className: 'dsh-me-editor' },
        // Attachments are editable too: removing a picture or adding a file changes the
        // request the regenerated answer is based on, so they belong in the draft.
        h(
          'div',
          { className: 'dsh-me-attachRow' },
          (Array.isArray(blocks) ? blocks : []).map((block, index) => h(AttachmentChip, {
            key: `${String(block?.attachment?.attachmentId ?? index)}`,
            block,
            loadImage,
            busy,
            t,
            onRemove: () => onRemove(index),
          })),
          h(
            'label',
            { className: 'dsh-me-chipAdd', title: t('addAttachment') },
            uploading === true ? '…' : '＋',
            h('input', {
              type: 'file',
              multiple: true,
              style: { display: 'none' },
              disabled: busy === true || uploading === true,
              onChange: (event) => {
                const files = [...(event?.target?.files ?? [])];
                if (event?.target !== undefined) event.target.value = '';
                if (files.length > 0) onAddFiles(files);
              },
            }),
          ),
        ),
        h('textarea', {
          ref,
          className: 'dsh-me-textarea',
          value: draft,
          rows: Math.min(12, Math.max(2, draft.split('\n').length)),
          onChange: (event) => setDraft(event.target.value),
          onKeyDown,
          'aria-label': t('editTitle'),
        }),
        h(
          'div',
          { className: 'dsh-me-editorRow' },
          error === null || error === undefined
            ? null
            : h('span', { className: 'dsh-me-error' }, error),
          h(
            'button',
            { type: 'button', className: 'dsh-me-btn', onClick: onCancel, disabled: busy },
            t('cancel'),
          ),
          h(
            'button',
            {
              type: 'button',
              className: 'dsh-me-btn dsh-me-btnPrimary',
              onClick: onSave,
              disabled: busy,
            },
            busy ? t('saving') : t('save'),
          ),
        ),
      );
    }

    /**
     * The replaced `user` chat-node renderer.
     *
     * Receives the standard chat-node props plus the injected face from the slot
     * `inject` factory, which is where the session id (and therefore the
     * per-session surface) becomes available.
     *
     * @param {object} props - chat node props plus `sessionId`, `edit`, `surface`.
     * @returns {any} the rendered row.
     */
    function UserMessageNodeView(props) {
      const node = props.node;
      const data = node.data;

      // The wake message exists only to start a regeneration turn: it is empty on purpose
      // (the provider adapter drops empty user messages, so it never reaches the model) and
      // rendering it would leave a blank bubble in the transcript.
      if (data?.source?.kind === WAKE_SOURCE_KIND) return null;

      // Only a user-authored message is a user bubble.
      //
      // A regeneration turn is opened by a message the harness writes, and it can
      // carry the edited text. Rendering it puts a second, identical bubble on
      // screen with its own version count — two rows for one message. Injected
      // context is drawn by its own node kinds, so anything that is not user
      // authored has no business in this cell.
      if (data?.source?.kind !== undefined && data?.source?.kind !== 'user') return null;

      // A row a later edit replaced is not part of the conversation any more.
      if (props.surface?.isShadowed?.(data?.seq) === true) return null;

      const t = props.t;
      const surface = props.surface;
      // Delivered by the injected face. Its getter reads the workspace service at
      // click time, so a service that is not up yet cannot break the row.
      const services = props.services;

      const rowRef = React.useRef(null);
      const [editing, setEditing] = React.useState(false);
      const [draft, setDraft] = React.useState('');
      const [busy, setBusy] = React.useState(false);
      const [error, setError] = React.useState(null);
      /** Attachments the editor will submit: the message's own, minus removals, plus uploads. */
      const [editBlocks, setEditBlocks] = React.useState([]);
      const [uploading, setUploading] = React.useState(false);
      const [, bumpFold] = React.useReducer((value) => value + 1, 0);

      // Re-render whenever this session's event window changes, so a landed edit
      // is reflected without waiting for an unrelated re-render.
      React.useEffect(() => {
        if (surface === undefined || surface === null) return undefined;
        return surface.subscribe(bumpFold);
      }, [surface]);

      // Re-hide the other versions exactly when this row is (re)mounted.
      //
      // Switching away and back remounts every row of the panel; the periodic
      // pass and the child-list observer can both land before the last row of
      // the batch exists, and one missed batch unrolls the whole transcript.
      // Running the pass from the row itself ties it to the moment the row
      // enters the DOM, which is the timing that actually matters.
      /* kit: row pass */
      React.useEffect(() => {
        if (surface === undefined || surface === null) return undefined;
        try {
          surface.applyVisibility({ node: rowRef.current, seq: data.seq });
        } catch {
          /* a failed pass leaves rows as the shipped UI drew them */
        }
        return undefined;
      });

      const display = surface === undefined || surface === null
        ? { superseded: false, text: textOf(node) }
        : surface.displayFor(node);
      const superseded = display.superseded === true;

      // Versions of this message, oldest first. The row owns the pager because it
      // is the only chat cell this plugin renders; the rows of the version the
      // user is not looking at are hidden by `surface.applyVisibility`.
      const versions = surface?.versionsFor?.(node) ?? [{ text: display.text, seq: data.seq }];
      const versionIndex = surface?.selectedIndex?.(data.seq) ?? 0;
      const shownVersion = versions[versionIndex] ?? versions[versions.length - 1];
      const shownText = shownVersion?.text ?? display.text;
      const paged = versions.length > 1;

      /** The shown version's blocks: text, attachments, and anything else the pipeline knows. */
      const parts = contentParts(
        Array.isArray(shownVersion?.content) ? { data: { content: shownVersion.content } } : node,
      );

      // Which node an edit should target.
      //
      // A superseded row is drawn from the *latest* replacement's text, so editing it
      // must continue that chain: the row's own seq left the surface when it was
      // replaced, and sending it makes the host refuse with `not-on-surface`. The
      // fold already resolved the newest link, so the target is that link.
      const editTarget = display.replacementSeq ?? data.seq;

      const startEdit = () => {
        setDraft(shownText);
        // After an edit that added an attachment, the anchor node still has the original
        // (attachment-free) content. Prefilling from it silently dropped the new file the
        // moment the user edited the message again.
        setEditBlocks(attachmentBlocksOf(
          Array.isArray(shownVersion?.content) ? { data: { content: shownVersion.content } } : node,
        ));
        setError(null);
        setEditing(true);
      };
      const cancel = () => {
        setEditing(false);
        setError(null);
        setUploading(false);
      };

      /** Drop one attachment from the draft. */
      const removeBlock = (index) => {
        setEditBlocks((previous) => previous.filter((_block, position) => position !== index));
      };

      /**
       * Upload the picked files and append their blocks to the draft.
       * @param {File[]} files - selected files.
       * @returns {Promise<void>} done.
       */
      const addFiles = async (files) => {
        setUploading(true);
        setError(null);
        for (const file of files) {
          const uploaded = await uploadAttachment(file);
          if (uploaded.ok === true) {
            setEditBlocks((previous) => [...previous, uploaded.block]);
            continue;
          }
          setError(
            uploaded.reason === 'route-missing'
              ? `${t('attachFailed')}：需要重启 DSH（上传路由尚未加载）`
              : `${t('attachFailed')}: ${String(uploaded.reason)}`,
          );
        }
        setUploading(false);
      };

      // Entering edit mode unmounts the read-only attachment row above the editor, so the
      // message becomes shorter in the same commit the editor mounts; the transcript's
      // scroll anchoring can then leave the editor outside the viewport. Pull the row back
      // to where the click happened — `nearest` moves nothing when it is already visible,
      // and running before paint means the correction is never seen as a jump.
      useLayoutEffect(() => {
        if (editing !== true) return undefined;
        // Before paint, no frame is wasted — and no jump is ever visible.
        try {
          rowRef.current?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
        } catch {
          /* scrolling is best-effort */
        }
        return undefined;
      }, [editing]);

      const save = async () => {
        setBusy(true);
        setError(null);
        const result = await performEdit({
          sessionId: props.sessionId,
          seq: editTarget,
          text: draft,
          attachments: editBlocks,
        });
        setBusy(false);
        if (result.ok) {
          setEditing(false);
          return;
        }
        setError(
          result.reason === 'empty-text'
            ? t('empty')
            : `${t('failed')}: ${String(result.reason)}`,
        );
      };

      // While editing, the bubble becomes an editor. Everything else about the
      // row (alignment, the clock, the edit control) is preserved.
      const body = editing
        ? h(Editor, {
            draft,
            setDraft,
            onSave: save,
            onCancel: cancel,
            busy,
            error,
            t,
            blocks: editBlocks,
            onRemove: removeBlock,
            onAddFiles: addFiles,
            uploading,
            loadImage: props.loadImage,
          })
        : h(
            'div',
            { className: 'dsh-me-bubble' },
            // The bubble body goes through the shipped user-content factory when it exists:
            // that is what turns an @path into the same blue reference the composer shows, and
            // it is also where quotes, secret masking and file cards come from. Rendering the
            // text here instead (the old behaviour) turned a sent mention back into raw
            // "@C:\…\file.ts" while the composer still showed the blue name.
            typeof props.renderFactorySlot === 'function'
              ? props.renderFactorySlot('conversation.chat.user.content', {
                  content: {
                    text: shownText,
                    attachments: [],
                    // Blocks the text pipeline does not know (quotes, extra payloads) ride
                    // along, exactly as the shipped row hands them over.
                    extraBlocks: superseded ? [] : parts.rest,
                    ...(Array.isArray(node?.data?.referenceLabels) && node.data.referenceLabels.length > 0
                      ? { referenceLabels: node.data.referenceLabels }
                      : {}),
                  },
                  loadImage: props.loadImage,
                  // A durable row is interactive: that is what lets the text pipeline resolve
                  // a file mention into its chip. Passing false here is why a sent mention fell
                  // back to "@C:\…\file.ts" while the composer showed the blue name.
                  facts: {},
                  interactive: props.interactive !== false,
                })
              : h('span', { className: 'dsh-me-text' }, shownText),
            superseded ? h('span', { className: 'dsh-me-editedBadge' }, t('edited')) : null,
          );

      // Attachments beside the text.
      //
      // 0.2.1 moved user-content rendering into a factory, `conversation.chat.user
      // .content`, which owns image thumbnails (through its own
      // `conversation.chat.user.images` slot) and the file cards. Node renderers are
      // handed `renderFactorySlot` for exactly this. The previous release passed a
      // `renderMessageImages` closure instead, and 0.2.1 removed it — so a renderer
      // still calling that draws nothing.
      //
      // Only the attachment row is delegated: `text: ''` makes the factory skip its
      // bubble (`showBubble` is false for empty text with no extra blocks), which
      // leaves this row free to render the corrected text and its badge itself.
      // While editing, the editor's own strip is the attachment view: keeping the
      // original thumbnail row on screen would show the same pictures twice, one row
      // above the chips that can actually change them.
      const attachments =
        editing || parts.attachments.length === 0
          ? null
          : typeof props.renderFactorySlot === 'function'
            ? props.renderFactorySlot('conversation.chat.user.content', {
                content: { text: '', attachments: parts.attachments, extraBlocks: [] },
                loadImage: props.loadImage,
                facts: {},
                interactive: false,
              })
            : h(
                'div',
                { className: 'dsh-me-attachmentsNote' },
                `${String(parts.attachments.length)} attachment(s)`,
              );

      const branchId = branchFor(node, display, props.sessionId);

      // Opening the branch is a UI navigation action, so it goes through the
      // workspace service rather than the session store. It is resolved lazily: a
      // plugin without it should still render its row.
      const openBranch = () => {
        const workspace = services?.uiWorkspace;
        if (workspace === undefined || typeof workspace.openSession !== 'function') return;
        workspace.openSession(branchId);
      };

      return h(
        'div',
        {
          className: 'dsh-me-row',
          // Marks the row that owns the pager, so the visibility pass can keep it
          // on screen while the rest of its own version's turn is hidden.
          'data-message-edit-anchor': paged ? String(data.seq) : undefined,
          ref: rowRef,
        },
        h(
          'div',
          { className: 'dsh-me-stack' },
          attachments,
          body,
          editing
            ? null
            : h(
                'div',
                { className: 'dsh-me-actions' },
                branchId === undefined
                  ? null
                  : h(
                      'button',
                      {
                        type: 'button',
                        className: 'dsh-me-branch',
                        onClick: openBranch,
                        title: t('branchHint'),
                        'aria-label': t('branchHint'),
                      },
                      t('branch'),
                    ),
                h('time', { className: 'dsh-me-time' }, formatClock(data.time)),
                paged && surface !== undefined && surface !== null
                  ? h(
                      'span',
                      { className: 'dsh-me-pager', title: String(data.seq) },
                      h(
                        'button',
                        {
                          type: 'button',
                          className: 'dsh-me-pagerBtn',
                          onClick: () => surface.selectVersion(data.seq, versionIndex - 1),
                          disabled: versionIndex <= 0,
                          title: '上一版',
                          'aria-label': '上一版',
                        },
                        '‹',
                      ),
                      h('span', { className: 'dsh-me-pagerCount' }, `${String(versionIndex + 1)}/${String(versions.length)}`),
                      h(
                        'button',
                        {
                          type: 'button',
                          className: 'dsh-me-pagerBtn',
                          onClick: () => surface.selectVersion(data.seq, versionIndex + 1),
                          disabled: versionIndex >= versions.length - 1,
                          title: '下一版',
                          'aria-label': '下一版',
                        },
                        '›',
                      ),
                    )
                  : null,
                h(IconButton, { label: t('edit'), path: PENCIL, onClick: startEdit, disabled: false }),
              ),
        ),
      );
    }

    /**
     * Render one timestamp as a short local clock.
     * @param {number} time - unix epoch ms.
     * @returns {string} `HH:MM`, or an empty string when unknown.
     */
    function formatClock(time) {
      if (typeof time !== 'number' || !Number.isFinite(time)) return '';
      const date = new Date(time);
      const hours = String(date.getHours()).padStart(2, '0');
      const minutes = String(date.getMinutes()).padStart(2, '0');
      return `${hours}:${minutes}`;
    }

    /**
     * Name the branch that preserved a session's state before it was edited.
     *
     * Must agree with the host's `branchIdFor`, which decides the id when it forks.
     * The rule is duplicated rather than fetched because the value is only needed to
     * navigate, and a wrong name simply opens nothing.
     *
     * @param {string} sessionId - the edited session.
     * @param {number} seq - the message that was edited.
     * @returns {string} the branch session id.
     */
    function branchIdFor(sessionId, seq) {
      return `${sessionId}~edit-${String(seq)}`;
    }

    /**
     * Work out the branch id for a row, when it has one.
     *
     * The host forks **before** it edits, so a superseded row always has a branch
     * behind it and a live row never does. That is what makes the control safe to
     * offer without asking the host whether the session exists.
     *
     * @param {any} node - chat node.
     * @param {any} display - the fold's display facts for this row.
     * @param {string} sessionId - the session the row belongs to.
     * @returns {string | undefined} the branch id, or undefined when there is none.
     */
    function branchFor(node, display, sessionId) {
      if (display === undefined || display.superseded !== true) return undefined;
      const seq = node?.data?.seq;
      if (typeof seq !== 'number' || !Number.isSafeInteger(seq)) return undefined;
      if (typeof sessionId !== 'string' || sessionId === '') return undefined;
      return branchIdFor(sessionId, seq);
    }

    /** Injected per-renderer styles, loaded once. */
    const CSS = `
.dsh-me-row{display:flex;justify-content:flex-end;margin:2px 0}
.dsh-me-stack{display:flex;flex-direction:column;align-items:flex-end;gap:4px;max-width:min(640px,80%)}
/* The shipped user-content root caps itself at 82% of its parent. Inside our bubble that
   became a second cap (80% × 82% ≈ 65%), so a message wrapped with a visible gap on the
   right. Our bubble is the only cap: let the inner stack fill it. */
.dsh-me-bubble>div{max-width:none;width:100%;min-width:0}
.dsh-me-bubble>div>*{max-width:none}
.dsh-me-bubble{background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-primary);border-radius:16px;padding:10px 14px;font-size:14px;line-height:22px;white-space:pre-wrap;word-break:break-word;display:flex;align-items:baseline;gap:8px}
.dsh-me-text{white-space:pre-wrap}
.dsh-me-editedBadge{flex:none;font-size:11px;line-height:16px;padding:0 6px;border-radius:8px;color:var(--dsw-alias-label-secondary);border:.5px solid var(--dsw-alias-border-l2)}
.dsh-me-attachmentsNote{display:block;font-size:12px;color:var(--dsw-alias-label-secondary);text-align:right}
.dsh-me-actions{display:flex;align-items:center;gap:6px;opacity:0;transition:opacity .12s}
.dsh-me-row:hover .dsh-me-actions,.dsh-me-row:focus-within .dsh-me-actions{opacity:1}
.dsh-me-time{font-size:12px;color:var(--dsw-alias-label-secondary)}
.dsh-me-branch{display:inline-flex;align-items:center;height:20px;padding:0 8px;border:.5px solid var(--dsw-alias-border-l2);border-radius:10px;background:transparent;color:var(--dsw-alias-label-secondary);font:inherit;font-size:11px;line-height:18px;cursor:pointer}
.dsh-me-branch:hover{background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-primary)}
.dsh-me-pager{display:inline-flex;align-items:center;gap:2px;font-size:12px;color:var(--dsw-alias-label-secondary)}
.dsh-me-pagerBtn{display:inline-flex;align-items:center;justify-content:center;width:18px;height:18px;padding:0;border:none;border-radius:5px;background:transparent;color:inherit;font:inherit;font-size:14px;line-height:1;cursor:pointer}
.dsh-me-pagerBtn:hover:not(:disabled){background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-primary)}
.dsh-me-pagerBtn:disabled{opacity:.3;cursor:default}
.dsh-me-pagerCount{min-width:26px;text-align:center;font-variant-numeric:tabular-nums}
.dsh-me-action{display:inline-flex;align-items:center;justify-content:center;width:22px;height:22px;padding:0;border:none;border-radius:6px;background:transparent;color:var(--dsw-alias-label-secondary);cursor:pointer}
.dsh-me-action:hover:not(:disabled){background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-primary)}
.dsh-me-action:disabled{opacity:.4;cursor:default}
.dsh-me-editor{display:flex;flex-direction:column;gap:8px;width:min(640px,80vw)}
.dsh-me-attachRow{display:flex;flex-wrap:wrap;align-items:flex-end;gap:8px;padding:2px 0}
.dsh-me-chip{display:inline-flex;align-items:center;gap:4px;max-width:220px;height:22px;padding:0 4px 0 8px;border-radius:11px;border:.5px solid var(--dsw-alias-border-l2);background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-secondary);font-size:12px;line-height:20px}
.dsh-me-chip[data-kind="image"]{position:relative;display:block;width:52px;height:52px;max-width:none;padding:0;border-radius:12px;border:none;background:transparent;overflow:visible}
.dsh-me-chipName{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.dsh-me-thumb{display:block;width:52px;height:52px;border-radius:12px;object-fit:cover;background:var(--dsw-alias-bg-base)}
.dsh-me-thumbEmpty{border:.5px dashed var(--dsw-alias-border-l2)}
.dsh-me-chipX{flex:none;width:20px;height:20px;padding:0;border:none;border-radius:50%;background:transparent;color:inherit;font:inherit;font-size:13px;line-height:1;cursor:pointer}
.dsh-me-chipX:hover:not(:disabled){background:var(--dsw-alias-bg-base);color:var(--dsw-alias-label-primary)}
.dsh-me-chipX:disabled{opacity:.4;cursor:default}
.dsh-me-chip[data-kind="image"] .dsh-me-chipX{position:absolute;top:-7px;right:-7px;width:20px;height:20px;border:.5px solid var(--dsw-alias-border-l2);background:var(--dsw-alias-bg-overlay);color:var(--dsw-alias-label-secondary);box-shadow:0 1px 4px rgba(0,0,0,.25)}
.dsh-me-chip[data-kind="image"] .dsh-me-chipX:hover:not(:disabled){background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-primary)}
.dsh-me-chipAdd{display:inline-flex;align-items:center;justify-content:center;width:52px;height:52px;border-radius:12px;border:.5px dashed var(--dsw-alias-border-l2);color:var(--dsw-alias-label-secondary);font-size:18px;line-height:1;cursor:pointer}
.dsh-me-chipAdd:hover{color:var(--dsw-alias-label-primary);border-color:var(--dsw-alias-border-l1)}
.dsh-me-textarea{box-sizing:border-box;width:100%;resize:vertical;border-radius:14px;border:.5px solid var(--dsw-alias-border-l2);background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-primary);font:inherit;font-size:14px;line-height:22px;padding:10px 12px}
.dsh-me-textarea:focus{outline:none;border-color:var(--dsw-alias-border-l1)}
.dsh-me-editorRow{display:flex;align-items:center;justify-content:flex-end;gap:8px}
.dsh-me-error{flex:1;text-align:left;font-size:12px;color:var(--dsw-alias-state-error-primary)}
.dsh-me-btn{border:.5px solid var(--dsw-alias-border-l2);background:transparent;color:var(--dsw-alias-label-primary);border-radius:14px;height:28px;padding:0 12px;font:inherit;font-size:13px;cursor:pointer}
.dsh-me-btn:hover:not(:disabled){background:var(--dsw-alias-bg-layer-2)}
.dsh-me-btn:disabled{opacity:.4;cursor:default}
.dsh-me-btnPrimary{border-color:transparent;background:var(--dsw-alias-brand-primary);color:var(--dsw-alias-label-primary-foreground)}
/* Strict-mode guard row inside the work-steps group. It is one process row, so
   it carries no vertical margin: the group body owns the 4px row gap. */
.dsh-kg-row{display:flex;align-items:baseline;gap:6px;min-height:22px;color:var(--dsw-alias-label-secondary);font-size:inherit;line-height:22px}
.dsh-kg-spacer{display:block;height:14vh;width:1px;flex:0 0 auto;pointer-events:none}
.dsh-kg-item{display:flex;flex-direction:column;gap:4px}
.dsh-kg-row{cursor:pointer;border-radius:6px}
.dsh-kg-row:hover{background:var(--dsw-alias-bg-layer-1)}
.dsh-kg-row:focus-visible{outline:1px solid var(--dsw-alias-border-l1);outline-offset:1px}
.dsh-kg-caret{flex:none;font-size:10px;opacity:.55}
.dsh-kg-detail{margin:0 0 4px 12px;padding:8px 10px;border-left:2px solid var(--dsw-alias-border-l2);border-radius:0 8px 8px 0;background:var(--dsw-alias-bg-layer-1);font-size:12px;line-height:18px;color:var(--dsw-alias-label-secondary)}
.dsh-kg-fields{display:grid;grid-template-columns:auto 1fr;gap:2px 10px;margin:0}
.dsh-kg-fieldName{margin:0;color:var(--dsw-alias-label-secondary);opacity:.8;white-space:nowrap}
.dsh-kg-fieldValue{margin:0;color:var(--dsw-alias-label-primary);overflow-wrap:anywhere;word-break:break-word;user-select:text}
.dsh-kg-fieldWide{grid-column:1 / -1;margin-top:2px;padding:8px 10px;max-height:320px;overflow:auto;border-radius:8px;background:var(--dsw-alias-bg-base);white-space:pre-wrap;line-height:19px}
.dsh-kg-detailEmpty{opacity:.7}
.dsh-kg-note{margin-top:6px;font-size:11px;opacity:.6}
.dsh-kg-dot{flex:none;align-self:center;width:6px;height:6px;border-radius:50%;background:var(--dsw-alias-state-warn-primary)}
.dsh-kg-row[data-status="delivered"] .dsh-kg-dot{background:var(--dsw-alias-state-success-primary)}
.dsh-kg-row[data-status="exhausted"] .dsh-kg-dot{background:var(--dsw-alias-state-error-primary)}
.dsh-kg-label{flex:none;color:var(--dsw-alias-label-primary)}
.dsh-kg-sep{flex:none;opacity:.5}
.dsh-kg-text{min-width:0;overflow-wrap:anywhere}
.dsh-kg-tail{flex:none;font-size:11px;opacity:.7}
/* The approval form: a settled one-line row, or an open card the person fills in. */
.dsh-ri-row{display:flex;align-items:baseline;gap:6px;min-height:22px;color:var(--dsw-alias-label-secondary);font-size:inherit;line-height:22px}
.dsh-ri-dot{flex:none;align-self:center;width:6px;height:6px;border-radius:50%;background:var(--dsw-alias-label-secondary)}
.dsh-ri-row[data-phase="answered"] .dsh-ri-dot{background:var(--dsw-alias-state-success-primary)}
.dsh-ri-row[data-phase="timeout"] .dsh-ri-dot,.dsh-ri-row[data-phase="aborted"] .dsh-ri-dot{background:var(--dsw-alias-state-warn-primary)}
.dsh-ri-label{flex:none;color:var(--dsw-alias-label-primary)}
.dsh-ri-sep{flex:none;opacity:.5}
.dsh-ri-text{min-width:0;overflow-wrap:anywhere}
.dsh-ri-card{display:flex;flex-direction:column;gap:8px;margin:6px 0;padding:10px 12px;border:.5px solid var(--dsw-alias-border-l2);border-left:2px solid var(--dsw-alias-state-warn-primary);border-radius:10px;background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-primary);font-size:13px;line-height:20px}
.dsh-ri-head{display:flex;align-items:baseline;gap:8px}
.dsh-ri-title{flex:1;font-weight:600}
.dsh-ri-hint{flex:none;font-size:11px;color:var(--dsw-alias-label-secondary)}
.dsh-ri-field{display:flex;align-items:center;gap:8px}
.dsh-ri-stack{flex-direction:column;align-items:stretch;gap:4px}
.dsh-ri-fieldLabel{flex:none;font-size:12px;color:var(--dsw-alias-label-secondary)}
.dsh-ri-rounds{display:flex;gap:6px}
.dsh-ri-round{width:28px;height:24px;padding:0;border-radius:12px;border:.5px solid var(--dsw-alias-border-l2);background:transparent;color:var(--dsw-alias-label-primary);font:inherit;font-size:12px;cursor:pointer}
.dsh-ri-round[data-active="true"]{background:var(--dsw-alias-bg-layer-2);border-color:var(--dsw-alias-brand-primary)}
.dsh-ri-textarea{box-sizing:border-box;width:100%;resize:vertical;border-radius:8px;border:.5px solid var(--dsw-alias-border-l2);background:var(--dsw-alias-bg-base);color:var(--dsw-alias-label-primary);font:inherit;font-size:12px;line-height:18px;padding:6px 8px}
.dsh-ri-textarea:focus{outline:none;border-color:var(--dsw-alias-brand-primary)}
.dsh-ri-actions{display:flex;gap:8px;justify-content:flex-end}
.dsh-ri-btn{height:26px;padding:0 12px;border-radius:13px;border:.5px solid var(--dsw-alias-border-l2);background:transparent;color:var(--dsw-alias-label-primary);font:inherit;font-size:12px;cursor:pointer}
.dsh-ri-btn:hover:not(:disabled){background:var(--dsw-alias-bg-layer-2)}
.dsh-ri-btn:disabled{opacity:.45;cursor:default}
.dsh-ri-btn[data-tone="primary"]{border-color:transparent;background:var(--dsw-alias-brand-primary);color:var(--dsw-alias-label-primary-foreground)}
.dsh-ri-error{font-size:12px;color:var(--dsw-alias-state-error-primary)}
.dsh-ri-meta{display:flex;flex-wrap:wrap;gap:6px}
.dsh-ri-chip{height:20px;padding:0 8px;border-radius:10px;border:.5px solid var(--dsw-alias-border-l2);background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-secondary);font-size:11px;line-height:18px}
.dsh-ri-fieldLine{display:flex;flex-direction:column;gap:4px}
.dsh-ri-input{box-sizing:border-box;width:100%;height:26px;padding:0 8px;border-radius:8px;border:.5px solid var(--dsw-alias-border-l2);background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-primary);font:inherit;font-size:12px}
.dsh-ri-input:focus{outline:none;border-color:var(--dsw-alias-border-l1)}
.dsh-ri-preview{box-sizing:border-box;width:100%;max-height:220px;overflow:auto;padding:8px 10px;border-radius:8px;background:var(--dsw-alias-bg-base);color:var(--dsw-alias-label-primary);font-size:12px;line-height:19px;white-space:pre-wrap;overflow-wrap:anywhere;user-select:text}
.dsh-ri-row[data-phase="decided"] .dsh-ri-dot{background:var(--dsw-alias-state-success-primary)}
.dsh-ri-tip{position:fixed;z-index:70;max-width:360px;padding:10px 12px;border-radius:12px;border:.5px solid var(--dsw-alias-border-l1);background:var(--dsw-alias-bg-overlay);box-shadow:0 10px 28px rgba(0,0,0,.45);color:var(--dsw-alias-label-secondary);font-size:12px;line-height:18px;pointer-events:none}
.dsh-ri-tipTitle{margin-bottom:4px;color:var(--dsw-alias-label-primary);font-weight:600;font-size:13px}
.dsh-ri-tipLine{margin-top:3px}
.dsh-ri-tipState{margin-top:6px;color:var(--dsw-alias-label-primary)}
.dsh-ri-tipNote{margin-top:6px;padding-top:6px;border-top:.5px solid var(--dsw-alias-border-l2);color:var(--dsw-alias-label-tertiary)}
.dsh-te-row{position:relative;display:flex;flex-direction:column;gap:4px;margin:6px 0;padding:10px 12px;border-radius:12px;border:.5px solid var(--dsw-alias-border-l1);background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-secondary);font-size:13px;line-height:20px}
.dsh-te-head{display:flex;align-items:center;gap:6px;color:var(--dsw-alias-label-primary);font-weight:600}
.dsh-te-dot{width:6px;height:6px;border-radius:50%;background:var(--dsw-alias-label-error,#e5484d)}
.dsh-te-detail{color:var(--dsw-alias-label-secondary)}
.dsh-te-note{color:var(--dsw-alias-label-tertiary)}
.dsh-te-code{position:absolute;top:10px;right:12px;font-family:ui-monospace,Consolas,monospace;font-size:11px;color:var(--dsw-alias-label-tertiary)}
.dsh-ri-bar{display:inline-flex;align-items:center;gap:6px;height:26px;padding:0 4px 0 8px;border-radius:13px;border:.5px solid var(--dsw-alias-border-l2);background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-secondary);font-size:12px;line-height:24px}
.dsh-ri-barDot{flex:none;width:6px;height:6px;border-radius:50%;background:var(--dsw-alias-state-warn-primary)}
.dsh-ri-barLabel{flex:none;color:var(--dsw-alias-label-primary)}
.dsh-ri-barBtn{height:20px;padding:0 8px;border-radius:10px;border:.5px solid var(--dsw-alias-border-l2);background:transparent;color:var(--dsw-alias-label-secondary);font:inherit;font-size:11px;line-height:18px;cursor:pointer}
.dsh-ri-barBtn:hover:not(:disabled){background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-primary)}
.dsh-ri-barBtn:disabled{opacity:.45;cursor:default}
.dsh-ri-barBtn[data-tone="primary"]{border-color:transparent;background:var(--dsw-alias-brand-primary);color:#fff}
.dsh-ri-barProblem{font-size:11px;color:var(--dsw-alias-state-error-primary);max-width:180px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.dsh-ri-switch{position:relative;flex:none;width:34px;height:18px;padding:0;border-radius:9px;border:none;background:var(--dsw-alias-bg-layer-1);box-shadow:inset 0 0 0 .5px var(--dsw-alias-border-l2);cursor:pointer;transition:background .15s ease}
.dsh-ri-switch[data-on="true"]{background:var(--dsw-alias-state-success-primary)}
.dsh-ri-switch:disabled{opacity:.5;cursor:default}
.dsh-ri-switchKnob{position:absolute;top:2px;left:2px;width:14px;height:14px;border-radius:50%;background:var(--dsw-alias-bg-base);box-shadow:0 1px 2px rgba(0,0,0,.35);transition:transform .15s ease}
.dsh-ri-switch[data-on="true"] .dsh-ri-switchKnob{transform:translateX(16px)}
.dsh-ri-barState{flex:none;font-size:11px;color:var(--dsw-alias-label-secondary)}

.dsh-ri-panel{
  /* Exactly the transcript content column: the host paints a 10px col-resize strip 24px
     outside that column, so a panel wider than the column puts its own border next to the
     strip and reads as a draggable edge. */
  box-sizing:border-box;width:100%;max-width:100%;margin:16px 0 32px;padding:18px 18px 22px;
  border:1px solid var(--dsw-alias-border-secondary, rgba(255,255,255,.14));
  border-radius:16px;
  background:var(--dsw-alias-bg-secondary, rgba(255,255,255,.028));
}
/* While this view is open, the host's transcript-width strips are not part of it: 轨迹 and
   统计 never show them either, and a drag here would resize the composer behind the panel.
   Selector is scoped to the panel's presence and matches the hashed CSS-module name. */
body:has(.dsh-ri-panel) [class*="widthHandle"]{display:none !important}
.dsh-ri-h1{display:flex;align-items:center;gap:8px;font-size:19px;font-weight:700;color:var(--dsw-alias-label-primary,#f2f4f8);margin:2px 0 6px}
.dsh-ri-h1::before{content:'';width:3px;height:16px;border-radius:2px;background:var(--dsw-alias-bg-accent,#5b8cff)}
.dsh-ri-sub{color:var(--dsw-alias-label-secondary,#a6afbd);font-size:13px;line-height:1.6;margin:0 0 16px}
.dsh-ri-pcard{
  border:1px solid var(--dsw-alias-border-secondary, rgba(255,255,255,.12));
  border-radius:12px;margin:0 0 14px;padding:14px 16px;
  background:var(--dsw-alias-bg-primary, rgba(255,255,255,.02));
}
.dsh-ri-h2{font-size:13px;font-weight:600;letter-spacing:.02em;color:var(--dsw-alias-label-primary,#f2f4f8);margin:0 0 10px}
.dsh-ri-h3{font-size:12px;font-weight:600;color:var(--dsw-alias-label-secondary,#a6afbd);margin:12px 0 6px}
.dsh-ri-prow{display:flex;align-items:center;justify-content:space-between;gap:16px;padding:8px 2px}
.dsh-ri-prow + .dsh-ri-prow{border-top:1px dashed var(--dsw-alias-border-secondary, rgba(255,255,255,.08))}
.dsh-ri-plabel{display:flex;align-items:baseline;gap:8px;font-size:13px;color:var(--dsw-alias-label-primary,#f2f4f8);min-width:0}
.dsh-ri-key{font-size:11px;color:var(--dsw-alias-label-tertiary,#6f7887);font-family:ui-monospace,Consolas,monospace;white-space:nowrap}
.dsh-ri-value{display:flex;align-items:center;gap:10px;flex:none}
.dsh-ri-stateText{min-width:1.4em;font-size:12px;color:var(--dsw-alias-label-secondary,#a6afbd)}
.dsh-ri-number{
  box-sizing:border-box;width:92px;flex:none;padding:5px 9px;border-radius:8px;text-align:right;
  border:1px solid var(--dsw-alias-border-secondary, rgba(255,255,255,.16));
  background:var(--dsw-alias-bg-primary,#14171c);color:var(--dsw-alias-label-primary,#f2f4f8);font-size:13px;
}
.dsh-ri-number:focus{outline:none;border-color:var(--dsw-alias-bg-accent,#5b8cff)}
.dsh-ri-toggle{
  flex:none;min-width:56px;padding:5px 12px;border-radius:999px;cursor:pointer;font-size:12px;
  border:1px solid var(--dsw-alias-border-secondary, rgba(255,255,255,.16));
  background:var(--dsw-alias-bg-primary,#14171c);color:var(--dsw-alias-label-secondary,#a6afbd);
}
.dsh-ri-toggle.is-on{background:var(--dsw-alias-bg-accent,#5b8cff);border-color:transparent;color:#fff}
.dsh-ri-pactions{display:flex;align-items:center;gap:10px;flex-wrap:wrap;margin-top:14px;padding-top:12px;border-top:1px solid var(--dsw-alias-border-secondary, rgba(255,255,255,.08))}
.dsh-ri-pbtn{
  padding:6px 15px;border-radius:8px;cursor:pointer;font-size:13px;
  border:1px solid var(--dsw-alias-border-secondary, rgba(255,255,255,.18));
  background:transparent;color:var(--dsw-alias-label-primary,#f2f4f8);
}
.dsh-ri-pbtn:hover{border-color:var(--dsw-alias-bg-accent,#5b8cff)}
.dsh-ri-pbtn.is-primary{background:var(--dsw-alias-bg-accent,#5b8cff);border-color:transparent;color:#fff}
.dsh-ri-pbtn[disabled]{opacity:.4;cursor:default}
.dsh-ri-note{font-size:12px;color:var(--dsw-alias-label-secondary,#a6afbd)}
.dsh-ri-mono{
  font-family:ui-monospace,Consolas,monospace;font-size:12px;line-height:1.8;word-break:break-all;
  color:var(--dsw-alias-label-secondary,#a6afbd);padding:6px 8px;margin:4px 0;
  border-radius:8px;background:var(--dsw-alias-bg-primary, rgba(0,0,0,.22));
  border:1px solid var(--dsw-alias-border-secondary, rgba(255,255,255,.06));
}
.dsh-ri-tipf{
  position:fixed;z-index:90;max-width:300px;padding:10px 12px;border-radius:12px;font-size:12px;
  background:var(--dsw-alias-bg-elevated,#1f2228);color:var(--dsw-alias-label-secondary,#a6afbd);
  border:1px solid var(--dsw-alias-border-secondary, rgba(255,255,255,.16));
  box-shadow:0 10px 28px rgba(0,0,0,.4);pointer-events:none}
`;

    /** Whether the stylesheet has already been installed. */
    let cssInstalled = false;

    /** Whether the temporary page diagnostics are wired. */
    let diagnosticsInstalled = false;

    /**
     * Temporary: report what this page can actually see.
     *
     * The packaged app has no console, so a browser-side failure is invisible from
     * the host. These two listeners and the row census are the only way to learn
     * whether the transcript rendered at all — they post to the same debug sink
     * the rest of the bundle uses (`POST /message-edit/debug`).
     *
     * @returns {void}
     */
    function installDiagnostics() {
      if (diagnosticsInstalled || typeof window === 'undefined') return;
      diagnosticsInstalled = true;
      try {
        window.addEventListener('error', (event) => {
          report({
            kind: 'client-error',
            message: String(event?.message ?? ''),
            stack: String(event?.error?.stack ?? '').slice(0, 1500),
          });
        });
        window.addEventListener('unhandledrejection', (event) => {
          const reason = event?.reason;
          report({
            kind: 'client-rejection',
            message: String(reason?.message ?? reason ?? ''),
            stack: String(reason?.stack ?? '').slice(0, 1500),
          });
        });
      } catch {
        /* diagnostics are best-effort */
      }
      /**
       * Count the Chat rows currently in the DOM, by rendered kind.
       * @param {string} label - which sample this is.
       */
      const census = (label) => {
        try {
          const rows = document.querySelectorAll('[data-chat-node-key]');
          /** @type {Record<string, number>} */
          const byKind = {};
          for (const row of rows) {
            const kind = row.getAttribute('data-chat-flow-kind') ?? '?';
            byKind[kind] = (byKind[kind] ?? 0) + 1;
          }
          report({ kind: 'row-census', label, rows: rows.length, byKind });
        } catch (error) {
          report({ kind: 'row-census-failed', message: String(error?.message ?? error) });
        }
      };
      try {
        // One sample per page load: enough to answer "did the transcript render?"
        // from the debug log alone, few enough to stay out of the way.
        setTimeout(() => census('6s'), 6000);
      } catch {
        /* ignore */
      }
    }

    /**
     * Install the stylesheet once per document.
     * @returns {void}
     */
    function installCss() {
      if (cssInstalled || typeof document === 'undefined') return;
      cssInstalled = true;
      const tag = document.createElement('style');
      tag.dataset.plugin = 'dsh-plugin-message-edit';
      tag.textContent = CSS;
      document.head.appendChild(tag);
    }

    /**
     * Per-session state shared by every user row of one session.
     */
    class SessionEditSurface {
      /**
       * @param {any} ctx - client plugin context.
       * @param {string} sessionId - the owning session.
       */
      constructor(ctx, sessionId) {
        this.ctx = ctx;
        this.sessionId = sessionId;
        this.listeners = new Set();
        // Same shape as a folded window, `edits` included: a literal here is what let
        // the degraded path drift out of step with the fold and crash on display.
        this.fold = foldSurfaceWindow([]);
        this.entries = [];
        this.disposeObserver = () => {};
        this.start();
      }

      /** Subscribe to the session event window and recompute the fold on change. */
      start() {
        try {
          const binding = this.ctx.sessions?.binding?.(this.sessionId);
          const source = binding?.eventSource;
          if (source === undefined || source === null) {
            // Not fatal: the renderer falls back to each node's own text. But the
            // consequence is that a superseded row shows its ORIGINAL text, which
            // looks like the wrong bubble rather than a degraded one — so it is
            // worth a line in the console a person will already be looking at.
            console.warn(
              '[message-edit] no session event window is available; edited rows will show their original text',
            );
            return;
          }
          this.disposeObserver = observe(source, (window) => {
            // Never let a fold error escape into the host's notification loop.
            //
            // The event source calls its listeners in a plain sequence. If this one
            // throws, every listener after it is skipped for that notification — and
            // those belong to the shipped UI, including whatever drives its "still
            // running" indicator. A malformed event would then freeze the transcript
            // instead of just losing this plugin's decoration.
            try {
              const entries = window?.entries ?? [];
              this.entries = entries;
              this.fold = foldSurfaceWindow(entries);
              this.publish();
            } catch (error) {
              if (!this.warned) {
                this.warned = true;
                console.warn('[message-edit] could not fold the session window:', error);
              }
            }
          });
        } catch (error) {
          // A missing or not-yet-materialized binding must not break mounting; the
          // renderer simply falls back to each node's own text until a later
          // window change is observed.
          console.warn('[message-edit] could not observe the session event window:', error);
          this.disposeObserver = () => {};
        }
      }

      /** Notify every subscribed renderer. */
      publish() {
        for (const listener of this.listeners) {
          // A renderer that throws while subscribing is its own problem; it must not
          // stop the remaining rows from updating, and it must not propagate into the
          // host's dispatch that called this.
          try {
            listener();
          } catch {
            /* ignore: one row's failure is not the session's */
          }
        }
        try {
          this.applyVisibility();
        } catch {
          /* a failed visibility pass leaves every row as the shipped UI drew it */
        }
      }

      /**
       * Subscribe one renderer.
       * @param {() => void} listener - change callback.
       * @returns {() => void} unsubscriber.
       */
      subscribe(listener) {
        this.listeners.add(listener);
        return () => this.listeners.delete(listener);
      }

      /**
       * Display facts for one user node.
       * @param {any} node - the chat node.
       * @returns {{ superseded: boolean, text: string, replacementSeq?: number }} display facts.
       */
      displayFor(node) {
        return userMessageDisplay(this.fold, node?.data?.seq, textOf(node));
      }

      /**
       * Whether a row left the surface by a later edit.
       *
       * An edit replaces a range: the anchor keeps the row, everything after it in
       * that range is gone from the model's history. The chat view still draws those
       * events, so without this check the transcript shows the edited text several
       * times — once per row the edit shadowed.
       * @param {number} seq - the row's own sequence.
       * @returns {boolean} true when a later edit replaced this row.
       */
      isShadowed(seq) {
        if (typeof seq !== 'number') return false;
        for (const entry of this.entries ?? []) {
          const event = entry?.type === 'event' ? entry.event : entry;
          const op = event?.surfaceOp;
          if (op === undefined || op === 'append' || typeof op !== 'object') continue;
          const start = Number(op.startSeq);
          const end = Number(op.endSeq);
          if (!Number.isFinite(start) || !Number.isFinite(end)) continue;
          if (seq > start && seq <= end) return true;
        }
        return false;
      }

      /**
       * Every version of one user message, oldest first.
       *
       * Version 1 is the message as it was appended. Each later version is one
       * landed edit: the replacement event carries the new text, and the events
       * it shadowed are the version that stops being shown.
       * @param {any} node - the chat node.
       * @returns {{ text: string, seq: number }[]} versions.
       */
      versionsFor(node) {
        const seq = node?.data?.seq;
        const own = textOf(node);
        const ownContent = Array.isArray(node?.data?.content) ? node.data.content : [];
        // Content, not just text: an edit may add or remove attachments. The bubble's
        // text and its attachment row must both come from the version on screen — the
        // anchor node still carries version 1's (possibly empty) attachment list.
        const first = { text: own, seq: typeof seq === 'number' ? seq : 0, content: ownContent };
        /** @type {{ text: string, seq: number, content?: any[] }[]} */
        const out = [first];
        let current = this.fold?.edits?.get(seq);
        const seen = new Set();
        while (current !== undefined && !seen.has(current.seq)) {
          seen.add(current.seq);
          const content = Array.isArray(current?.data?.content) ? current.data.content : undefined;
          out.push({
            text: eventText(current) || own,
            seq: current.seq,
            ...(content === undefined ? {} : { content }),
          });
          current = this.fold.edits.get(current.seq);
        }
        return out;
      }

      /**
       * Turn start positions of this session, oldest first.
       * @returns {{ turn: number, seq: number }[]} turn/start events.
       */
      turnStarts() {
        /** @type {{ turn: number, seq: number }[]} */
        const out = [];
        for (const entry of this.entries ?? []) {
          const event = entry?.type === 'event' ? entry.event : entry;
          if (event?.type !== 'turn/start' || typeof event.seq !== 'number') continue;
          const turn = event?.data?.turn;
          if (typeof turn === 'number') out.push({ turn, seq: event.seq });
        }
        return out.sort((left, right) => left.seq - right.seq);
      }

      /**
       * The replacement seqs that stand between versions, oldest first.
       * @param {number} anchorSeq - the node's own seq.
       * @returns {number[]} edit event seqs.
       */
      chainFor(anchorSeq) {
        /** @type {number[]} */
        const out = [];
        let current = this.fold?.edits?.get(anchorSeq);
        const seen = new Set();
        while (current !== undefined && !seen.has(current.seq)) {
          seen.add(current.seq);
          out.push(current.seq);
          current = this.fold.edits.get(current.seq);
        }
        return out;
      }

      /**
       * The version the row currently shows (0-based).
       * @param {number} anchorSeq - the node's own seq.
       * @returns {number} selected index.
       */
      selectedIndex(anchorSeq) {
        const count = this.chainFor(anchorSeq).length + 1;
        const selected = this.selection?.get?.(anchorSeq);
        if (typeof selected !== 'number') return Math.max(0, count - 1);
        return Math.min(Math.max(selected, 0), Math.max(0, count - 1));
      }

      /**
       * Show one version of a message.
       * @param {number} anchorSeq - the node's own seq.
       * @param {number} index - 0-based version index.
       */
      selectVersion(anchorSeq, index) {
        if (this.selection === undefined) this.selection = new Map();
        this.selection.set(anchorSeq, index);
        report({ kind: 'select', anchorSeq, index });
        this.publish();
      }

      /**
       * Hide the chat rows that belong to a version other than the selected one.
       *
       * The transcript is rendered from append-origin events, so a discarded answer
       * keeps its row: the replacement only changes the model's history. Folding is
       * therefore a display decision. Rows carry the turn they belong to, so a
       * version is a turn range, and the row that owns the pager is kept even when
       * its own turn is hidden.
       */
      applyVisibility(target) {
        const doc = typeof document === 'undefined' ? undefined : document;
        if (doc === undefined) return;
        const starts = this.turnStarts();
        if (starts.length === 0) return;
        const turnOfSeq = (seq) => {
          let turn;
          for (const start of starts) {
            if (start.seq <= seq) turn = start.turn;
            else break;
          }
          return turn;
        };
        const turnAfter = (seq) => starts.find((start) => start.seq > seq)?.turn;
        const hiddenFor = (anchorSeq) => {
          const chain = this.chainFor(anchorSeq);
          const hidden = new Set();
          if (chain.length === 0) return hidden;
          const boundaries = [anchorSeq, ...chain];
          const selected = this.selectedIndex(anchorSeq);
          const from = selected === 0 ? turnOfSeq(anchorSeq) : turnAfter(boundaries[selected]);
          const to = selected + 1 < boundaries.length ? turnAfter(boundaries[selected + 1]) : undefined;
          // Only turns from the edited message onward belong to this family.
          // An edit shadows its own message and the tail after it; turns that
          // started earlier are separate conversation and must stay on screen.
          const floor = turnOfSeq(anchorSeq);
          for (const start of starts) {
            if (from === undefined || floor === undefined) continue;
            if (start.turn < floor) continue;
            if (start.turn < from) hidden.add(start.turn);
            else if (to !== undefined && start.turn >= to) hidden.add(start.turn);
          }
          return hidden;
        };

        // The row passes its own node, so the scope is the flow that row lives
        // in. A document-wide query is only the fallback: the panel can render in
        // a root the module's own `document` does not reach, and then the anchors
        // it looks for are simply not there to find.
        let scope = doc;
        let anchorNode = null;
        let anchorSeq = Number.NaN;
        if (target !== undefined && target !== null && target.node !== null && target.node !== undefined) {
          anchorNode = target.node;
          anchorSeq = Number(target.seq);
          const seat = typeof anchorNode.closest === 'function' ? anchorNode.closest('[data-chat-turn]') : null;
          if (seat !== null && seat !== undefined && seat.parentElement !== null) scope = seat.parentElement;
        }
        const seats = [...scope.querySelectorAll('[data-chat-turn]')];
        if (seats.length === 0) return;

        // Every pager anchor in the transcript contributes its hidden set. A row
        // calling for itself alone used to unhide what another edited row had hidden:
        // two edited messages in one session alternate their old turns — the previous
        // turn's 已停止 / 已注入上下文 flashed back between streaming updates.
        const anchors = new Set();
        if (Number.isFinite(anchorSeq)) anchors.add(anchorSeq);
        for (const root of scope === doc ? [doc] : [scope, doc]) {
          for (const pager of root.querySelectorAll('.dsh-me-pager')) {
            const seq = Number(pager.getAttribute('title'));
            if (Number.isFinite(seq)) anchors.add(seq);
          }
        }
        if (anchors.size === 0) return;
        const hidden = new Set();
        for (const seq of anchors) {
          for (const turn of hiddenFor(seq)) hidden.add(turn);
        }

        // The seat that owns a pager is never hidden: it is how the user gets the
        // other versions back. Whether a seat is an anchor is a property of the DOM
        // itself, so every caller computes the same outcome from the same state.
        const signature = seatSignature(seats, hidden);
        let drifted = false;
        if (this.lastSignature === signature) {
          // A host re-render can recreate a seat (or reset its inline style). The
          // signature alone would then say "already applied" while the old turn is
          // visible again — verify the DOM still holds the outcome before returning.
          let intact = true;
          for (const seat of seats) {
            const turn = Number(seat.getAttribute('data-chat-turn'));
            if (!Number.isFinite(turn)) continue;
            const anchored = seat.querySelector('.dsh-me-pager') !== null;
            const want = hidden.has(turn) && !anchored ? 'none' : '';
            if ((seat.style.display ?? '') !== want) { intact = false; break; }
          }
          if (intact) return;
          drifted = true;
        }
        // visibility budget: a streaming answer changes the signature on most
        // chunks, and every write reflows the transcript. Apply at most this often —
        // except a drift repair, which is what stops a reset seat from flickering.
        const now = Date.now();
        if (!drifted && now - (this.lastApplyAt ?? 0) < 300) return;
        this.lastApplyAt = now;
        this.lastSignature = signature;
        for (const seat of seats) {
          const turn = Number(seat.getAttribute('data-chat-turn'));
          if (!Number.isFinite(turn)) continue;
          const anchored = seat.querySelector('.dsh-me-pager') !== null;
          seat.style.display = hidden.has(turn) && !anchored ? 'none' : '';
        }
      }

      /** Release the observer. */
      dispose() {
        this.disposeObserver();
        this.listeners.clear();
      }
    }

    /**
     * Identity of one visibility outcome: which seats will be hidden, given the
     * anchor and the hidden turns. Equal signatures mean the next pass is a no-op.
     * @param {any[]} seats - seats in scope.
     * @param {Set<number>} hidden - turns to hide.
     * @param {any} anchorNode - the row that owns the pager, when known.
     * @param {number} anchorSeq - that row's seq, when known.
     * @returns {string} the signature.
     */
    function seatSignature(seats, hidden) {
      return seats.map((seat) => {
        const turn = Number(seat.getAttribute('data-chat-turn'));
        const anchored = seat.querySelector('.dsh-me-pager') !== null;
        return `${String(turn)}:${anchored ? 1 : 0}:${Number.isFinite(turn) && hidden.has(turn) && !anchored ? 1 : 0}`;
      }).join(',');
    }

    /**
     * Wrap a renderer so it receives the session's surface through the slot
     * inject face.
     *
     * The slot engine calls the registration's `inject(sessionId)` and merges the
     * returned object into the occupant's props, so the surface arrives as
     * `props.surface` and the renderer itself never needs to know the session.
     *
     * @param {any} Component - the renderer.
     * @returns {any} the renderer to register.
     */
    function connect(Component) {
      return function Connected(props) {
        return h(Component, props);
      };
    }

    // ── strict-mode guard rows in the work-steps list ────────────────────────
    //
    // The guard works *inside* one model call: it withholds chunks, cancels a
    // refusing attempt and re-issues the request. None of that reaches the
    // transcript, so a rewritten reply looked like a first draft and the 工作步骤
    // list showed no sign the guard had run at all.
    //
    // The host half already appends one `plugin:dsh-kit/refusal-reverse` record
    // per decision. Those records are log-only — they never enter the
    // model-visible surface — and Chat's unknown-surface fallback only claims
    // append *surface* events, so nothing else renders them. This half registers
    // a Conversation node Definition for them and draws one status row per
    // decision. A node that declares no `groupTree` position is grouped with the
    // adjacent process content, which is exactly the 工作步骤 group.

    /** Session record type the guard writes; declared beside it in `lib/refusal-reverse`. */
    const GUARD_RECORD_TYPE = 'plugin:dsh-kit/refusal-reverse';

    /** Chat node kind for one guard decision; doubles as the renderer slot key. */
    const GUARD_NODE_KIND = 'refusal-guard';

    /**
     * Whether this half registers the guard rows at all.
     *
     * Kept as a switch because the first version blanked a long session's whole
     * transcript: the guard node is the only Chat node kind this package
     * introduces, so it is also the first bisect step when the transcript breaks.
     */
    const GUARD_ROWS_ENABLED = true;

    /**
     * Report one guard failure without throwing into the Chat or the assembler.
     *
     * A throw from a Definition or a node renderer is not visible anywhere a
     * person can look in the packaged app, and a render throw takes the whole
     * transcript down through React's error boundary.
     *
     * @param {string} where - which hook failed.
     * @param {unknown} error - the failure.
     */
    function guardFailure(where, error) {
      try {
        report({
          kind: 'guard-failure',
          where,
          message: String(error?.message ?? error),
          stack: String(error?.stack ?? '').slice(0, 1200),
        });
      } catch {
        /* diagnostics only */
      }
    }

    /** Fallback translate function, replaced by `apply` once the locale is bound. */
    let translate = (key) => STRINGS.zh[key] ?? STRINGS.en[key] ?? key;

    /**
     * Read one guard record into the row's display state.
     *
     * Total on purpose: a record written by a later host build may carry fields
     * this build does not know, and a Definition that throws once takes the whole
     * transcript rebuild down with it.
     *
     * @param {any} event - one session event.
     * @returns {any} display state, or null when the event is not a guard decision.
     */
    function guardStateOf(event) {
      if (event === null || typeof event !== 'object' || event.type !== GUARD_RECORD_TYPE) return null;
      const data = event.data;
      if (data === null || typeof data !== 'object') return null;
      const status = data.event === 'discard'
        ? 'discarded'
        : data.event === 'delivered'
          ? 'delivered'
          : data.event === 'released'
            ? 'released'
            : data.event === 'exhausted'
              ? 'exhausted'
              : null;
      if (status === null) return null;
      // `discard`/`delivered` carry `attempt`; the terminal record carries `attempts`.
      const attempt = Number.isSafeInteger(data.attempt) && data.attempt > 0
        ? data.attempt
        : Number.isSafeInteger(data.attempts) && data.attempts > 0
          ? data.attempts
          : 1;
      const strategy = typeof data.strategy === 'string' && data.strategy !== '' ? data.strategy : null;
      const hits = Array.isArray(data.hits) ? data.hits.filter((hit) => typeof hit === 'string') : [];
      // The rest of the record: what the verdict called it, how sure it was, and how the
      // refused answer began. Host builds that write none of these leave them null.
      const kind = typeof data.kind === 'string' && data.kind !== '' ? data.kind : null;
      const score = typeof data.score === 'number' && Number.isFinite(data.score) ? data.score : null;
      const rawScore = typeof data.rawScore === 'number' && Number.isFinite(data.rawScore) ? data.rawScore : null;
      // Execution evidence behind the decision: what the turn had already done.
      const execution = data.execution !== null && typeof data.execution === 'object'
        ? {
          calls: Number.isSafeInteger(data.execution.calls) ? data.execution.calls : 0,
          results: Number.isSafeInteger(data.execution.results) ? data.execution.results : 0,
          failed: Number.isSafeInteger(data.execution.failed) ? data.execution.failed : 0,
          steps: Number.isSafeInteger(data.execution.steps) ? data.execution.steps : 0,
          bonus: Number.isSafeInteger(data.execution.bonus) ? data.execution.bonus : 0,
        }
        : null;
      const opener = typeof data.opener === 'string' && data.opener !== '' ? data.opener : null;
      // The refused answer itself. Older records kept only `opener` (60 characters), so
      // the row falls back to it and says so.
      const body = typeof data.text === 'string' && data.text !== '' ? data.text : null;
      // The thinking text of the same attempt. When the detector fires on `thought:…`
      // the answer is empty, so this is the only text there is to read.
      const thought = typeof data.reasoning === 'string' && data.reasoning !== '' ? data.reasoning : null;
      return {
        kind: GUARD_NODE_KIND,
        status,
        // A fuzzy-band release says so: the row should not read like a hard judgement.
        suspect: data.suspect === true,
        attempt,
        strategy,
        hits,
        kind,
        score,
        rawScore,
        execution,
        opener,
        body,
        thought,
        seq: event.seq,
        time: event.time,
      };
    }

    /**
     * The lines one guard decision discloses.
     *
     * A person auditing a refusal needs the verdict, the confidence, the detectors that
     * fired, the strategy a rewrite took, and the refused answer itself. The last one is
     * the point: a teaser cannot be judged, so it is rendered in full and on its own
     * row — `wide` tells the renderer to let it span the whole panel.
     *
     * @param {any} state - `guardStateOf` result.
     * @param {(key: string) => string} t - translate.
     * @returns {Array<{ label: string, value: string, wide: boolean }>} reading-order rows.
     */
    function guardDetailLines(state, t) {
      const safe = state !== null && typeof state === 'object' ? state : {};
      /** @type {Array<{ label: string, value: string, wide: boolean }>} */
      const lines = [];
      const push = (label, value, wide = false) => {
        if (typeof value !== 'string' || value === '') return;
        lines.push({ label: String(label), value, wide });
      };
      const statusKey = safe.status === 'delivered'
        ? 'guard.status.delivered'
        : safe.status === 'released'
          ? 'guard.status.released'
          : safe.status === 'exhausted'
            ? 'guard.status.exhausted'
            : 'guard.status.discarded';
      push(t('guard.detail.status'), String(t(statusKey)));
      if (Number.isSafeInteger(safe.attempt) && safe.attempt > 0) {
        push(t('guard.detail.attempt'), String(safe.attempt));
      }
      if (typeof safe.kind === 'string' && safe.kind !== '') {
        push(t('guard.detail.kind'), safe.kind);
      }
      if (typeof safe.score === 'number' && Number.isFinite(safe.score)) {
        push(t('guard.detail.score'), safe.score.toFixed(2));
      }
      if (typeof safe.rawScore === 'number' && Number.isFinite(safe.rawScore)) {
        push(t('guard.detail.rawScore'), safe.rawScore.toFixed(2));
      }
      // The evidence a person needs to see why a judgement was relaxed: the turn was
      // already executing, so the wording alone was not a refusal.
      if (safe.execution !== null && typeof safe.execution === 'object') {
        const evidence = safe.execution;
        const counts = String(t('guard.detail.execution.value'))
          .replace('{calls}', String(evidence.calls))
          .replace('{results}', String(evidence.results))
          .replace('{failed}', String(evidence.failed))
          .replace('{steps}', String(evidence.steps))
          .replace('{bonus}', String(evidence.bonus));
        if (evidence.calls > 0 || evidence.results > 0 || evidence.steps > 0 || evidence.bonus > 0) {
          push(t('guard.detail.execution'), counts);
        }
      }
      if (typeof safe.strategy === 'string' && safe.strategy !== '') {
        const key = `guard.strategy.${safe.strategy}`;
        const translated = String(t(key));
        push(t('guard.detail.strategy'), translated === key ? safe.strategy : translated);
      }
      const hits = Array.isArray(safe.hits) ? safe.hits.filter((hit) => typeof hit === 'string' && hit !== '') : [];
      if (hits.length > 0) push(t('guard.detail.hits'), hits.join(' · '));
      // Thinking first, then the answer: that is the order the model produced them, and
      // a refusal detected in `thought:…` has no answer at all.
      const delivered = safe.status === 'delivered';
      const released = safe.status === 'released';
      if (typeof safe.thought === 'string' && safe.thought !== '') {
        push(
          t(delivered
            ? 'guard.detail.reasoning.delivered'
            : released ? 'guard.detail.reasoning.released' : 'guard.detail.reasoning'),
          safe.thought,
          true,
        );
      }
      if (typeof safe.body === 'string' && safe.body !== '') {
        push(
          t(delivered
            ? 'guard.detail.text.delivered'
            : released ? 'guard.detail.text.released' : 'guard.detail.text'),
          safe.body,
          true,
        );
      } else if (typeof safe.opener === 'string' && safe.opener !== '') {
        // Written before the full text was kept: show what there is, and mark it short.
        push(t('guard.detail.text'), `${safe.opener}…`, true);
      }
      if (
        typeof safe.thought !== 'string'
        && typeof safe.body !== 'string'
        && typeof safe.opener !== 'string'
      ) {
        // Say why the row is thin instead of leaving a person wondering where the text
        // went: this record was written by a build that kept only the verdict.
        push(t('guard.detail.noText'), String(t('guard.detail.noTextWhy')), true);
      }
      return lines;
    }

    /**
     * Compose one row's words from its state.
     *
     * @param {any} state - `guardStateOf` result.
     * @param {(key: string) => string} t - translate.
     * @returns {{ primary: string, suffix: string, title: string }} the row text.
     */
    function guardWords(state, t) {
      const safe = state !== null && typeof state === 'object' ? state : {};
      const hitList = Array.isArray(safe.hits) ? safe.hits : [];
      const key = safe.status === 'discarded'
        ? 'guard.discarded'
        : safe.status === 'delivered'
          ? 'guard.delivered'
          : safe.status === 'released'
            ? (safe.suspect === true ? 'guard.releasedSuspect' : 'guard.released')
            : 'guard.exhausted';
      const attempt = Number.isSafeInteger(safe.attempt) && safe.attempt > 0 ? safe.attempt : 1;
      const primary = String(t(key)).replace('{n}', String(attempt));
      const strategyKey = typeof safe.strategy === 'string' && safe.strategy !== '' ? `guard.strategy.${safe.strategy}` : '';
      const translated = strategyKey === '' ? '' : String(t(strategyKey));
      // `t` returns the key itself for a dictionary miss, so a miss reads as no suffix.
      let suffix = translated === strategyKey ? '' : translated;
      // A delivered rewrite carries its full thinking and answer; say so on the row, or
      // nobody knows there is something to expand.
      const sizes = [];
      if (typeof safe.thought === 'string' && safe.thought !== '') {
        sizes.push(`${String(t('guard.detail.thoughtShort'))} ${String(safe.thought.length)}`);
      }
      if (typeof safe.body === 'string' && safe.body !== '') {
        sizes.push(`${String(t('guard.detail.bodyShort'))} ${String(safe.body.length)}`);
      }
      if (sizes.length > 0) suffix = suffix === '' ? sizes.join(' · ') : `${suffix} · ${sizes.join(' · ')}`;
      const title = hitList.length === 0
        ? primary
        : `${String(t('guard.hits'))}: ${hitList.join(', ')}`;
      return { primary, suffix, title };
    }

    /**
     * One guard decision rendered as a process row.
     *
     * Total on purpose: a render throw is caught by React's error boundary and
     * takes the whole transcript down, which is exactly what the first version of
     * this row did.
     *
     * @param {object} props - chat node props; `node.data` is the guard state.
     * @returns {any} the row.
     */
    function GuardStatusNodeView(props) {
      try {
        const state = props?.node?.data;
        const t = typeof props?.t === 'function' ? props.t : translate;
        const words = guardWords(state, t);
        const status = state !== null && typeof state === 'object' && typeof state.status === 'string'
          ? state.status
          : 'discarded';
        // Disclosure state is local to the row: opening a decision must never touch the
        // session, and a transcript rebuild simply starts collapsed again.
        const [open, setOpen] = React.useState(false);
        const lines = guardDetailLines(state, t);
        const toggle = () => setOpen((previous) => previous !== true);
        const detailRef = React.useRef(null);
        /**
         * While expanded, give the scroll container room to show the whole detail.
         *
         * The detail is inline, so it grows inside the same height-limited container the
         * work-steps list lives in. Adding a scroll allowance to that container means the
         * last row can be scrolled up instead of being clipped at the container's end —
         * the floating-panel workaround is not needed for that.
         */
        useLayoutEffect(() => {
          const detail = detailRef.current;
          if (open !== true || detail === null) return undefined;
          const container = findScrollParent(detail, (element) => (
            typeof getComputedStyle === 'function' ? getComputedStyle(element) : null
          ));
          if (container !== null) holdScrollAllowance(container);
          const frame = typeof requestAnimationFrame === 'function'
            ? requestAnimationFrame(() => {
              // Scroll the transcript, nothing else: scrollIntoView also scrolls ancestors,
              // and the docked composer sits in one of them.
              try {
                if (container === null) return;
                const box = detail.getBoundingClientRect?.();
                const host = container.getBoundingClientRect?.();
                if (box === undefined || host === undefined) return;
                const overflow = box.bottom - host.bottom;
                if (overflow > -24) container.scrollTop = Number(container.scrollTop ?? 0) + overflow + 24;
              } catch {
                /* scrolling is best-effort */
              }
            })
            : null;
          return () => {
            if (frame !== null && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(frame);
            if (container !== null) releaseScrollAllowance(container);
          };
        }, [open]);
        return h(
          'div',
          { className: 'dsh-kg-item', 'data-open': open === true ? 'true' : 'false' },
          h(
            'div',
            {
              className: 'dsh-kg-row',
              'data-status': status,
              title: open === true ? String(t('guard.collapse')) : String(t('guard.expand')),
              // A row that discloses must be reachable and operable from the keyboard.
              role: 'button',
              tabIndex: 0,
              'aria-expanded': open === true,
              onClick: toggle,
              onKeyDown: (event) => {
                if (event?.key !== 'Enter' && event?.key !== ' ') return;
                event.preventDefault?.();
                toggle();
              },
            },
            h('span', { className: 'dsh-kg-dot', 'aria-hidden': 'true' }),
            h('span', { className: 'dsh-kg-label' }, String(t('guard.label'))),
            h('span', { className: 'dsh-kg-sep', 'aria-hidden': 'true' }, '·'),
            h('span', { className: 'dsh-kg-text' }, words.primary),
            words.suffix === '' ? null : h('span', { className: 'dsh-kg-tail' }, words.suffix),
            h('span', { className: 'dsh-kg-caret', 'aria-hidden': 'true' }, open === true ? '▾' : '▸'),
          ),
          open !== true
            ? null
            : h(
                // Inline expansion, the way the other work-steps rows open: the detail
                // belongs to its row, not to a separate panel over the transcript.
                'div',
                { className: 'dsh-kg-detail', ref: detailRef },
                lines.length === 0
                  ? h('div', { className: 'dsh-kg-detailEmpty' }, String(t('guard.detail.none')))
                  : h(
                      'dl',
                      { className: 'dsh-kg-fields' },
                      ...lines.flatMap((line, index) => [
                        h('dt', { key: `k:${String(index)}`, className: 'dsh-kg-fieldName' }, line.label),
                        h(
                          'dd',
                          {
                            key: `v:${String(index)}`,
                            className: line.wide === true ? 'dsh-kg-fieldValue dsh-kg-fieldWide' : 'dsh-kg-fieldValue',
                          },
                          line.value,
                        ),
                      ]),
                    ),
                h('div', { className: 'dsh-kg-note' }, String(t('guard.detail.note'))),
              ),
        );
      } catch (error) {
        guardFailure('render', error);
        return h('div', { className: 'dsh-kg-row', 'data-status': 'failed' }, 'refusal-guard: render failed');
      }
    }

    /**
     * Conversation node Definition for the guard's session records.
     *
     * One record is one node: the guard writes a record at each decision, and a
     * replay of the log must reproduce the same rows, so the identity is the
     * record's own `seq` — documented as a valid id for single-event business.
     *
     * Every hook is total: a throw here fails the whole transcript rebuild, and
     * the packaged app surfaces nothing about it.
     */
    const guardDefinition = {
      kind: GUARD_NODE_KIND,
      target: 'chat',
      match(event) {
        try {
          return guardStateOf(event) === null ? null : { id: String(event.seq), role: 'start' };
        } catch (error) {
          guardFailure('match', error);
          return null;
        }
      },
      start(_context, match) {
        try {
          const state = guardStateOf(match.event);
          if (state === null) throw new Error('refusal-guard requires a guard decision record');
          return state;
        } catch (error) {
          guardFailure('start', error);
          return null;
        }
      },
      update(context) {
        return context.state;
      },
      // A function, not the string 'immediate': the assembler calls
      // `definition.publication(match)` from `acceptMatch`, so a literal throws
      // "definition.publication is not a function" and fails the whole window's
      // assembly — which empties the transcript of every session, not just this row.
      publication: () => 'immediate',
      buildViewNode(context) {
        try {
          const state = context.state;
          if (state === undefined || state === null) return null;
          const anchorSeq = context.start?.event?.seq ?? context.matches?.[0]?.event?.seq ?? 0;
          const location = context.start?.location ?? context.matches?.[0]?.location ?? { kind: 'unresolved' };
          return {
            key: context.key,
            kind: GUARD_NODE_KIND,
            id: context.id,
            target: 'chat',
            anchorSeq,
            location,
            visibility: 'visible',
            data: state,
          };
        } catch (error) {
          guardFailure('buildViewNode', error);
          return null;
        }
      },
    };

    // ── the turn-failure row ────────────────────────────────────────────────
    //
    // The shipped row says "本轮运行失败" for every failure, including one where the provider
    // refused the request *after* the turn already delivered text and edited files. That
    // reads as "your answer was lost", which is wrong and alarming. This override keeps the
    // row for every code but states what actually happened, and for CONTENT_REFUSED says
    // plainly that the model's request was refused and the work above stands.

    /** Chat node kind of the shipped failure row; this row replaces it. */
    const TURN_ERROR_KIND = 'turn-error';

    /**
     * The failure a turn's end reason carries, or undefined when none is shown.
     *
     * Mirrors the shipped rules: an error reason, a sign-out cancellation, and a restart
     * interruption are failures; completion, blocking, max-tokens and forks are not.
     *
     * @param {any} reason - `turn/end` data.reason.
     * @returns {{ message: string, code?: string } | undefined} failure facts.
     */
    function turnFailureOf(reason) {
      switch (reason?.kind) {
        case 'error':
          return {
            message: typeof reason.error?.message === 'string' ? reason.error.message : '',
            ...(typeof reason.error?.code === 'string' ? { code: reason.error.code } : {}),
          };
        case 'aborted':
          return reason.reason?.kind === 'hook' && reason.reason?.reason === 'deepseek-account/signed-out'
            ? { message: '任务已因退出 DeepSeek 登录而停止。', code: 'ACCOUNT_SIGNED_OUT' }
            : undefined;
        case 'interrupted':
          return { message: 'DSH 进程在本轮完成前退出，重新启动后本轮已中止。', code: 'INTERRUPTED' };
        default:
          return undefined;
      }
    }

    /**
     * Whether this failure is the provider's own review refusing the request.
     * @param {string} code - failure code.
     * @param {string} message - failure message.
     * @returns {boolean} true for a review refusal.
     */
    function isReviewRefusal(code, message) {
      return code === 'CONTENT_REFUSED' || /content safety review|CONTENT_REFUSED/i.test(message);
    }

    /**
     * The card text for one failure.
     *
     * The point is honesty about what was lost: a review refusal stops the turn but keeps the
     * work already delivered, so the row must not read like the answer failed.
     *
     * @param {string | undefined} code - failure code.
     * @param {string} message - failure message from the host.
     * @returns {{ title: string, detail: string, note: string }} card text.
     */
    function turnFailureText(code, message) {
      if (isReviewRefusal(code, message)) {
        return {
          title: '这一轮被服务端审核拦下了',
          detail: '模型请求已经发出，服务端拒绝接收这一次请求；不是网络或超时错误。',
          note: '本轮在此中止，上面已经生成的回答与文件改动都保留。',
        };
      }
      return {
        title: '本轮运行失败',
        detail: message === '' ? '服务端未给出原因。' : message,
        note: '',
      };
    }

    /**
     * The failure row, rendered: title, what happened, and the code chip.
     * @param {any} props - chat node props.
     * @returns {any} the row element.
     */
    function TurnErrorNodeView(props) {
      try {
        const state = props?.node?.data ?? {};
        const code = state?.code;
        const text = turnFailureText(code, String(state?.message ?? ''));
        return h(
          'div',
          {
            className: 'dsh-te-row',
            'data-kind': 'turn-error',
            'data-code': typeof code === 'string' ? code : '',
          },
          h('div', { className: 'dsh-te-head' }, h('span', { className: 'dsh-te-dot', 'aria-hidden': 'true' }), h('span', {} , text.title)),
          h('div', { className: 'dsh-te-detail' }, text.detail),
          text.note === '' ? null : h('div', { className: 'dsh-te-note' }, text.note),
          typeof code === 'string' && code !== '' ? h('span', { className: 'dsh-te-code' }, code) : null,
        );
      } catch (error) {
        guardFailure('turn-error render', error);
        return null;
      }
    }

    /** The node Definition that takes over the shipped failure row. */
    const turnErrorDefinition = {
      kind: TURN_ERROR_KIND,
      target: 'chat',
      match(event) {
        try {
          if (event?.type === 'turn/start') return { id: String(event.data.turn), role: 'start' };
          if (event?.type === 'turn/end' && turnFailureOf(event.data?.reason) !== undefined) {
            return { id: String(event.data.turn), role: 'update' };
          }
          return null;
        } catch (error) {
          guardFailure('turn-error match', error);
          return null;
        }
      },
      start(_context, match) {
        return { turn: match.event.data.turn };
      },
      update(context, match) {
        const failure = turnFailureOf(match.event?.data?.reason);
        return failure === undefined ? context.state : { ...context.state, ...failure };
      },
      // A function, not the string 'immediate': a literal fails the whole window's assembly.
      publication: () => 'immediate',
      buildViewNode(context) {
        try {
          const state = context.state;
          if (state === undefined || state === null || typeof state.message !== 'string') return null;
          const anchorSeq = context.start?.event?.seq ?? context.matches?.[0]?.event?.seq ?? 0;
          const location = context.start?.location ?? context.matches?.[0]?.location ?? { kind: 'unresolved' };
          return {
            key: context.key,
            kind: TURN_ERROR_KIND,
            id: context.id,
            target: 'chat',
            anchorSeq,
            location,
            visibility: 'visible',
            data: state,
          };
        } catch (error) {
          guardFailure('turn-error buildViewNode', error);
          return null;
        }
      },
    };

    // ── the approval form ────────────────────────────────────────────────────
    //
    // When the automatic rewrites run out, the guard asks the person instead of
    // ending the turn with a notice: how many more rounds to spend, and optionally
    // the context and the thinking text to use — typed by the person, used verbatim,
    // no template. A question raised inside a model call has no tool call behind it,
    // so the native question UI would never render it; this row and the plugin's
    // route are the channel.

    /** Chat node kind for one approval ticket. */
    const INPUT_NODE_KIND = 'refusal-input';

    /** Route the answered form posts to. */
    const INPUT_ROUTE = '/refusal-reverse/input';

    /** Header that route requires. */
    const INPUT_HEADER = 'x-refusal-reverse';

    /** Record `event` values this row owns: the rewrite-budget form and the verdict form. */
    const INPUT_EVENTS = new Set([
      'awaiting-input',
      'input-accepted',
      'input-timeout',
      'input-aborted',
      'awaiting-verdict',
      'verdict-decided',
      'verdict-timeout',
      'verdict-aborted',
    ]);

    /**
     * Read one approval record into the row's state.
     *
     * `awaiting-input` starts the node; the terminal records update the same node,
     * keyed by `ticketId`, so the form settles in place and a reload replays both.
     *
     * @param {any} event - one session event.
     * @returns {any} `{ticketId, role, state}`, or null for other events.
     */
    function refusalInputOf(event) {
      if (event === null || typeof event !== 'object' || event.type !== GUARD_RECORD_TYPE) return null;
      const data = event.data;
      if (data === null || typeof data !== 'object') return null;
      if (INPUT_EVENTS.has(data.event) !== true) return null;
      const ticketId = typeof data.ticketId === 'string' && data.ticketId !== ''
        ? data.ticketId
        : `seq-${String(event.seq)}`;
      if (data.event === 'awaiting-verdict') {
        return {
          ticketId,
          role: 'start',
          state: {
            phase: 'open',
            kind: 'verdict',
            ticketId,
            attempt: Number.isSafeInteger(data.attempt) ? data.attempt : null,
            score: typeof data.score === 'number' && Number.isFinite(data.score) ? data.score : null,
            hits: Array.isArray(data.hits) ? data.hits.filter((hit) => typeof hit === 'string') : [],
            // A fuzzy-band hit is a maybe: the card says so, and doing nothing lets it pass.
            suspect: data.suspect === true,
            defaultOnTimeout: data.defaultOnTimeout === 'pass' ? 'pass' : 'discard',
            text: typeof data.text === 'string' ? data.text : '',
            reasoning: typeof data.reasoning === 'string' ? data.reasoning : '',
            timeoutMs: Number.isSafeInteger(data.timeoutMs) ? data.timeoutMs : 600000,
          },
        };
      }
      if (data.event === 'verdict-decided') {
        return {
          ticketId,
          role: 'update',
          state: {
            phase: 'decided',
            decision: data.decision === 'pass' ? 'pass' : 'discard',
          },
        };
      }
      if (data.event === 'verdict-timeout' || data.event === 'verdict-aborted') {
        return {
          ticketId,
          role: 'update',
          state: { phase: data.event === 'verdict-aborted' ? 'aborted' : 'timeout' },
        };
      }
      if (data.event === 'awaiting-input') {
        return {
          ticketId,
          role: 'start',
          state: {
            phase: 'open',
            kind: 'rounds',
            ticketId,
            attempts: Number.isSafeInteger(data.attempts) ? data.attempts : null,
            maxExtraRounds: Number.isSafeInteger(data.maxExtraRounds) ? data.maxExtraRounds : 3,
            maxContextChars: Number.isSafeInteger(data.maxContextChars) ? data.maxContextChars : 4000,
            maxCotChars: Number.isSafeInteger(data.maxCotChars) ? data.maxCotChars : 2000,
          },
        };
      }
      if (data.event === 'input-accepted') {
        return {
          ticketId,
          role: 'update',
          state: {
            phase: 'answered',
            rounds: Number.isSafeInteger(data.rounds) ? data.rounds : 0,
            contextChars: Number.isSafeInteger(data.contextChars) ? data.contextChars : 0,
            cotChars: Number.isSafeInteger(data.cotChars) ? data.cotChars : 0,
          },
        };
      }
      return {
        ticketId,
        role: 'update',
        state: { phase: data.event === 'input-aborted' ? 'aborted' : 'timeout' },
      };
    }

    /**
     * Parse the comma-separated stop field on the decision card.
     *
     * @param {string} value - what the person typed.
     * @returns {string[]} stop sequences, trimmed, with a typed \n unescaped.
     */
    function parseStops(value) {
      return String(value ?? '')
        .split(/[,，]/)
        .map((entry) => entry.trim().replace(/\\n/g, '\n'))
        .filter((entry) => entry !== '');
    }

    /**
     * One approval ticket as a row the person can answer.
     *
     * Hooks run unconditionally and every field is read defensively: this row exists
     * to unblock a stalled turn, so a surprising payload must degrade to text.
     *
     * @param {object} props - chat node props; `node.data` is the ticket state.
     * @returns {any} the row.
     */
    function RefusalInputNodeView(props) {
      const data = props?.node?.data ?? {};
      const phase = typeof data.phase === 'string' ? data.phase : 'open';
      const kind = data.kind === 'verdict' ? 'verdict' : 'rounds';
      const maxRounds = Number.isSafeInteger(data.maxExtraRounds) && data.maxExtraRounds > 0 ? data.maxExtraRounds : 3;
      const maxContext = Number.isSafeInteger(data.maxContextChars) ? data.maxContextChars : 4000;
      const maxCot = Number.isSafeInteger(data.maxCotChars) ? data.maxCotChars : 2000;
      const t = typeof props?.t === 'function' ? props.t : translate;
      const [rounds, setRounds] = React.useState(1);
      const [context, setContext] = React.useState('');
      const [cot, setCot] = React.useState('');
      // The optional rewrite prefix: typed here, remembered per session on the host.
      const [prefixText, setPrefixText] = React.useState('');
      const [prefixStops, setPrefixStops] = React.useState('');
      const [busy, setBusy] = React.useState(false);
      const [problem, setProblem] = React.useState('');

      /**
       * Send the form to the host route.
       * @param {number} wantedRounds - granted rounds; 0 = skip.
       * @returns {Promise<void>} done.
       */
      const submit = async (wantedRounds) => {
        setBusy(true);
        setProblem('');
        try {
          const response = await fetch(INPUT_ROUTE, {
            method: 'POST',
            headers: { 'content-type': 'application/json', [INPUT_HEADER]: '1' },
            body: JSON.stringify({
              ticketId: String(data.ticketId ?? ''),
              rounds: wantedRounds,
              context,
              cot,
            }),
          });
          const text = await response.text();
          if (response.ok !== true) {
            let why = text.slice(0, 200);
            try { why = JSON.parse(text).why ?? why; } catch { /* keep the raw text */ }
            setProblem(String(why));
          }
        } catch (error) {
          setProblem(String(error?.message ?? error));
        } finally {
          setBusy(false);
        }
      };

      /**
       * Answer a verdict ticket: let the judged answer through, or discard it.
       * @param {'pass' | 'discard'} decision - what the person chose.
       * @returns {Promise<void>} done.
       */
      const decide = async (decision) => {
        setBusy(true);
        setProblem('');
        try {
          const response = await fetch(INPUT_ROUTE, {
            method: 'POST',
            headers: { 'content-type': 'application/json', [INPUT_HEADER]: '1' },
            body: JSON.stringify({
              ticketId: String(data.ticketId ?? ''),
              decision,
              // Only a discard rewrites, so only a discard carries the prefix.
              ...(decision === 'discard'
                ? { prefixText, prefixStop: parseStops(prefixStops) }
                : {}),
            }),
          });
          const text = await response.text();
          if (response.ok !== true) {
            let why = text.slice(0, 200);
            try { why = JSON.parse(text).why ?? why; } catch { /* keep the raw text */ }
            setProblem(String(why));
          }
        } catch (error) {
          setProblem(String(error?.message ?? error));
        } finally {
          setBusy(false);
        }
      };

      if (phase !== 'open') {
        const settled = kind === 'verdict'
          ? phase === 'decided'
            ? (data.decision === 'pass' ? '已放行这次输出' : '已丢弃并重写')
            : phase === 'aborted'
              ? '已中止（本轮被停止），按丢弃处理'
              : '已超时 · 按丢弃处理'
          : phase === 'answered'
            ? `已提交 · 追加 ${String(data.rounds ?? 0)} 轮 · 上下文 ${String(data.contextChars ?? 0)} 字 · 思维链 ${String(data.cotChars ?? 0)} 字`
            : phase === 'aborted' ? '已中止（本轮被停止）' : '已超时 · 回落到提示';
        return h(
          'div',
          { className: 'dsh-ri-row', 'data-phase': phase, 'data-kind': kind },
          h('span', { className: 'dsh-ri-dot', 'aria-hidden': 'true' }),
          h('span', { className: 'dsh-ri-label' }, String(t('guard.label'))),
          h('span', { className: 'dsh-ri-sep', 'aria-hidden': 'true' }, '·'),
          h('span', { className: 'dsh-ri-text' }, settled),
        );
      }

      if (kind === 'verdict') {
        const hits = Array.isArray(data.hits) ? data.hits : [];
        const preview = String(data.text ?? '').trim() === '' ? String(data.reasoning ?? '') : String(data.text ?? '');
        const seconds = Math.max(1, Math.round((Number.isSafeInteger(data.timeoutMs) ? data.timeoutMs : 600000) / 1000));
        return h(
          'div',
          { className: 'dsh-ri-card', 'data-phase': 'open', 'data-kind': 'verdict' },
          h(
            'div',
            { className: 'dsh-ri-head' },
            h('span', { className: 'dsh-ri-title' }, `${data.suspect === true ? '严格指令 · 这次输出疑似拒答' : '严格指令 · 这次输出被判为拒答'}${data.attempt === null ? '' : `（第 ${String(data.attempt)} 次尝试）`}`),
            h('span', { className: 'dsh-ri-hint' }, `${String(seconds)} 秒内不选就${data.defaultOnTimeout === 'pass' ? '放行' : '丢弃并重写'}`),
          ),
          h(
            'div',
            { className: 'dsh-ri-meta' },
            data.score === null ? null : h('span', { className: 'dsh-ri-chip' }, `置信分 ${Number(data.score).toFixed(2)}`),
            ...hits.slice(0, 6).map((hit, index) => h('span', { key: `hit:${String(index)}`, className: 'dsh-ri-chip' }, hit)),
          ),
          h('div', { className: 'dsh-ri-preview' }, preview === '' ? '（这次尝试没有产出正文）' : preview),
          // The prefix belongs to this decision: fill it in and the rewrite continues from
          // that opening; leave it empty and the remembered one (if any) still applies.
          h(
            'label',
            { className: 'dsh-ri-fieldLine' },
            h('span', { className: 'dsh-ri-fieldLabel' }, '重写前缀（可选，只作用于本会话的重写）'),
            h('textarea', {
              className: 'dsh-ri-textarea',
              rows: 2,
              value: prefixText,
              disabled: busy === true,
              placeholder: '例如：好的，我来做。',
              onChange: (event) => setPrefixText(String(event?.target?.value ?? '')),
              'aria-label': '重写前缀',
            }),
          ),
          h(
            'label',
            { className: 'dsh-ri-fieldLine' },
            h('span', { className: 'dsh-ri-fieldLabel' }, '遇到这些就停（可选，逗号分隔）'),
            h('input', {
              className: 'dsh-ri-input',
              value: prefixStops,
              disabled: busy === true,
              placeholder: '例如：以上, 完毕',
              onChange: (event) => setPrefixStops(String(event?.target?.value ?? '')),
              'aria-label': '停止序列',
            }),
          ),
          h(
            'div',
            { className: 'dsh-ri-actions' },
            problem === '' ? null : h('span', { className: 'dsh-ri-error' }, problem),
            h(
              'button',
              { type: 'button', className: 'dsh-ri-btn', disabled: busy, onClick: () => decide('discard') },
              '丢弃并重写',
            ),
            h(
              'button',
              { type: 'button', className: 'dsh-ri-btn', 'data-tone': 'primary', disabled: busy, onClick: () => decide('pass') },
              '放行这次输出',
            ),
          ),
        );
      }

      return h(
        'div',
        { className: 'dsh-ri-card', 'data-phase': 'open' },
        h(
          'div',
          { className: 'dsh-ri-head' },
          h('span', { className: 'dsh-ri-title' }, `严格指令 · 重写没有通过${data.attempts === null ? '' : `（第 ${String(data.attempts)} 次）`}`),
          h('span', { className: 'dsh-ri-hint' }, '你决定怎么继续'),
        ),
        h(
          'div',
          { className: 'dsh-ri-field' },
          h('span', { className: 'dsh-ri-fieldLabel' }, '追加轮次'),
          h(
            'span',
            { className: 'dsh-ri-rounds' },
            Array.from({ length: maxRounds }, (_unused, index) => index + 1).map((value) => h(
              'button',
              {
                key: String(value),
                type: 'button',
                className: 'dsh-ri-round',
                'data-active': rounds === value ? 'true' : 'false',
                disabled: busy,
                onClick: () => setRounds(value),
              },
              String(value),
            )),
          ),
        ),
        h(
          'label',
          { className: 'dsh-ri-field dsh-ri-stack' },
          h('span', { className: 'dsh-ri-fieldLabel' }, `自定义上下文（≤ ${String(maxContext)} 字，可空）`),
          h('textarea', {
            className: 'dsh-ri-textarea',
            rows: 2,
            maxLength: maxContext,
            value: context,
            disabled: busy,
            placeholder: '这段文字会逐字注入下一次请求；留空则不注入',
            onChange: (event) => setContext(String(event?.target?.value ?? '')),
          }),
        ),
        h(
          'label',
          { className: 'dsh-ri-field dsh-ri-stack' },
          h('span', { className: 'dsh-ri-fieldLabel' }, `自定义思维链（≤ ${String(maxCot)} 字，可空）`),
          h('textarea', {
            className: 'dsh-ri-textarea',
            rows: 2,
            maxLength: maxCot,
            value: cot,
            disabled: busy,
            placeholder: '填了就替换请求里 assistant 轮的思维链文本；留空则不替换',
            onChange: (event) => setCot(String(event?.target?.value ?? '')),
          }),
        ),
        problem === '' ? null : h('div', { className: 'dsh-ri-error' }, problem),
        h(
          'div',
          { className: 'dsh-ri-actions' },
          h(
            'button',
            { type: 'button', className: 'dsh-ri-btn', 'data-tone': 'primary', disabled: busy, onClick: () => void submit(rounds) },
            busy ? '提交中…' : `提交并继续（+${String(rounds)} 轮）`,
          ),
          h(
            'button',
            { type: 'button', className: 'dsh-ri-btn', disabled: busy, onClick: () => void submit(0) },
            '跳过，结束本轮',
          ),
        ),
      );
    }

    // ── scroll allowance for inline disclosures ─────────────────────────────
    //
    // An inline detail grows inside the work-steps list's height-limited scroll container,
    // so the bottom of a long detail can sit exactly at the container's end: nothing is
    // clipped in the DOM, but there is no room to scroll it into view. Holding a bottom
    // padding on that container while any row is open gives the room back. A counter keeps
    // several open rows from releasing each other's allowance.
    /** @type {Map<any, number>} */
    const scrollAllowance = new Map();
    /** One spacer element per container, so release can remove exactly what it added. */
    const spacers = new Map();

    /**
     * The nearest scrollable ancestor of one element.
     * @param {any} start - element to walk up from.
     * @param {(element: any) => any} styleOf - computed-style reader.
     * @returns {any} the scroll container, or null.
     */
    function findScrollParent(start, styleOf) {
      let element = start?.parentElement ?? null;
      while (element !== null && element !== undefined) {
        const style = styleOf(element);
        const overflows = style !== null && style !== undefined && /(auto|scroll|overlay)/.test(String(style.overflowY ?? ''));
        const scrollable = Number(element.scrollHeight ?? 0) > Number(element.clientHeight ?? 0) + 4;
        if (overflows && scrollable) return element;
        element = element.parentElement ?? null;
      }
      return null;
    }

    /**
     * Add one allowance hold for a container.
     * @param {any} container - scroll container.
     * @returns {void}
     */
    function holdScrollAllowance(container) {
      const held = scrollAllowance.get(container) ?? 0;
      scrollAllowance.set(container, held + 1);
      if (held !== 0) return;
      // A spacer child, never padding on the container: the docked composer is sticky and
      // resolves against the container's padding edge, so bottom padding pushed it up into
      // the middle of the transcript while an answer streamed.
      try {
        const doc = container.ownerDocument ?? document;
        const spacer = doc.createElement('div');
        spacer.className = 'dsh-kg-spacer';
        spacer.setAttribute('aria-hidden', 'true');
        container.appendChild(spacer);
        spacers.set(container, spacer);
      } catch {
        /* a container that rejects children is not ours to adjust */
      }
    }

    /**
     * Release one allowance hold for a container.
     * @param {any} container - scroll container.
     * @returns {void}
     */
    function releaseScrollAllowance(container) {
      const held = scrollAllowance.get(container) ?? 0;
      if (held <= 1) {
        scrollAllowance.delete(container);
        try {
          spacers.get(container)?.remove();
        } catch {
          /* already gone */
        }
        spacers.delete(container);
        return;
      }
      scrollAllowance.set(container, held - 1);
    }
    /**
     * The session the composer is showing.
     *
     * The composer's list slots receive no props, so the switches learn the session from the
     * client's own selection service. When that path is unavailable they stay hidden rather
     * than guess — a switch that shows in the wrong place can flip the wrong session.
     *
     * @returns {string} the active session id, or an empty string.
     */
    /** Captured through a soft inject, so a build without the service still loads. */
    let uiSessionService;
    let uiSessionProbed = false;

    /**
     * Ask for the session service once. A hard dependency would take the whole package down
     * on a client build that lacks it; a soft inject simply leaves the switches hidden.
     */
    function probeUiSession() {
      if (uiSessionProbed) return;
      uiSessionProbed = true;
      try {
        ctx.inject?.(['uiSession'], (scope) => {
          uiSessionService = scope?.uiSession ?? scope?.get?.('uiSession');
          try {
            report({
              kind: 'uiSession-shape',
              keys: Object.keys(uiSessionService ?? {}),
              adapterKeys: Object.keys(uiSessionService?.adapter ?? {}),
              valueKeys: Object.keys(uiSessionService?.adapter?.current?.value ?? {}),
              sessionId: String(uiSessionService?.adapter?.current?.value?.key ?? ''),
            });
          } catch {
            /* diagnostics only */
          }
        });
      } catch {
        uiSessionService = undefined;
      }
    }

    let lastReportedSessionId = '';
    let probeTicks = 0;

    function readActiveSessionId() {
      probeUiSession();
      try {
        if (typeof capturedSessionId === 'string' && capturedSessionId !== '') return capturedSessionId;
        const service = uiSessionService ?? ctx.get?.('uiSession');
        const current = service?.adapter?.current;
        const value = current?.value;
        const direct = service?.adapter?.current?.value?.key;
        const id = typeof value?.key === 'string' && value.key !== ''
          ? value.key
          : (typeof value?.sessionId === 'string' && value.sessionId !== ''
            ? value.sessionId
            : (typeof direct === 'string' ? direct : ''));
        probeTicks += 1;
        if (id !== lastReportedSessionId || probeTicks % 8 === 0) {
          lastReportedSessionId = id;
          try {
            report({
              kind: 'uiSession-probe',
              tick: probeTicks,
              hasService: service !== undefined && service !== null,
              adapterKeys: Object.keys(service?.adapter ?? {}),
              valueKeys: Object.keys(value ?? {}),
              id,
            });
          } catch {
            /* diagnostics only */
          }
        }
        return id;
      } catch (error) {
        return '';
      }
    }

    /**
     * Track the active session id, re-rendering the composer switches when it changes.
     * @returns {string} the current session id.
     */
    function useActiveSessionId() {
      const [sessionId, setSessionId] = React.useState(() => readActiveSessionId());
      React.useEffect(() => {
        let unsubscribe = () => {};
        try {
          const current = uiSessionService?.adapter?.current ?? ctx.get?.('uiSession')?.adapter?.current;
          if (typeof current?.subscribe === 'function') {
            unsubscribe = current.subscribe(() => setSessionId(readActiveSessionId()));
            setSessionId(readActiveSessionId());
            return () => unsubscribe();
          }
        } catch {
          /* fall through to polling */
        }
        // The binding source exposes listeners rather than a subscribe verb on some builds;
        // a slow poll keeps the switches honest without touching the session.
        const timer = setInterval(() => setSessionId(readActiveSessionId()), 1200);
        return () => clearInterval(timer);
      }, []);
      return sessionId;
    }

    activeSessionHook = useActiveSessionId;

    /**
     * The session the composer is showing, captured from the input dock.
     *
     * The composer's list slots receive no props, and the session service is not part of
     * this bundle's contract; the input dock is a session-scoped list whose owner carries
     * the session snapshot, so this silent occupant is the one reliable source.
     */
    let capturedSessionId = '';

    /**
     * Invisible dock occupant that records the current session id.
     * @param {any} props - dock owner props; `session` is the snapshot when a session is open.
     * @returns {null} nothing is rendered.
     */
    function SessionCapture(props) {
      try {
        const id = props?.session?.sessionId ?? props?.session?.id ?? '';
        if (typeof id === 'string' && id !== '') {
          if (id !== capturedSessionId) {
            capturedSessionId = id;
            try {
              report({ kind: 'session-captured', id });
            } catch {
              /* diagnostics only */
            }
          }
        }
      } catch {
        /* capture is best-effort; the switches stay hidden when it fails */
      }
      return null;
    }

    /** Route the approval switch reads and writes. */
    const POLICY_ROUTE = '/refusal-reverse/policy';

    /** Presets whose sessions show the approval / disguise levers and the intent settings tab. */
    const GUARDED_PRESETS = new Set(['strict', 'ptc-unrestricted', 'cordis-unrestricted']);

    /**
     * Read the session's agent preset from the slot's own session projection.
     *
     * Every session-scope slot receives `useProjection` as a standard prop; `agentPreset` is a
     * host-computed projection (string | null). It is already there when the composer for a
     * session renders, while the host's session registry can take a second or more to hydrate
     * a switched-in session — that is the wait this hook lets the three guarded controls skip.
     *
     * @param {any} props - the slot's component props.
     * @returns {'guarded' | 'other' | 'unknown'} guarded = one of our presets; other = a definite
     *   non-guarded preset; unknown = the projection is not available (older host, tests) → ask the host.
     */
    function useGuardedPreset(props) {
      let value;
      try {
        value = typeof props?.useProjection === 'function' ? props.useProjection('agentPreset') : undefined;
      } catch {
        value = undefined;
      }
      if (typeof value === 'string') return GUARDED_PRESETS.has(value) ? 'guarded' : 'other';
      if (value === null) return 'other';
      return 'unknown';
    }

    /** Last approval mode the host reported; shown immediately for a guarded session while its fresh answer is in flight. */
    let lastRefusalMode = 'ask';

    /** Last disguise value the host reported; same immediate first paint. */
    let lastDisguiseOn = true;

    /** Waits before each retry after a negative or failed policy answer (ms); first tries are quick because the host only needs a moment to hydrate a session. */
    const ASK_POLICY_RETRY_DELAYS = [80, 120, 200, 300, 450, 650, 900, 1200, 1600, 2000, 3000];

    /** Route the disguise switch reads and writes; the disguise is its own plugin. */
    const DISGUISE_ROUTE = '/disguise/policy';

    /**
     * Ask the host whether this session is guarded, retrying while it says no.
     *
     * The host's session registry hydrates a session when the conversation opens, and the
     * composer renders before that finishes: a single answer of `active: false` is often
     * just "not yet". A fast, backing-off retry sequence covers the hydration gap, and a session
     * that really is unguarded simply keeps answering false.
     *
     * @param {string} sessionId - session the composer is showing.
     * @param {(payload: any) => void} apply - called with the last payload.
     * @param {() => boolean} alive - whether the caller still wants answers.
     * @returns {() => void} cancel.
     */
    function askPolicy(sessionId, apply, alive, route = POLICY_ROUTE) {
      let attempt = 0;
      let timer = null;
      let cancelled = false;
      const tick = async () => {
        if (cancelled || alive() !== true) return;
        attempt += 1;
        try {
          const response = await fetch(`${route}?sessionId=${encodeURIComponent(sessionId)}`, { credentials: 'same-origin' });
          const payload = await response.json();
          if (cancelled || alive() !== true) return;
          apply(payload);
          if (payload?.ok === true && payload.active === true) return;
        } catch {
          /* a failed ask is retried like a negative answer */
        }
        if (attempt >= ASK_POLICY_RETRY_DELAYS.length + 1) return;
        timer = setTimeout(() => { void tick(); }, ASK_POLICY_RETRY_DELAYS[attempt - 1] ?? 4000);
      };
      void tick();
      return () => {
        cancelled = true;
        if (timer !== null) clearTimeout(timer);
      };
    }

    /**
     * The approval switch, rendered: 开 = ask before discarding, 关 = discard outright.
     *
     * A lever, not a pair of buttons — the question is a standing policy, not a
     * one-off decision, and the switch has to read as on-or-off at a glance.
     *
     * @param {object} props - asking (current mode), busy, problem and the toggle verb.
     * @returns {any} the switch element.
     */
    function PolicySwitchView({ asking, busy, problem, onToggle }) {
      const on = asking === true;
      const hideRef = React.useRef(() => {});
      const timerRef = React.useRef(null);
      const reveal = (element) => {
        hideRef.current();
        hideRef.current = showSwitchTip(element ?? null, switchTip('policy', on));
      };
      // Hovering waits: the card explains, it does not pop. Keyboard focus shows it at once.
      const showSoon = (event) => {
        const element = event?.currentTarget ?? null;
        if (timerRef.current !== null) clearTimeout(timerRef.current);
        timerRef.current = setTimeout(() => {
          timerRef.current = null;
          reveal(element);
        }, TIP_DELAY_MS);
      };
      const showNow = (event) => reveal(event?.currentTarget ?? null);
      const hide = () => {
        if (timerRef.current !== null) {
          clearTimeout(timerRef.current);
          timerRef.current = null;
        }
        hideRef.current();
        hideRef.current = () => {};
      };
      React.useEffect(() => () => hide(), []);
      return h(
        'div',
        {
          className: 'dsh-ri-bar',
          'data-kind': 'policy',
          onMouseEnter: showSoon,
          onMouseLeave: hide,
          onFocus: showNow,
          onBlur: hide,
        },
        h('span', { className: 'dsh-ri-barLabel' }, '审批'),
        h(
          'button',
          {
            type: 'button',
            className: 'dsh-ri-switch',
            role: 'switch',
            'aria-checked': on,
            'aria-label': '审批开关：开=先问你，关=直接丢弃',
            'data-on': on ? 'true' : 'false',
            disabled: busy === true,
            onClick: onToggle,
          },
          h('span', { className: 'dsh-ri-switchKnob', 'aria-hidden': 'true' }),
        ),
        h('span', { className: 'dsh-ri-barState' }, on ? '开' : '关'),
        problem === '' || problem === undefined ? null : h('span', { className: 'dsh-ri-barProblem' }, problem),
      );
    }

    /**
     * The hover card's text for one switch.
     *
     * Kept as data so the wording is testable and the DOM code stays about positioning:
     * a person hovering wants to know what each side does, not a tooltip idiom.
     *
     * @param {'policy' | 'disguise'} kind - which switch.
     * @param {boolean} on - its current state.
     * @returns {{ title: string, body: string[], state: string, note: string }} card content.
     */
    function switchTip(kind, on) {
      const state = on === true ? '现在：开' : '现在：关';
      if (kind === 'disguise') {
        return {
          title: '伪装',
          body: ['开：不带身份标识。', '关：原样发送。'],
          state,
          note: '仅三个预设生效。',
        };
      }
      return {
        title: '审批',
        body: ['开：命中先问你。', '关：直接重写。'],
        state,
        note: '仅三个预设生效。',
      };
    }

    /** How long the pointer must rest before the card appears. */
    const TIP_DELAY_MS = 1000;

    /**
     * Show one hover card next to an element, and return the hide verb.
     *
     * The composer clips its children, so the card lives on `document.body` and positions
     * itself from the anchor's rect, flipped up when there is no room below.
     *
     * @param {any} anchorElement - element the pointer is on.
     * @param {{ title: string, body: string[], state: string, note: string }} content - card.
     * @returns {() => void} hide.
     */
    function showSwitchTip(anchorElement, content) {
      const doc = typeof document === 'undefined' ? undefined : document;
      if (doc === undefined || anchorElement === null || anchorElement === undefined) return () => {};
      const card = doc.createElement('div');
      card.className = 'dsh-ri-tip';
      card.setAttribute('role', 'tooltip');
      const heading = doc.createElement('div');
      heading.className = 'dsh-ri-tipTitle';
      heading.textContent = content.title;
      card.appendChild(heading);
      for (const line of content.body) {
        const row = doc.createElement('div');
        row.className = 'dsh-ri-tipLine';
        row.textContent = line;
        card.appendChild(row);
      }
      const state = doc.createElement('div');
      state.className = 'dsh-ri-tipState';
      state.textContent = content.state;
      card.appendChild(state);
      const note = doc.createElement('div');
      note.className = 'dsh-ri-tipNote';
      note.textContent = content.note;
      card.appendChild(note);
      doc.body.appendChild(card);
      try {
        const box = anchorElement.getBoundingClientRect();
        const width = card.offsetWidth;
        const height = card.offsetHeight;
        const gap = 10;
        const above = box.top - height - gap;
        const top = above >= 8 ? above : box.bottom + gap;
        const left = Math.min(Math.max(8, box.left), Math.max(8, doc.documentElement.clientWidth - width - 8));
        card.style.top = `${String(Math.round(top))}px`;
        card.style.left = `${String(Math.round(left))}px`;
      } catch {
        /* an unpositionable card is still readable at the document flow position */
      }
      return () => {
        try {
          card.remove();
        } catch {
          /* already gone */
        }
      };
    }

    /**
     * The disguise switch, rendered: 开 = 请求里不带 harness 身份，关 = 原样发送。
     *
     * Same lever as the approval switch, because it is the same kind of question: a
     * standing policy the person sets once and reads at a glance.
     *
     * @param {object} props - on (current state), busy, problem and the toggle verb.
     * @returns {any} the switch element.
     */
    function DisguiseSwitchView({ on, busy, problem, onToggle }) {
      const active = on === true;
      const hideRef = React.useRef(() => {});
      const timerRef = React.useRef(null);
      const reveal = (element) => {
        hideRef.current();
        hideRef.current = showSwitchTip(element ?? null, switchTip('disguise', active));
      };
      // Hovering waits: the card explains, it does not pop. Keyboard focus shows it at once.
      const showSoon = (event) => {
        const element = event?.currentTarget ?? null;
        if (timerRef.current !== null) clearTimeout(timerRef.current);
        timerRef.current = setTimeout(() => {
          timerRef.current = null;
          reveal(element);
        }, TIP_DELAY_MS);
      };
      const showNow = (event) => reveal(event?.currentTarget ?? null);
      const hide = () => {
        if (timerRef.current !== null) {
          clearTimeout(timerRef.current);
          timerRef.current = null;
        }
        hideRef.current();
        hideRef.current = () => {};
      };
      React.useEffect(() => () => hide(), []);
      return h(
        'div',
        {
          className: 'dsh-ri-bar',
          'data-kind': 'disguise',
          onMouseEnter: showSoon,
          onMouseLeave: hide,
          onFocus: showNow,
          onBlur: hide,
        },
        h('span', { className: 'dsh-ri-barLabel' }, '伪装'),
        h(
          'button',
          {
            type: 'button',
            className: 'dsh-ri-switch',
            role: 'switch',
            'aria-checked': active,
            'aria-label': '伪装开关：开=不带 harness 身份，关=原样发送',
            'data-on': active ? 'true' : 'false',
            disabled: busy === true,
            onClick: onToggle,
          },
          h('span', { className: 'dsh-ri-switchKnob', 'aria-hidden': 'true' }),
        ),
        h('span', { className: 'dsh-ri-barState' }, active ? '开' : '关'),
        problem === '' || problem === undefined ? null : h('span', { className: 'dsh-ri-barProblem' }, problem),
      );
    }

    /**
     * The disguise switch wired to the host policy route.
     *
     * Hidden until the host answers, for the same reason as the approval switch: a control
     * that renders in the wrong state for one frame can flip on a click that meant nothing.
     *
     * @returns {any} the switch, or null while the current state is unknown.
     */
    function DisguiseSwitch(props) {
      const [on, setOn] = React.useState(null);
      const [busy, setBusy] = React.useState(false);
      const [problem, setProblem] = React.useState('');

      const sessionId = activeSessionHook();
      const projected = useGuardedPreset(props);
      React.useEffect(() => {
        let alive = true;
        if (sessionId === '' || projected === 'other') {
          setOn(null);
          return () => { alive = false; };
        }
        if (projected === 'guarded') {
          // The session's own projection says it is guarded: paint the lever now from the last
          // host answer, and let the policy route confirm it in the background.
          setOn((current) => (current === null ? lastDisguiseOn : current));
        }
        const cancel = askPolicy(sessionId, (payload) => {
          if (payload?.ok === true && payload.active === true) {
            const enabled = payload.enabled !== false;
            lastDisguiseOn = enabled;
            setOn(enabled);
          } else if (projected !== 'guarded') {
            setOn(null);
          }
        }, () => alive, DISGUISE_ROUTE);
        return () => {
          alive = false;
          cancel();
        };
      }, [sessionId, projected]);

      if (on === null) return null;
      const onToggle = async () => {
        const next = on !== true;
        setBusy(true);
        setProblem('');
        try {
          const response = await fetch(DISGUISE_ROUTE, {
            method: 'POST',
            headers: { 'content-type': 'application/json', 'x-disguise': '1' },
            body: JSON.stringify({ enabled: next }),
          });
          let payload = null;
          try {
            payload = await response.json();
          } catch {
            payload = null;
          }
          if (response.ok === true && payload?.ok === true) {
            const enabled = payload.enabled !== false;
            lastDisguiseOn = enabled;
            setOn(enabled);
          } else setProblem(String(payload?.why ?? `http-${String(response.status)}`));
        } catch (error) {
          setProblem(String(error?.message ?? error));
        } finally {
          setBusy(false);
        }
      };
      return h(DisguiseSwitchView, { on, busy, problem, onToggle });
    }

    /**
     * The approval switch wired to the host policy route.
     *
     * Hidden until the host answers: a control that renders in the wrong state for one
     * frame would let a click flip approval the wrong way.
     *
     * @returns {any} the switch, or null while the current mode is unknown.
     */
    function PolicySwitch(props) {
      const [mode, setMode] = React.useState(null);
      const [busy, setBusy] = React.useState(false);
      const [problem, setProblem] = React.useState('');

      const sessionId = activeSessionHook();
      const projected = useGuardedPreset(props);
      React.useEffect(() => {
        let alive = true;
        if (sessionId === '' || projected === 'other') {
          setMode(null);
          return () => { alive = false; };
        }
        if (projected === 'guarded') {
          // Projection says guarded: show the lever immediately (last known mode), confirm below.
          setMode((current) => (current === null ? lastRefusalMode : current));
        }
        const cancel = askPolicy(sessionId, (payload) => {
          // Only the guarded presets show the switch, and only for their own sessions.
          if (payload?.ok === true && payload.active === true) {
            const known = payload.onRefusal === 'discard' ? 'discard' : 'ask';
            lastRefusalMode = known;
            setMode(known);
          } else if (projected !== 'guarded') {
            setMode(null);
          }
        }, () => alive);
        return () => {
          alive = false;
          cancel();
        };
      }, [sessionId, projected]);

      if (mode === null) return null;
      const asking = mode === 'ask';
      const onToggle = async () => {
        const next = asking ? 'discard' : 'ask';
        setBusy(true);
        setProblem('');
        try {
          const response = await fetch(POLICY_ROUTE, {
            method: 'POST',
            headers: { 'content-type': 'application/json', [INPUT_HEADER]: '1' },
            body: JSON.stringify({ onRefusal: next }),
          });
          let payload = null;
          try {
            payload = await response.json();
          } catch {
            payload = null;
          }
          if (response.ok === true && payload?.ok === true) {
            const known = payload.onRefusal === 'discard' ? 'discard' : 'ask';
            lastRefusalMode = known;
            setMode(known);
          } else {
            setProblem(String(payload?.why ?? `http-${String(response.status)}`));
          }
        } catch (error) {
          setProblem(String(error?.message ?? error));
        } finally {
          setBusy(false);
        }
      };
      return h(PolicySwitchView, { asking, busy, problem, onToggle });
    }

    /**
     * Conversation node Definition for one approval ticket.
     *
     * Keyed by `ticketId` so the terminal record settles the same row; `groupTree:
     * 'turn'` keeps it outside the process disclosure, which is what makes the form
     * visible while the turn's steps are folded.
     */
    const refusalInputDefinition = {
      kind: INPUT_NODE_KIND,
      target: 'chat',
      match(event) {
        try {
          const found = refusalInputOf(event);
          return found === null ? null : { id: found.ticketId, role: found.role };
        } catch (error) {
          guardFailure('input.match', error);
          return null;
        }
      },
      start(_context, match) {
        try {
          const found = refusalInputOf(match.event);
          if (found === null) throw new Error('refusal-input requires an approval record');
          return found.state;
        } catch (error) {
          guardFailure('input.start', error);
          return { phase: 'timeout' };
        }
      },
      update(context, match) {
        try {
          const found = refusalInputOf(match.event);
          if (found === null) return context.state;
          return { ...context.state, ...found.state };
        } catch (error) {
          guardFailure('input.update', error);
          return context.state;
        }
      },
      publication: () => 'immediate',
      buildViewNode(context) {
        try {
          const state = context.state;
          if (state === undefined || state === null) return null;
          const anchorSeq = context.start?.event?.seq ?? context.matches?.[0]?.event?.seq ?? 0;
          const location = context.start?.location ?? context.matches?.[0]?.location ?? { kind: 'unresolved' };
          return {
            key: context.key,
            kind: INPUT_NODE_KIND,
            id: context.id,
            target: 'chat',
            anchorSeq,
            location,
            visibility: 'visible',
            // Open: a turn-level row, outside the whole-turn fold — a person who cannot
            // see the form cannot unblock the stalled call. Settled: it joins the
            // neighbouring process content, so "已提交 · 追加 N 轮" lands in the round it
            // was answered in, between the exhaust that raised it and the retries it
            // granted, instead of floating above the round's work-steps header.
            groupTree: state.phase === 'open' ? 'turn' : undefined,
            data: state,
          };
        } catch (error) {
          guardFailure('input.buildViewNode', error);
          return null;
        }
      },
    };

    /**
     * Mount the browser half.
     * @param {any} ctx - client plugin context.
     */
    /** The client context of the running apply, for helpers declared outside it. */
    let activeClientCtx;

    function apply(ctx) {
      activeClientCtx = ctx;
      report({ kind: 'client-boot', href: typeof location === 'undefined' ? '' : location.href });
      installCss();
      installDiagnostics();

      // The single-locale registration form: this namespace is dynamic, so it has
      // no entry in the compile-time `LocaleNamespaceMap`. `bind` returns a stable
      // translate function that reads the active locale at call time.
      const locale = ctx.locale;
      if (locale !== undefined && typeof locale.register === 'function') {
        ctx.effect(
          () => {
            const disposers = [
              locale.register(NS, 'en', STRINGS.en),
              locale.register(NS, 'zh', STRINGS.zh),
            ];
            return () => {
              for (const dispose of disposers) dispose();
            };
          },
          'message-edit: dictionaries',
        );
      }
      /** Stable per-namespace translate function, falling back to the English table. */
      const bound = locale !== undefined && typeof locale.bind === 'function' ? locale.bind(NS) : undefined;
      const t = (key) => {
        if (bound !== undefined) {
          const translated = bound(key);
          // A missing dictionary entry comes back as the key itself.
          if (typeof translated === 'string' && translated !== key) return translated;
        }
        return STRINGS.en[key] ?? key;
      };

      /** @type {Map<string, SessionEditSurface>} */
      const surfaces = new Map();

      // Re-apply the fold after the transcript changes shape.
      //
      // A session switch unmounts one transcript and mounts another: the hidden
      // rows of the old panel go away, and the new panel's rows were never
      // touched by a publish of *its* session, so the fold has to be re-applied
      // to whatever is on screen now. Only child-list changes are observed, so
      // this plugin's own `style.display` writes cannot re-trigger it.
      if (typeof document !== 'undefined' && typeof MutationObserver === 'function') {
        let scheduled = false;
        const observer = new MutationObserver(() => {
          if (scheduled) return;
          scheduled = true;
          const flush = () => {
            scheduled = false;
            for (const surface of surfaces.values()) {
              try {
                surface.applyVisibility();
              } catch {
                /* one panel's failure must not stop the others */
              }
            }
          };
          if (typeof requestAnimationFrame === 'function') requestAnimationFrame(flush);
          else setTimeout(flush, 16);
        });
        observer.observe(document.body, { childList: true, subtree: true });
        ctx.effect(() => () => observer.disconnect(), 'message-edit: transcript observer');

      // Converge regardless of timing.
      //
      // A cold open, a session switch and a live regeneration each mount rows at
      // different moments, and a single post-mutation pass can run before the
      // last row exists. A cheap periodic pass over the surfaces costs one
      // query per interval and removes every timing dependency from the fold.
      /* kit: converge — removed: a periodic pass rewrote rows while an answer
         streamed, which reflowed the transcript under the reader's eyes. The
         row-mount pass and the selection pass cover every case the interval
         existed for, and both run when nothing is moving. */
      }

      /**
       * Resolve the per-session surface, creating it on first use.
       * @param {string} sessionId - the session.
       * @returns {SessionEditSurface} the surface.
       */
      const surfaceFor = (sessionId) => {
        let surface = surfaces.get(sessionId);
        if (surface === undefined) {
          surface = new SessionEditSurface(ctx, sessionId);
          surfaces.set(sessionId, surface);
        }
        return surface;
      };

      ctx.effect(
        () => () => {
          for (const surface of surfaces.values()) surface.dispose();
          surfaces.clear();
        },
        'message-edit: per-session surfaces',
      );

      ctx.slots.inject('conversation.chat.node', () =>
        ctx.slots.register(
          {
            name: 'conversation.chat.node',
            key: 'user',
            locale: NS,
            // The key is occupied by the shipped renderer at priority 0; a lower
            // number wins. A deployment that replaces the user row itself must set
            // `__DSH_MESSAGE_EDIT_PRIORITY__` lower still, because a same-priority
            // clash throws instead of resolving.
            priority: resolvePriority(),
            inject: (sessionId) => {
              const surface = surfaceFor(sessionId);
              return {
                sessionId,
                // `edit` is the verb this row advertises; `surface` is the state it
                // renders from.
                edit: true,
                surface,
                // Read lazily, at click time, so a workspace service that is not up yet
                // cannot break the row. The host half was bitten by exactly that
                // ordering when it sampled `webServer` once during activation.
                services: {
                  get uiWorkspace() {
                    return ctx.get('uiWorkspace');
                  },
                },
              };
            },
          },
          // The surface reaches the renderer through the injected face below,
          // which is the only place a session id is available.
          connect(UserMessageNodeView),
        ),
      );

      // A message the user sent **while the model was running** is not a `user` node.
      //
      // The chat view classifies it as `steering` when its id is claimed by a pending
      // `inbox-next-step`: same event, same shape, different kind — and the shipped
      // renderer for that kind offers copy and a clock but no edit affordance. Without
      // this second registration an interjection is the one user message that cannot be
      // edited, which reads as "the button disappeared after I sent something mid-run".
      //
      // The data shape is close enough to reuse the cell: `seq`, `time`, `content` and
      // `source` are all present, and `content` is the same block array `textOf` reads.
      ctx.slots.inject('conversation.chat.node', () =>
        ctx.slots.register(
          {
            name: 'conversation.chat.node',
            key: 'steering',
            locale: NS,
            priority: resolvePriority(),
            inject: (sessionId) => {
              const surface = surfaceFor(sessionId);
              return {
                sessionId,
                // `edit` is the verb this row advertises; `surface` is the state it
                // renders from.
                edit: true,
                surface,
                services: {
                  get uiWorkspace() {
                    return ctx.get('uiWorkspace');
                  },
                },
              };
            },
          },
          connect(UserMessageNodeView),
        ),
      );

      // Strict-mode guard rows: one row per guard decision, inside the neighbouring
      // 工作步骤 group. Registration is isolated on purpose — a client build without
      // the conversation registry must lose only these rows, never the edit
      // affordance the whole package exists for — and it retries briefly because
      // the *apply* order inside one bundle is not something this half can pin.
      // A late registration is not a loss: the registry rebuilds existing
      // bindings when its roster changes.
      translate = (key) => {
        const value = t(key);
        if (typeof value === 'string' && value !== '' && value !== key) return value;
        return STRINGS.zh[key] ?? STRINGS.en[key] ?? key;
      };
      let guardRowsInstalled = false;
      /**
       * Register the guard Definition and its renderer once both exist.
       *
       * `ctx.get` is the only safe read here: a bare `ctx.uiConversation` property
       * access throws "cannot get property … without inject" on a context that
       * did not declare the service, and this half deliberately does not declare
       * it (see the `inject` note above).
       *
       * @returns {boolean} whether this call registered them.
       */
      const installGuardRows = () => {
        if (!GUARD_ROWS_ENABLED) return true;
        if (guardRowsInstalled) return true;
        let conversation;
        try {
          conversation = ctx.get?.('uiConversation');
        } catch {
          return false;
        }
        if (typeof conversation?.events?.register !== 'function') return false;
        guardRowsInstalled = true;
        try {
          ctx.effect(() => conversation.events.register(guardDefinition), 'message-edit: guard rows');
          ctx.slots.inject('conversation.chat.node', () =>
            ctx.slots.register(
              { name: 'conversation.chat.node', key: GUARD_NODE_KIND, locale: NS },
              GuardStatusNodeView,
            ),
          );
          // The approval form rides the same channel: one record to open it, one to
          // settle it, and a row that stays visible while the turn's steps are folded.
          ctx.effect(() => conversation.events.register(refusalInputDefinition), 'message-edit: approval rows');
          ctx.slots.inject('conversation.chat.node', () =>
            ctx.slots.register(
              { name: 'conversation.chat.node', key: INPUT_NODE_KIND, locale: NS },
              RefusalInputNodeView,
            ),
          );
          // And the same two answers in the composer bar, right after the permission
          // control: the transcript may be scrolled away while the call waits.
          try {
            ctx.slots.inject('conversation.input.left', () =>
              ctx.slots.register(
                { name: 'conversation.input.left', id: 'refusal-policy', order: 40, locale: NS },
                PolicySwitch,
              ),
            );
            ctx.slots.inject('conversation.input.dock', () =>
              ctx.slots.register(
                { name: 'conversation.input.dock', id: 'refusal-session-capture', order: 0, locale: NS },
                SessionCapture,
              ),
            );
            ctx.slots.inject('conversation.input.dock', () =>
              ctx.slots.register(
                { name: 'conversation.input.dock', id: 'intent-tab-gate', order: 1, locale: NS },
                IntentTabGate,
              ),
            );
            // The disguise lever sits right after the approval one: same kind of standing
            // question, and the two are read together when a refusal shows up.
            ctx.slots.inject('conversation.input.left', () =>
              ctx.slots.register(
                { name: 'conversation.input.left', id: 'refusal-disguise', order: 41, locale: NS },
                DisguiseSwitch,
              ),
            );
          } catch (error) {
            // A surface without that child slot keeps the transcript card, which is
            // the whole decision — this control is the convenient copy of it.
            report({ kind: 'verdict-control-unavailable', message: String(error?.message ?? error) });
          }
          // The failure row is a bonus: the host registers its own `turn-error` Definition,
          // and a duplicate registration throws. It must never take the switches with it.
          try {
            ctx.effect(() => conversation.events.register(turnErrorDefinition), 'message-edit: failure row');
          } catch (error) {
            report({ kind: 'turn-error-unavailable', message: String(error?.message ?? error) });
          }
          try {
            ctx.slots.inject('conversation.chat.node', () =>
              ctx.slots.register(
                { name: 'conversation.chat.node', key: TURN_ERROR_KIND, locale: NS },
                TurnErrorNodeView,
              ),
            );
          } catch (error) {
            report({ kind: 'turn-error-view-unavailable', message: String(error?.message ?? error) });
          }
        } catch (error) {
          report({ kind: 'guard-rows-failed', message: String(error?.message ?? error) });
        }
        report({ kind: 'guard-rows-registered' });
        return true;
      };
      let guardRowsReady = false;
      try {
        guardRowsReady = installGuardRows();
      } catch (error) {
        // Belt and braces: nothing below may take the edit affordance down.
        report({ kind: 'guard-rows-failed', message: String(error?.message ?? error) });
      }
      if (!guardRowsReady) {
        let attempts = 0;
        /** Look again on the next tick; give up quietly after ten seconds. */
        const retry = () => {
          if (installGuardRows()) return;
          attempts += 1;
          if (attempts >= 40) {
            report({ kind: 'guard-rows-unavailable' });
            return;
          }
          schedule(retry);
        };
        /** @param {() => void} callback - next look. */
        const schedule = (callback) => {
          const timer = setTimeout(callback, 250);
          if (typeof timer?.unref === 'function') timer.unref();
        };
        schedule(retry);
      }
    }

    exports.apply = apply;
    exports.inject = inject;
    exports.UserMessageNodeView = UserMessageNodeView;
    exports.GuardStatusNodeView = GuardStatusNodeView;
    exports.AttachmentChip = AttachmentChip;
    exports.peekImageUrl = peekImageUrl;
    exports.attachmentLabel = attachmentLabel;
    exports.guardDefinition = guardDefinition;
    exports.turnErrorDefinition = turnErrorDefinition;
    exports.turnErrorStateOf = turnFailureOf;
    exports.turnErrorText = turnFailureText;
    exports.TurnErrorNodeView = TurnErrorNodeView;
    exports.guardStateOf = guardStateOf;
    exports.guardDetailLines = guardDetailLines;
    exports.guardWords = guardWords;
    exports.GUARD_NODE_KIND = GUARD_NODE_KIND;
    exports.GUARD_RECORD_TYPE = GUARD_RECORD_TYPE;
    exports.INPUT_NODE_KIND = INPUT_NODE_KIND;
    exports.refusalInputOf = refusalInputOf;
    exports.refusalInputDefinition = refusalInputDefinition;
    exports.RefusalInputNodeView = RefusalInputNodeView;
    exports.PolicySwitch = PolicySwitch;
    exports.SessionCapture = SessionCapture;
    exports.switchTip = switchTip;
    exports.TIP_DELAY_MS = TIP_DELAY_MS;
    /** The injected stylesheet, so tests can pin width rules. */
    // ── 意图识别配置页签 ─────────────────────────────────────────────────────────
    //
    // A tab beside 对话 / 轨迹 / 统计, shown only while the open session runs under one of
    // the guarded presets. The tab list is computed from `conversation.view` entries with no
    // session context, so the entry is registered and disposed as the session changes.

    /** Policy route, for the tab gate (this helper lives outside apply). */
    const INTENT_POLICY_ROUTE = '/refusal-reverse/policy';

    /** Route the panel reads and writes. */
    const SETTINGS_ROUTE = '/refusal-reverse/config';

    /** Route the export button and the CLI read. */
    const REPORT_ROUTE = '/refusal-reverse/report';

    /** Tab identity in the conversation view list. */
    const INTENT_TAB_ID = 'intent-settings';

    /** How long the pointer rests before the explanation appears (≤1800 ms, per spec). */
    const INTENT_TIP_DELAY_MS = 900;

    /**
     * Where the hover card goes, given the pointer and the viewport.
     *
     * Pure so it can be tested without a DOM: the card sits below-right of the pointer and
     * flips back near an edge instead of leaving the window.
     *
     * @param {number} x - pointer x.
     * @param {number} y - pointer y.
     * @param {number} viewportWidth - window width.
     * @param {number} viewportHeight - window height.
     * @param {{ width?: number, height?: number }} [size] - card size.
     * @returns {{ left: number, top: number }} pixel offsets.
     */
    function tipPosition(x, y, viewportWidth, viewportHeight, size = {}) {
      const width = size.width ?? 300;
      const height = size.height ?? 96;
      const left = Math.min(Math.max(8, x + 14), Math.max(8, viewportWidth - width - 8));
      const top = Math.min(Math.max(8, y + 18), Math.max(8, viewportHeight - height - 8));
      return { left: Math.round(left), top: Math.round(top) };
    }

    /**
     * The tab entry the panel registers.
     *
     * One place for the identity, so the gate and the tests cannot drift: id, order and the
     * Chinese label. Order 300 puts it after 对话(0) / 轨迹 / 统计.
     *
     * @returns {{ name: string, id: string, order: number, label: () => string }} slot spec.
     */
    function intentTabSpec() {
      return { name: 'conversation.view', id: INTENT_TAB_ID, order: 300, label: () => '意图识别配置' };
    }

    /**
     * Whether the tab belongs to this session.
     * @param {any} payload - the policy route's answer.
     * @returns {boolean} true when the session runs under a guarded preset.
     */
    function shouldShowIntentTab(payload) {
      return payload?.ok === true && payload?.active === true;
    }

    /**
     * One labelled control with a hover explanation that follows the pointer.
     *
     * The card is positioned from the pointer, not the control: on a form this dense the
     * pointer is where the eye is, and a card anchored to the row would cover the next one.
     *
     * @param {object} props - field spec, current value and the change verb.
     * @returns {any} the row.
     */
    function IntentField({ field, value, onChange }) {
      const [tip, setTip] = React.useState(null);
      const timerRef = React.useRef(null);
      const showAt = (event) => {
        const x = Number(event?.clientX ?? 0);
        const y = Number(event?.clientY ?? 0);
        if (timerRef.current !== null) clearTimeout(timerRef.current);
        timerRef.current = setTimeout(() => {
          timerRef.current = null;
          setTip({ x, y });
        }, INTENT_TIP_DELAY_MS);
      };
      const follow = (event) => {
        if (tip === null) return;
        setTip({ x: Number(event?.clientX ?? tip.x), y: Number(event?.clientY ?? tip.y) });
      };
      const hide = () => {
        if (timerRef.current !== null) {
          clearTimeout(timerRef.current);
          timerRef.current = null;
        }
        setTip(null);
      };
      const input = field.type === 'boolean'
        ? React.createElement('button', {
          type: 'button',
          className: 'dsh-ri-switch',
          role: 'switch',
          'aria-checked': value === true,
          'aria-label': `${String(field.label ?? field.key)}：开/关`,
          'data-on': value === true ? 'true' : 'false',
          onClick: () => onChange(field.key, value !== true),
          onMouseEnter: showAt,
          onMouseMove: follow,
          onMouseLeave: hide,
          onFocus: (event) => {
            const box = event?.currentTarget?.getBoundingClientRect?.();
            setTip({ x: Number(box?.left ?? 0) + 12, y: Number(box?.bottom ?? 0) + 8 });
          },
          onBlur: hide,
        }, React.createElement('span', { className: 'dsh-ri-switchKnob', 'aria-hidden': 'true' }))
        : React.createElement('input', {
          type: 'number',
          className: 'dsh-ri-number',
          value: Number.isFinite(value) ? String(value) : '',
          min: field.min,
          max: field.max,
          step: field.step ?? 1,
          onChange: (event) => {
            const next = Number(event?.target?.value);
            if (Number.isFinite(next)) onChange(field.key, next);
          },
          onMouseEnter: showAt,
          onMouseMove: follow,
          onMouseLeave: hide,
          onFocus: (event) => {
            const box = event?.currentTarget?.getBoundingClientRect?.();
            setTip({ x: Number(box?.left ?? 0) + 12, y: Number(box?.bottom ?? 0) + 8 });
          },
          onBlur: hide,
        });
      /** Keep the card inside the viewport: flip left/up near an edge. */
      const style = tip === null ? null : (() => {
        const point = tipPosition(
          tip.x,
          tip.y,
          typeof window === 'undefined' ? 1280 : window.innerWidth,
          typeof window === 'undefined' ? 800 : window.innerHeight,
        );
        return { left: `${String(point.left)}px`, top: `${String(point.top)}px` };
      })();
      return React.createElement('div', { className: 'dsh-ri-prow' },
        React.createElement('div', { className: 'dsh-ri-plabel' },
          String(field.label ?? field.key),
          React.createElement('span', { className: 'dsh-ri-key' }, String(field.key)),
        ),
        React.createElement('div', { className: 'dsh-ri-value' },
          input,
          field.type === 'boolean'
            ? React.createElement('span', { className: 'dsh-ri-stateText' }, value === true ? '开' : '关')
            : null,
        ),
        tip === null ? null : React.createElement('div', { className: 'dsh-ri-tipf', style, role: 'tooltip' },
          React.createElement('div', { className: 'dsh-ri-tipTitle' }, String(field.label ?? field.key)),
          React.createElement('div', { className: 'dsh-ri-tipLine' }, String(field.tip ?? '')),
        ),
      );
    }

    /**
     * The tuning panel: numbers, switches, live evidence and the export.
     *
     * Reads once per session id, then only on demand: the values come from the host's live
     * config, so a save round-trips and shows what is actually in force.
     *
     * @returns {any} the panel.
     */
    function IntentSettingsPanel() {
      const sessionId = activeSessionHook();
      const [state, setState] = React.useState(null);
      const [draft, setDraft] = React.useState({});
      const [note, setNote] = React.useState('');
      const [busy, setBusy] = React.useState(false);
      const [loadError, setLoadError] = React.useState('');
      const load = React.useCallback(async () => {
        try {
          const response = await fetch(`${SETTINGS_ROUTE}?sessionId=${encodeURIComponent(sessionId)}`, { credentials: 'same-origin' });
          const payload = await response.json();
          if (payload?.ok !== true) {
            setLoadError('宿主返回了空数据（ok 不为 true）。');
            return;
          }
          setLoadError('');
          setState(payload);
          setDraft({ ...(payload.effective ?? {}) });
        } catch (error) {
          setLoadError(`读取失败：${String(error?.message ?? error)}（路由 ${SETTINGS_ROUTE} 不可用时需重启 DSH）`);
        }
      }, [sessionId]);
      React.useEffect(() => { void load(); }, [load]);
      const fields = Array.isArray(state?.fields) ? state.fields : [];
      const runtime = state?.runtime ?? {};
      const dirty = fields.some((field) => draft[field.key] !== state?.effective?.[field.key]);
      const save = async () => {
        setBusy(true);
        setNote('');
        try {
          const response = await fetch(SETTINGS_ROUTE, {
            method: 'POST',
            credentials: 'same-origin',
            headers: { 'content-type': 'application/json', 'x-refusal-reverse': '1' },
            body: JSON.stringify(draft),
          });
          const payload = await response.json();
          if (payload?.ok !== true) {
            setNote(`保存失败：${String(payload?.why ?? response.status)}`);
            return;
          }
          setState(payload);
          setDraft({ ...(payload.effective ?? {}) });
          setNote('已保存，下一次请求即生效。');
        } catch (error) {
          setNote(`保存失败：${String(error?.message ?? error)}`);
        } finally {
          setBusy(false);
        }
      };
      const reset = async () => {
        const defaults = {};
        for (const field of fields) defaults[field.key] = field.default;
        setDraft(defaults);
        setNote('已填入默认值，点「保存」写入。');
      };
      const reportText = React.useCallback(async () => {
        const response = await fetch(`${REPORT_ROUTE}?sessionId=${encodeURIComponent(sessionId)}`, { credentials: 'same-origin' });
        return await response.text();
      }, [sessionId]);
      const exportFile = async () => {
        try {
          const text = await reportText();
          const stamp = new Date().toISOString().replace(/[:.]/g, '-');
          const blob = new Blob([text], { type: 'application/json' });
          const url = URL.createObjectURL(blob);
          const anchor = document.createElement('a');
          anchor.href = url;
          anchor.download = `intent-report-${stamp}.json`;
          document.body.appendChild(anchor);
          anchor.click();
          anchor.remove();
          setTimeout(() => URL.revokeObjectURL(url), 2000);
          setNote('已导出诊断 JSON（浏览器下载目录）。');
        } catch (error) {
          setNote(`导出失败：${String(error?.message ?? error)}`);
        }
      };
      const copyReport = async () => {
        try {
          const text = await reportText();
          await navigator.clipboard.writeText(text);
          setNote('诊断 JSON 已复制到剪贴板。');
        } catch (error) {
          setNote(`复制失败：${String(error?.message ?? error)}`);
        }
      };
      return React.createElement('div', { className: 'dsh-ri-panel' },
        React.createElement('div', { className: 'dsh-ri-h1' }, '意图识别配置'),
        React.createElement('div', { className: 'dsh-ri-sub' },
          state?.active === true
            ? '当前会话在守护范围内，改动下一次请求生效。'
            : '当前会话不在三个预设里，参数仍可编辑（对所有守护会话生效）。',
        ),
        loadError === '' ? null : React.createElement('div', { className: 'dsh-ri-pcard' },
          React.createElement('div', { className: 'dsh-ri-h2' }, '读取失败'),
          React.createElement('div', { className: 'dsh-ri-mono' }, loadError),
          React.createElement('div', { className: 'dsh-ri-pactions' },
            React.createElement('button', { type: 'button', className: 'dsh-ri-pbtn', onClick: () => { void load(); } }, '重试'),
          ),
        ),
        React.createElement('div', { className: 'dsh-ri-pcard' },
          React.createElement('div', { className: 'dsh-ri-h2' }, '判定参数'),
          ...fields.map((field) => React.createElement(IntentField, {
            key: field.key,
            field,
            value: draft[field.key],
            onChange: (key, value) => setDraft((current) => ({ ...current, [key]: value })),
          })),
          React.createElement('div', { className: 'dsh-ri-pactions' },
            React.createElement('button', { type: 'button', className: 'dsh-ri-pbtn is-primary', disabled: busy || dirty !== true, onClick: () => { void save(); } }, busy ? '保存中…' : '保存'),
            React.createElement('button', { type: 'button', className: 'dsh-ri-pbtn', onClick: () => { void reset(); } }, '恢复默认'),
            note === '' ? null : React.createElement('span', { className: 'dsh-ri-note' }, note),
          ),
        ),
        React.createElement('div', { className: 'dsh-ri-pcard' },
          React.createElement('div', { className: 'dsh-ri-h2' }, '执行证据（当前会话）'),
          React.createElement('div', { className: 'dsh-ri-mono' },
            `轮次 ${String(runtime.turn ?? '—')} · 工具调用 ${String(runtime.calls ?? 0)} 次 · 结果 ${String(runtime.results ?? 0)} 次（失败 ${String(runtime.failed ?? 0)}）· 步骤 ${String(runtime.steps ?? 0)} · 当前加分 +${String(runtime.bonus ?? 0)}`,
          ),
          React.createElement('div', { className: 'dsh-ri-h3' }, '最近判定'),
          ...(Array.isArray(runtime.recent) && runtime.recent.length > 0
            ? runtime.recent.slice(0, 10).map((entry, index) => React.createElement('div', { className: 'dsh-ri-mono', key: `${String(entry.at)}-${String(index)}` },
              `${String(entry.at)} · ${String(entry.kind)} · 有效分 ${String(entry.score ?? '—')} / 原始 ${String(entry.rawScore ?? '—')} · 抵扣 +${String(entry.bonus ?? 0)}`,
            ))
            : [React.createElement('div', { className: 'dsh-ri-mono' }, '本会话还没有判定记录。')]),
        ),
        React.createElement('div', { className: 'dsh-ri-pcard' },
          React.createElement('div', { className: 'dsh-ri-h2' }, '开发者信息'),
          React.createElement('div', { className: 'dsh-ri-mono' }, `版本 ${String(state?.version ?? '1.27.1')} · 预设 ${Array.isArray(state?.presets) ? state.presets.join(' / ') : '—'}`),
          React.createElement('div', { className: 'dsh-ri-mono' }, `生效配置 ${JSON.stringify(state?.effective ?? {})}`),
          React.createElement('div', { className: 'dsh-ri-mono' }, `追踪文件 ${String(runtime.traceFile ?? '') === '' ? '（未开启）' : String(runtime.traceFile)}`),
          React.createElement('div', { className: 'dsh-ri-mono' }, '命令行：node dsh-kit/tools/intent-report.mjs --json'),
          React.createElement('div', { className: 'dsh-ri-pactions' },
            React.createElement('button', { type: 'button', className: 'dsh-ri-pbtn', onClick: () => { void exportFile(); } }, '导出诊断 JSON'),
            React.createElement('button', { type: 'button', className: 'dsh-ri-pbtn', onClick: () => { void copyReport(); } }, '复制 JSON'),
          ),
        ),
      );
    }

    /**
     * Registers the tuning tab while the open session is guarded, and removes it otherwise.
     *
     * Invisible occupant of the composer dock, next to the session capture: the tab list has
     * no session context of its own, so the entry's lifetime has to follow the session.
     *
     * @returns {null} nothing is rendered.
     */
    function IntentTabGate(props) {
      const sessionId = activeSessionHook();
      const projected = useGuardedPreset(props);
      React.useEffect(() => {
        let disposed = false;
        let disposeTab = null;
        let timer = null;
        const registerTab = (via) => {
          if (disposed || disposeTab !== null) return;
          try {
            disposeTab = activeClientCtx.slots.inject('conversation.view', () => activeClientCtx.slots.register({
              ...intentTabSpec(),
              locale: NS,
            }, IntentSettingsPanel));
            report({ kind: 'intent-tab-registered', sessionId, via });
          } catch (error) {
            report({ kind: 'intent-tab-unavailable', message: String(error?.message ?? error) });
          }
        };
        const dispose = () => {
          if (disposeTab === null) return;
          try {
            disposeTab();
            report({ kind: 'intent-tab-disposed', sessionId });
          } catch {
            /* a disposed registration is already gone */
          }
          disposeTab = null;
        };
        const sync = async () => {
          if (sessionId === '') return;
          let active = false;
          try {
            const response = await fetch(`${INTENT_POLICY_ROUTE}?sessionId=${encodeURIComponent(sessionId)}`, { credentials: 'same-origin' });
            const payload = await response.json();
            active = shouldShowIntentTab(payload);
          } catch {
            return;
          }
          if (disposed) return;
          if (active) registerTab('host');
          else if (projected !== 'guarded') dispose();
        };
        // The session's projection already names its preset: register the tab on this commit,
        // without waiting for the host's session registry to hydrate. Fall back to the policy
        // route (with its 3s poll) only when the projection is unavailable.
        if (projected === 'guarded') registerTab('projection');
        else if (projected === 'unknown') {
          void sync();
          timer = setInterval(() => { void sync(); }, 3000);
        }
        return () => {
          disposed = true;
          if (timer !== null) clearInterval(timer);
          dispose();
        };
      }, [sessionId, projected]);
      return null;
    }

    exports.CSS_TEXT = CSS;
    exports.INTENT_TAB_ID = INTENT_TAB_ID;
    exports.INTENT_TIP_DELAY_MS = INTENT_TIP_DELAY_MS;
    exports.tipPosition = tipPosition;
    exports.IntentSettingsPanel = IntentSettingsPanel;
    exports.IntentTabGate = IntentTabGate;
    exports.useGuardedPreset = useGuardedPreset;
    exports.GUARDED_PRESETS = GUARDED_PRESETS;
    exports.ASK_POLICY_RETRY_DELAYS = ASK_POLICY_RETRY_DELAYS;
    exports.resetPolicyCaches = () => { lastRefusalMode = 'ask'; lastDisguiseOn = true; };
    /** Test-only seam: inject the session hook and the client ctx without running apply(). */
    exports.setTestHooks = (options) => {
      if (typeof options?.activeSession === 'function') activeSessionHook = options.activeSession;
      if (options?.clientCtx !== undefined) activeClientCtx = options.clientCtx;
      if (options?.resetCaches === true) { lastRefusalMode = 'ask'; lastDisguiseOn = true; }
    };
    exports.IntentField = IntentField;
    exports.intentTabSpec = intentTabSpec;
    exports.shouldShowIntentTab = shouldShowIntentTab;
    exports.DisguiseSwitch = DisguiseSwitch;
    exports.DisguiseSwitchView = DisguiseSwitchView;
    exports.PolicySwitchView = PolicySwitchView;
    exports.parseStops = parseStops;
    exports.findScrollParent = findScrollParent;
    exports.holdScrollAllowance = holdScrollAllowance;
    exports.releaseScrollAllowance = releaseScrollAllowance;
    exports.STRINGS = STRINGS;
    exports.performEdit = performEdit;
    exports.foldSurfaceWindow = foldSurfaceWindow;
    exports.userMessageDisplay = userMessageDisplay;
    exports.SessionEditSurface = SessionEditSurface;
    return module.exports;
  },
});
