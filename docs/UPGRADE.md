<!-- 当前支持范围 -->
> **当前（1.32.0 起）：只支持 DSH 0.4.0-rc.2。** 下面 1.0 ~ 1.31 与旧宿主有关的记录为历史存档，不再代表支持范围。

# 升级 DSH 前的检查清单

目标：升级到新版本（本次是 `0.3.0-rc.1`）后，**三个预设、两个拉杆、意图识别配置页签、修复药丸**都还在。
本清单按顺序执行即可；每一步都有可验证的输出，不靠猜。

---

## 0. 现在（升级前）

### 0.1 备份

```
powershell -NoProfile -ExecutionPolicy Bypass -File "D:\dsh-plugins\dsh-kit\tools\pre-update-backup.ps1"
```

> `-File` 按**当前目录**解析相对路径。PowerShell 提示符停在 `C:\Users\<你>` 时，
> 写 `dsh-kit\tools\...` 会报「实际参数不存在」。要么用上面的绝对路径，要么先
> `cd "D:\dsh-plugins"` 再运行。

生成 `D:\DSH-backups\<版本>-<时间>\`：

- `DSH\` —— 当前应用目录的完整副本（回滚用）；
- `profile\` —— `package.json`、`cordis.patch.yml`、`refusal-reverse.json`、`disguise.json`；
- `prompt-presets\` —— 可编辑的身份提示词；
- `plugins\` —— 当前 `dsh-kit` / `dsh-repair`；
- `restore.ps1` —— 一键回到现在的版本。

只想快照配置（不复制 1 GB 应用）：加 `-SkipApp`。

### 0.2 确认基线

```
"D:\dsh-plugins\dsh-kit\tools\检查兼容性.cmd"
```

（这个脚本用 `%~dp0` 定位自身，双击或在任意目录执行都可以。）

当前版本应输出 **检查 35 项，失败 0 项**。记下这一行：它是对照基线。

---

## 1. 升级

让更新器装完，**先别打开任何会话**（尤其是守护预设的会话）。

---

## 2. 升级后立刻检查（不启动会话）

```
dsh-kit\tools\检查兼容性.cmd
```

- **全部 ✅** → 进入第 3 步；
- **有 ❌** → 停在原地，把 `--json` 的输出发我：

  ```
  set ELECTRON_RUN_AS_NODE=1 && "%DSH_APP%\DeepSeek Harness.exe" dsh-kit\tools\check-host-compat.mjs --json > compat.json
  ```

  检查项的名字直接对应要改的地方（例如「聊天节点槽位（keyed）」失败 → 守护行渲染要换槽名）。

---

## 3. 启动后的四项验收

1. 模式列表里三个模式都在（严格指令 / 无限制 PTC / 无限制创造）；
2. 输入栏「完全权限」右侧有「审批」「伪装」两个拉杆；
3. 上方页签有「意图识别配置」，点进去参数能读出来；
4. 会话界面右下角有「🔧 修复」药丸。

四项都过 → 升级完成，正常使用。

---

## 4. 出问题怎么办

### 4.1 应用起不来 / 预设失效

1. 完全退出 DSH（含托盘）；
2. 运行备份里的 `restore.ps1` —— 应用目录与 profile 一起回到升级前；
3. 启动确认恢复；
4. 把 `compat.json` 发我，我在旧环境里改适配后再发新版。

### 4.2 只想先关掉我们的插件（安全模式）

不还原整个应用，只把我们的行摘掉，让应用先把基础功能跑起来：

- **profile 的 `package.json`**：把 `dsh.profile.bundles` 里的 `@local/dsh-kit`、`@local/dsh-repair` 两条删掉（`dependencies` 里的两条可留）；
- **profile 的 `cordis.patch.yml`**：把 `- id: preset-strict / preset-ptc-unrestricted / preset-cordis-unrestricted` 这三个预设整块，以及末尾 `message-edit` / `prompt-editor` / `workspace-archive` / `refusal-reverse` / `disguise` 五个宿主行删掉或注释；
- 重启应用 → 插件不再加载，会话仍可打开（但不再是我们三个模式）。

备份里这两个文件都在 `profile\` 下，改坏了直接覆盖回去。

---

## 5. 这次升级最可能动的契约（对应检查项）

| 检查项 | 对应功能 | 失效表现 |
|---|---|---|
| 会话视图与输入栏槽位 | 页签、两个拉杆、会话捕获 | 拉杆和页签消失 |
| 聊天节点槽位（keyed） | 守护行 / 放行行 / 失败行 | 判定行不显示 |
| 节点定义注册表 + 重复 kind 拒绝 | 注册 Definition、识别 `turn-error` 被占 | 判定行注册被拒（有日志） |
| 页签由槽条目生成 | 动态注册/注销页签 | 页签永远不出现或永远显示 |
| 提示词分节接口 / 身份分节名 | 三个预设的身份、覆盖、语言、诊断说明 | 提示词缺段或身份被覆盖掉 |
| 模型流事件 | 守护判定与重写 | 完全不判定（最隐蔽） |
| 网页路由承载 | policy / config / report / input 四条路由 | 拉杆不显示、面板「读取失败」 |
| 会话事件快照与插件记录 | 执行分、判定行、审批卡 | 执行分恒为 0、行不出现 |
| profile 上下文与 bundles 清单 | 插件登记、状态文件位置 | 插件不加载或状态丢失 |
| patch 方言 | 三个预设与插件行 | 应用启动即报行解析失败 |
| 压缩摘要包 | 我们只按 `purpose` 识别，不改摘要 | 无影响（仅日志） |

---

## 5.1 上两轮升级踩到的坑（0.3.0-rc.1）

| 现象 | 原因 | 已做的适配 |
|---|---|---|
| 插件列表显示「版本不兼容·未运行」，行全没挂载 | `engines.dsh` 范围写成 `^0.2.3-alpha.2`，拒绝了 0.3.0 | 声明改为 `^0.3.0-rc.1`；版本不匹配时宿主会直接拒绝，不会再半挂 |
| 判定行/审批卡不出现（无报错） | 0.3.0 把 `appendPluginRecord` 从 `dsh-session` 搬到 `dsh-session-store` | `lib/plugin-record.js` 先查 store 再退回旧包 |
| 预设里少工具（无报错） | 宿主把两行改名：`dsh-tool-office`→`dsh-tool-document`、`dsh-tool-executor-ptc`→`dsh-tool-registry-ptc` | `cordis.patch.yml` 跟随改名 |

这三条对应检查器里的三类项：**包能否解析**、**会话读写**、**预设引用的宿包包名**。
新版本如果再改名，这三类会第一时间变红。

### 当前版本矩阵

| 发行包 | 适用宿主 |
|---|---|
| `dsh-suite-1.30.0-0.3.0-rc.5.zip` | **0.3.0-rc.1 ~ rc.5**（kit 1.30.0 + repair 0.4.5；35/35 契约在 rc.5 解包目录实测通过） |
| `dsh-suite-1.29.3-0.3.0-rc.4.zip` | **0.3.0-rc.1 ~ rc.4**（kit 1.29.3 + repair 0.4.5；35/35 契约在 rc.4 解包目录实测通过） |
| `dsh-suite-1.29.1-0.3.0-rc.3.zip` | **0.3.0-rc.1 / rc.2 / rc.3**（kit 1.29.1 + repair 0.4.5；35/35 契约在 rc.3 解包目录实测通过） |
| `dsh-suite-1.27.1-0.3.0-rc.1.zip` | **0.3.0-rc.1 与 0.3.0-rc.2**（`engines.dsh: ^0.3.0-rc.1`，同元组预发布均接受） |
| `dsh-suite-1.27.0.zip` | 0.2.3-alpha.2（最后一个 0.2.x 包） |

**不要跨行安装**：1.27.1 的预设行名在 0.2.x 上解析不到包；1.27.0 的 `engines` 范围在 0.3.0 上会被拒。

## 6. 之后每次都这样用

- 升级前：`pre-update-backup.ps1` + `检查兼容性.cmd`（记基线）；
- 升级后、开会话前：`检查兼容性.cmd`；
- 两行都绿 → 正常用；有红 → 先回滚，再适配。

## 7. 0.3.0-rc.3 解析（2026-12-16）

- 包：391 → 391（无增删）；388 个版本号 bump；没变的只有 libreoffice-kit、libreoffice-kit-win32-x64、node-addon-system。
- 实质改动的包：dsh-cua（新增 approvalTimeoutMs、offerSkill 默认 true、skill 正文 13k→18k 字符）、dsh-cua-windows（新原生二进制）、dsh-cua-animations、dsh-app-cast、dsh-user-questions / dsh-client-ui-user-questions（大改）、dsh-client-ui-approval（审批倒计时）、dsh-tool-registry-native（新增 config.allow 工具白名单）、dsh-working-directory / -context、dsh-web-app 与 dsh-sdk-preset 的 chat.patch.yml（chat 预设只留 web_search/web_fetch）、dsh-cordis-host-runner 等。
- 契约层：dsh-tools、dsh-system-prompt、dsh-tool-registry-ptc、dsh-session、dsh-session-store、dsh-agent-preset、dsh-plugin-manager、dsh-host-webserver、dsh-desktop-host 的 lib 均未变（部分只改 README）。
- 官方升级指南（dsh/docs/upgrade-guide v0.3.0-rc.2）四项：内置 chat 预设限工具并省略工作目录提示；computer-use skill 默认开启；自动电脑操作默认开启（ui-cua.enabled 缺省为 true）；源码构建者的 make clean 清理旧 CUA 产物。
- 对本套件：三个预设都有 tool-skill + skill-filesystem，因此 rc.3 起 skill 目录会多出 computer-use 条目（其描述要求每次用 cua 前必须读 18,076 字符的规则）。要恢复旧行为可在 cua-windows / cua-macos 的覆盖行 config 里加 offerSkill: false（补丁整块替换 config，agentPreset: false 要保留）。
- 没修的问题：rc.3 的 lib/main.js 相对 rc.2 只改了一个版本号；随机端口撞 undici bad port 的启动崩溃仍在。缓解见工具页「动态端口」笔记或等官方。
- 检查器：修掉 dsh-cua-macos 的平台误报（Windows 安装不带该包，宿主 cua.patch.yml 里该行仍在），rc.2 与 rc.3 均 35/35。

## 8. 0.3.0-rc.4 检查（2026-12-17）

- 包 391 → 391、文件 23208 → 23208（无增删）；381 个包 bump（cordis 系 6 个、libreoffice-kit 2 个、node-addon-system、schemastery 未变）。
- 实质改动仅 3 个宿主包 + 原生二进制 + 依赖：
  - dsh-tool-bash：description 执行时可选（顶层 required 仍写 description+command；传了必须非空白）；presentBashCall 无 description 时省略 content/description 字段；
  - dsh-client-ui-tool：terminal-card-model 识别省略 description 的一次性 bash（用结果里的 cwd 判定）；client.js 同步；
  - 原生重编译：dsh-cua-windows、dsh-cua-animations、dsh-app-cast、lib/native（frame-forwarding 等，大小不变 hash 变）；
  - @babel/runtime、@smithy/core、ws 版本更新；其余同一行差异都是版本号/commit hash（client-modules 的 commit 4dc8703→63fc956）。
- 契约层：dsh-tools、dsh-system-prompt、dsh-tool-registry-ptc、dsh-cua(lib)、dsh-session、dsh-session-store、dsh-agent-preset、dsh-plugin-manager、dsh-host-webserver、dsh-desktop-host 均未变。
- upgrade-guide 与 rc.3 完全相同（没有新增迁移条目）。
- main.js 相对 rc.3 只改 desktopClientVersion → 随机端口 bad port 启动崩溃仍在。
- 检查器：rc.3（已装）与 rc.4（解包）均 35/35，无需改检查器，无需改套件代码。

## 9. 0.3.0-rc.5 检查（2026-12-23）

- @deepseek-ai 包 391 → 391（无增删），381 个版本号 bump（cordis 系 6 个、libreoffice-kit 2 个、node-addon-system、schemastery 未变）；整包文件 23208 → 23217（+10 / −1，全部来自依赖包 lru-cache / @aws-sdk / jwa 的源码与元数据文件）。
- 实质改动：
  - dsh-tool-pwsh：description 执行时可省略（同 rc.4 的 bash）；presentPwshCall 无 description 时省略 content/description；
  - dsh-client-ui-tool：terminal-card-model 支持省略 description 的 pwsh（按 cwd 判一次性命令）；isSpilledShellCall → isStatuslessShellCall，新增 PROMOTED_MARKER（「[still running after …ms; moved to background job …]」超时转后台的命令按无退出状态展示）；bash-sample.tsx 同步；lib/client.js 同步；
  - 原生重编译：dsh-cua-windows、dsh-cua-animations、dsh-app-cast、lib/native（frame-forwarding 等，大小不变 hash 变）；
  - 依赖更新：lru-cache（25 文件）、@smithy/core、@aws-sdk/nested-clients、@aws-sdk/core、ws、jwa；其余单行差异是版本号/commit hash（client-modules commit 63fc956 → 2166715）。
- 契约层：dsh-tools、dsh-system-prompt、dsh-tool-registry-ptc、dsh-cua（lib）、dsh-session、dsh-session-store、dsh-agent-preset、dsh-plugin-manager、dsh-host-webserver、dsh-desktop-host、dsh-client-ui-slots 等均未变。
- upgrade-guide 无新增 v0.3.0-rc.4 条目（未变）。
- main.js 相对 rc.4 只改 desktopClientVersion → 随机端口 bad port 启动崩溃仍在。
- 检查器：rc.4（已装）与 rc.5（解包）均 35/35，无需改代码；发行包 dsh-suite-1.30.0-0.3.0-rc.5.zip 仅更新文档/变更记录。

## 10. 0.4.0-rc.1 大更新检查（2026-12-27）

宿主从 0.3.0-rc.5 跳到 0.4.0-rc.1（`deepseek-harness-0.4.0-rc.1-win-x64.exe`，已下载待装）。

- `@deepseek-ai` 包 391 → 394：新增 11 个（dsh-auxiliary-model、dsh-client-commands、dsh-client-input-trigger、dsh-client-ui-code-viewer、dsh-client-ui-worktree、dsh-exec-host-policy、dsh-progress-updates、dsh-session-environment、dsh-session-search、dsh-session-search-sqlite、dsh-util-text-detection）；移除 8 个（dsh-agent-tool-presentation、dsh-client-ui-workflow-run、dsh-experimental-ralph-bundle、dsh-tool-exec-host、dsh-tool-ralph、dsh-tool-workflow、dsh-workflow、dsh-workflow-ptc）。
- 升级指南（0.3.0-rc.3 ~ 0.4.0-alpha.3）逐条对照：workflow/Ralph 移除；tool-exec-host 改名；agent/request-finish；compaction-basic 参数；timer 服务键 std:timer；ctx.agents；scroll marks；workspace 存储 v3 / schedule v3（旧版拒绝改写后的文件）；auxiliary-model；transcript 不再继承两块宽度变量；session/searchStream；等等。本套件不引用其中被改的 API；`workspaceRegistry.attachSession/detachSession`、`defineTool`、`createUserMessage`、`appendPluginRecord`、`useProjection('agentPreset')`、四个槽位、`data-conversation-session` 在 0.4.0 仍在；dsh-client-ui-slots 哈希未变。
- 检查结果：初检 35 项中 1 项失败 —— 三个预设还引用 `@deepseek-ai/dsh-tool-workflow` / `dsh-workflow-ptc`（0.4.0 已删）。修：三个预设里 workflow 行（2 个已启用、1 个已禁用）与 workflowEngine 隔离块全删。另发现 `engines.dsh` 仍为 `^0.3.0-rc.1`，0.4.0 会判整套「版本不兼容·未运行」→ 改 `^0.3.0-rc.1 || ^0.4.0-rc.1`（dsh-repair 同步 0.4.6）。检查器加「engines.dsh 接受当前宿主版本」→ 36 项，并修了发行包根目录 kitRoot 找不到的问题。
- 修后结果：已装 rc.5 与解包 0.4.0-rc.1 均「检查 36 项，失败 0 项」；258 项单测通过。
- 注意（升级 / 回滚会碰到的数据）：0.4.0 首次启动会把 `~/.dsh/storages/workspace.json` 从 v2 重写成 v3，0.3.0 会拒绝读 v3 → A/B 切回 A 时必须恢复更新前的 storages 快照（A/B 脚本已做）。upgrade-guide 未新增 v0.3.0-rc.5 / 0.4.0-rc.* 的独立条目。
