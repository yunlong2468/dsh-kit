/**
 * Browser half of `dsh-plugin-prompt-editor`.
 *
 * Adds one page to DSH settings that edits the strict preset's system prompt, and drives
 * the host through `POST /prompt-edit/preset` — outside `/api`, because that whole subtree
 * belongs to `dsh-client-connection`'s own prefix route.
 *
 * ## Why a settings page rather than a control in the chat
 *
 * The prompt is not per message and not per turn; it is a property of the mode. Editing it
 * while reading a conversation would imply it applies to that one conversation, which is
 * the opposite of what it does: the store is shared by every session using the preset.
 *
 * ## What the page does not pretend
 *
 * A save changes text for the session's **next** model step. A request already in flight
 * keeps the prompt it was assembled with, and an idle session picks the change up on its
 * next turn. The page says so, because "saved" that silently means "later" is the kind of
 * thing people conclude is broken.
 *
 * Authored directly in the DSH client-bundle format
 * (`window.__ModuleLoader__.load({ id, factory })`) so the package needs no build step.
 * `require()` resolves only against the platform module table.
 *
 * @module dsh-plugin-prompt-editor/client
 */

window.__ModuleLoader__.load({
  id: 'dsh-plugin-prompt-editor',
  factory: (require) => {
    const module = { exports: {} };
    const exports = module.exports;
    Object.defineProperty(exports, Symbol.toStringTag, { value: 'Module' });

    // Module-scope probe: proves the factory was evaluated at all. A module that is never
    // materialized cannot report anything else, and "never materialized" and "materialized
    // but never applied" are different bugs.
    try {
      void fetch('/prompt-edit/preset', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-prompt-edit': '1' },
        credentials: 'same-origin',
        body: '{"action":"probe","stage":"module-evaluated"}',
      }).catch(() => {});
    } catch {
      /* diagnostics must not change the outcome */
    }

    const React = require('react');
    /** Local alias keeps the call sites short. */
    const h = React.createElement;

    /** Route the host mounts; see `lib/route.js`. */
    const ROUTE = '/prompt-edit/preset';

    /** Header the route requires; a cross-site form cannot set it. */
    const CALLER_HEADER = 'x-prompt-edit';

    /** Locale namespace for this page's strings. */
    const NS = 'prompt-editor';

    /** Settings section id. A fresh id is added beside the shipped pages. */
    /** The conversation view id; also the tab's stable key. */
    const VIEW_ID = 'prompt-edit';

    /** Copy for both shipped locales. */
    const STRINGS = {
      en: {
        title: 'Strict instructions prompt',
        lead: 'The system prompt of the “strict instructions” mode. Every session using that mode reads this text, and an edit applies from the session’s next model step — no restart, and no need to start a new conversation.',
        prefixLabel: 'Opening (identity)',
        prefixHint: 'Rendered first. {{model}} is replaced with the model name. Leave empty to drop the identity line.',
        suffixLabel: 'Closing (standing rules)',
        suffixHint: 'Rendered last, which is usually the strongest placement for rules that must hold every turn.',
        save: 'Save',
        saving: 'Saving…',
        reset: 'Restore defaults',
        reload: 'Discard changes',
        saved: 'Saved.',
        defaults: 'Showing the shipped text.',
        unsaved: 'Unsaved changes.',
        chars: '{count} characters',
        loading: 'Loading…',
        failed: 'Could not load the prompt: {reason}',
        saveFailed: 'Save failed: {reason}',
        notApplied:
          'This preset does not use the editable prompt yet, so saving here has no effect. Update the “strict instructions” preset (its persona row must be `@local/dsh-preset-strict/persona`).',
        hint: 'Text is a preference, not a permission switch: it raises how closely the model follows your wording, and cannot change what the model is willing to do.',
        pathLabel: 'Stored at',
      },
      zh: {
        title: '严格指令提示词',
        lead: '「严格指令」模式的系统提示词。使用该模式的每个会话都读取这段文本，保存后从该会话的下一次模型请求起生效——不需要重启，也不需要新建会话。',
        prefixLabel: '开头（身份）',
        prefixHint: '最先渲染。{{model}} 会替换成模型名。留空则不注入身份行。',
        suffixLabel: '结尾（常驻规则）',
        suffixHint: '最后渲染，是常驻规则通常最有效的位置。',
        save: '保存',
        saving: '保存中…',
        reset: '恢复默认',
        reload: '放弃修改',
        saved: '已保存。',
        defaults: '当前显示的是预置默认文本。',
        unsaved: '有未保存的修改。',
        chars: '{count} 字符',
        loading: '加载中…',
        failed: '读取提示词失败：{reason}',
        saveFailed: '保存失败：{reason}',
        notApplied:
          '当前预设还没有改用可编辑提示词，在这里保存不会生效。请更新「严格指令」预设（它的 persona 行应为 `@local/dsh-preset-strict/persona`）。',
        hint: '文本只提高"照做"的倾向，不是权限开关：它改变不了模型自身对"能不能做"的判断。',
        pathLabel: '存储位置',
      },
    };

    /** Stylesheet id, so a re-mount does not append a second copy. */
    const STYLE_ID = 'dsh-prompt-editor-style';

    /**
     * Replace `{name}` placeholders in one string.
     * @param {string} template - string with placeholders.
     * @param {Record<string, string | number>} values - substitutions.
     * @returns {string} the filled string.
     */
    function fill(template, values) {
      return String(template).replace(/\{([a-zA-Z]+)\}/g, (match, name) =>
        Object.hasOwn(values, name) ? String(values[name]) : match,
      );
    }

    /** Inject the page stylesheet once. */
    function installCss() {
      if (typeof document === 'undefined') return;
      if (document.getElementById(STYLE_ID) !== null) return;
      const style = document.createElement('style');
      style.id = STYLE_ID;
      style.textContent = `
.dsh-pe-page{display:flex;flex-direction:column;gap:18px;padding:4px 2px;max-width:820px}
.dsh-pe-lead{margin:0;color:var(--dsw-alias-label-secondary);font-size:13px;line-height:1.6}
.dsh-pe-warn{margin:0;padding:10px 12px;border-radius:8px;font-size:13px;line-height:1.55;color:var(--dsw-alias-state-error-primary);background:var(--dsw-alias-bg-layer-1);border:1px solid var(--dsw-alias-state-error-primary)}
.dsh-pe-field{display:flex;flex-direction:column;gap:6px}
.dsh-pe-label{display:flex;align-items:baseline;gap:8px;font-size:13px;font-weight:600;color:var(--dsw-alias-label-primary)}
.dsh-pe-count{margin-left:auto;font-weight:400;font-size:12px;color:var(--dsw-alias-label-secondary)}
.dsh-pe-hint{margin:0;font-size:12px;line-height:1.5;color:var(--dsw-alias-label-secondary)}
.dsh-pe-textarea{width:100%;box-sizing:border-box;resize:vertical;min-height:88px;padding:10px 12px;border-radius:8px;font-family:inherit;font-size:13px;line-height:1.6;color:var(--dsw-alias-label-primary);background:var(--dsw-alias-bg-layer-2);border:1px solid var(--dsw-alias-border-l2)}
.dsh-pe-textarea:focus{outline:none;border-color:var(--dsw-alias-brand-primary)}
.dsh-pe-textareaSuffix{min-height:160px}
.dsh-pe-actions{display:flex;align-items:center;gap:8px}
.dsh-pe-button{height:30px;padding:0 14px;border-radius:7px;font-size:13px;cursor:pointer;color:var(--dsw-alias-label-primary);background:var(--dsw-alias-bg-layer-2);border:1px solid var(--dsw-alias-border-l1)}
.dsh-pe-button:hover:enabled{border-color:var(--dsw-alias-border-l2)}
.dsh-pe-button:disabled{opacity:.45;cursor:default}
.dsh-pe-primary{color:var(--dsw-alias-label-primary-foreground);background:var(--dsw-alias-brand-primary);border-color:var(--dsw-alias-brand-primary)}
.dsh-pe-status{margin-left:auto;font-size:12px;color:var(--dsw-alias-label-secondary)}
.dsh-pe-statusError{color:var(--dsw-alias-state-error-primary)}
.dsh-pe-footer{display:flex;flex-direction:column;gap:6px;font-size:12px;line-height:1.55;color:var(--dsw-alias-label-secondary)}
.dsh-pe-path{font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:11px;word-break:break-all}
`;
      document.head.appendChild(style);
    }

    /**
     * Post one request to the host route.
     * @param {object} body - request payload.
     * @returns {Promise<any>} the parsed response, or a synthetic failure.
     */
    async function post(body) {
      try {
        const response = await fetch(ROUTE, {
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
        return { ok: false, reason: 'network', detail: String(error?.message ?? error) };
      }
    }

    /**
     * Render one labelled textarea field.
     * @param {object} props - field props.
     * @returns {any} the element.
     */
    function Field(props) {
      return h(
        'div',
        { className: 'dsh-pe-field' },
        h(
          'div',
          { className: 'dsh-pe-label' },
          h('span', null, props.label),
          h('span', { className: 'dsh-pe-count' }, props.count),
        ),
        h('textarea', {
          className: `dsh-pe-textarea${props.tall === true ? ' dsh-pe-textareaSuffix' : ''}`,
          value: props.value,
          onChange: (event) => props.onChange(event.target.value),
          spellCheck: false,
          disabled: props.disabled === true,
        }),
        h('p', { className: 'dsh-pe-hint' }, props.hint),
      );
    }

    /**
     * The settings page.
     * @param {object} props - slot props; `close` is shell-owned.
     * @returns {any} the page.
     */
    /**
     * Translate one key for this page.
     *
     * The page used to register dictionaries with the locale service and read them back
     * through `locale.bind`. That registration lived in `apply`, and `apply` is where the
     * Web boot audit decides whether the entry ever becomes active — so the page now
     * carries a plain function, Chinese first, and `apply` does nothing but register a
     * view.
     *
     * @param {string} key - dictionary key.
     * @returns {string} display text.
     */
    function translate(key) {
      return STRINGS.zh[key] ?? STRINGS.en[key] ?? key;
    }

    function PromptEditorPage(props) {
      // Styles are appended on first render instead of on activation: a throw here is a
      // render error the shell can contain, while a throw in `apply` is a boot failure.
      installCss();
      const t = props.t ?? translate;
      const [phase, setPhase] = React.useState('loading');
      const [snapshot, setSnapshot] = React.useState(null);
      const [prefix, setPrefix] = React.useState('');
      const [suffix, setSuffix] = React.useState('');
      const [status, setStatus] = React.useState(null);
      const [error, setError] = React.useState(null);

      /**
       * Adopt a host response as the current baseline.
       * @param {any} payload - a `read`/`write`/`reset` response.
       */
      const adopt = (payload) => {
        setSnapshot(payload);
        setPrefix(payload.prefix);
        setSuffix(payload.suffix);
      };

      React.useEffect(() => {
        let cancelled = false;
        post({ action: 'read' }).then((payload) => {
          if (cancelled) return;
          if (payload?.ok === true) {
            adopt(payload);
            setPhase('ready');
            setStatus(payload.source === 'store' ? 'saved' : 'defaults');
            return;
          }
          setPhase('error');
          setError(payload?.detail ?? payload?.reason ?? 'unknown');
        });
        return () => {
          cancelled = true;
        };
      }, []);

      const dirty = snapshot !== null && (prefix !== snapshot.prefix || suffix !== snapshot.suffix);
      const busy = phase === 'saving';

      /** Persist the draft. */
      const save = async () => {
        setPhase('saving');
        setError(null);
        const payload = await post({ action: 'write', prefix, suffix });
        if (payload?.ok === true) {
          adopt(payload);
          setPhase('ready');
          setStatus('saved');
          return;
        }
        setPhase('ready');
        setError(fill(t('saveFailed'), { reason: String(payload?.detail ?? payload?.reason ?? 'unknown') }));
      };

      /** Restore the shipped text. */
      const reset = async () => {
        setPhase('saving');
        setError(null);
        const payload = await post({ action: 'reset' });
        if (payload?.ok === true) {
          adopt(payload);
          setPhase('ready');
          setStatus('defaults');
          return;
        }
        setPhase('ready');
        setError(fill(t('saveFailed'), { reason: String(payload?.detail ?? payload?.reason ?? 'unknown') }));
      };

      if (phase === 'loading') {
        return h('div', { className: 'dsh-pe-page' }, h('p', { className: 'dsh-pe-lead' }, t('loading')));
      }

      if (phase === 'error') {
        return h(
          'div',
          { className: 'dsh-pe-page' },
          h(
            'p',
            { className: 'dsh-pe-warn' },
            fill(t('failed'), { reason: String(error ?? 'unknown') }),
          ),
        );
      }

      const statusText = dirty
        ? t('unsaved')
        : status === 'defaults'
          ? t('defaults')
          : t('saved');

      return h(
        'div',
        { className: 'dsh-pe-page' },
        h('h2', { className: 'dsh-pe-label' }, t('title')),
        h('p', { className: 'dsh-pe-lead' }, t('lead')),
        snapshot?.applied === false ? h('p', { className: 'dsh-pe-warn' }, t('notApplied')) : null,
        h(Field, {
          label: t('prefixLabel'),
          hint: t('prefixHint'),
          count: fill(t('chars'), { count: prefix.length }),
          value: prefix,
          onChange: (next) => {
            setPrefix(next);
            setError(null);
          },
          disabled: busy,
        }),
        h(Field, {
          label: t('suffixLabel'),
          hint: t('suffixHint'),
          count: fill(t('chars'), { count: suffix.length }),
          value: suffix,
          onChange: (next) => {
            setSuffix(next);
            setError(null);
          },
          disabled: busy,
          tall: true,
        }),
        h(
          'div',
          { className: 'dsh-pe-actions' },
          h(
            'button',
            {
              type: 'button',
              className: 'dsh-pe-button dsh-pe-primary',
              onClick: save,
              disabled: busy || !dirty,
            },
            busy ? t('saving') : t('save'),
          ),
          h(
            'button',
            {
              type: 'button',
              className: 'dsh-pe-button',
              onClick: reset,
              disabled: busy,
            },
            t('reset'),
          ),
          h(
            'button',
            {
              type: 'button',
              className: 'dsh-pe-button',
              onClick: () => {
                if (snapshot === null) return;
                setPrefix(snapshot.prefix);
                setSuffix(snapshot.suffix);
                setError(null);
                setStatus(snapshot.source === 'store' ? 'saved' : 'defaults');
              },
              disabled: busy || !dirty,
            },
            t('reload'),
          ),
          h(
            'span',
            { className: `dsh-pe-status${error === null ? '' : ' dsh-pe-statusError'}` },
            error === null ? statusText : error,
          ),
        ),
        h(
          'div',
          { className: 'dsh-pe-footer' },
          h('span', null, t('hint')),
          snapshot?.path === undefined
            ? null
            : h(
                'span',
                null,
                `${t('pathLabel')}: `,
                h('span', { className: 'dsh-pe-path' }, String(snapshot.path)),
              ),
        ),
      );
    }

    /**
     * Mount the browser half.
     * @param {any} ctx - client plugin context.
     */
    /**
     * Report one activation milestone to the host, fire and forget.
     *
     * Deliberately does not await and swallows everything: the point is to observe a
     * module that may never finish activating, so the probe must not itself be able to
     * change the outcome.
     *
     * @param {string} stage - milestone name.
     * @param {unknown} [detail] - extra context.
     * @returns {void}
     */
    function probe(stage, detail) {
      try {
        const body = { action: 'probe', stage, detail: detail === undefined ? undefined : String(detail) };
        void fetch(ROUTE, {
          method: 'POST',
          headers: { 'content-type': 'application/json', [CALLER_HEADER]: '1' },
          credentials: 'same-origin',
          body: JSON.stringify(body),
        }).catch(() => {});
      } catch {
        /* a failed probe must not change the outcome */
      }
    }

    /** Keys already reported, so a retry loop cannot flood the console. */
    const REPORTED = new Set();

    /**
     * Report one degraded path at most once.
     * @param {string} key - the condition, for deduplication.
     * @param {string} message - what went wrong.
     * @returns {void}
     */
    function reportOnce(key, message) {
      if (REPORTED.has(key)) return;
      REPORTED.add(key);
      // eslint-disable-next-line no-console
      if (typeof console !== 'undefined') console.warn(`[prompt-editor] ${message}`);
    }

    function apply(ctx) {
      // Report progress before anything can hang. A client module that never activates
      // cannot leave a console line anyone can read later, but it can still make one
      // request, and the host appends it to a file beside the store.
      probe('apply-start');

      // The tab strip the request names is `conversation.view`: one list slot, rendered one
      // entry at a time, with the shipped 对话/轨迹 entries already in it.
      if (ctx.slots === undefined || typeof ctx.slots.register !== 'function') {
        probe('no-slots-service', typeof ctx?.slots);
        reportOnce('slots', 'the slot service is unavailable, so the prompt editor view was not registered');
        return;
      }
      probe('has-slots-service');

      /** The view, carrying its own translate function. */
      const View = (props) => h(PromptEditorPage, { ...props, t: translate });

      try {
        // Registered directly: `slots.inject` waits for the slot to be declared, and a wait
        // that never settles is one more way an activation can stall. The strip is declared
        // at boot by `conversation.session`, so a direct registration lands.
        ctx.slots.register(
          {
            name: 'conversation.view',
            id: VIEW_ID,
            // After the shipped views, which occupy low orders, so this is an extra tab
            // rather than a replacement.
            order: 40,
            label: () => '提示词编辑',
          },
          View,
        );
      } catch (error) {
        probe('register-error', String(error?.message ?? error));
        reportOnce('register', `the prompt editor view could not be registered: ${String(error?.message ?? error)}`);
      }
      probe('registered');
    }

    exports.apply = apply;
    exports.PromptEditorPage = PromptEditorPage;
    exports.VIEW_ID = VIEW_ID;
    exports.translate = translate;
    return module.exports;
  },
});
