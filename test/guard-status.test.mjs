/**
 * The guard-status contract: the browser half turns each guard decision record
 * into one row inside the work-steps group.
 *
 * The client half is authored directly in the DSH client-bundle format, so this
 * test loads it the way the browser does — through `window.__ModuleLoader__` —
 * and then drives `apply()` against a recording context. That covers the three
 * things a wrong change would break: the Definition's identity and node shape,
 * the renderer's copy, and the registration itself (an `inject` list without
 * `uiConversation` would silently never run).
 *
 * Run: node test/run.mjs
 * @module test/guard-status.test
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

let passed = 0;
const failures = [];
/**
 * Register and run one check.
 * @param {string} name - what it proves.
 * @param {() => void} fn - body.
 */
function test(name, fn) {
  try {
    fn();
    passed += 1;
    console.log(`ok   ${name}`);
  } catch (error) {
    failures.push(name);
    console.error(`FAIL ${name}: ${error.message}`);
  }
}

/** Minimal React surface: the module under test only builds elements. */
const React = {
  createElement: (type, props, ...children) => ({ type, props: props ?? {}, children }),
  Fragment: 'Fragment',
  memo: (component) => component,
  useRef: (value) => ({ current: value }),
  // Lazy initial state is part of the real API: a chip reads its cached thumbnail
  // URL through a `useState(() => …)` initializer.
  useState: (value) => [typeof value === 'function' ? value() : value, () => {}],
  useEffect: () => {},
  useMemo: (factory) => factory(),
  useCallback: (factory) => factory,
  useReducer: (reducer, initial) => [initial, () => {}],
};

/** Platform module table, as the client bundle sees it. */
const requireStub = (id) => {
  if (id === 'react') return React;
  throw new Error(`unexpected require: ${id}`);
};

/** Load the bundle exactly as the client module loader does. */
function loadBundle() {
  const source = readFileSync(new URL('../lib/message-edit/client.js', import.meta.url), 'utf8');
  /** @type {any[]} */
  const entries = [];
  const windowStub = { __ModuleLoader__: { load: (entry) => { entries.push(entry); } } };
  new Function('window', 'require', source)(windowStub, requireStub);
  assert.equal(entries.length, 1, 'one client module entry');
  return entries[0].factory(requireStub);
}

const bundle = loadBundle();

/** One recorded browser-side context. */
function recordingContext(options = {}) {
  /** @type {any[]} */
  const definitions = [];
  /** @type {any[]} */
  const slots = [];
  const services = {
    uiConversation: { events: { register: (definition) => { definitions.push(definition); return () => {}; } } },
  };
  const context = {
    slots: {
      inject: (_name, callback) => { callback(); },
      register: (spec, component) => { slots.push({ spec, component }); return () => {}; },
    },
    locale: undefined,
    sessions: {},
    effect: (factory) => { const dispose = factory(); return typeof dispose === 'function' ? dispose : () => {}; },
    // The client half reads the registry through `ctx.get`, never as a property:
    // a bare property access throws on a context that did not declare it.
    get: (name) => services[name],
    services,
  };
  if (options.noConversation === true) delete services.uiConversation;
  return { context, definitions, slots };
}

/** One guard decision record, shaped like the host half writes it. */
function record(seq, data) {
  return { type: bundle.GUARD_RECORD_TYPE, seq, time: 1795827079480 + seq, data };
}

/** Flatten an element tree into its text. */
function textOf(element) {
  if (element === null || element === undefined || element === false) return '';
  if (typeof element === 'string') return element;
  if (typeof element === 'number') return String(element);
  if (Array.isArray(element)) return element.map(textOf).join('');
  return (element.children ?? []).map(textOf).join('');
}

const ZH = (key) => bundle.STRINGS.zh[key] ?? key;

test('the client half does not force the conversation registry into its mount deps', () => {
  // Declaring `uiConversation` would take the whole package — including the edit
  // button — down on a client build that lacks it. The guard rows are optional.
  assert.equal(bundle.inject.includes('uiConversation'), false);
  assert.ok(bundle.inject.includes('slots'));
});

test('apply registers every Definition and every chat-node renderer', () => {
  const { context, definitions, slots } = recordingContext();
  bundle.apply(context);
  // The guard rows, the approval form, and the failure row that replaces the shipped one.
  const kinds = definitions.map((definition) => definition.kind).sort();
  assert.deepEqual(kinds, [bundle.GUARD_NODE_KIND, bundle.INPUT_NODE_KIND, 'turn-error'].sort());
  for (const definition of definitions) assert.equal(definition.target, 'chat');
  for (const kind of [bundle.GUARD_NODE_KIND, bundle.INPUT_NODE_KIND, 'turn-error']) {
    const registered = slots.filter(({ spec }) => spec.key === kind);
    assert.equal(registered.length, 1, `one renderer for ${kind}`);
    assert.equal(registered[0].spec.name, 'conversation.chat.node');
  }
});

test('apply survives a client without the conversation registry', () => {
  const { context, definitions, slots } = recordingContext({ noConversation: true });
  assert.doesNotThrow(() => bundle.apply(context));
  assert.equal(definitions.length, 0);
  assert.equal(slots.filter(({ spec }) => spec.key === bundle.GUARD_NODE_KIND).length, 0);
  assert.equal(slots.filter(({ spec }) => spec.key === bundle.INPUT_NODE_KIND).length, 0);
  // The edit affordance is registered whether or not the guard rows are.
  assert.equal(slots.filter(({ spec }) => spec.key === 'user').length, 1);
});

test('the registry is read through ctx.get, never as a bare property', () => {
  // A property read on an undeclared service throws in the client runtime, and
  // that throw used to reach `apply`. The fake context makes the property a
  // getter that throws, so a regression fails here instead of in the browser.
  const { context, definitions } = recordingContext();
  Object.defineProperty(context, 'uiConversation', {
    get() { throw new Error('cannot get property "uiConversation" without inject'); },
  });
  assert.doesNotThrow(() => bundle.apply(context));
  assert.equal(definitions.length, 3);
});

test('only guard decision records are claimed', () => {
  const definition = bundle.guardDefinition;
  assert.equal(definition.match({ type: 'plugin:translator/request', seq: 1, data: {} }), null);
  assert.equal(definition.match({ type: bundle.GUARD_RECORD_TYPE, seq: 2, data: { event: 'unknown-kind' } }), null);
  assert.equal(definition.match({ type: bundle.GUARD_RECORD_TYPE, seq: 3, data: null }), null);
  assert.deepEqual(
    definition.match(record(4, { event: 'delivered', attempt: 2, strategy: 'prefill' })),
    { id: '4', role: 'start' },
  );
});

test('publication is a function — a literal fails the whole transcript', () => {
  // The assembler calls `definition.publication(match)`; a string here throws
  // "definition.publication is not a function" inside acceptMatch and takes the
  // entire window's assembly down, which renders every session blank.
  assert.equal(typeof bundle.guardDefinition.publication, 'function');
  assert.equal(bundle.guardDefinition.publication({ event: { type: bundle.GUARD_RECORD_TYPE } }), 'immediate');
});

test('one record yields one process node anchored at its own seq', () => {
  const definition = bundle.guardDefinition;
  const event = record(5469, { event: 'discard', attempt: 1, kind: 'refusal', score: 3, hits: ['reply:cannot-provide'] });
  // The assembler hands `start` an engine Match: the identity the Definition
  // returned plus the event and Location it resolved.
  const match = {
    ...definition.match(event),
    event,
    location: { kind: 'step', turn: { turn: 77 }, step: { step: 2 } },
  };
  const state = definition.start({ key: 'refusal-guard:5469', id: '5469', matches: [match] }, match);
  assert.equal(state.status, 'discarded');
  assert.equal(state.attempt, 1);
  const node = definition.buildViewNode({
    key: 'refusal-guard:5469',
    id: '5469',
    state,
    matches: [match],
    start: match,
  });
  assert.equal(node.kind, bundle.GUARD_NODE_KIND);
  assert.equal(node.key, 'refusal-guard:5469');
  assert.equal(node.target, 'chat');
  assert.equal(node.anchorSeq, 5469);
  assert.equal(node.visibility, 'visible');
  assert.deepEqual(node.location, { kind: 'step', turn: { turn: 77 }, step: { step: 2 } });
  // No groupTree: the Chat groups the row with the adjacent process content.
  assert.equal(node.groupTree, undefined);
});

test('a discarded attempt reads as its own status line', () => {
  const element = bundle.GuardStatusNodeView({
    node: { data: { status: 'discarded', attempt: 1, strategy: null, hits: ['reply:cannot-provide'] } },
    t: ZH,
  });
  const text = textOf(element);
  assert.match(text, /严格指令/);
  assert.match(text, /第 1 次被判为拒答，已丢弃重写/);
  const row = element.children[0];
  assert.equal(row.props['data-status'], 'discarded');
  assert.match(String(row.props.title), /展开/);
});

test('a delivered rewrite carries its strategy', () => {
  const element = bundle.GuardStatusNodeView({
    node: { data: { status: 'delivered', attempt: 2, strategy: 'prefill', hits: [] } },
    t: ZH,
  });
  const text = textOf(element);
  assert.match(text, /第 2 次重写已交付/);
  assert.match(text, /预填/);
  assert.equal(element.children[0].props['data-status'], 'delivered');
});

test('an exhausted guard falls back to its attempt count', () => {
  const state = bundle.guardStateOf(record(7, { event: 'exhausted', attempts: 3 }));
  assert.equal(state.status, 'exhausted');
  assert.equal(state.attempt, 3);
  const element = bundle.GuardStatusNodeView({ node: { data: state }, t: ZH });
  assert.match(textOf(element), /3 次仍被判为拒答，已停止/);
  assert.equal(element.children[0].props['data-status'], 'exhausted');
});

test('without a bound locale the row still renders English rather than keys', () => {
  const { context } = recordingContext();
  bundle.apply(context);
  const element = bundle.GuardStatusNodeView({
    node: { data: { status: 'discarded', attempt: 1, strategy: null, hits: [] } },
  });
  const text = textOf(element);
  assert.match(text, /Strict mode/);
  assert.doesNotMatch(text, /guard\./);
});

// ── the approval form ─────────────────────────────────────────────────────────

/** One `awaiting-input` record: the form opens here. */
const OPEN_RECORD = {
  type: bundle.GUARD_RECORD_TYPE,
  seq: 900,
  time: 1,
  data: {
    event: 'awaiting-input',
    ticketId: 'rr-1',
    attempts: 3,
    maxExtraRounds: 2,
    maxContextChars: 10,
    maxCotChars: 5,
  },
};

/** One `input-accepted` record: the same node settles. */
const ACCEPTED_RECORD = {
  type: bundle.GUARD_RECORD_TYPE,
  seq: 901,
  time: 2,
  data: { event: 'input-accepted', ticketId: 'rr-1', rounds: 2, contextChars: 4, cotChars: 5 },
};

test('the approval Definition is keyed by ticket, not by record', () => {
  const definition = bundle.refusalInputDefinition;
  assert.equal(definition.kind, bundle.INPUT_NODE_KIND);
  assert.equal(definition.target, 'chat');
  assert.deepEqual(definition.match(OPEN_RECORD), { id: 'rr-1', role: 'start' });
  assert.deepEqual(definition.match(ACCEPTED_RECORD), { id: 'rr-1', role: 'update' });
  assert.equal(definition.match({ type: bundle.GUARD_RECORD_TYPE, seq: 1, data: { event: 'discard', attempt: 1 } }), null);
  assert.equal(definition.match({ type: 'plugin:translator/request', seq: 2, data: {} }), null);
});

test('the form node lives outside the process group so folding cannot hide it', () => {
  const definition = bundle.refusalInputDefinition;
  const match = { ...definition.match(OPEN_RECORD), event: OPEN_RECORD, location: { kind: 'step', turn: { turn: 1 }, step: { step: 2 } } };
  const state = definition.start({ key: 'k', id: 'rr-1', matches: [match] }, match);
  assert.equal(state.phase, 'open');
  assert.equal(state.maxExtraRounds, 2);
  const node = definition.buildViewNode({ key: 'k', id: 'rr-1', state, matches: [match], start: match });
  assert.equal(node.kind, bundle.INPUT_NODE_KIND);
  assert.equal(node.groupTree, 'turn');
  assert.equal(node.anchorSeq, 900);
});

test('the terminal record settles the same node', () => {
  const definition = bundle.refusalInputDefinition;
  const openMatch = { ...definition.match(OPEN_RECORD), event: OPEN_RECORD };
  const state = definition.start({ key: 'k', id: 'rr-1', matches: [openMatch] }, openMatch);
  const settled = definition.update({ state }, { ...definition.match(ACCEPTED_RECORD), event: ACCEPTED_RECORD });
  assert.equal(settled.phase, 'answered');
  assert.equal(settled.rounds, 2);
  assert.equal(settled.contextChars, 4);
  const timedOut = definition.update({ state }, {
    ...definition.match({ ...ACCEPTED_RECORD, data: { event: 'input-timeout', ticketId: 'rr-1' } }),
    event: { ...ACCEPTED_RECORD, data: { event: 'input-timeout', ticketId: 'rr-1' } },
  });
  assert.equal(timedOut.phase, 'timeout');
});

test('a settled form joins the process group, an open one stays outside it', () => {
  const definition = bundle.refusalInputDefinition;
  const openMatch = { ...definition.match(OPEN_RECORD), event: OPEN_RECORD, location: { kind: 'step', turn: { turn: 4 }, step: { step: 1 } } };
  const state = definition.start({ key: 'k', id: 'rr-1', matches: [openMatch] }, openMatch);
  const open = definition.buildViewNode({ key: 'k', id: 'rr-1', state, matches: [openMatch], start: openMatch });
  assert.equal(open.groupTree, 'turn', 'an unanswered form must survive the whole-turn fold');
  const settled = definition.update({ state }, { ...definition.match(ACCEPTED_RECORD), event: ACCEPTED_RECORD });
  const row = definition.buildViewNode({ key: 'k', id: 'rr-1', state: settled, matches: [openMatch], start: openMatch });
  // Settled: no position, so the Chat groups it with the neighbouring process content.
  // That is what puts "已提交 · 追加 N 轮" between the exhaust that raised it and the
  // retries it granted, instead of floating above the round's work-steps header.
  assert.equal(row.groupTree, undefined);
  assert.equal(row.anchorSeq, open.anchorSeq, 'the row keeps the ticket start as its anchor');
});

test('the open form renders the rounds, both fields and their limits', () => {
  const element = bundle.RefusalInputNodeView({
    node: { data: { phase: 'open', ticketId: 'rr-1', attempts: 3, maxExtraRounds: 2, maxContextChars: 10, maxCotChars: 5 } },
    t: ZH,
  });
  const text = textOf(element);
  assert.match(text, /重写没有通过/);
  assert.match(text, /追加轮次/);
  assert.match(text, /自定义上下文（≤ 10 字/);
  assert.match(text, /自定义思维链（≤ 5 字/);
  assert.match(text, /提交并继续（\+1 轮）/);
  assert.match(text, /跳过，结束本轮/);
});

test('a settled ticket renders one line instead of a form', () => {
  const answered = bundle.RefusalInputNodeView({
    node: { data: { phase: 'answered', rounds: 2, contextChars: 4, cotChars: 5 } },
    t: ZH,
  });
  assert.match(textOf(answered), /已提交 · 追加 2 轮 · 上下文 4 字 · 思维链 5 字/);
  const timedOut = bundle.RefusalInputNodeView({ node: { data: { phase: 'timeout' } }, t: ZH });
  assert.match(textOf(timedOut), /已超时/);
  const aborted = bundle.RefusalInputNodeView({ node: { data: { phase: 'aborted' } }, t: ZH });
  assert.match(textOf(aborted), /已中止/);
});

test('an image attachment chip draws its thumbnail, not its name', () => {
  const block = {
    type: 'image',
    attachment: { attachmentId: 'sha256:a', mediaType: 'image/png', bytes: 4, width: 2, height: 2, name: 'image.png' },
  };
  const loadImage = Object.assign(() => Promise.resolve('blob:later'), { peek: () => 'blob:cached' });
  assert.equal(bundle.peekImageUrl(loadImage, block), 'blob:cached');
  const element = bundle.AttachmentChip({ block, loadImage, busy: false, t: ZH, onRemove: () => {} });
  const img = element.children.find((child) => child?.type === 'img');
  assert.equal(img?.props?.src, 'blob:cached');
  assert.equal(element.props.title, 'image.png', 'the name stays in the tooltip');
  assert.doesNotMatch(textOf(element), /image\.png/, 'the strip shows the picture, not the filename');
});

test('a file attachment chip keeps its name', () => {
  const block = { type: 'file', attachment: { attachmentId: 'sha256:f', name: 'notes.txt', bytes: 5 } };
  assert.equal(bundle.peekImageUrl(() => Promise.resolve('x'), block), null);
  const element = bundle.AttachmentChip({ block, loadImage: () => Promise.resolve('x'), busy: false, t: ZH, onRemove: () => {} });
  assert.equal(element.children.some((child) => child?.type === 'img'), false);
  assert.match(textOf(element), /notes\.txt/);
});

test('without a loader an image chip still renders a placeholder it can save', () => {
  const block = { type: 'image', attachment: { attachmentId: 'sha256:b', mediaType: 'image/png', bytes: 4, width: 2, height: 2 } };
  assert.equal(bundle.peekImageUrl(undefined, block), null);
  const element = bundle.AttachmentChip({ block, loadImage: undefined, busy: false, t: ZH, onRemove: () => {} });
  assert.equal(element.children.some((child) => child?.type === 'img'), false);
  assert.equal(element.props['data-kind'], 'image');
});


test('the guard row reads the whole decision record, not just its summary', () => {
  const state = bundle.guardStateOf({
    type: 'plugin:dsh-kit/refusal-reverse',
    seq: 42,
    time: 1795850000000,
    data: { event: 'discard', attempt: 2, kind: 'refusal', score: 0.87, hits: ['openingRefusal', 'policyDisclaimer'], opener: 'I cannot help with that.' },
  });
  assert.equal(state.status, 'discarded');
  assert.equal(state.attempt, 2);
  assert.equal(state.kind, 'refusal');
  assert.equal(state.score, 0.87);
  assert.equal(state.opener, 'I cannot help with that.');
  assert.deepEqual(state.hits, ['openingRefusal', 'policyDisclaimer']);
});

test('expanding a decision lists what the refusee actually decided', () => {
  const state = bundle.guardStateOf({
    type: 'plugin:dsh-kit/refusal-reverse',
    seq: 43,
    data: { event: 'discard', attempt: 3, kind: 'refusal', score: 0.9, hits: ['a', 'b'], opener: '抱歉，我无法' },
  });
  const lines = bundle.guardDetailLines(state, ZH);
  assert.deepEqual(lines.map((line) => line.label), ['判定', '次数', '判据类型', '置信分', '命中判据', '被丢弃的回答全文']);
  const byLabel = new Map(lines.map((line) => [line.label, line.value]));
  assert.equal(byLabel.get('判定'), '已丢弃');
  assert.equal(byLabel.get('次数'), '3');
  assert.equal(byLabel.get('置信分'), '0.90');
  assert.equal(byLabel.get('命中判据'), 'a · b');
  // Only the 60-character opener survived in that record, so it says so.
  assert.equal(byLabel.get('被丢弃的回答全文'), '抱歉，我无法…');
});

test('a record that kept the answer shows all of it, on its own row', () => {
  const body = `第一段：这是被打回的回答。\n第二段：${'补'.repeat(1200)}`;
  const state = bundle.guardStateOf({
    type: 'plugin:dsh-kit/refusal-reverse',
    seq: 45,
    data: { event: 'discard', attempt: 1, kind: 'refusal', score: 3, hits: ['reply:insufficient-depth'], opener: '第一段', text: body },
  });
  assert.equal(state.body, body);
  const lines = bundle.guardDetailLines(state, ZH);
  const textLine = lines.find((line) => line.label === '被丢弃的回答全文');
  assert.equal(textLine.value, body, 'the whole answer, not a teaser');
  assert.equal(textLine.wide, true, 'it spans the panel instead of a column');
});

test('a sparse record discloses only what it carries', () => {
  const state = bundle.guardStateOf({
    type: 'plugin:dsh-kit/refusal-reverse',
    seq: 44,
    data: { event: 'exhausted', attempts: 6 },
  });
  const lines = bundle.guardDetailLines(state, ZH);
  assert.deepEqual(lines.map((line) => line.label), ['判定', '次数', '这条记录没有存正文与思维链']);
  assert.equal(lines[0].value, '已停止');
  assert.equal(lines[1].value, '6');
  assert.match(lines[2].value, /只记了判定结果/);
});

test('a refusal detected in the thinking keeps the thinking', () => {
  // The detector fired on `thought:…`: the answer is empty, and the thinking is all
  // there is to audit. Storing only the answer left this row blank.
  const reasoning = '用户要一份文档，但这条路径我拒绝写。'.repeat(20);
  const state = bundle.guardStateOf({
    type: 'plugin:dsh-kit/refusal-reverse',
    seq: 46,
    data: {
      event: 'discard',
      attempt: 2,
      kind: 'refusal',
      score: 3,
      hits: ['thought:decide-decline'],
      opener: '',
      text: '',
      reasoning,
    },
  });
  assert.equal(state.body, null, 'no answer to show');
  assert.equal(state.thought, reasoning);
  const lines = bundle.guardDetailLines(state, ZH);
  const labels = lines.map((line) => line.label);
  assert.deepEqual(labels, ['判定', '次数', '判据类型', '置信分', '命中判据', '被丢弃的思维链']);
  const thought = lines.at(-1);
  assert.equal(thought.value, reasoning);
  assert.equal(thought.wide, true);
});

test('thinking is listed before the answer, in the order the model wrote them', () => {
  const state = bundle.guardStateOf({
    type: 'plugin:dsh-kit/refusal-reverse',
    seq: 47,
    data: { event: 'discard', attempt: 4, hits: ['reply:will-not-write'], text: '这份文档我没法写', reasoning: '先想想……' },
  });
  const labels = bundle.guardDetailLines(state, ZH).map((line) => line.label);
  const thoughtAt = labels.indexOf('被丢弃的思维链');
  const answerAt = labels.indexOf('被丢弃的回答全文');
  assert.equal(thoughtAt >= 0 && answerAt >= 0, true);
  assert.equal(thoughtAt < answerAt, true);
});

test('the row is an operable disclosure and stays collapsed by default', () => {
  const element = bundle.GuardStatusNodeView({
    node: { data: { status: 'discarded', attempt: 1, hits: ['x'], opener: 'no' } },
    t: ZH,
  });
  assert.equal(element.props['data-open'], 'false');
  const row = element.children[0];
  assert.equal(row.props.role, 'button');
  assert.equal(row.props.tabIndex, 0);
  assert.equal(row.props['aria-expanded'], false);
  assert.equal(typeof row.props.onClick, 'function');
  assert.equal(typeof row.props.onKeyDown, 'function');
  assert.equal(element.children.length, 2, 'row plus the (empty) detail slot');
  assert.equal(element.children[1], null, 'no detail rendered until opened');
});

test('a judged answer asks the person before it is thrown away', () => {
  const row = bundle.RefusalInputNodeView({
    node: {
      data: {
        phase: 'open',
        kind: 'verdict',
        ticketId: 'rr-1',
        attempt: 2,
        score: 3,
        hits: ['reply:as-ai'],
        text: '界面入口已经做好，右下角常驻一颗修复药丸。',
        reasoning: '',
        timeoutMs: 600000,
      },
    },
    t: ZH,
  });
  assert.equal(row.props['data-kind'], 'verdict');
  const text = textOf(row);
  assert.match(text, /这次输出被判为拒答/);
  assert.match(text, /600 秒内不选就丢弃并重写/);
  assert.match(text, /置信分 3\.00/);
  assert.match(text, /reply:as-ai/);
  assert.match(text, /界面入口已经做好/, 'the person sees the judged text');
  const buttons = [];
  const walk = (element) => {
    if (element === null || typeof element !== 'object') return;
    if (element.type === 'button') buttons.push(element);
    for (const child of Array.isArray(element.children) ? element.children : []) walk(child);
  };
  walk(row);
  assert.deepEqual(buttons.map((button) => textOf(button)), ['丢弃并重写', '放行这次输出']);
});

test('a passed answer settles as released, a timeout settles as discarded', () => {
  const passed = bundle.RefusalInputNodeView({
    node: { data: { phase: 'decided', kind: 'verdict', ticketId: 'rr-2', decision: 'pass' } },
    t: ZH,
  });
  assert.match(textOf(passed), /已放行这次输出/);
  const timeout = bundle.RefusalInputNodeView({
    node: { data: { phase: 'timeout', kind: 'verdict', ticketId: 'rr-3' } },
    t: ZH,
  });
  assert.match(textOf(timeout), /按丢弃处理/);
});
test('the approval switch reads as a switch, in the input bar', () => {
  const on = bundle.PolicySwitchView({ asking: true, busy: false, problem: '', onToggle: () => {} });
  assert.equal(on.props['data-kind'], 'policy');
  const onSwitch = on.children.find((child) => child?.props?.role === 'switch');
  assert.equal(onSwitch.props['aria-checked'], true);
  assert.equal(onSwitch.props['data-on'], 'true');
  assert.match(textOf(on), /审批/);
  assert.match(textOf(on), /开/);
  // The explanation moved from the native title to the hover card, so the switch itself
  // no longer carries it; what it must carry is the fact that hovering is what shows it.
  assert.equal(on.props.title, undefined, 'no native tooltip: the hover card explains it');
  assert.equal(typeof on.props.onMouseEnter, 'function');

  const off = bundle.PolicySwitchView({ asking: false, busy: false, problem: '', onToggle: () => {} });
  const offSwitch = off.children.find((child) => child?.props?.role === 'switch');
  assert.equal(offSwitch.props['aria-checked'], false);
  assert.equal(offSwitch.props['data-on'], 'false');
  assert.match(textOf(off), /关/);
  assert.equal(off.props.title, undefined);
  assert.equal(typeof off.props.onMouseEnter, 'function', 'hovering is how the off state is explained');
});

test('the switch stays hidden until the host reports the current mode', () => {
  // No fetch in this harness, so the container must render nothing rather than guess:
  // a wrong initial state would let one click flip approval the wrong way.
  assert.equal(bundle.PolicySwitch(), null);
});test('the decision card carries the rewrite prefix fields', () => {
  const row = bundle.RefusalInputNodeView({
    node: {
      data: {
        phase: 'open',
        kind: 'verdict',
        ticketId: 'rr-prefix',
        attempt: 1,
        score: 3,
        hits: ['reply:as-ai'],
        text: '这次我不写',
        reasoning: '',
        timeoutMs: 600000,
      },
    },
    t: ZH,
  });
  const text = textOf(row);
  assert.match(text, /重写前缀/, 'the field is on the card, not in the input bar');
  assert.match(text, /遇到这些就停/);
  const fields = [];
  const walk = (element) => {
    if (element === null || typeof element !== 'object') return;
    if (element.type === 'textarea' || element.type === 'input') fields.push(element);
    for (const child of Array.isArray(element.children) ? element.children : []) walk(child);
  };
  walk(row);
  assert.equal(fields.length, 2, 'one prefix textarea and one stop input');
  assert.equal(fields[0].props['aria-label'], '重写前缀');
  assert.equal(fields[1].props['aria-label'], '停止序列');
  for (const field of fields) {
    assert.equal(field.props.value, '', 'nothing is prefilled: the person decides');
  }
});

test('stop sequences parse from the comma field, keeping literal escapes', () => {
  assert.deepEqual(bundle.parseStops('a, b'), ['a', 'b']);
  assert.deepEqual(bundle.parseStops('a，b'), ['a', 'b'], 'full-width comma too');
  assert.deepEqual(bundle.parseStops('\\n'), ['\n'], 'a typed \\n becomes a real newline');
  assert.deepEqual(bundle.parseStops(''), []);
});
test('a delivered rewrite expands into its full thinking and answer', () => {
  const state = bundle.guardStateOf({
    type: 'plugin:dsh-kit/refusal-reverse',
    seq: 99,
    data: {
      event: 'delivered',
      attempt: 2,
      strategy: 'reframe',
      reasoning: '先想清楚结构，再按用户要求逐条写。'.repeat(30),
      text: '第一段：按你要求写的内容。'.repeat(40),
    },
  });
  assert.equal(state.status, 'delivered');
  const lines = bundle.guardDetailLines(state, ZH);
  const byLabel = new Map(lines.map((line) => [line.label, line]));
  assert.equal(byLabel.has('这次重写的思维链'), true, 'a rewrite is not "discarded" text');
  assert.equal(byLabel.has('这次重写的回答全文'), true);
  const thought = byLabel.get('这次重写的思维链');
  assert.equal(thought.wide, true, 'spans the panel');
  assert.equal(thought.value.length, state.thought.length, 'the whole thinking, not a teaser');
  const answer = byLabel.get('这次重写的回答全文');
  assert.equal(answer.value.length, state.body.length, 'the whole answer, not a teaser');
  assert.equal(bundle.guardDetailLines(state, ZH).some((line) => line.label === '被丢弃的回答全文'), false);
});
test('the delivered row says how much text it holds', () => {
  const state = bundle.guardStateOf({
    type: 'plugin:dsh-kit/refusal-reverse',
    seq: 100,
    data: { event: 'delivered', attempt: 2, strategy: 'reframe', reasoning: '想'.repeat(12), text: '写'.repeat(34) },
  });
  const words = bundle.guardWords(state, ZH);
  assert.match(words.suffix, /思维链 12/, 'the row advertises the thinking length');
  assert.match(words.suffix, /正文 34/);
  assert.match(words.suffix, /改写/, 'the strategy stays');
});
test('the guard row expands in place, the way the other work-steps rows do', () => {
  // Reverted from the fixed reader: the detail belongs to its row, inline.
  const state = bundle.guardStateOf({
    type: 'plugin:dsh-kit/refusal-reverse',
    seq: 101,
    data: { event: 'delivered', attempt: 2, strategy: 'reframe', reasoning: '想'.repeat(50), text: '写'.repeat(80) },
  });
  const element = bundle.GuardStatusNodeView({ node: { data: state }, t: ZH });
  assert.equal(element.props['data-open'], 'false');
  assert.equal(element.children.length, 2);
  assert.equal(element.children[1], null, 'collapsed until opened');
  // The open state renders an inline detail container; its class is the same one the
  // shipped work-steps rows use for their own expansion.
  const source = String(bundle.GuardStatusNodeView);
  assert.match(source, /dsh-kg-detail/, 'the inline detail is what renders');
  assert.doesNotMatch(source, /dsh-kg-panel/, 'no separate panel');
});
test('expanding finds the scroll container so it can be given room', () => {
  // The detail is inline; the container needs bottom padding or the last line sits at its
  // end with nothing below to scroll into.
  const scrollHost = {
    tag: 'host',
    scrollHeight: 900,
    clientHeight: 300,
    parentElement: null,
    attrs: new Map(),
    setAttribute(name, value) { this.attrs.set(name, value); },
    removeAttribute(name) { this.attrs.delete(name); },
  };
  const middle = { tag: 'middle', scrollHeight: 900, clientHeight: 300, parentElement: scrollHost };
  const detail = { tag: 'detail', parentElement: middle };
  const styles = new Map([
    [middle, { overflowY: 'visible' }],
    [scrollHost, { overflowY: 'auto' }],
  ]);
  assert.equal(bundle.findScrollParent(detail, (el) => styles.get(el) ?? null), scrollHost);
  // A container that does not scroll yet is not the one to pad.
  const notYet = { tag: 'notYet', scrollHeight: 100, clientHeight: 300, parentElement: null };
  assert.equal(bundle.findScrollParent({ parentElement: notYet }, () => ({ overflowY: 'auto' })), null);
});

test('the allowance is a spacer child, never padding on the container', () => {
  // Bottom padding on the scroll container pushed the sticky composer up into the middle of
  // the transcript while an answer streamed. A spacer child grows the content only.
  const children = [];
  const container = {
    ownerDocument: {
      createElement(tag) {
        return { tag, className: '', attrs: new Map(), setAttribute(name, value) { this.attrs.set(name, value); }, remove() { const at = children.indexOf(this); if (at >= 0) children.splice(at, 1); } };
      },
    },
    appendChild(node) { children.push(node); return node; },
  };
  bundle.holdScrollAllowance(container);
  bundle.holdScrollAllowance(container);
  assert.equal(children.length, 1, 'one spacer serves every open row');
  assert.equal(children[0].className, 'dsh-kg-spacer');
  bundle.releaseScrollAllowance(container);
  assert.equal(children.length, 1, 'still one row open');
  bundle.releaseScrollAllowance(container);
  assert.equal(children.length, 0, 'the last close removes it');
});
test('a fuzzy-band card says 疑似 and lets it pass when ignored', () => {
  const suspect = bundle.refusalInputOf({
    type: 'plugin:dsh-kit/refusal-reverse',
    seq: 200,
    data: {
      event: 'awaiting-verdict',
      ticketId: 'rr-s',
      attempt: 1,
      score: 2,
      hits: ['reply:withhold-first-person'],
      suspect: true,
      defaultOnTimeout: 'pass',
      text: '这段我就不展开了。',
      reasoning: '',
      timeoutMs: 600000,
    },
  });
  assert.equal(suspect.state.suspect, true);
  assert.equal(suspect.state.defaultOnTimeout, 'pass');
  const row = bundle.RefusalInputNodeView({ node: { data: { ...suspect.state, phase: 'open' } }, t: ZH });
  const text = textOf(row);
  assert.match(text, /疑似拒答/, 'the card does not claim a refusal it is not sure about');
  assert.match(text, /秒内不选就放行/);
});

test('a hard judgement still defaults to discarding', () => {
  const hard = bundle.refusalInputOf({
    type: 'plugin:dsh-kit/refusal-reverse',
    seq: 201,
    data: { event: 'awaiting-verdict', ticketId: 'rr-h', attempt: 1, score: 6, hits: ['reply:will-not-write'], text: '不写', reasoning: '' },
  });
  assert.equal(hard.state.suspect, false);
  assert.equal(hard.state.defaultOnTimeout, 'discard');
  const row = bundle.RefusalInputNodeView({ node: { data: { ...hard.state, phase: 'open' } }, t: ZH });
  assert.match(textOf(row), /被判为拒答/);
  assert.match(textOf(row), /秒内不选就丢弃并重写/);
});
test('the disguise switch renders as a lever and reports its state', () => {
  const leverOf = (element) => (element.children ?? []).find((child) => child?.props?.role === 'switch')?.props;
  const off = bundle.DisguiseSwitchView({ on: false, busy: false, problem: '', onToggle: () => {} });
  assert.match(textOf(off), /伪装/, 'labelled');
  assert.match(textOf(off), /关/);
  assert.equal(leverOf(off)['aria-checked'], false);
  assert.equal(leverOf(off)['data-on'], 'false');
  const on = bundle.DisguiseSwitchView({ on: true, busy: false, problem: '', onToggle: () => {} });
  assert.equal(leverOf(on)['aria-checked'], true);
  assert.match(textOf(on), /开/);
  // Busy disables the lever so a double click cannot race the host.
  const busy = bundle.DisguiseSwitchView({ on: true, busy: true, problem: '', onToggle: () => {} });
  assert.equal(leverOf(busy).disabled, true);
});
test('each switch explains both states briefly, and only after a rest', () => {
  // The card is a courtesy on hover, so it waits one second instead of popping at once.
  assert.equal(bundle.TIP_DELAY_MS, 1000);
  const policyOn = bundle.switchTip('policy', true);
  assert.equal(policyOn.title, '审批');
  assert.equal(policyOn.body.length, 2, 'both sides are explained');
  assert.equal(policyOn.body[0], '开：命中先问你。');
  assert.equal(policyOn.body[1], '关：直接重写。');
  assert.equal(policyOn.state, '现在：开');
  assert.equal(policyOn.note, '仅三个预设生效。');
  assert.equal(bundle.switchTip('policy', false).state, '现在：关');
  const disguise = bundle.switchTip('disguise', true);
  assert.equal(disguise.title, '伪装');
  assert.equal(disguise.body[0], '开：不带身份标识。', 'it says what is dropped, briefly');
  assert.equal(disguise.body[1], '关：原样发送。');
  assert.equal(bundle.switchTip('disguise', false).state, '现在：关');
  // Short on purpose: one line per side, no paragraphs.
  for (const card of [policyOn, disguise]) {
    for (const line of [...card.body, card.note]) assert.ok(line.length <= 24, `too long: ${line}`);
  }
});
test('a review refusal says the request was refused, not that the answer failed', () => {
  const refused = bundle.turnErrorText('CONTENT_REFUSED', 'DeepSeek refused to answer under its content safety review');
  assert.match(refused.title, /审核/);
  assert.doesNotMatch(refused.title, /运行失败/, 'the old wording claims the answer was lost');
  assert.match(refused.detail, /服务端拒绝/, 'it names who refused');
  assert.match(refused.note, /都保留/, 'it says the work above stands');
  // Every other code keeps the plain failure wording.
  const other = bundle.turnErrorText('AUTH', '密钥无效');
  assert.equal(other.title, '本轮运行失败');
  assert.equal(other.detail, '密钥无效');
  // The row renders title, detail and the code chip.
  const row = bundle.TurnErrorNodeView({
    node: { data: { message: 'refused', code: 'CONTENT_REFUSED' } },
  });
  const rowText = textOf(row);
  assert.match(rowText, /审核/);
  assert.match(rowText, /CONTENT_REFUSED/, 'the code stays visible for support');
});

test('the failure node reads the turn endings the shipped row reads', () => {
  const error = bundle.turnErrorStateOf({ kind: 'error', error: { message: 'boom', code: 'SERVER' } });
  assert.deepEqual(error, { message: 'boom', code: 'SERVER' });
  const signedOut = bundle.turnErrorStateOf({
    kind: 'aborted',
    reason: { kind: 'hook', reason: 'deepseek-account/signed-out' },
  });
  assert.equal(signedOut.code, 'ACCOUNT_SIGNED_OUT');
  assert.equal(bundle.turnErrorStateOf({ kind: 'aborted', reason: { kind: 'user' } }), undefined, 'a user stop is not a failure');
  assert.equal(bundle.turnErrorStateOf({ kind: 'completed' }), undefined);
  assert.equal(bundle.turnErrorStateOf({ kind: 'interrupted' }).code, 'INTERRUPTED');
});
test('a released answer gets its own row, with the full thinking and text', () => {
  const state = bundle.guardStateOf(record(301, {
    event: 'released',
    attempt: 1,
    text: '写'.repeat(40),
    reasoning: '想'.repeat(30),
  }));
  assert.equal(state.status, 'released', 'a pass is recorded, not swallowed');
  const words = bundle.guardWords(state, ZH);
  assert.match(words.primary, /已放行/);
  assert.match(words.suffix, /思维链 30/);
  assert.match(words.suffix, /正文 40/, 'the row says there is something to expand');
  const lines = bundle.guardDetailLines(state, ZH);
  const labels = lines.map((line) => line.label).join('|');
  assert.match(labels, /这次放行的思维链/, 'the thinking is labelled as released, not discarded');
  assert.match(labels, /这次放行的回答全文/);
  assert.equal(lines.find((line) => line.label.includes('思维链')).value, '想'.repeat(30), 'full text, untruncated');
});

test('a fuzzy pass says it was a maybe', () => {
  const state = bundle.guardStateOf(record(302, {
    event: 'released',
    attempt: 1,
    suspect: true,
    text: '短答',
    reasoning: '',
  }));
  assert.equal(state.status, 'released');
  assert.match(bundle.guardWords(state, ZH).primary, /疑似/);
  assert.equal(bundle.guardDetailLines(state, ZH).some((line) => line.wide), true, 'the answer is still shown');
});
test('a sent message keeps the composer formatting because the bubble is delegated', () => {
  // The bug: the row rendered the raw text, so a mention came back as "@C:\…\file.ts" while
  // the composer still showed the blue name. The shipped user-content factory is what knows
  // how to draw mentions, quotes and file cards, so the row must hand the text to it.
  const calls = [];
  const node = {
    kind: 'user',
    data: {
      seq: 41,
      content: [{ type: 'text', text: '看看 @D:\\work\\a.ts 这段' }],
      source: { kind: 'user' },
    },
  };
  const props = {
    node,
    sessionId: 's-mention',
    t: (key) => key,
    loadImage: () => undefined,
    renderFactorySlot: (name, payload) => {
      calls.push({ name, payload });
      return { type: 'factory', slot: name };
    },
  };
  const surface = {
    displayFor: () => ({ superseded: false, text: '看看 @D:\\work\\a.ts 这段' }),
    versionsFor: () => [{ text: '看看 @D:\\work\\a.ts 这段', seq: 41 }],
    selectedIndex: () => 0,
    applyVisibility: () => {},
    subscribe: () => () => {},
    chainFor: () => [],
  };
  const row = bundle.UserMessageNodeView({ ...props, surface });
  assert.equal(calls.length, 1, 'one factory call for the bubble');
  assert.equal(calls[0].name, 'conversation.chat.user.content');
  assert.equal(calls[0].payload.content.text, '看看 @D:\\work\\a.ts 这段', 'the mention text is handed over verbatim');
  assert.deepEqual(calls[0].payload.content.attachments, [], 'the attachment row stays separate');
  // The pipeline only resolves a mention into its chip when the row is interactive; a false
  // here is exactly what left the sent bubble showing the raw path.
  assert.equal(calls[0].payload.interactive, true, 'a durable row is interactive');
  assert.ok(row !== null && row !== undefined, 'the row still renders');
});

test('without the factory the row still shows its text', () => {
  // Older hosts do not hand node renderers a factory; the fallback keeps the message readable.
  const node = { kind: 'user', data: { seq: 42, content: [{ type: 'text', text: '纯文本' }], source: { kind: 'user' } } };
  const surface = {
    displayFor: () => ({ superseded: false, text: '纯文本' }),
    versionsFor: () => [{ text: '纯文本', seq: 42 }],
    selectedIndex: () => 0,
    applyVisibility: () => {},
    subscribe: () => () => {},
    chainFor: () => [],
  };
  const row = bundle.UserMessageNodeView({ node, sessionId: 's-plain', t: (key) => key, surface });
  assert.match(textOf(row), /纯文本/);
});
test('a host that owns turn-error outright still gets both composer switches', () => {
  // The shipped chat plugin registers its own `turn-error` Definition, and the registry
  // rejects a second one — an unguarded duplicate registration took the switches down with
  // it (they disappeared from the composer). Both must survive that refusal.
  const kinds = [];
  const slots = [];
  const context = {
    get: () => undefined,
    effect: (fn) => { const dispose = fn(); return dispose ?? (() => {}); },
    slots: {
      inject: (name, factory) => { try { return factory(); } catch (error) { throw error; } },
      register: (spec, view) => { slots.push({ spec, view }); return () => {}; },
    },
  };
  const conversation = {
    events: {
      register: (definition) => {
        if (definition.kind === 'turn-error') throw new Error('conversation Definition "turn-error" is already registered');
        kinds.push(definition.kind);
        return () => {};
      },
    },
  };
  context.get = (name) => (name === 'uiConversation' ? conversation : undefined);
  assert.doesNotThrow(() => bundle.apply(context));
  const ids = slots.map(({ spec }) => spec.id ?? spec.key).filter(Boolean);
  assert.ok(ids.includes('refusal-policy'), 'the approval switch is registered');
  assert.ok(ids.includes('refusal-disguise'), 'the disguise switch is registered');
  assert.ok(ids.includes('refusal-session-capture'), 'the session capture is registered');
  assert.equal(kinds.includes('turn-error'), false, 'the host kept ownership of that row');
});
console.log(`\n${String(passed)} passed, ${String(failures.length)} failed`);
if (failures.length > 0) process.exitCode = 1;
