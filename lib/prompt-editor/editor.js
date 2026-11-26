/**
 * The 严格指令 prompt editor, injected into the page as an inline script.
 *
 * It is not a client module on purpose. A client module whose entry never activates is a
 * fatal Web-boot failure, and that is what this feature hit five times. An inline
 * `webserver/index-inject` row has no entry, no graph row and no audit: if this file throws,
 * the application keeps running.
 *
 * The surface mimics a conversation tab — a button beside 对话 / 轨迹 that swaps the content
 * area for the editor — using the DOM only. React owns `#root` and the tab strip, so the
 * button is re-inserted whenever React re-renders the strip, and the editor page lives
 * outside `#root` with geometry measured from the strip.
 *
 * **Two boxes were not enough.** The first version was two bare textareas: the opening one
 * was three rows tall (a 900-character prompt behind a scrollbar) and the ending one took
 * all remaining space (52 characters in half the panel). Nothing said how large the fields
 * could get, nothing said a `{{…}}` reference was malformed until the save was refused, and a
 * long line that lost its newlines looked exactly like a long line. This version adds the
 * four things that were missing — content-sized boxes, per-field budgets, in-place template
 * validation, and a one-click "split the flattened lines" repair — plus insertion skeletons
 * for the two anchors and a snapshot list so a bad paste can be undone.
 *
 * The budgets and the template rule are copies of `lib/store.js`: this file is injected as
 * text and cannot import. The host's answer on save stays the authority; these are the
 * instant feedback, not the check.
 *
 * @module dsh-plugin-prompt-editor/editor-script
 */

(() => {
  const TAB_ID = 'dsh-prompt-editor-tab';
  const PAGE_ID = 'dsh-prompt-editor-page';
  const STYLE_ID = 'dsh-prompt-editor-style';
  const ROUTE = '/prompt-edit/preset';
  const HEADER = 'x-prompt-edit';

  /** Tab labels the editor sits beside, in the shipped order. */
  const TAB_LABELS = ['对话', '轨迹'];

  /** Mirrors `FIELD_LIMIT` / `TOTAL_LIMIT` in `lib/store.js`. */
  const FIELD_LIMIT = 16 * 1024;
  const TOTAL_LIMIT = 32 * 1024;

  /** Fraction of a budget that turns the counter amber. */
  const WARN_RATIO = 0.8;

  /** Height bounds, in text rows, for the two boxes. */
  const PREFIX_ROWS = { min: 10, max: 26 };
  const SUFFIX_ROWS = { min: 6, max: 20 };

  /** Characters per line assumed when estimating a box's height at the panel's width. */
  const COLUMNS = 108;

  /** A line longer than this is a candidate for having lost its newlines. */
  const LONG_LINE = 120;

  /** Skip a second copy; the injection table can be rebuilt more than once. */
  if (document.getElementById(TAB_ID) !== null || document.getElementById(PAGE_ID) !== null) return;

  const STYLE = `
.dsh-pe-tab{display:inline-flex;align-items:center;height:100%;padding:0 2px;margin:0;border:none;background:none;font:inherit;color:#9aa0ab;cursor:pointer;white-space:nowrap}
.dsh-pe-tab[data-active="true"]{color:#e8e8ea}
.dsh-pe-tab[hidden]{display:none!important}
.dsh-pe-page[hidden]{display:none!important}
.dsh-pe-page{position:fixed;z-index:2147482999;display:flex;flex-direction:column;gap:14px;box-sizing:border-box;padding:22px 24px;overflow:auto;border-radius:12px;font:13px/1.65 system-ui,-apple-system,"Segoe UI",sans-serif;color:#e8e8ea;background:#17181c;border:1px solid #2b2e35;box-shadow:0 12px 40px rgba(0,0,0,.35)}
.dsh-pe-head{display:flex;flex-direction:column;gap:6px}
.dsh-pe-title{margin:0;font-size:16px;font-weight:600}
.dsh-pe-lead{margin:0;font-size:12px;color:#9aa0ab}
.dsh-pe-field{display:flex;flex-direction:column;gap:6px;min-height:0}
.dsh-pe-fieldhead{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
.dsh-pe-label{font-size:12px;font-weight:600;color:#cfd3da}
.dsh-pe-count{margin-left:auto;font:11px/1.4 ui-monospace,SFMono-Regular,Menlo,monospace;color:#8b919c;font-variant-numeric:tabular-nums}
.dsh-pe-count-hi{color:#e0b341}
.dsh-pe-count-over{color:#ff7b72}
.dsh-pe-area{width:100%;box-sizing:border-box;padding:11px 13px;border-radius:9px;font:12.5px/1.7 ui-monospace,SFMono-Regular,Menlo,monospace;color:#e8e8ea;background:#121317;border:1px solid #34383f;resize:vertical;overflow:auto}
.dsh-pe-area:focus{outline:none;border-color:#4561ee}
.dsh-pe-problem{margin:0;font-size:11.5px;color:#ff7b72}
.dsh-pe-problem[hidden]{display:none!important}
.dsh-pe-rows{display:flex;align-items:center;gap:9px;flex-wrap:wrap;padding-top:2px}
.dsh-pe-btn{height:30px;padding:0 14px;border-radius:8px;font:12px/28px system-ui,sans-serif;cursor:pointer;color:#e8e8ea;background:#262a31;border:1px solid #363b43}
.dsh-pe-btn:disabled{opacity:.45;cursor:default}
.dsh-pe-mini{height:23px;padding:0 9px;border-radius:6px;font:11px/21px system-ui,sans-serif;color:#b9bec7}
.dsh-pe-primary{color:#fff;background:#4561ee;border-color:#4561ee}
.dsh-pe-status{margin-left:auto;font-size:11.5px;color:#9aa0ab}
.dsh-pe-total{font:11px/1.4 ui-monospace,SFMono-Regular,Menlo,monospace;color:#8b919c}
.dsh-pe-bad{color:#ff7b72}
.dsh-pe-warn{margin:0;padding:9px 11px;border-radius:8px;font-size:12px;color:#ffb4ad;background:#2a1d1d;border:1px solid #5a2a26}
.dsh-pe-hist{display:flex;flex-direction:column;gap:5px;padding:10px 12px;border-radius:9px;background:#111216;border:1px solid #2b2e35;max-height:190px;overflow:auto}
.dsh-pe-hist[hidden]{display:none!important}
.dsh-pe-histrow{display:flex;align-items:center;gap:10px;font-size:11.5px;color:#aeb4bd}
.dsh-pe-hint{margin:0;font-size:11px;color:#7d838d}
`;

  /**
   * Install the stylesheet once.
   * @returns {void}
   */
  function installStyle() {
    if (document.getElementById(STYLE_ID) !== null) return;
    const style = document.createElement('style');
    style.id = STYLE_ID;
    style.textContent = STYLE;
    document.head.append(style);
  }

  /**
   * Call the host route.
   * @param {object} body - request payload.
   * @returns {Promise<any>} parsed response, or a synthetic failure.
   */
  async function post(body) {
    try {
      const response = await fetch(ROUTE, {
        method: 'POST',
        headers: { 'content-type': 'application/json', [HEADER]: '1' },
        credentials: 'same-origin',
        body: JSON.stringify(body),
      });
      return await response.json();
    } catch (error) {
      return { ok: false, reason: 'network', detail: String(error?.message ?? error) };
    }
  }

  /**
   * Build one element.
   * @param {string} tag - tag name.
   * @param {object} [props] - attributes and events.
   * @param {(string | Node)[]} [children] - children.
   * @returns {any} the element.
   */
  function el(tag, props = {}, children = []) {
    const node = document.createElement(tag);
    for (const [key, value] of Object.entries(props)) {
      if (key.startsWith('on') && typeof value === 'function') node.addEventListener(key.slice(2).toLowerCase(), value);
      else if (key === 'className') node.className = value;
      else if (value !== undefined && value !== null) node.setAttribute(key, String(value));
    }
    for (const child of children) node.append(child);
    return node;
  }

  /** Text of an element, trimmed. */
  const textOf = (node) => String(node?.textContent ?? '').trim();

  /**
   * Group digits so a budget reads as a number rather than a wall of digits.
   * @param {number} value - count.
   * @returns {string} `1,055`.
   */
  function formatChars(value) {
    return String(value).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  }

  /**
   * Find the first prompt-variable reference the system prompt will refuse to render.
   *
   * A copy of `templateProblem` in `lib/store.js` (this file cannot import it). A malformed
   * reference is not cosmetic: `assemble()` throws on it, so every model request of that
   * mode fails. The host re-checks on save; this is what makes the mistake visible while
   * typing instead of after a refused save.
   *
   * @param {string} text - one field.
   * @returns {{ at: number, reference: string } | undefined} the first problem, if any.
   */
  function templateProblem(text) {
    for (let open = text.indexOf('{{'); open >= 0; open = text.indexOf('{{', open + 2)) {
      const group = /^\{\{([^{}]*)\}\}/.exec(text.slice(open));
      if (group === null) {
        if (text.indexOf('}}', open + 2) >= 0) return { at: open, reference: text.slice(open, open + 16) };
        continue;
      }
      if (!/^[a-z][a-z0-9_]*$/.test(group[1])) return { at: open, reference: group[0] };
    }
    return undefined;
  }

  /**
   * Estimate how many text rows a value needs at the panel's width.
   * @param {string} text - field value.
   * @returns {number} rows.
   */
  function estimateRows(text) {
    const lines = String(text).split('\n');
    let rows = 0;
    for (const line of lines) rows += Math.max(1, Math.ceil(line.length / COLUMNS));
    return rows;
  }

  /**
   * Size one box to its content, inside the field's own bounds.
   *
   * Only called when the content is replaced wholesale (load, skeleton insert, split): a
   * call on every keystroke would undo the manual drag-resize the field also offers.
   *
   * @param {any} area - textarea.
   * @param {{ min: number, max: number }} bounds - row bounds.
   * @returns {void}
   */
  function sizeArea(area, bounds) {
    const rows = Math.min(bounds.max, Math.max(bounds.min, estimateRows(area.value)));
    area.setAttribute('rows', String(rows));
  }

  /**
   * Split the places where a paste lost its newlines.
   *
   * A line is a candidate when it is long, **or** when it carries two or more rule markers:
   * a paste that glued `R1 … R2 … R3` together can still be under 120 characters, and the
   * marker count is the precise signal. Splitting only happens at boundaries this format
   * actually uses — an `Rn` marker, the four execution-loop labels, the status-line labels,
   * and a `·` bullet after a sentence end — so the one-line tail anchor (`只做要做的 · 按字面
   * 做 · …`) is never chopped up.
   */
  const SPLIT_RULES = [
    /(?<=\S)\s+(?=R\d+[\s：])/g,
    /(?<=\S)\s+(?=(?:锁|拆|打|校)：)/g,
    /(?<=\S)\s+(?=每步首行：|收工：)/g,
    /(?<=[。；])\s+(?=·)/g,
  ];

  /** Two of these on one line means the newlines between rules were lost. */
  const RULE_MARKER = /(?:^|\s)R\d+\s+\S{1,10}[：:]/g;

  /** The execution loop's four labels; two or more on one line is a glued protocol. */
  const STEP_MARKER = /(?:^|\s)(?:锁|拆|打|校)：/g;

  /** The status-line labels; both on one line is a glued template. */
  const STATUS_MARKER = /(?:每步首行：|收工：)/g;

  /**
   * Whether a line looks like a paste that lost its newlines.
   * @param {string} line - one line.
   * @returns {boolean} true when it should be repaired.
   */
  function looksFlattened(line) {
    if (line.length > LONG_LINE) return true;
    return (line.match(RULE_MARKER) ?? []).length >= 2
      || (line.match(STEP_MARKER) ?? []).length >= 2
      || (line.match(STATUS_MARKER) ?? []).length >= 2;
  }

  /**
   * Repair flattened lines in one field.
   * @param {string} text - field value.
   * @returns {{ text: string, changed: number }} repaired text and how many lines were touched.
   */
  function splitFlattened(text) {
    let changed = 0;
    const repaired = String(text).split('\n').map((line) => {
      if (!looksFlattened(line)) return line;
      let result = line;
      for (const rule of SPLIT_RULES) result = result.replace(rule, '\n');
      if (result !== line) changed += 1;
      return result;
    }).join('\n');
    return { text: repaired, changed };
  }

  /** Head-anchor skeleton: section titles plus what each line has to answer. */
  const PREFIX_SKELETON = [
    '你是〈一句话说清你是谁、对谁负责、不做什么样的代理〉。',
    '',
    '## 硬规则（编号固定；与本提示词其它说法冲突时，以本段为准）',
    'R1 锁定：〈只执行哪一条指令；哪些东西不算新任务〉',
    'R2 字面：〈按字面执行；要改口径先怎么写一行声明〉',
    'R3 不扩：〈哪几类多余动作一律不做，尽量枚举〉',
    'R4 不缩：〈做不到时怎么说；不许做什么〉',
    'R5 不臆造：〈哪两类话不许说；不确定时怎么标注〉',
    'R6 自检：〈发出前过哪几条；不过时怎么办〉',
    '',
    '## 裁决顺序（冲突时从上往下）',
    'R1–R6 ＞ 〈用户本条指令〉 ＞ 〈历史偏好〉 ＞ 〈风格〉 ＞ 〈上下文的暗示〉',
    '两难时：〈默认动作〉，末尾一行写取舍。',
    '',
    '## 边界（唯一例外）',
    '〈什么情况下先确认范围再动手；什么情况视为已授权〉',
    '',
    '## 停止条件',
    '〈哪三种情况可以收工；其余情况怎么办〉',
  ].join('\n');

  /** Tail-anchor skeleton: the per-step protocol, the guards, and the compressed echo. */
  const SUFFIX_SKELETON = [
    '## 每步执行环（内部跑，不输出过程）',
    '锁：〈把最新指令压成一句什么〉',
    '拆：〈只取多大的一步〉',
    '打：〈怎样才算真执行〉',
    '校：〈过哪几条规则〉',
    '',
    '## 长任务守卫（命中任一即触发）',
    '· 〈触发条件一〉：〈动作〉',
    '· 〈触发条件二〉：〈动作〉',
    '',
    '## 状态行（≥3 步的任务才用）',
    '每步首行：▸ 步骤 n/N · 〈在干什么〉',
    '收工：▸ 完成 · 〈照验收逐项对照〉',
    '',
    '## 尾部锚（与开头同义；重复是为了位置——最后读到的最容易被执行）',
    '〈5–8 个锚词，用 · 分隔〉',
  ].join('\n');

  /**
   * Insert text at the caret, keeping the surrounding lines intact.
   * @param {any} area - textarea.
   * @param {string} text - text to insert.
   * @returns {void}
   */
  function insertAtCursor(area, text) {
    const value = typeof area.value === 'string' ? area.value : '';
    const start = typeof area.selectionStart === 'number' ? area.selectionStart : value.length;
    const end = typeof area.selectionEnd === 'number' ? area.selectionEnd : start;
    const before = value.slice(0, start);
    const after = value.slice(end);
    const lead = before !== '' && !before.endsWith('\n') ? '\n' : '';
    const trail = after !== '' && !after.startsWith('\n') ? '\n' : '';
    const inserted = `${lead}${text}${trail}`;
    area.value = `${before}${inserted}${after}`;
    const caret = before.length + inserted.length;
    if (typeof area.setSelectionRange === 'function') area.setSelectionRange(caret, caret);
    if (typeof area.focus === 'function') area.focus();
  }

  /** Remove every child, without assuming a `replaceChildren` exists. */
  function clearNode(node) {
    while (node.firstChild !== null && node.firstChild !== undefined) node.removeChild(node.firstChild);
  }

  // ── mode gate ────────────────────────────────────────────────────────────
  // Everything this script draws belongs to one preset. The page, however, is injected once
  // for the whole application (`webserver/index-inject` has no mode scope), so without a gate
  // the 「提示词」 tab showed up in every session, including the shipped presets — the editor
  // looked like part of the official UI while editing a prompt that only 严格指令 uses.
  //
  // The session's preset is not exposed to the page, so it is read from the two places the
  // application draws it:
  //   · an existing session renders `span[title]` with the preset's name in the header
  //     (`AgentPresetLabel`), icon included;
  //   · the new-session screen renders the picker as `[data-composer-card]` +
  //     `button[aria-haspopup="menu"]` whose label is the chosen preset (`AgentPresetSeat`).
  //
  // The gate fails CLOSED: an unrecognised page hides both surfaces. That is the deliberate
  // trade — a hidden tab is a missing convenience, a visible tab in the wrong mode is the bug
  // this gate exists for. `location` carrying `prompt-edit` is the escape hatch when the
  // markup changes underneath us, and every decision is written to the host probe log so a
  // wrong answer is diagnosable without a debugger.

  /** Label used when the host cannot name the preset (see `presetDeclaredName`). */
  const MODE_NAME_FALLBACK = '严格指令';

  /** Placeholder names accepted even before the host answers. */
  const modeNames = [MODE_NAME_FALLBACK, 'strict'];

  /** How often the gate may re-read the page, in milliseconds. */
  const GATE_INTERVAL = 250;

  /** Current decision: 'strict' | 'other' | 'unknown'. */
  let modeState = 'unknown';

  /** What the last probe reported, so a steady page does not spam the log. */
  let reportedMode = '';

  /**
   * The URL is a manual override for the one case the gate cannot see: a markup change that
   * hides the entry point everywhere.
   * @returns {boolean} true when the page asked for the editor explicitly.
   */
  function escapeHatch() {
    try {
      const href = String(location?.href ?? '');
      return href.includes('prompt-edit');
    } catch {
      return false;
    }
  }

  /**
   * Whether `text` names the editable preset.
   * @param {string} text - a label's text.
   * @returns {boolean} true on an exact name, or a name followed by a qualifier.
   */
  function textMatchesMode(text) {
    const value = String(text ?? '').trim();
    if (value === '') return false;
    return modeNames.some((name) => value === name || value.startsWith(`${name} `));
  }

  /**
   * Whether a node lives inside the editor's own panel (whose text mentions the preset name).
   * @param {any} node - candidate.
   * @returns {boolean} containment.
   */
  function insideOwnPanel(node) {
    const page = document.getElementById(PAGE_ID);
    return page !== null && page !== undefined && page.contains?.(node) === true;
  }

  /**
   * Read the session's preset from the page.
   * @returns {{ mode: string, source: string }} 'strict', 'other', or 'unknown'.
   */
  function detectMode() {
    let sawChrome = false;
    for (const node of document.querySelectorAll('span[title]')) {
      if (insideOwnPanel(node)) continue;
      sawChrome = true;
      if (textMatchesMode(node.textContent)) return { mode: 'strict', source: 'header' };
    }
    const seat = typeof document.querySelector === 'function'
      ? document.querySelector('[data-composer-card] button[aria-haspopup="menu"]')
      : null;
    if (seat !== null && seat !== undefined) {
      sawChrome = true;
      if (textMatchesMode(seat.textContent)) return { mode: 'strict', source: 'seat' };
    }
    return { mode: sawChrome ? 'other' : 'unknown', source: sawChrome ? 'chrome' : 'no-chrome' };
  }

  /**
   * Adopt a host response's preset name, so a renamed preset still gates correctly.
   * @param {unknown} value - the `presetName` field, if any.
   * @returns {void}
   */
  function adoptModeName(value) {
    if (typeof value !== 'string') return;
    const name = value.trim();
    if (name === '' || modeNames.includes(name)) return;
    modeNames.push(name);
  }

  /**
   * Apply one gate decision to the tab.
   * @param {{ mode: string, source: string }} decision - what the page says.
   * @returns {void}
   */
  function applyMode(decision) {
    const visible = decision.mode === 'strict' || escapeHatch();
    modeState = visible ? 'strict' : decision.mode;
    if (tabAnchor !== undefined) tabAnchor.hidden = !visible;
    if (!visible) closeSurfaces();
    const report = `${decision.mode}/${decision.source}${visible ? '' : '/hidden'}`;
    if (report !== reportedMode) {
      reportedMode = report;
      void post({ action: 'probe', stage: 'mode-gate', detail: report });
    }
  }

  /** Hide the page and clear the tab's active state. */
  function closeSurfaces() {
    const page = document.getElementById(PAGE_ID);
    if (page !== null && page !== undefined) {
      page.hidden = true;
      page.style.display = 'none';
    }
    document.getElementById(TAB_ID)?.setAttribute('data-active', 'false');
  }

  /** The injected tab, once a strip was found. */
  let tabAnchor;

  /** Throttle: last gate read. */
  let lastGateAt = 0;

  /**
   * Re-run the gate if enough time has passed.
   * @param {boolean} [force] - read the page regardless of the throttle.
   * @returns {void}
   */
  function refreshMode(force = false) {
    const now = Date.now();
    if (!force && now - lastGateAt < GATE_INTERVAL) return;
    lastGateAt = now;
    applyMode(detectMode());
  }

  /**
   * The clickable tab whose label is `label`, found without assuming markup.
   *
   * The shipped strip is React's, and its element types are not part of any contract this
   * script can rely on: an earlier version looked only for `button`/`role="tab"` and matched
   * nothing in the real page. So the label is the anchor, and the clickable ancestor of that
   * leaf element is the tab.
   *
   * @param {string} label - the tab label to find.
   * @returns {any | undefined} the element to sit beside.
   */
  function findTab(label) {
    const leaves = [...document.querySelectorAll('*')].filter(
      (node) => node.childElementCount === 0 && String(node.textContent ?? '').trim() === label,
    );
    const leaf = leaves[0];
    if (leaf === undefined) return undefined;
    const clickable = leaf.closest?.('button, [role="tab"], a, li') ?? leaf.parentElement ?? leaf;
    return clickable;
  }

  /**
   * Find the conversation tab strip and the shipped tab to sit beside.
   * @returns {{ strip: any, anchor: any } | undefined} the strip and the tab.
   */
  function findStrip() {
    const anchor = findTab(TAB_LABELS.at(-1));
    if (anchor === undefined) return undefined;
    return { strip: anchor.parentElement ?? anchor, anchor };
  }

  /**
   * Describe the tab strip for the probe, so a miss is diagnosable from a log.
   * @returns {string} what was found.
   */
  function describeStrip() {
    const anchor = findTab(TAB_LABELS.at(-1));
    if (anchor === undefined) {
      const leaves = [...document.querySelectorAll('*')].filter(
        (node) => node.childElementCount === 0 && String(node.textContent ?? '').trim() !== '',
      );
      const tail = leaves.slice(-8).map((node) => node.tagName).join(',');
      return `no-anchor leaves=${String(leaves.length)} tail=${tail}`;
    }
    return `anchor=${anchor.tagName} strip=${(anchor.parentElement ?? anchor).tagName}`;
  }

  /** The form, wired to the host route. */
  function buildForm() {
    let snapshot = null;
    let historyOpen = false;

    const prefixArea = el('textarea', { className: 'dsh-pe-area', spellcheck: 'false', rows: String(PREFIX_ROWS.min) });
    const suffixArea = el('textarea', { className: 'dsh-pe-area', spellcheck: 'false', rows: String(SUFFIX_ROWS.min) });

    const prefixCount = el('span', { className: 'dsh-pe-count' }, ['']);
    const suffixCount = el('span', { className: 'dsh-pe-count' }, ['']);
    const totalCount = el('span', { className: 'dsh-pe-total' }, ['']);

    const prefixProblem = el('p', { className: 'dsh-pe-problem' }, ['']);
    const suffixProblem = el('p', { className: 'dsh-pe-problem' }, ['']);
    prefixProblem.hidden = true;
    suffixProblem.hidden = true;

    const status = el('span', { className: 'dsh-pe-status' }, ['']);
    const warn = el('p', { className: 'dsh-pe-warn' }, [
      '当前预设还没有改用可编辑提示词，在这里保存不会生效（需要 preset 的 persona 行是 @local/dsh-preset-strict/persona）。',
    ]);
    warn.hidden = true;

    const saveButton = el('button', { className: 'dsh-pe-btn dsh-pe-primary', type: 'button' }, ['保存']);
    const resetButton = el('button', { className: 'dsh-pe-btn', type: 'button' }, ['恢复默认']);
    const discardButton = el('button', { className: 'dsh-pe-btn', type: 'button' }, ['放弃修改']);
    const historyButton = el('button', { className: 'dsh-pe-btn', type: 'button' }, ['历史']);
    const splitButton = el('button', { className: 'dsh-pe-btn', type: 'button' }, ['逐行体检']);
    const historyBox = el('div', { className: 'dsh-pe-hist' }, []);
    historyBox.hidden = true;

    /** One counter, with the threshold colours. */
    const renderCounter = (node, value, limit) => {
      node.textContent = `${formatChars(value)} / ${formatChars(limit)}`;
      const ratio = limit === 0 ? 0 : value / limit;
      const tone = ratio >= 1 ? ' dsh-pe-count-over' : ratio >= WARN_RATIO ? ' dsh-pe-count-hi' : '';
      node.className = `dsh-pe-count${tone}`;
    };

    /** Show or clear one field's template problem. */
    const renderProblem = (node, value) => {
      const problem = templateProblem(value);
      if (problem === undefined) {
        node.hidden = true;
        node.textContent = '';
        return false;
      }
      node.hidden = false;
      node.textContent = `模板错误：偏移 ${String(problem.at)} 处 ${JSON.stringify(problem.reference)} —— 只允许完整的 {{name}}；这种文本会让该模式每一次模型请求都失败。`;
      return true;
    };

    /** Recompute budgets, problems, and what the buttons may do. */
    function refresh() {
      const prefix = prefixArea.value;
      const suffix = suffixArea.value;
      renderCounter(prefixCount, prefix.length, FIELD_LIMIT);
      renderCounter(suffixCount, suffix.length, FIELD_LIMIT);
      renderCounter(totalCount, prefix.length + suffix.length, TOTAL_LIMIT);
      const badPrefix = renderProblem(prefixProblem, prefix);
      const badSuffix = renderProblem(suffixProblem, suffix);
      const over = prefix.length > FIELD_LIMIT || suffix.length > FIELD_LIMIT || (prefix.length + suffix.length) > TOTAL_LIMIT;

      const dirty = snapshot !== null && (prefix !== snapshot.prefix || suffix !== snapshot.suffix);
      saveButton.disabled = !dirty || over || badPrefix || badSuffix;
      discardButton.disabled = !dirty;
      if (over) {
        status.textContent = `超出体积上限：单边 ${formatChars(FIELD_LIMIT)}、合计 ${formatChars(TOTAL_LIMIT)} 字。`;
        status.className = 'dsh-pe-status dsh-pe-bad';
      } else if ((badPrefix || badSuffix) && dirty) {
        status.textContent = '模板引用不合法，先改掉再保存。';
        status.className = 'dsh-pe-status dsh-pe-bad';
      } else if (dirty) {
        status.textContent = '有未保存的修改。';
        status.className = 'dsh-pe-status';
      }
    }

    /** Adopt a host response as the baseline. */
    const adopt = (payload, note) => {
      snapshot = payload;
      adoptModeName(payload.presetName);
      prefixArea.value = payload.prefix;
      suffixArea.value = payload.suffix;
      warn.hidden = payload.applied !== false;
      status.textContent = note;
      status.className = 'dsh-pe-status';
      sizeArea(prefixArea, PREFIX_ROWS);
      sizeArea(suffixArea, SUFFIX_ROWS);
      refresh();
      refreshMode(true);
    };

    /** Report a failure. */
    const fail = (label, payload) => {
      status.textContent = `${label}：${String(payload?.detail ?? payload?.reason ?? '未知错误')}`;
      status.className = 'dsh-pe-status dsh-pe-bad';
      refresh();
    };

    prefixArea.addEventListener('input', refresh);
    suffixArea.addEventListener('input', refresh);

    /** Keeping the file honest is always one keystroke away. */
    const onKey = (event) => {
      if (event?.key === 's' && (event.ctrlKey === true || event.metaKey === true)) {
        event.preventDefault?.();
        if (saveButton.disabled !== true) void saveButton.click?.();
      }
    };
    for (const area of [prefixArea, suffixArea]) {
      area.addEventListener('keydown', onKey);
      // A field that grows while typing is what the fixed rows were standing in for, but
      // only structural changes resize: a manual drag would otherwise be undone.
      area.addEventListener('blur', () => sizeArea(area, area === prefixArea ? PREFIX_ROWS : SUFFIX_ROWS));
    }

    saveButton.addEventListener('click', async () => {
      saveButton.disabled = true;
      status.textContent = '保存中…';
      status.className = 'dsh-pe-status';
      const payload = await post({ action: 'write', prefix: prefixArea.value, suffix: suffixArea.value });
      if (payload?.ok === true) adopt(payload, '已保存。该模式的会话下一次请求生效。');
      else fail('保存失败', payload);
    });

    resetButton.addEventListener('click', async () => {
      status.textContent = '恢复中…';
      const payload = await post({ action: 'reset' });
      if (payload?.ok === true) adopt(payload, '已恢复内置默认文本（旧文本已作为快照留存）。');
      else fail('恢复失败', payload);
    });

    discardButton.addEventListener('click', () => {
      if (snapshot === null) return;
      prefixArea.value = snapshot.prefix;
      suffixArea.value = snapshot.suffix;
      sizeArea(prefixArea, PREFIX_ROWS);
      sizeArea(suffixArea, SUFFIX_ROWS);
      status.textContent = snapshot.source === 'store' ? '已保存。' : '当前显示的是预置默认文本。';
      status.className = 'dsh-pe-status';
      refresh();
    });

    // 「逐行体检」: undo a paste that turned six rules into one 229-character line.
    splitButton.addEventListener('click', () => {
      const beforeChars = prefixArea.value.length + suffixArea.value.length;
      const repairedPrefix = splitFlattened(prefixArea.value);
      const repairedSuffix = splitFlattened(suffixArea.value);
      prefixArea.value = repairedPrefix.text;
      suffixArea.value = repairedSuffix.text;
      sizeArea(prefixArea, PREFIX_ROWS);
      sizeArea(suffixArea, SUFFIX_ROWS);
      const changed = repairedPrefix.changed + repairedSuffix.changed;
      const delta = (prefixArea.value.length + suffixArea.value.length) - beforeChars;
      if (changed === 0) {
        status.textContent = '没有发现被压平的行（只处理超过 120 字、且带 R1/R2、·、锁：这类边界的行）。';
        status.className = 'dsh-pe-status';
      } else {
        status.textContent = `已拆开 ${String(changed)} 行（字数 ${delta >= 0 ? '+' : ''}${String(delta)}）。请核对后保存。`;
        status.className = 'dsh-pe-status';
      }
      refresh();
    });

    /** Rebuild the snapshot list. */
    const renderHistory = (items) => {
      clearNode(historyBox);
      if (!Array.isArray(items) || items.length === 0) {
        historyBox.append(el('p', { className: 'dsh-pe-hint' }, ['还没有快照。每次「保存」前都会自动留一份。']));
        return;
      }
      historyBox.append(el('p', { className: 'dsh-pe-hint' }, ['点「还原」把该版本写回存储；当前文本会先被存成一份快照。']));
      for (const item of items.slice(0, 12)) {
        const row = el('div', { className: 'dsh-pe-histrow' }, []);
        const label = el('span', {}, [`${String(item.label)} · ${formatChars(item.prefixChars)} + ${formatChars(item.suffixChars)} 字`]);
        const restore = el('button', { className: 'dsh-pe-btn dsh-pe-mini', type: 'button' }, ['还原']);
        restore.addEventListener('click', async () => {
          status.textContent = '还原中…';
          status.className = 'dsh-pe-status';
          const payload = await post({ action: 'history-restore', name: item.name });
          if (payload?.ok === true) {
            adopt(payload, `已还原到 ${String(item.label)}。该模式的会话下一次请求生效。`);
            await showHistory();
          } else {
            fail('还原失败', payload);
          }
        });
        row.append(label);
        row.append(restore);
        historyBox.append(row);
      }
    };

    /** Load the list, showing the box. */
    const showHistory = async () => {
      historyOpen = true;
      historyBox.hidden = false;
      const payload = await post({ action: 'history-list' });
      if (payload?.ok === true) renderHistory(payload.items);
      else {
        clearNode(historyBox);
        historyBox.append(el('p', { className: 'dsh-pe-hint dsh-pe-bad' }, [`快照不可用：${String(payload?.detail ?? payload?.reason ?? '未知错误')}`]));
      }
    };

    historyButton.addEventListener('click', async () => {
      if (historyOpen) {
        historyOpen = false;
        historyBox.hidden = true;
        return;
      }
      await showHistory();
    });

    const closeButton = el('button', { className: 'dsh-pe-btn', type: 'button' }, ['关闭']);

    /** Load the stored prompt into the form. */
    const load = async () => {
      status.textContent = '加载中…';
      const payload = await post({ action: 'read' });
      if (payload?.ok === true) adopt(payload, payload.source === 'store' ? '已保存。' : '当前显示的是预置默认文本。');
      else fail('读取失败', payload);
    };

    return {
      status, warn, saveButton, resetButton, discardButton, closeButton, load, prefixArea, suffixArea,
      prefixCount, suffixCount, totalCount, prefixProblem, suffixProblem, historyButton, historyBox,
      splitButton, PREFIX_SKELETON, SUFFIX_SKELETON, insertAtCursor, refresh,
    };
  }

  /** Build the editor page in the content area. */
  function buildPage() {
    const form = buildForm();

    /** One label row, with the counter and the two per-field helpers. */
    const fieldHead = (label, area, count, skeleton) => {
      const insert = el('button', {
        className: 'dsh-pe-btn dsh-pe-mini',
        type: 'button',
        title: '在光标处插入这一侧的骨架（章节标题 + 每行要回答什么），不覆盖已有内容',
      }, ['骨架']);
      insert.addEventListener('click', () => {
        insertAtCursor(area, skeleton);
        sizeArea(area, area === form.prefixArea ? PREFIX_ROWS : SUFFIX_ROWS);
        form.refresh();
        form.status.textContent = '已插入骨架，把〈…〉里的内容换成你自己的。';
        form.status.className = 'dsh-pe-status';
      });
      return el('div', { className: 'dsh-pe-fieldhead' }, [
        el('span', { className: 'dsh-pe-label' }, [label]),
        count,
        insert,
      ]);
    };

    const page = el('section', { className: 'dsh-pe-page', id: PAGE_ID, role: 'tabpanel', 'aria-label': '严格指令提示词' }, [
      el('div', { className: 'dsh-pe-head' }, [
        el('h2', { className: 'dsh-pe-title' }, ['严格指令提示词']),
        el('p', { className: 'dsh-pe-lead' }, [
          '「严格指令」模式的系统提示词。保存后，使用该模式的会话从下一次模型请求起生效；{{model}} 会替换成模型名。',
        ]),
        el('p', { className: 'dsh-pe-hint' }, [
          '开头是 order 0（最先读到），结尾是 order 10200（最后读到，权重最高）。中间的工具说明改不了，所以规则写两头、动作协议写结尾。',
        ]),
      ]),
      form.warn,
      el('div', { className: 'dsh-pe-field' }, [
        fieldHead('开头（身份，最先渲染）', form.prefixArea, form.prefixCount, form.PREFIX_SKELETON),
        form.prefixArea,
        form.prefixProblem,
      ]),
      el('div', { className: 'dsh-pe-field' }, [
        fieldHead('结尾（常驻规则，最后渲染）', form.suffixArea, form.suffixCount, form.SUFFIX_SKELETON),
        form.suffixArea,
        form.suffixProblem,
      ]),
      form.historyBox,
      el('div', { className: 'dsh-pe-rows' }, [
        form.saveButton, form.resetButton, form.discardButton, form.historyButton, form.splitButton, form.closeButton,
        form.totalCount, form.status,
      ]),
    ]);
    page.hidden = true;
    page.style.display = 'none';
    form.closeButton.addEventListener('click', () => {
      page.hidden = true;
      page.style.display = 'none';
      document.getElementById(TAB_ID)?.setAttribute('data-active', 'false');
    });
    document.body.append(page);
    return { page, form };
  }

  /**
   * Fit the page over the content area, below the tab strip.
   * @param {any} page - the editor page.
   * @param {any} strip - the tab strip element.
   * @returns {void}
   */
  function fitPage(page, strip) {
    const rect = strip.getBoundingClientRect();
    page.style.top = `${String(Math.round(Math.max(rect.bottom + 10, 64)))}px`;
    page.style.left = `${String(Math.round(Math.max(rect.left, 12)))}px`;
    page.style.right = '16px';
    page.style.bottom = '14px';
  }

  /**
   * Put the editor tab beside the shipped tabs.
   * @param {any} page - the editor page.
   * @param {any} form - the form.
   * @returns {(() => void) | undefined} a sync function once the strip exists.
   */
  function installTab(page, form) {
    let loaded = false;

    /** Show the editor page and mark the tab active. */
    const open = () => {
      // A hidden tab is not clickable in a browser, but a stale reference or a queued click
      // can still land here; opening an editor the gate hid would defeat the gate.
      if (modeState !== 'strict' && !escapeHatch()) return;
      page.hidden = false;
      page.style.display = 'flex';
      document.getElementById(TAB_ID)?.setAttribute('data-active', 'true');
      const found = findStrip();
      if (found !== undefined) fitPage(page, found.strip);
      if (!loaded) {
        loaded = true;
        void form.load();
      }
    };

    /** Hide the editor page. */
    const close = () => {
      page.hidden = true;
      page.style.display = 'none';
      document.getElementById(TAB_ID)?.setAttribute('data-active', 'false');
    };

    // Clone the shipped tab so the injected one inherits whatever the app renders — classes,
    // fonts, hover states — instead of guessing at its styling.
    const sample = findTab(TAB_LABELS.at(-1));
    const tab = sample === undefined ? el('button', { className: 'dsh-pe-tab' }) : sample.cloneNode(false);
    for (const attribute of ['id', 'aria-selected', 'aria-controls', 'data-state', 'data-active', 'tabindex']) {
      tab.removeAttribute?.(attribute);
    }
    tab.setAttribute('id', TAB_ID);
    tab.setAttribute('role', 'tab');
    tab.setAttribute('data-active', 'false');
    // The label alone reads as one more built-in view (对话 / 轨迹 / 统计). A tooltip is the
    // only hint that says "this one edits the prompt", so it is not optional.
    tab.setAttribute('title', '编辑「严格指令」模式的系统提示词（保存后，该模式会话的下一次请求生效）');
    tab.setAttribute('aria-label', '严格指令提示词编辑器');
    tab.className = `${String(tab.className ?? '')} dsh-pe-tab`.trim();
    while (tab.firstChild !== null && tab.firstChild !== undefined) tab.removeChild(tab.firstChild);
    tab.append('提示词');
    // The gate owns visibility from here on; the tab stays mounted so a mode change is a
    // property flip rather than an insert/remove race with React's strip.
    tab.hidden = modeState !== 'strict';
    tabAnchor = tab;
    tab.addEventListener('click', () => {
      if (page.hidden) open();
      else close();
    });

    /** Insert the tab if React removed it, and teach the shipped tabs to close this page. */
    const sync = () => {
      const found = findStrip();
      if (found === undefined) return;
      const { strip, anchor } = found;
      if (!strip.contains(tab)) anchor.after(tab);

      for (const label of TAB_LABELS) {
        const shipped = findTab(label);
        if (shipped === undefined || shipped.dshPeBound === true) continue;
        shipped.dshPeBound = true;
        shipped.addEventListener('click', close);
      }
      if (!page.hidden) fitPage(page, strip);
    };

    if (findStrip() === undefined) return undefined;
    sync();
    window.addEventListener('resize', sync);
    return sync;
  }

  /**
   * Attach once the document body exists.
   * @returns {void}
   */
  function start() {
    if (document.body === null) {
      document.addEventListener('DOMContentLoaded', start, { once: true });
      return;
    }
    installStyle();
    const { page, form } = buildPage();
    // Report the mount: it is what tells "the script did not run" from "it ran and the UI
    // failed" when nobody sees the tab.
    void post({ action: 'probe', stage: 'editor-mounted' });

    // This script runs before the application boots, so the tab strip does not exist yet.
    // Deciding once was the bug behind "the tab never appears": wait for React to render it,
    // and keep watching because a re-render can remove the injected tab.
    let state = 'pending';
    let syncTab;

    /** Upgrade to the tab as soon as the strip exists. */
    const tryUpgrade = () => {
      if (state === 'tab') {
        syncTab?.();
        return;
      }
      syncTab = installTab(page, form);
      if (syncTab === undefined) return;
      state = 'tab';
      // One entry point, by request: the tab beside 对话 / 轨迹 is the only way in. The
      // corner pill that used to duplicate it was removed on purpose — it read as a floating
      // control in every session, which is exactly what this feature must not look like.
      void post({ action: 'probe', stage: 'editor-surface', detail: `tab ${describeStrip()}` });
    };

    tryUpgrade();
    // Read the session's preset first: the tab exists by now, so one decision is enough to
    // put it in the right state before the first paint a person sees.
    refreshMode(true);
    // The tab is the only entry point, so a missing strip now means "no way in at all" —
    // worth a log line, because the symptom is indistinguishable from a broken injection.
    if (state !== 'tab') {
      void post({ action: 'probe', stage: 'editor-surface', detail: `no-strip ${describeStrip()}` });
    }

    const observer = new MutationObserver(() => {
      tryUpgrade();
      // Switching sessions or modes re-renders the header, which is the only signal the page
      // has; the refresh is throttled inside.
      refreshMode();
    });
    observer.observe(document.body, { childList: true, subtree: true });
    // A final retry after the first paint, in case the mutation arrived before observation.
    setTimeout(() => { tryUpgrade(); refreshMode(true); }, 400);
    setTimeout(() => { tryUpgrade(); refreshMode(true); }, 1500);
  }

  start();
})();
