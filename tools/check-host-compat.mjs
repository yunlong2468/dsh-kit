#!/usr/bin/env node
/**
 * Pre-flight compatibility check between this kit and a DSH installation.
 *
 * Every contract listed here is one the kit actually uses: the four composer/view slots, the
 * node-definition registry, `systemPrompt.section`, `llm/stream`, `webServer.register`, the
 * session event log, the plugin-record writer, and the patch/manifest dialect. When a host
 * update moves one of them the failure is silent — a slot simply never renders — so checking
 * before opening a guarded session is cheaper than debugging afterwards.
 *
 * The last two checks are not keyword contracts on host sources:
 *
 *   - every `@deepseek-ai/*` package the kit's own patch names must exist in the
 *     installation (or still be declared by the host's own cua patch, for platform-only rows
 *     like `cua-macos` on Windows), because a renamed row fails at composition, not at import;
 *   - the profile must declare the same peer set the kit imports, because the
 *     resolver only routes a linked package to the installation's copy at a
 *     position where the importing manifest declares that peer.
 *
 * Reading `app.asar` needs an asar-aware `fs`, which is exactly what the app's own node is.
 * Run it with the app's node (see command below); a plain node cannot see inside the archive.
 *
 *   "D:\APP\DSH\resources\runtime\primary-runtime\dependencies\node\bin\node.exe" \
 *     tools/check-host-compat.mjs
 *
 * Options:
 *   --app <dir>   installation folder (default: D:\APP\DSH)
 *   --json        machine-readable report
 *
 * Exit codes: 0 all contracts present, 1 something is missing, 2 the archive could not be read.
 */

import { existsSync, readFileSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const argv = process.argv.slice(2);
const jsonOut = argv.includes('--json');
const appFlag = argv.indexOf('--app');
const appDir = appFlag >= 0 ? argv[appFlag + 1] : (process.env.DSH_APP_DIR ?? 'D:\\APP\\DSH');
const asarPath = join(appDir, 'resources', 'app.asar');
const asarRoot = `${asarPath}/dsh/node_modules/@deepseek-ai`;
/**
 * This kit's root. In the repo the check lives in `<kit>/tools/` (parent is the kit);
 * in a release the same file sits at the suite root beside `dsh-kit/` and `dsh-repair/`.
 */
const scriptDir = dirname(fileURLToPath(import.meta.url));
const kitRoot = [dirname(scriptDir), join(scriptDir, 'dsh-kit')]
  .find((dir) => existsSync(join(dir, 'cordis.patch.yml'))) ?? dirname(scriptDir);

if (!existsSync(asarPath)) {
  console.error(`找不到 ${asarPath}`);
  process.exit(2);
}

/**
 * Whether a host bundle patch names this package even though its folder is absent.
 *
 * Platform-only rows exist in the host's patch on every OS: `cua-macos` is listed in
 * `dsh-web-app/cua.patch.yml` but its package is not shipped in the Windows installer.
 * The kit mirrors that row to pin the provider config, so the name is still a real host
 * contract; only the folder is missing here. Accept the name while the host patch itself
 * still declares it.
 *
 * @param {string} name - package folder name.
 * @returns {boolean} true when the host's cua patch mentions `@deepseek-ai/<name>`.
 */
function hostPatchMentions(name) {
  const text = readInside('dsh/node_modules/@deepseek-ai/dsh-web-app/cua.patch.yml');
  return typeof text === 'string' && text.includes(`'@deepseek-ai/${name}'`);
}

/**
 * Read a file from inside the archive.
 * @param {string} relative - path after `app.asar/`.
 * @returns {string | null} text, or null when the file is absent or unreadable.
 */
function readInside(relative) {
  try {
    return readFileSync(`${asarPath}/${relative}`, 'utf8');
  } catch {
    return null;
  }
}

/** @param {string} name - package folder name. @returns {boolean} whether it exists. */
function hasPackage(name) {
  try {
    return statSync(`${asarRoot}/${name}/package.json`).isFile();
  } catch {
    return false;
  }
}

const versionFile = readInside('package.json');
if (versionFile === null) {
  console.error('读不到 app.asar 内的 package.json：请用应用自带的 node 运行（见文件头命令）。');
  process.exit(2);
}
let hostVersion = 'unknown';
try {
  hostVersion = JSON.parse(versionFile).version ?? 'unknown';
} catch {
  hostVersion = 'unknown';
}

/**
 * One contract: a file plus the identifiers that must appear in it.
 *
 * Patterns are plain identifier checks on purpose: a host refactor renames formatting freely,
 * but a renamed slot, verb or service is exactly the breakage worth catching.
 *
 * @type {Array<{ name: string, file: string, needles: string[], why: string }>}
 */
const contracts = [
  {
    name: '会话视图与输入栏槽位',
    file: 'dsh/node_modules/@deepseek-ai/dsh-client-ui-conversation/src/client/contract/slots.ts',
    needles: ['conversation.view', 'conversation.input.left', 'conversation.input.dock'],
    why: '意图识别配置页签、审批/伪装两个拉杆、会话捕获',
  },
  {
    name: '聊天节点槽位（keyed）',
    file: 'dsh/node_modules/@deepseek-ai/dsh-client-ui-chat/src/client/apply.ts',
    needles: ['conversation.chat.node', 'conversation.chat.user.content'],
    why: '守护行/放行行/失败行渲染；@文件蓝字与消息编辑',
  },
  {
    name: '节点定义注册表（含重复拒绝）',
    file: 'dsh/node_modules/@deepseek-ai/dsh-client-ui-conversation/src/client/conversation/definition-registry.ts',
    needles: ['registerDefinition('],
    why: '注册守护行/失败行 Definition',
  },
  {
    name: '重复 kind 会被拒绝',
    file: 'dsh/node_modules/@deepseek-ai/dsh-client-ui-conversation/src/client/conversation/event-registry.ts',
    needles: ['is already registered'],
    why: '我们靠这条报错判断宿主是否已占用 turn-error',
  },
  {
    name: '页签由槽条目生成',
    file: 'dsh/node_modules/@deepseek-ai/dsh-client-ui-conversation/src/client/apply.ts',
    needles: ["slots.entries('conversation.view')"],
    why: '配置页签动态注册/注销的前提',
  },
  {
    name: '提示词分节接口',
    file: 'dsh/node_modules/@deepseek-ai/dsh-system-prompt/src/index.ts',
    needles: ['section('],
    why: '三个预设的身份、部署覆盖、语言、诊断说明',
  },
  {
    name: '身份分节名（我们覆盖这两节）',
    file: 'dsh/node_modules/@deepseek-ai/dsh-system-prompt/src/index.ts',
    needles: ['PERSONA_PREFIX_SECTION', 'PERSONA_SUFFIX_SECTION', 'deployment:persona-prefix', 'deployment:persona-suffix'],
    why: 'strict.json 可编辑身份替换的就是这两节',
  },
  {
    name: '模型流事件',
    file: 'dsh/node_modules/@deepseek-ai/dsh-llm/src/index.ts',
    needles: ['llm/stream'],
    why: '守护判定与重写全部挂在这里',
  },
  {
    name: '网页路由承载',
    file: 'dsh/node_modules/@deepseek-ai/dsh-host-webserver/src/index.ts',
    needles: ['register('],
    why: '四条宿主路由：policy / config / report / input',
  },
  {
    // 0.3.0 moved the `Session` interface out of the package root: `index.ts` now
    // re-exports types only, so the reads are checked where they are declared.
    name: '会话事件快照',
    file: 'dsh/node_modules/@deepseek-ai/dsh-session/src/session.ts',
    needles: ['snapshotEvents', 'readEvents'],
    why: '执行分按增量游标读取工具事件',
  },
  {
    // 0.2.x exported the writer from `@deepseek-ai/dsh-session`; 0.3.0 moved it,
    // with `pluginRecordOf`, to the package that owns `ctx.sessions`.
    name: '会话插件记录写入',
    file: 'dsh/node_modules/@deepseek-ai/dsh-session-store/src/index.ts',
    needles: ['appendPluginRecord', 'pluginRecordOf'],
    why: '判定行与审批卡写入会话记录',
  },
  {
    name: 'profile 上下文与 bundles 清单',
    file: 'dsh/node_modules/@deepseek-ai/dsh-app-boot/src/profile.ts',
    needles: ['profile.bundles', 'bundles'],
    why: '安装器写入的两条 bundle 依赖',
  },
  {
    name: 'profile 目录服务',
    file: 'dsh/node_modules/@deepseek-ai/dsh-app-boot/src/profile-context.ts',
    needles: ['profileContext'],
    why: '定位 <profile>/refusal-reverse.json',
  },
  {
    name: 'patch 方言（cordis.patch.yml）',
    file: 'dsh/node_modules/@deepseek-ai/dsh-app-boot/src/index.ts',
    needles: ['cordis.patch.yml'],
    why: '我们的插件行与三个预设都写在 patch 里',
  },
  {
    name: '压缩摘要包',
    file: 'dsh/node_modules/@deepseek-ai/dsh-compaction-basic/src/summarizer.ts',
    needles: ["purpose: 'compaction'", 'compacted-summary'],
    why: '我们按 purpose 识别压缩调用（目前不改摘要）',
  },
];

const requiredPackages = [
  'dsh-client-ui-conversation',
  'dsh-client-ui-chat',
  'dsh-system-prompt',
  'dsh-llm',
  'dsh-session',
  'dsh-session-store',
  'dsh-host-webserver',
  'dsh-app-boot',
  'dsh-agent-preset',
  'dsh-compaction-basic',
  'dsh-agent-instructions',
  'dsh-time-context',
  'dsh-plan-mode',
  'dsh-persona',
  // Rows the three presets name; a rename here breaks composition, not import.
  'dsh-tool-document',
  'dsh-tool-registry-ptc',
  'dsh-llm-deepseek-api-key',
  'dsh-llm-deepseek-account',
];

const results = [];
for (const contract of contracts) {
  const text = readInside(contract.file);
  if (text === null) {
    results.push({ ...contract, ok: false, missing: [`文件缺失：${contract.file}`] });
    continue;
  }
  const missing = contract.needles.filter((needle) => !text.includes(needle));
  results.push({ ...contract, ok: missing.length === 0, missing });
}
for (const pkg of requiredPackages) {
  results.push({
    name: `包 ${pkg}`,
    ok: hasPackage(pkg),
    why: 'cordis.patch.yml / profile 行需要解析到它',
    missing: hasPackage(pkg) ? [] : ['目录不存在'],
  });
}

/**
 * Every `@deepseek-ai/*` package this kit's patch names.
 *
 * A row whose package was renamed in a host release does not fail at import: the
 * row simply never activates, and the mode it belongs to silently loses a tool.
 * So the patch is read and each named package is resolved, which catches a rename
 * in the installation without a hand-kept list of row names.
 *
 * @returns {{ names: string[], text: string | null }} the package names the patch names, and the patch text.
 */
function patchPackages() {
  let text;
  try {
    text = readFileSync(join(kitRoot, 'cordis.patch.yml'), 'utf8');
  } catch {
    return { names: [], text: null };
  }
  const names = new Set();
  for (const match of text.matchAll(/^\s*-?\s*name:\s*['"]?([^'"\s]+)['"]?\s*$/gmu)) {
    const specifier = match[1];
    if (!specifier.startsWith('@deepseek-ai/')) continue;
    const segments = specifier.split('/');
    names.add(`${segments[0]}/${segments[1]}`);
  }
  return { names: [...names].sort(), text };
}

const patch = patchPackages();
if (patch.text === null) {
  results.push({
    name: '预设引用的宿包包名',
    ok: false,
    why: '读不到本套件的 cordis.patch.yml',
    missing: [join(kitRoot, 'cordis.patch.yml')],
  });
} else {
  const missing = patch.names.filter((specifier) => {
    const name = specifier.split('/')[1];
    return !hasPackage(name) && !hostPatchMentions(name);
  });
  results.push({
    name: '预设引用的宿包包名',
    ok: missing.length === 0,
    why: '三个预设按名字组合行；宿主改名后行会静默不激活',
    missing,
  });
}

/**
 * Peers this kit imports, as declared by its own manifest.
 *
 * The resolver routes a linked package to the installation's copy only at an
 * ancestor `node_modules` position where the importing manifest declares that
 * name as a peer. An import without the matching declaration resolves to nothing,
 * or to a stale physical copy, and the feature disappears silently.
 *
 * @returns {{ ok: boolean, missing: string[] }} whether every imported host package is declared.
 */
function undeclaredPeers() {
  let manifest;
  try {
    manifest = JSON.parse(readFileSync(join(kitRoot, 'package.json'), 'utf8'));
  } catch {
    return { ok: false, missing: ['package.json 读不到或不是 JSON'] };
  }
  /** Packages this kit imports at run time; keep in step with the imports under `lib/`. */
  const imported = ['@deepseek-ai/dsh-llm', '@deepseek-ai/dsh-session', '@deepseek-ai/dsh-session-store', '@deepseek-ai/dsh-tools'];
  const declared = new Set(Object.keys(manifest.peerDependencies ?? {}));
  const missing = imported.filter((specifier) => !declared.has(specifier));
  if (!Object.hasOwn(manifest.engines ?? {}, 'dsh')) missing.push('engines.dsh');
  return { ok: missing.length === 0, missing };
}

const peers = undeclaredPeers();
results.push({
  name: 'peer 声明覆盖实际导入',
  ok: peers.ok,
  why: 'linked 插件只对已声明 peer 的包走宿主的副本',
  missing: peers.missing,
});

/**
 * Whether the suite's own manifests admit this host version.
 *
 * The host gates a plugin (or bundle) on `engines.dsh` before loading it: a range
 * that stops at 0.3.0-rc.1 makes 0.4.0-rc.1 list the whole suite as
 * "版本不兼容·未运行" — no row loads. A host upgrade therefore needs this range
 * widened even when every contract below still exists. The host's own semver
 * (with includePrerelease, exactly as dsh-app-boot evaluates it) decides.
 *
 * @returns {{ ok: boolean, missing: string[] }} whether both manifests accept hostVersion.
 */
function enginesAcceptHost() {
  let semver;
  try {
    semver = createRequire(import.meta.url)(join(asarPath, 'dsh', 'node_modules', 'semver'));
  } catch {
    return { ok: false, missing: ['宿主自带的 semver 读不到，无法评估 engines.dsh'] };
  }
  const bad = [];
  const manifests = [['dsh-kit', join(kitRoot, 'package.json')]];
  const repairDir = join(kitRoot, '..', 'dsh-repair');
  if (existsSync(join(repairDir, 'package.json'))) manifests.push(['dsh-repair', join(repairDir, 'package.json')]);
  for (const [label, file] of manifests) {
    let manifest;
    try { manifest = JSON.parse(readFileSync(file, 'utf8')); } catch { bad.push(label + ': package.json 读不到'); continue; }
    const range = manifest.engines?.dsh;
    if (typeof range !== 'string' || range.trim() === '') { bad.push(label + ': 缺 engines.dsh'); continue; }
    let ok = false;
    try { ok = semver.satisfies(hostVersion, range, { includePrerelease: true }); } catch { ok = false; }
    if (!ok) bad.push(label + ' engines.dsh = "' + range + '" 不接受宿主 ' + hostVersion);
  }
  return { ok: bad.length === 0, missing: bad };
}

const engines = enginesAcceptHost();
results.push({
  name: 'engines.dsh 接受当前宿主版本',
  ok: engines.ok,
  why: '宿主先按 engines.dsh 放行；范围不包含新版本时整套「版本不兼容·未运行」',
  missing: engines.missing,
});

const failed = results.filter((entry) => entry.ok !== true);
const report = {
  appDir,
  hostVersion,
  checkedAt: new Date().toISOString(),
  total: results.length,
  failed: failed.length,
  results: results.map((entry) => ({
    name: entry.name,
    ok: entry.ok,
    why: entry.why,
    missing: entry.missing,
  })),
};

if (jsonOut) {
  process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
} else {
  console.log(`宿主版本: ${hostVersion}   (${appDir})`);
  console.log(`检查 ${String(report.total)} 项，失败 ${String(report.failed)} 项`);
  console.log('');
  for (const entry of results) {
    if (entry.ok) {
      console.log(`✅ ${entry.name}`);
      continue;
    }
    console.log(`❌ ${entry.name}  —  ${entry.why}`);
    for (const item of entry.missing) console.log(`     · ${item}`);
  }
}
process.exit(report.failed === 0 ? 0 : 1);
