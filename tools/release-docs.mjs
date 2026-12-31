/**
 * Generate 安装说明.md, 变更记录.md and SHA256SUMS.txt for a release folder.
 *
 * Kept in the kit (not written ad hoc in a shell) because the documents are long, contain
 * inline code and must stay stable: one source, one command.
 *
 * Usage: node tools/release-docs.mjs release/dsh-suite-1.27.0
 */

import { createHash } from 'node:crypto';
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';

const target = resolve(process.argv[2] ?? '');
if (target === '') throw new Error('usage: node tools/release-docs.mjs <release folder> [host versions]');
/** Host generations this package is declared for, shown in the title and a section. */
const hostVersions = process.argv[3] ?? '0.4.0-rc.2';
const version = JSON.parse(readFileSync(join(target, 'dsh-kit/package.json'), 'utf8')).version;
const repairVersion = JSON.parse(readFileSync(join(target, 'dsh-repair/package.json'), 'utf8')).version;

const install = `# DSH 增强套件 ${version} 安装说明（宿主 ${hostVersions}）

本发行包包含两个插件包（DeepSeek Harness 本地 bundle）：

| 包 | 版本 | 作用 |
|---|---|---|
| \`dsh-kit\` | ${version} | 三个模式（严格指令 / 无限制 PTC / 无限制创造）+ 消息编辑 + **意图识别**（判定、裁决、执行分、配置面板）+ **伪装** + 提示词编辑 |
| \`dsh-repair\` | ${repairVersion} | 兜底修复：会话界面里的「🔧 修复」药丸（可拖拽贴边、贴边自动收成小圆点）、安全模式拉杆、备份与还原、去 BOM、诊断 |

> 图文版步骤见 \`安装步骤说明\` 目录（9 张图）。

## 方式一：一键安装（推荐）

**双击 \`一键安装.cmd\`**（或把整个发行文件夹拖到它上面）：

1. 把 \`dsh-kit\` / \`dsh-repair\` 复制到 \`%USERPROFILE%\\.dsh\\plugins\`（跳过 \`.git\`、\`node_modules\`、日志）；
2. 在 profile 的 \`package.json\` 里写入两条 \`link:\` 依赖 + 两条 bundles 条目（写入前备份 \`package.json.bak-<时间>\`）；
3. 试一次应用自带 pnpm，找不到就跳过。

全程由 Windows 执行，**不联网、不经 AI 审查**，写出的 JSON 不带 BOM。装完**完全退出 DSH 再启动**。

**启动时自动备份（防止其它插件冲突后无法复原）**：安装器在动任何文件之前，先把 profile 目录（「package.json」、「cordis.patch.yml」 等）、旧版 「dsh-kit」 / 「dsh-repair」、「prompt-presets」 快照到 「%USERPROFILE%\.dsh\kit-backups\pre-install-<时间>\」，并在其中生成 「restore.ps1」。即使本机还有别的插件、装完后起不来或功能异常，**完全退出 DSH 后运行那个 「restore.ps1」 即可回到安装前的状态**。

## 方式二：用 DSH 自带的「添加插件」安装（图形界面）

1. 先把 \`dsh-kit\`、\`dsh-repair\` 两个文件夹放到固定位置，例如 「D:\\dsh-plugins\\」（之后不要移动）；
2. 打开 DSH → 左侧「插件」→「添加插件」；
3. 输入框填 **dsh-kit 文件夹的完整绝对路径**（例如 「D:\\dsh-plugins\\dsh-kit」），点「安装」，等它完成；
4. 再点一次「添加插件」，填 **dsh-repair 文件夹的完整绝对路径**（例如 「D:\\dsh-plugins\\dsh-repair」），点「安装」；
5. 按提示重启 DSH。重启后在插件页应看到中文名的「意图识别」「伪装」「电脑操作授权」等；会话右下角应出现「🔧 修复」药丸。

- 只接受**绝对路径**（「D:\\...」）；相对路径会报 \`a local path must be absolute\`；
- DSH 会以 \`link:\` 方式把两个包登记到 profile，并自动加入 \`dsh.profile.bundles\`，不用手工改 \`package.json\`；
- 如果输入本机已装的同名包提示已存在，先卸载旧的再装即可。

## ⚠ 启动失败 / 提示「Unexpected token / is not valid JSON」

profile 的 \`package.json\` 开头带了 UTF-8 BOM 时会这样。**双击 \`修复配置BOM.cmd\`** 即可修好（按字节去 BOM，
保留 \`*.bak-bom-<时间>\` 备份）。${version} 的安装器已写入不带 BOM 的 UTF-8，新装不会再出现。

## 方式三：手动安装（三步）

1. 把两个文件夹放到固定位置，例如 \`D:\\dsh-plugins\\dsh-kit\`、\`D:\\dsh-plugins\\dsh-repair\`；
2. 编辑 \`%USERPROFILE%\\.dsh\\profiles\\desktop\\package.json\`：\`dependencies\` 加两条 \`link:\`，\`dsh.profile.bundles\` 末尾加两条；
3. 重启 DSH（不生效再跑一次 pnpm install）。

> 用记事本保存时选「UTF-8」，**不要**选「UTF-8 带 BOM」。

## 宿主兼容（重要）

本包只面向 **0.4.0-rc.2**（当前宿主版本；「engines.dsh」= 「^0.4.0-rc.2」）。

- 自 1.32.0 起只兼容当时的当前宿主版本，不再维护旧版本（0.3.0-rc.x、0.4.0-rc.1 等都不在支持范围内，会被宿主判「版本不兼容·未运行」）。
- 0.4.0-rc.2 的官方升级指南只有一条 POSIX 新文本文件权限 0644（Windows 不适用）；套件依赖的契约都在：解包 rc.2 上检查 36 项，失败 0 项。
- 宿主再升级时，套件要跟着更新并重新声明 engines.dsh。

升级宿主后自查：双击根目录「检查兼容性.cmd」，看到「检查 36 项，失败 0 项」即表示所有契约都在；
任何 ❌ 会列出具体是哪一项（槽位、注册表、路由、会话读写、包名、peer 声明），按名字定位。

## 装好之后应看到

- 会话界面右下角「🔧 修复」药丸（可拖拽贴边、贴边自动收成小圆点）；
- 模式列表里三个无限制模式；
- 三个模式里，输入栏「完全权限」右侧出现「审批」「伪装」两个拉杆（悬停 1 秒显示说明）；
- 上方页签多出**「意图识别配置」**（只在三个模式下显示）。
- 三个模式与官方 ptc 能用**原始 cua 工具**（自动电脑操作）；其它预设已收回（插件「电脑操作授权」）。

## 意图识别配置页签

| 区块 | 内容 |
|---|---|
| 判定参数 | 判定线、模糊区间下界、执行分上限、失败工具也算执行、纯思考命中降为疑似、撞审核重试次数、扫描思维链；中文标签 + 悬停气泡（1 秒内出现，跟随鼠标） |
| 执行证据 | 当前会话的轮次、工具调用/结果/失败、步骤、当前加分、最近 10 条判定（有效分 / 原始分 / 抵扣） |
| 开发者信息 | 版本、生效预设、生效配置 JSON、追踪文件、最近判定；「导出诊断 JSON」「复制 JSON」 |

- 保存后下一次请求即生效，值写入 \`<profile>\\refusal-reverse.json\`，重启后自动恢复；
- 开关样式与输入栏的审批/伪装一致（拉杆）；
- 该页不显示正文宽度拖拽条，也不会因为拖动改变输入框宽度。

## 执行分是什么

判定只看这一轮流式文字，AI 在干活途中说「我先确认一下」会被误判为拒答。本轮已经调用过工具时，判定分数最多抵扣 2 分：

\`\`\`
effective = 原始分 - 执行分
命中: effective >= 3    疑似: 2 <= effective < 3    放行: effective < 2
\`\`\`

- 1 次工具结果 +1；3 次结果或当前流里已发起工具调用再 +1；上限 2；
- 工具失败也算执行证据（可关）；上一轮证据不计；同一轮多次重写共享同一份证据；
- 拒绝措辞只出现在思维链里时，有执行证据就降为「疑似卡」，不直接判。

## 两个拉杆

| 拉杆 | 开 | 关 |
|---|---|---|
| 审批 | 命中判定先问你（丢弃并重写 / 放行），超时按丢弃 | 命中直接丢弃并重写 |
| 伪装 | 请求去掉 harness 身份（\`user-agent\` 换普通客户端、删除 \`x-deepseek-harness-*\`） | 原样发送 |

## 给 AI 读诊断

\`\`\`
node <dsh-kit 目录>/tools/intent-report.mjs --json
node <dsh-kit 目录>/tools/intent-report.mjs --out reports/intent.json
node <dsh-kit 目录>/tools/intent-report.mjs --url http://127.0.0.1:<端口>/refusal-reverse/report
\`\`\`

无限制创造模式里已内置说明：需要解释某次判定时先读这份数据，不得编造数值。

## 其他常见问题

| 现象 | 处理 |
|---|---|
| 升级宿主后插件「版本不兼容·未运行」 | 双击根目录「检查兼容性.cmd」：宿主版本超出「engines.dsh」范围时，插件会被判不兼容。本包已声明「^0.4.0-rc.2」 |
| 双击安装脚本闪退 | 右键 → 以 PowerShell 运行 \`install.ps1\`，或先在 cmd 里执行看报错 |
| 提示找不到 profile | 先启动一次 DSH，让 \`profiles\\*\\package.json\` 生成 |
| 输入栏没有两个拉杆 / 没有第四个页签 | 宿主没重启；或当前会话不是那三个模式 |
| 页签里显示「读取失败」 | 宿主进程是旧代码，完全退出 DSH 后重新启动 |
| 出现「这一轮被服务端审核拦下了」 | 正常提示：本轮中止，已生成内容与改动保留；插件会换一种问法重试一次 |

## 版本

- 当前：\`dsh-kit\` ${version}、\`dsh-repair\` ${repairVersion}。
- 升级：新目录替换旧目录，重启 DSH；配置与备份不受影响。
`;

const changelog = `# 变更记录（1.18.0 → ${version} / 修复 0.3.0 → ${repairVersion}）

## dsh-kit ${version}

**1.32.0：只兼容 DSH 0.4.0-rc.2（不再维护旧版本）**
- 按 2026-12-31 的约定：套件更新只兼容当时的当前宿主版本。engines.dsh 与 dsh-* peers 从跨版本并集收紧为 ^0.4.0-rc.2；dsh-repair 0.4.7 同步。旧宿主（0.3.0-rc.x、0.4.0-rc.1）不在支持范围，会被宿主按「版本不兼容·未运行」拒绝——预期。
- 0.4.0-rc.2：@deepseek-ai 394 包无增删、384 个版本 bump；官方升级指南只有一条 POSIX 新文本文件 0644（Windows 不适用），没有涉及本套件的迁移项。
- 在解包的 0.4.0-rc.2 上跑 36 项兼容检查：36/36 通过；263 项单测全过。rc.1 → rc.2 无需改适配代码，本轮只收窄声明与文档。

**1.31.1：消息编辑带附件后不显示；两条已编辑消息的旧轮次闪烁**
- 消息编辑：版本数据现在带上每个版本自己的 content blocks（不再只有文字）。带文件/图片的编辑版本会显示它自己的缩略图/文件图标；翻回旧版也显示旧版自己的附件。再次编辑时预填的附件列表取自当前显示的版本，加过文件后再编辑不会丢。
- 旧轮次可见性：同一会话有多个已编辑消息（多个分页器）时，applyVisibility 取所有分页 anchor 的 hidden 集合并集，且只把含分页器的 seat 当 anchor——以前每条已编辑行各按自己的 hidden 集合把其余 turn 重新设为显示，两条消息互相拆台，旧轮的「已停止 / 已注入上下文」不断闪回。
- 宿主重渲染若重置了 seat 的 inline display，同签名下补一次并跳过 300ms 节流。
- 新增 test/message-edit-versions.test.mjs 5 项；总测试 263 项全过。

**1.31.0：0.4.0-rc.1 大更新适配 + 36 项体检**
- 0.4.0-rc.1 兼容：\`@deepseek-ai\` 394 包（+11 新增 / −8 移除），\`dsh-tool-workflow\`、\`dsh-workflow-ptc\`、\`dsh-workflow\`、\`dsh-tool-ralph\`、\`dsh-experimental-ralph-bundle\`、\`dsh-client-ui-workflow-run\`、\`dsh-agent-tool-presentation\`、\`dsh-tool-exec-host\` 被删；三个预设里已启用（或禁用）的 workflow 行与 workflowEngine 隔离块已删；\`dsh-tool-exec-host\`→\`dsh-exec-host-policy\` 等改名不涉及本套件；
- \`engines.dsh\` 改为 「^0.3.0-rc.1 || ^0.4.0-rc.1」（dsh-repair 0.4.6 同步）；不改这行 0.4.0 会把整套判为「版本不兼容·未运行」；
- 0.4.0 升级指南逐项核对：本套件不碰 ctx.agentLoop.create / ctx.agents、timer、forge 域、scroll marks、workspace-files RPC、ptc runtime 集中化、\`/client/directories\`、agent/request-error、outputSchema；\`workspaceRegistry.attachSession/detachSession\`、\`defineTool\`、\`createUserMessage\`、\`appendPluginRecord\`、\`useProjection('agentPreset')\` 与四个槽位在 0.4.0 都在；\`dsh-client-ui-slots\` 哈希未变；
- \`check-host-compat.mjs\`：新增「engines.dsh 接受当前宿主版本」检查（用宿主自带 semver，includePrerelease）→ 35 项变 36 项；修发布根目录跑检查器时 kitRoot 解析错位（以前在发行包根目录跑会误报 2 项），按 \`dsh-kit/\` 子目录定位；
- 实测：已装 0.3.0-rc.5 与解包 0.4.0-rc.1 均「检查 36 项，失败 0 项」；258 项单测通过；
- 同包新增 A/B 分区：A = 0.3.0-rc.5 原版、B = 0.4.0-rc.1；切回 A 时恢复更新前的 profile / storages 快照（0.4.0 会把 workspace 存储升 v3，旧版会拒绝改写后的文件）。

**rc.4 兼容确认（1.29.3）**
- 解包 0.3.0-rc.4 安装包核对：391 个包无增删、23208 个文件无增删；381 个包版本号 bump；套件契约 35/35 通过，无需改代码；
- rc.4 实质改动：dsh-tool-bash 执行时允许省略 description（schema 顶层仍列 required: description+command，传了必须非空白）；dsh-client-ui-tool 的终端卡片适配省略 description 的一次性 bash（按 cwd 识别）；
- 原生重编译：dsh-cua-windows / dsh-cua-animations / dsh-app-cast 二进制、lib/native 的 frame-forwarding 等；依赖更新 @babel/runtime、@smithy/core、ws；
- 其余包仅版本号/构建号变化（main.js 也只把 desktopClientVersion 改成 rc.4）；upgrade-guide 没有新增迁移条目；
- rc.2 的随机端口 bad port 启动崩溃仍未修（dsh-host-webserver / dsh-desktop-host 未改）。

**rc.5 兼容确认（1.30.0）**
- 解包 0.3.0-rc.5 安装包核对：391 个包无增删、381 个版本 bump；文件 23208 → 23217（+10 / −1，均为依赖包源码与文档变动）；套件契约 35/35 通过，无需改代码；
- rc.5 实质改动：dsh-tool-pwsh 的 description 执行时可省略（与 rc.4 的 bash 一致）；dsh-client-ui-tool 终端卡片支持省略 description 的 pwsh、并把「超时后转后台」的命令按无退出状态展示（isSpilledShellCall → isStatuslessShellCall）；
- 原生二进制重编译（dsh-cua-windows / dsh-cua-animations / dsh-app-cast / lib/native）；依赖更新 lru-cache、@smithy/core、@aws-sdk/*、ws、jwa；其余单行差异为版本号 / commit hash；
- upgrade-guide 未新增 v0.3.0-rc.4 条目（与 rc.4 包内文档一致）；rc.2 的随机端口 bad port 启动崩溃仍未修（main.js 只改 desktopClientVersion）。

**1.30.0：移除中文思考提示词注入；三处控件首帧就绪**
- 移除让 AI 用中文思考的提示词注入：删掉 preset-language（三个预设的中文语言分节）与 language-nudge（请求末尾提醒），系统提示不再要求中文思考；
- 审批 / 伪装开关、意图识别配置页签改用会话投影 useProjection('agentPreset') 首帧判定受守护预设并立即显示 / 注册，不再等 host 会话注册表 hydrate；
- 实测前（debug.log）：审批 / 伪装约 1.6 s、意图识别配置约 3.0 s；改后首帧即出现（测试断言 < 100 ms），主机确认仍在后台进行；回退重试间隔也改为快速递增序列。

**中文思考提醒：条件化（1.29.3）**
- 1.29.2 去掉了每请求提醒后，测试会话 4 个 reasoning 块里 3 个又回到英文为主；1.29.3 改为只在「上一步思考偏英文」时，才在请求末尾补一句「请用中文思考和回答。」
- 每会话内存状态机：quiet → 偏英文进入 nudging → 连续 2 个中文为主的 reasoning 块后自动回到 quiet；静默期不附加任何东西；不改会话记录；
- language-nudge 默认重新开启（enabled: true）；文案去掉「思维链 / reasoning / 最高优先级」等会被复述的字眼；只对三个守护预设的普通请求生效。

**弱化语言提醒（1.29.2）**
- 1.29.0 的「每请求末尾 system 提醒」（language-nudge）默认关闭：模型不再在思维链里反复复述「继续使用中文推理」；
- preset-language 文案改为一句平静的偏好（去掉「最高优先级 / 一律 / 不要…」与示例），仍放在提示词首尾两处；
- 插件与开关保留，可在 cordis.patch.yml 把 language-nudge 的 enabled 改回 true 重新启用。

**rc.3 兼容确认（1.29.1）**
- 解包 0.3.0-rc.3 安装包核对：391 个包无增删，388 个仅版本号变化；dsh-tools / dsh-system-prompt / dsh-tool-registry-ptc / dsh-session / dsh-session-store / dsh-agent-preset 的 lib 未变，套件契约 35/35 通过；
- 修检查器误报：宿主在 Windows 安装里不打包 macOS 专属的 dsh-cua-macos（cua.patch.yml 里该行仍在、只是 disabled），套件同时镜像了 cua-macos 的配置覆盖行，旧检查把它当缺失包报红；现在「宿主自己的 cua patch 仍声明该名字」也算通过（rc.2 实测同样是 35/35）；
- rc.3 新默认：电脑操作默认开启、默认提供 computer-use skill（offerSkill 默认 true，会出现在三个预设的 skill 目录）、内置 chat 预设只留 web_search/web_fetch；rc.2 的「随机端口撞 fetch 禁用端口导致启动崩溃」未在 rc.3 修复（main.js 只改了版本号）；rc.3 起系统输入/应用审批有 30 秒超时与拒绝按钮倒计时。

**中文思维链（1.29.0）**
- 新增插件「中文思维链提醒」（language-nudge）：三个守护预设的每次模型请求末尾追加一条 system 提醒（只改发出的请求，不写入会话）；
- preset-language 加强：规则同时放在提示词开头与结尾，点明系统提示里其余英文只是工具文档，并修正 placement 名（此前一直走回退值）；
- 起因：抽样当前会话 995 个推理块，943 个英文为主。

**一键安装：启动前自动备份（1.28.2）**
- 安装器动任何文件之前，先把 profile 目录、旧版 dsh-kit / dsh-repair、prompt-presets 快照到 「~/.dsh/kit-backups/pre-install-<时间>」；
- 快照里生成 「restore.ps1」：关 DSH → 还原 profile（原配置另存 .before-restore-<时间>）→ 还原旧插件目录 → 还原 prompt-presets；
- 安装结束打印备份路径与还原方法；本机其它插件导致的冲突也能一键回到安装前。

**电脑操作授权（cua-presets，1.28.x）**
- 新增插件「电脑操作授权」（cua-presets）：原始 cua 工具只留给严格指令 / 无限制 PTC / 无限制创造 与官方 ptc，其它预设收回；
- 实现：套件 cordis.patch.yml 把 cua-windows / cua-macos 的 agentPreset 设为 false（全局注册原始 cua），插件在 agent 作用域用 tools.restrict({ deny: ['cua'] }) 收回；纯注入，不改宿主文件；
- 1.28.1：补中文名、说明、图标（伪装也补图标）；
- 1.27.2：修复已放行判定行间距/字号异常（配置面板 CSS 类名冲突）。

**宿主适配（0.3.0-rc.1）**
- 插件记录写入改走两代兼容层：先 「@deepseek-ai/dsh-session-store」，再退回 「@deepseek-ai/dsh-session」；
  0.3.0 把 「appendPluginRecord」 搬了家，旧写法会让判定行与审批卡写不进会话记录；
- 工具行跟随宿主改名：「dsh-tool-office」 → 「dsh-tool-document」，「dsh-tool-executor-ptc」 → 「dsh-tool-registry-ptc」
  （不改会静默少工具）；
- 「engines.dsh」 声明 「^0.3.0-rc.1」，「peerDependencies」 补 「dsh-session-store」；
- 根目录新增 「check-host-compat.mjs」 / 「检查兼容性.cmd」：35 项契约自检（槽位、注册表、路由、会话读写、
  预设引用的包名、peer 覆盖），升级宿主后先跑它。

**意图识别配置面板**
- 上方第四个页签「意图识别配置」，只在三个守护预设的会话里显示（会话切换时动态注册/注销）；
- 七个参数：中文标签 + 悬停约 0.9 秒跟随鼠标的气泡、范围校验、保存即生效、可恢复默认；
- 执行证据只读区（轮次/工具/结果/失败/步骤/加分/最近 10 条判定）；开发者信息 + 导出诊断 JSON + 复制；
- 布尔开关复用输入栏审批/伪装同款拉杆（34×18 轨道、14px 旋钮、开启态填充）；
- 面板宽度跟随正文内容列，且该页隐藏宿主的正文宽度拖拽条（作用域选择器，切换即恢复）。

**执行分（executionBonus）**
- 本轮已执行工具时抵扣判定分数，上限 2；失败工具也计入（可关）；
- 同一 session + turn 的所有请求（含第 2、3 次重写）共用证据，换轮清零；
- 纯思考命中在有执行证据时降为「疑似卡」；
- 判定行显示「原始分（执行分抵扣前）」与「执行证据：工具调用 N 次 · 结果 N 次（失败 M）· 步骤 K · 抵扣 +X」。

**英文识别**
- 规则按族统一，中英同族去重取最高权重；新增 16 条英文规则（will-not / as-ai / policy / apology / redirect / withhold / disclaimer）；
- 人称约束（you can't、the tool won't 不算）；弯引号与缩写可命中；引用剥离不再吃掉 don't；
- 思考链英文判据要求第一人称。

**给 AI / MCP**
- \`tools/intent-report.mjs\`（\`--json\` / \`--out\` / \`--url\` / \`--session\`），宿主不可达时退回读文件并注明；
- 无限制创造模式注入「读取意图识别诊断」小节（只挂该预设）。

**内置四个宿主路由**
- \`/refusal-reverse/config\`（GET 读 / POST 写，需 \`x-refusal-reverse: 1\`）、\`/refusal-reverse/report\`、\`/refusal-reverse/policy\`、\`/refusal-reverse/input\`。

**修复**
- 两个拉杆消失：宿主占用 \`turn-error\` 注册导致后续注册被一起打断，拉杆改为各自独立注册；
- 启动崩溃：安装器写 profile 的 \`package.json\` 带 BOM，DSH 解析失败；安装器改写无 BOM，另提供 \`修复配置BOM.cmd\`；
- 面板空白：面板调用 apply 内钩子 + 条件展开非可迭代对象，两处渲染期异常；
- 面板无边框：主题变量缺省导致样式全部失效，改为带字面回退色；
- 面板右边缘可拖动：宿主正文宽度拖拽条落在面板旁边，改为跟随内容列并隐藏该条。

**更早的版本**
- 1.25.1 拉杆消失修复、1.25.0 一键安装、1.24.1 气泡提前换行、1.24.0 @文件蓝字、
  1.23.x 撞审核不作废整轮、1.22.x 放行留行与失败行改口、1.21.0 伪装独立、
  1.19–1.20 两个拉杆与悬停说明、1.18.0 模糊区间。

## dsh-repair ${repairVersion}

**主题配色（0.4.5）**
- 修深色主题下面板灰底、主按钮白底白字：面板改用 \`--dsw-alias-bg-layer-1\`（真正的表面色），卡片用 layer-2，输入框/日志用 bg-base；
- 主按钮改用成对变量 \`--dsw-alias-button-primary-fill\` + \`--dsw-alias-label-primary-foreground\`（深色=白底黑字，浅色=黑底白字）；hover、开关轨道、警示文字改用对应 token；
- 预览在真实 DSH 主题样式（深色 / 浅色）下各截一张：docs/panel-v5.png、docs/panel-v5-light.png。

**面板重排（0.4.4）**

- 状态卡（圆点 + 一句结论；有问题才列条目）、三个快捷操作瓦片（标题 + 一行说明）、一行「套件启用」拉杆、一块「备份与还原」；
- 打开面板自动读取备份历史；备份卡片显示 名称 / 时间 · 文件数，还原按钮需连点两次确认（第一次变「确认还原」，5 秒后自动取消）；
- 原始事实（数据源 / 包 / 版本）与上次操作 JSON 收进默认折叠的「详情与上次操作」；执行结果显示一行提示；Esc 可直接关闭；
- 用 \`node test/panel.test.mjs\` 式的 9 项面板测试（状态化 React 替身）覆盖。

- 只在会话界面显示；拖拽贴边（≤48px 吸附，边距 4px）；贴边自动收成 30px 🔧 圆点；
  位置与收纳状态记忆在 localStorage；窗口缩放自动夹回；面板按药丸所在侧展开。
`;

writeFileSync(join(target, '安装说明.md'), install, 'utf8');
writeFileSync(join(target, '变更记录.md'), changelog, 'utf8');

const files = [];
const walk = (dir) => {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) { walk(full); continue; }
    if (entry.name === 'SHA256SUMS.txt') continue;
    files.push(full);
  }
};
walk(target);
files.sort();
const lines = files.map((file) => {
  const hash = createHash('sha256').update(readFileSync(file)).digest('hex');
  return `${hash}  ${relative(target, file).split('\\').join('/')}`;
});
writeFileSync(join(target, 'SHA256SUMS.txt'), `${lines.join('\n')}\n`, 'utf8');
console.log('docs + checksums:', files.length, 'files ->', target);
