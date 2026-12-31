/**
 * Regressions for editing a message that gains an attachment, and for the old-turn
 * visibility being fought over by two edited rows in one session.
 *
 * Bug 1: 编辑一条没有附件的消息 → 本次编辑加上文件发送 → 消息没有缩略图/文件图标.
 *        The row is the original anchor node (its content has no attachment); its text
 *        came from the newest replacement but its attachment row was still read from
 *        the anchor's own `data.content`. versionsFor() now carries each version's
 *        content blocks and the row renders text + attachments from the shown version.
 *
 * Bug 2: 同一会话里有旧编辑（17:22 那条）和新编辑（22:19 这条）时，两条带分页器的
 *        行各调一次 applyVisibility(自己的 anchor)：各自只按自己的 hidden 集合把
 *        其他 turn 全部恢复显示，于是老 turn 的「已停止 / 已注入上下文」闪回又消失。
 *        applyVisibility 现在取会话内所有分页 anchor 的 hidden 集合并集；并在
 *        signature 相同但 DOM 已被宿主重建/重置时补一次。
 *
 * Run: node test/run.mjs
 * @module test/message-edit-versions.test
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

let passed = 0;
const failures = [];
/** @param {string} name @param {() => void | Promise<void>} fn */
async function test(name, fn) {
  try {
    await fn();
    passed += 1;
    console.log(`ok   ${name}`);
  } catch (error) {
    failures.push(name);
    console.error(`FAIL ${name}: ${error.message}`);
  }
}

// ── tiny stateful React (same shape as switch-latency.test.mjs) ──────────────
let currentHooks = null;
let hookIndex = 0;
let pendingEffects = [];
let dirty = false;

const React = {
  createElement: (type, props, ...children) => ({ type, props: props ?? {}, children }),
  Fragment: 'Fragment',
  memo: (component) => component,
  useState(init) {
    const i = hookIndex++;
    if (!(i in currentHooks)) currentHooks[i] = typeof init === 'function' ? init() : init;
    const set = (value) => {
      const next = typeof value === 'function' ? value(currentHooks[i]) : value;
      if (!Object.is(next, currentHooks[i])) { currentHooks[i] = next; dirty = true; }
    };
    return [currentHooks[i], set];
  },
  useRef(init) {
    const i = hookIndex++;
    if (!(i in currentHooks)) currentHooks[i] = { current: init };
    return currentHooks[i];
  },
  useEffect(fn, deps) {
    const i = hookIndex++;
    const prev = currentHooks[i];
    const changed = prev === undefined || deps === undefined || prev.deps === undefined
      || deps.length !== prev.deps.length || deps.some((d, k) => !Object.is(d, prev.deps[k]));
    if (changed) pendingEffects.push({ i, fn, deps });
  },
  useMemo: (factory) => factory(),
  useCallback: (factory) => factory,
  useReducer(reducer, init) {
    const i = hookIndex++;
    if (!(i in currentHooks)) currentHooks[i] = init;
    const dispatch = (action) => {
      const next = reducer(currentHooks[i], action);
      if (!Object.is(next, currentHooks[i])) { currentHooks[i] = next; dirty = true; }
    };
    return [currentHooks[i], dispatch];
  },
};
React.useLayoutEffect = React.useEffect;

/** Load the real client bundle through the module-loader shim. */
function loadBundle() {
  const source = readFileSync(new URL('../lib/message-edit/client.js', import.meta.url), 'utf8');
  const entries = [];
  const windowStub = { __ModuleLoader__: { load: (entry) => { entries.push(entry); } } };
  new Function('window', 'require', source)(windowStub, (id) => {
    if (id === 'react') return React;
    throw new Error(`unexpected require: ${id}`);
  });
  assert.equal(entries.length, 1, 'one client module entry');
  return entries[0].factory((id) => {
    if (id === 'react') return React;
    throw new Error(`unexpected require: ${id}`);
  });
}

const bundle = loadBundle();

/** Mount a component with hooks that persist across renders. */
function mount(Component, props) {
  const inst = { hooks: [], props, tree: undefined };
  inst.render = () => {
    for (let pass = 0; pass < 12; pass += 1) {
      dirty = false;
      pendingEffects = [];
      currentHooks = inst.hooks;
      hookIndex = 0;
      inst.tree = Component(inst.props);
      const effects = pendingEffects;
      pendingEffects = [];
      for (const fx of effects) {
        inst.hooks[fx.i] = { deps: fx.deps };
        fx.fn();
      }
      if (!dirty) break;
    }
    return inst.tree;
  };
  inst.render();
  return inst;
}

/** Visit every element of a rendered tree (children may be nested arrays). */
function walk(tree, visit) {
  if (tree === null || tree === undefined || typeof tree === 'boolean') return;
  if (Array.isArray(tree)) { for (const item of tree) walk(item, visit); return; }
  if (typeof tree !== 'object') return;
  visit(tree);
  if (Array.isArray(tree.children)) for (const child of tree.children) walk(child, visit);
}

const ATTACHMENT = {
  type: 'file',
  attachment: { attachmentId: 'sha256:9b5497fdd4d9391d3623d2182786df5c3c5a839efd067bafc3d1c668e39b4fb9', name: '排班表.xlsx', bytes: 10298 },
};
const IMAGE = {
  type: 'image',
  attachment: { attachmentId: 'sha256:11'.repeat(16), name: 'shot.png', mediaType: 'image/png', bytes: 42 },
};

const anchorNode = {
  kind: 'user',
  data: {
    seq: 2690,
    time: 1798726666000,
    source: { kind: 'user' },
    content: [{ type: 'text', text: '旧文本：没有附件' }],
  },
};

/** A surface stub shaped like SessionEditSurface after the fix. */
function surfaceWith(versions, index = versions.length - 1, overrides = {}) {
  return {
    displayFor: () => ({
      superseded: versions.length > 1,
      text: versions[index]?.text ?? versions[0].text,
      ...(versions.length > 1 ? { replacementSeq: versions[1].seq } : {}),
    }),
    versionsFor: () => versions,
    selectedIndex: () => index,
    applyVisibility: () => {},
    subscribe: () => () => {},
    chainFor: () => versions.slice(1).map((v) => v.seq),
    ...overrides,
  };
}

await test('bug1: an edit that adds a file renders the file chip even when the anchor node had no attachments', () => {
  const calls = [];
  const versions = [
    { text: '旧文本：没有附件', seq: 2690, content: anchorNode.data.content },
    {
      text: '新文本：排班表.xlsx',
      seq: 2695,
      content: [{ type: 'text', text: '新文本：排班表.xlsx' }, ATTACHMENT],
    },
  ];
  const inst = mount(bundle.UserMessageNodeView, {
    node: anchorNode,
    sessionId: 's-word',
    t: (key) => key,
    loadImage: () => undefined,
    renderFactorySlot: (name, payload) => { calls.push({ name, payload }); return null; },
    surface: surfaceWith(versions),
  });
  assert.ok(inst.tree, 'the row renders');
  assert.equal(calls.length, 2, 'bubble + attachment row are both delegated to the content factory');
  assert.equal(calls[0].payload.content.text, '新文本：排班表.xlsx', 'bubble uses the shown version text');
  const attachments = calls[1].payload.content.attachments;
  assert.equal(attachments.length, 1, 'the shown version’s attachment is rendered');
  assert.equal(attachments[0].type, 'file');
  assert.equal(attachments[0].file.name, '排班表.xlsx');
});

await test('bug1b: an image added by an edit reaches the image slot as an image block', () => {
  const calls = [];
  const versions = [
    { text: 'without image', seq: 1, content: [{ type: 'text', text: 'without image' }] },
    { text: 'with image', seq: 3, content: [{ type: 'text', text: 'with image' }, IMAGE] },
  ];
  mount(bundle.UserMessageNodeView, {
    node: { kind: 'user', data: { seq: 1, content: versions[0].content, source: { kind: 'user' } } },
    sessionId: 's-img',
    t: (key) => key,
    loadImage: () => undefined,
    renderFactorySlot: (name, payload) => { calls.push({ name, payload }); return null; },
    surface: surfaceWith(versions),
  });
  const attachments = calls.find((c) => c.payload.content.attachments.length > 0)?.payload.content.attachments ?? [];
  assert.equal(attachments.length, 1);
  assert.equal(attachments[0].type, 'image');
  assert.equal(attachments[0].image.attachment.attachmentId, IMAGE.attachment.attachmentId);
});

await test('picking the original version shows its own (old) text and no new attachment', () => {
  const calls = [];
  const versions = [
    { text: '旧文本：没有附件', seq: 2690, content: anchorNode.data.content },
    { text: '新文本：排班表.xlsx', seq: 2695, content: [{ type: 'text', text: '新文本：排班表.xlsx' }, ATTACHMENT] },
  ];
  mount(bundle.UserMessageNodeView, {
    node: anchorNode,
    sessionId: 's-word',
    t: (key) => key,
    loadImage: () => undefined,
    renderFactorySlot: (name, payload) => { calls.push({ name, payload }); return null; },
    surface: surfaceWith(versions, 0),
  });
  assert.equal(calls.length, 1, 'no attachment row for the original text-only version');
  assert.equal(calls[0].payload.content.text, '旧文本：没有附件');
});

await test('re-opening the editor pre-fills attachments from the shown (edited) version, not from the anchor node', () => {
  const versions = [
    { text: '旧文本：没有附件', seq: 2690, content: anchorNode.data.content },
    { text: '新文本：排班表.xlsx', seq: 2695, content: [{ type: 'text', text: '新文本：排班表.xlsx' }, ATTACHMENT] },
  ];
  const inst = mount(bundle.UserMessageNodeView, {
    node: anchorNode,
    sessionId: 's-word',
    t: (key) => key,
    loadImage: () => undefined,
    renderFactorySlot: () => null,
    surface: surfaceWith(versions),
  });
  let editButton = null;
  walk(inst.tree, (el) => {
    if (el.props?.label === 'edit' && typeof el.props.onClick === 'function') editButton = el;
  });
  assert.ok(editButton, 'edit action exists');
  editButton.props.onClick();
  inst.render();
  let editor = null;
  walk(inst.tree, (el) => { if (Array.isArray(el.props?.blocks) && typeof el.props?.draft === 'string') editor = el; });
  assert.ok(editor, 'editor is rendered after clicking edit');
  assert.equal(editor.props.draft, '新文本：排班表.xlsx', 'draft is the shown version’s text');
  assert.equal(editor.props.blocks.length, 1, 'the edited-in attachment is pre-filled for a re-edit');
  assert.equal(editor.props.blocks[0].attachment.name, '排班表.xlsx');
});

// ── bug2: two pager anchors must not fight over seat visibility ──────────────
function makeSeat(turn, pagerTitle) {
  const pager = pagerTitle === undefined ? null : { getAttribute: (name) => (name === 'title' ? pagerTitle : null) };
  return {
    style: { display: '' },
    _pager: pager,
    getAttribute(name) { return name === 'data-chat-turn' ? String(turn) : null; },
    querySelector(selector) { return selector === '.dsh-me-pager' ? this._pager : null; },
  };
}

await test('bug2: hiding old turns is the union over every pager anchor — two edited rows cannot un-hide each other’s stale turn', () => {
  const entries = [
    { type: 'turn/start', seq: 1289, data: { turn: 9 } },
    { type: 'user/message', seq: 1292, data: { source: { kind: 'user' }, content: [{ type: 'text', text: '应向左' }] } },
    { type: 'turn/start', seq: 1299, data: { turn: 10 } },
    {
      type: 'user/message', seq: 1297,
      data: { source: { kind: 'user' }, content: [{ type: 'text', text: '应向右' }] },
      surfaceOp: { op: 'replace', startSeq: 1292, endSeq: 1294 }, sourceEventSeqs: [1292, 1294],
    },
    { type: 'turn/start', seq: 2687, data: { turn: 19 } },
    { type: 'user/message', seq: 2690, data: { source: { kind: 'user' }, content: [{ type: 'text', text: '原消息' }] } },
    {
      type: 'user/message', seq: 2695,
      data: { source: { kind: 'user' }, content: [{ type: 'text', text: '编辑后的' }, ATTACHMENT] },
      surfaceOp: { op: 'replace', startSeq: 2690, endSeq: 2691 }, sourceEventSeqs: [2690, 2691],
    },
    { type: 'turn/start', seq: 2697, data: { turn: 20 } },
  ];

  const seat9 = makeSeat(9, '1292');
  const ghost9 = makeSeat(9, undefined);
  const seat19 = makeSeat(19, '2690');
  const ghost19 = makeSeat(19, undefined);
  const seats = [seat9, ghost9, seat19, ghost19];
  const scope = {
    querySelectorAll(selector) {
      if (selector === '[data-chat-turn]') return seats;
      if (selector === '.dsh-me-pager') return seats.map((s) => s._pager).filter(Boolean);
      return [];
    },
  };
  for (const seat of seats) seat.parentElement = scope;
  const doc = { querySelectorAll: (selector) => scope.querySelectorAll(selector) };
  const anchorA = { closest: () => seat9 };
  const anchorB = { closest: () => seat19 };

  const hadDocument = Object.prototype.hasOwnProperty.call(globalThis, 'document');
  const previousDocument = globalThis.document;
  globalThis.document = doc;
  try {
    const ctx = { sessions: { binding: () => ({ eventSource: { getSnapshot: () => ({ entries }), subscribe: () => () => {} } }) } };
    const surface = new bundle.SessionEditSurface(ctx, 's-two-edits');
    // The observer already pushed the snapshot; keep it explicit for the mock.
    surface.entries = entries;
    surface.fold = bundle.foldSurfaceWindow(entries);

    surface.applyVisibility({ node: anchorA, seq: 1292 });
    assert.equal(ghost9.style.display, 'none', 'old turn 9 is hidden');
    assert.equal(ghost19.style.display, 'none', 'turn 19 (the other anchor’s old turn) stays hidden too');
    assert.notEqual(seat9.style.display, 'none', 'anchor 1292 seat is never hidden');
    assert.notEqual(seat19.style.display, 'none', 'anchor 2690 seat is never hidden');

    // The other row’s effect calls next (as it does after every React commit).
    surface.lastApplyAt = 0;
    surface.applyVisibility({ node: anchorB, seq: 2690 });
    assert.equal(ghost9.style.display, 'none', 'the older anchor’s hidden set survives the newer row’s call');
    assert.equal(ghost19.style.display, 'none');
    assert.notEqual(seat9.style.display, 'none');
    assert.notEqual(seat19.style.display, 'none');

    // Host re-render may reset an inline style: the same signature must not
    // be trusted blindly. A following pass has to repair the drifted seat.
    ghost19.style.display = '';
    surface.lastApplyAt = 0;
    surface.applyVisibility({ node: anchorB, seq: 2690 });
    assert.equal(ghost19.style.display, 'none', 'drifted seat is hidden again instead of flickering visible');
  } finally {
    if (hadDocument) globalThis.document = previousDocument;
    else delete globalThis.document;
  }
});

console.log(`\n${String(passed)} passed, ${String(failures.length)} failed`);
if (failures.length > 0) process.exitCode = 1;
