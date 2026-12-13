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
import { join } from 'node:path';

const argv = process.argv.slice(2);
const jsonOut = argv.includes('--json');
const appFlag = argv.indexOf('--app');
const appDir = appFlag >= 0 ? argv[appFlag + 1] : (process.env.DSH_APP_DIR ?? 'D:\\APP\\DSH');
const asarPath = join(appDir, 'resources', 'app.asar');
const asarRoot = `${asarPath}/dsh/node_modules/@deepseek-ai`;

if (!existsSync(asarPath)) {
  console.error(`找不到 ${asarPath}`);
  process.exit(2);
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
    name: '会话事件快照与插件记录',
    file: 'dsh/node_modules/@deepseek-ai/dsh-session/src/index.ts',
    needles: ['snapshotEvents', 'appendPluginRecord'],
    why: '执行分读取工具事件；判定行与审批卡写入记录',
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
  'dsh-host-webserver',
  'dsh-app-boot',
  'dsh-agent-preset',
  'dsh-compaction-basic',
  'dsh-agent-instructions',
  'dsh-time-context',
  'dsh-plan-mode',
  'dsh-persona',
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
