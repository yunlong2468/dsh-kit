# 升级 DSH 前的检查清单

目标：升级到新版本（本次是 `0.3.0-rc.1`）后，**三个预设、两个拉杆、意图识别配置页签、修复药丸**都还在。
本清单按顺序执行即可；每一步都有可验证的输出，不靠猜。

---

## 0. 现在（升级前）

### 0.1 备份

```
powershell -NoProfile -ExecutionPolicy Bypass -File "D:\上班的文件\科能未来金刚\普通需求专用\无限制模式\dsh-kit\tools\pre-update-backup.ps1"
```

> `-File` 按**当前目录**解析相对路径。PowerShell 提示符停在 `C:\Users\<你>` 时，
> 写 `dsh-kit\tools\...` 会报「实际参数不存在」。要么用上面的绝对路径，要么先
> `cd "D:\上班的文件\科能未来金刚\普通需求专用\无限制模式"` 再运行。

生成 `D:\DSH-backups\<版本>-<时间>\`：

- `DSH\` —— 当前应用目录的完整副本（回滚用）；
- `profile\` —— `package.json`、`cordis.patch.yml`、`refusal-reverse.json`、`disguise.json`；
- `prompt-presets\` —— 可编辑的身份提示词；
- `plugins\` —— 当前 `dsh-kit` / `dsh-repair`；
- `restore.ps1` —— 一键回到现在的版本。

只想快照配置（不复制 1 GB 应用）：加 `-SkipApp`。

### 0.2 确认基线

```
"D:\上班的文件\科能未来金刚\普通需求专用\无限制模式\dsh-kit\tools\检查兼容性.cmd"
```

（这个脚本用 `%~dp0` 定位自身，双击或在任意目录执行都可以。）

当前版本应输出 **检查 29 项，失败 0 项**。记下这一行：它是对照基线。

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

## 6. 之后每次都这样用

- 升级前：`pre-update-backup.ps1` + `检查兼容性.cmd`（记基线）；
- 升级后、开会话前：`检查兼容性.cmd`；
- 两行都绿 → 正常用；有红 → 先回滚，再适配。
