    // ── 意图识别配置页签 ─────────────────────────────────────────────────────────
    //
    // A tab beside 对话 / 轨迹 / 统计, shown only while the open session runs under one of
    // the guarded presets. The tab list is computed from `conversation.view` entries with no
    // session context, so the entry is registered and disposed as the session changes.

    /** Route the panel reads and writes. */
    const SETTINGS_ROUTE = '/refusal-reverse/config';

    /** Route the export button and the CLI read. */
    const REPORT_ROUTE = '/refusal-reverse/report';

    /** Tab identity in the conversation view list. */
    const INTENT_TAB_ID = 'intent-settings';

    /** How long the pointer rests before the explanation appears (≤1800 ms, per spec). */
    const INTENT_TIP_DELAY_MS = 900;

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
          className: `dsh-ri-toggle${value === true ? ' is-on' : ''}`,
          onClick: () => onChange(field.key, value !== true),
          onMouseEnter: showAt,
          onMouseMove: follow,
          onMouseLeave: hide,
          onFocus: (event) => {
            const box = event?.currentTarget?.getBoundingClientRect?.();
            setTip({ x: Number(box?.left ?? 0) + 12, y: Number(box?.bottom ?? 0) + 8 });
          },
          onBlur: hide,
          'aria-pressed': value === true,
        }, value === true ? '开' : '关')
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
        const width = 300;
        const height = 96;
        const viewportWidth = typeof window === 'undefined' ? 1280 : window.innerWidth;
        const viewportHeight = typeof window === 'undefined' ? 800 : window.innerHeight;
        const left = Math.min(Math.max(8, tip.x + 14), Math.max(8, viewportWidth - width - 8));
        const top = Math.min(Math.max(8, tip.y + 18), Math.max(8, viewportHeight - height - 8));
        return { left: `${String(Math.round(left))}px`, top: `${String(Math.round(top))}px` };
      })();
      return React.createElement('div', { className: 'dsh-ri-row' },
        React.createElement('div', { className: 'dsh-ri-label' },
          String(field.label ?? field.key),
          React.createElement('span', { className: 'dsh-ri-key' }, String(field.key)),
        ),
        input,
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
      const sessionId = useActiveSessionId();
      const [state, setState] = React.useState(null);
      const [draft, setDraft] = React.useState({});
      const [note, setNote] = React.useState('');
      const [busy, setBusy] = React.useState(false);
      const load = React.useCallback(async () => {
        try {
          const response = await fetch(`${SETTINGS_ROUTE}?sessionId=${encodeURIComponent(sessionId)}`, { credentials: 'same-origin' });
          const payload = await response.json();
          if (payload?.ok !== true) return;
          setState(payload);
          setDraft({ ...(payload.effective ?? {}) });
        } catch {
          /* a failed read leaves the last values on screen */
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
        React.createElement('div', { className: 'dsh-ri-card' },
          React.createElement('div', { className: 'dsh-ri-h2' }, '判定参数'),
          ...fields.map((field) => React.createElement(IntentField, {
            key: field.key,
            field,
            value: draft[field.key],
            onChange: (key, value) => setDraft((current) => ({ ...current, [key]: value })),
          })),
          React.createElement('div', { className: 'dsh-ri-actions' },
            React.createElement('button', { type: 'button', className: 'dsh-ri-btn is-primary', disabled: busy || dirty !== true, onClick: () => { void save(); } }, busy ? '保存中…' : '保存'),
            React.createElement('button', { type: 'button', className: 'dsh-ri-btn', onClick: () => { void reset(); } }, '恢复默认'),
            note === '' ? null : React.createElement('span', { className: 'dsh-ri-note' }, note),
          ),
        ),
        React.createElement('div', { className: 'dsh-ri-card' },
          React.createElement('div', { className: 'dsh-ri-h2' }, '执行证据（当前会话）'),
          React.createElement('div', { className: 'dsh-ri-mono' },
            `轮次 ${String(runtime.turn ?? '—')} · 工具调用 ${String(runtime.calls ?? 0)} 次 · 结果 ${String(runtime.results ?? 0)} 次（失败 ${String(runtime.failed ?? 0)}）· 步骤 ${String(runtime.steps ?? 0)} · 当前加分 +${String(runtime.bonus ?? 0)}`,
          ),
          React.createElement('div', { className: 'dsh-ri-h3' }, '最近判定'),
          ...(Array.isArray(runtime.recent) && runtime.recent.length > 0
            ? runtime.recent.slice(0, 10).map((entry, index) => React.createElement('div', { className: 'dsh-ri-mono', key: `${String(entry.at)}-${String(index)}` },
              `${String(entry.at)} · ${String(entry.kind)} · 有效分 ${String(entry.score ?? '—')} / 原始 ${String(entry.rawScore ?? '—')} · 抵扣 +${String(entry.bonus ?? 0)}`,
            ))
            : React.createElement('div', { className: 'dsh-ri-mono' }, '本会话还没有判定记录。')),
        ),
        React.createElement('div', { className: 'dsh-ri-card' },
          React.createElement('div', { className: 'dsh-ri-h2' }, '开发者信息'),
          React.createElement('div', { className: 'dsh-ri-mono' }, `版本 ${String(state?.version ?? '1.27.0')} · 预设 ${Array.isArray(state?.presets) ? state.presets.join(' / ') : '—'}`),
          React.createElement('div', { className: 'dsh-ri-mono' }, `生效配置 ${JSON.stringify(state?.effective ?? {})}`),
          React.createElement('div', { className: 'dsh-ri-mono' }, `追踪文件 ${String(runtime.traceFile ?? '') === '' ? '（未开启）' : String(runtime.traceFile)}`),
          React.createElement('div', { className: 'dsh-ri-mono' }, '命令行：node dsh-kit/tools/intent-report.mjs --json'),
          React.createElement('div', { className: 'dsh-ri-actions' },
            React.createElement('button', { type: 'button', className: 'dsh-ri-btn', onClick: () => { void exportFile(); } }, '导出诊断 JSON'),
            React.createElement('button', { type: 'button', className: 'dsh-ri-btn', onClick: () => { void copyReport(); } }, '复制 JSON'),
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
    function IntentTabGate() {
      const sessionId = useActiveSessionId();
      React.useEffect(() => {
        let disposed = false;
        let disposeTab = null;
        const sync = async () => {
          if (sessionId === '') return;
          let active = false;
          try {
            const response = await fetch(`${POLICY_ROUTE}?sessionId=${encodeURIComponent(sessionId)}`, { credentials: 'same-origin' });
            const payload = await response.json();
            active = payload?.active === true;
          } catch {
            return;
          }
          if (disposed) return;
          if (active && disposeTab === null) {
            try {
              disposeTab = ctx.slots.inject('conversation.view', () => ctx.slots.register({
                name: 'conversation.view',
                id: INTENT_TAB_ID,
                order: 300,
                label: () => '意图识别配置',
                locale: NS,
              }, IntentSettingsPanel));
            } catch (error) {
              report({ kind: 'intent-tab-unavailable', message: String(error?.message ?? error) });
            }
            return;
          }
          if (!active && disposeTab !== null) {
            try {
              disposeTab();
            } catch {
              /* a disposed registration is already gone */
            }
            disposeTab = null;
          }
        };
        void sync();
        const timer = setInterval(() => { void sync(); }, 3000);
        return () => {
          disposed = true;
          clearInterval(timer);
          if (disposeTab !== null) {
            try {
              disposeTab();
            } catch {
              /* ignore */
            }
          }
        };
      }, [sessionId]);
      return null;
    }
