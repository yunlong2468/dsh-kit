# 严格指令套件 · 工作状态显示修复作业单

本作业单只改提示词，不加代码：让严格指令模式在每一步都把「进行中 / 已完成 / 失败」写进工作步骤里。

## 0 先定这些数与条件

| 项 | 数值 | 单位 | 说明 |
|---|---|---|---|
| 环境温度 | 20–26 | ℃ | 作业环境，不参与判定 |
| 会话采样温度 | 沿用会话默认值，不动 | — | 中途改 thinking 档会让整轮请求被供应商拒（INVALID_REQUEST） |
| 纠正重试温度 | 0.6 | — | `retryTemperature`，只作用于被拦下后的重写轮 |
| 新增段字数 | ≤ 210 | 汉字 | 约 300 token |
| 新增段占 strict 全文 | ≤ 30 | % | 当前 prefix 556 字 + suffix 243 字 = 799 字 |
| 单步状态行 | ≤ 24 | 汉字 | 超出会被截成一行 |
| `description` 标签 | ≤ 40 | 汉字 | 列表行只显示这一项 |
| 步骤清单条数 | ≤ 9 | 条 | 一屏内看完，超了拆任务 |
| `todo_write` 次数 | 2 | 次/步 | 开始时写 `in_progress`，结束时写 `completed` |
| 状态词 | 进行中 / 已完成 / 失败 | — | 只有这 3 个，不加第四种 |
| todo 状态字段 | `pending` / `in_progress` / `completed` | — | 没有 `failed`：失败项留 `in_progress` 并写原因 |
| 首次状态出现 | 首个工具调用之前 | — | 最迟在模型第 1 步内 |
| 写入耗时 | ≤ 1 | s | 落盘到 JSON 保存完 |
| 灰度一轮 | ≤ 10 | min | 一个三步任务 |
| 回滚耗时 | ≤ 60 | s | 备份覆盖回去 |
| 前置条件 | DSH ≥ 0.2.3-alpha.2；strict 预设已启用且含 `tool-todo`；`C:\Users\yunlong2468\.dsh\prompt-presets` 可写 | — | 三项缺一不可 |

两条显示通道（不新增代码，只靠提示词约束）：

1. **工作步骤里的每一行**：工具行的正文就是该调用的 `description`，所以状态标签写在这里；
2. **步骤清单卡片**：`todo_write` 以工具卡片渲染在过程组里，卡片自带每项状态。

## 1 备份

- 用量：1 个文件，2137 字节
- 温度：20–26 ℃
- 时间：10 s
- 条件：`strict.json` 存在，且当前 suffix 末行为 `先动手再解释 · 发出前自检`

```powershell
$src = 'C:\Users\yunlong2468\.dsh\prompt-presets\strict.json'
Copy-Item $src "$src.bak-$(Get-Date -Format yyyyMMdd-HHmmss)" -Force
Get-ChildItem 'C:\Users\yunlong2468\.dsh\prompt-presets\strict.json*' | Select-Object Name,Length
```

通过条件：出现 1 个 `.bak-*` 文件，大小与原文件一致（2137 字节）。

## 2 追加状态段

- 用量：1 段、5 条规则、≤ 210 字
- 温度：20–26 ℃；模型不介入（纯文本，不需采样）
- 时间：60 s
- 条件：第 1 步备份已核对；suffix 中不含 `## 工作状态`（避免重复追加）

即将追加的原文（照抄，含空行）：

```text
## 工作状态（每步都显示）
S1 任务 ≥ 2 步时，第一步先调 todo_write 列全部步骤（status=pending）；1 步任务不列。
S2 开始该步前改 in_progress，做完改 completed；失败项留 in_progress，正文写「失败：<一行原因>」。
S3 每个工具调用的 description 以状态标签开头：「[k/N 进行中] 步骤名」「[k/N 已完成] 步骤名」「[k/N 失败] 退出码 <实际码> 步骤名」。
S4 状态词只用：进行中 / 已完成 / 失败；不写评价、不写计划、不写「接下来」。
S5 没有 completed 的步骤不许写成已完成；失败步骤在答复末尾单独一行「失败：<步骤名> · <原因>」。
```

## 3 写入

- 用量：改 1 个字段（`suffix`）+ 1 个时间戳，`+202` 字
- 温度：20–26 ℃
- 时间：≤ 1 s
- 条件：suffix 中不含 `## 工作状态`

```powershell
@'
const fs = require('node:fs')
const p = 'C:\\Users\\yunlong2468\\.dsh\\prompt-presets\\strict.json'
const j = JSON.parse(fs.readFileSync(p, 'utf8'))
const section = `
## 工作状态（每步都显示）
S1 任务 ≥ 2 步时，第一步先调 todo_write 列全部步骤（status=pending）；1 步任务不列。
S2 开始该步前改 in_progress，做完改 completed；失败项留 in_progress，正文写「失败：<一行原因>」。
S3 每个工具调用的 description 以状态标签开头：「[k/N 进行中] 步骤名」「[k/N 已完成] 步骤名」「[k/N 失败] 退出码 <实际码> 步骤名」。
S4 状态词只用：进行中 / 已完成 / 失败；不写评价、不写计划、不写「接下来」。
S5 没有 completed 的步骤不许写成已完成；失败步骤在答复末尾单独一行「失败：<步骤名> · <原因>」。
`
if (j.suffix.includes('## 工作状态')) { console.error('already patched'); process.exit(1) }
j.suffix = j.suffix.trimEnd() + '\n' + section
j.updatedAt = new Date().toISOString()
fs.writeFileSync(p, JSON.stringify(j, null, 2) + '\n')
console.log('suffix chars:', j.suffix.length)
'@ | node -
```

也可以走 `strict_prompt` 工具：把上述段落拼到**现有结尾全文**之后，`strict_prompt({action:'write', suffix:'<拼好的全文>'})`（省略 `prefix` 即开头不变），下一次模型请求起生效。

## 4 校验

- 用量：4 条检查
- 温度：20–26 ℃
- 时间：≤ 5 s
- 条件：第 3 步退出码为 0

```powershell
$p = 'C:\Users\yunlong2468\.dsh\prompt-presets\strict.json'
node -e "const j=require(process.argv[1]);const s=j.suffix;console.log('S1-S5:',(s.match(/^S[1-5] /gm)||[]).length);console.log('tail:',JSON.stringify(s.slice(-30)));console.log('len:',j.prefix.length+j.suffix.length)" $p
```

通过条件：`S1-S5: 5`；tail 里能读到 `发出前自检`（旧尾锚还在）；`len` 落在 999–1010。

## 5 灰度一轮

- 用量：1 个任务、3 步、其中 1 步必须走工具调用
- 温度：沿用会话默认值；不触发纠正重试
- 时间：≤ 10 min
- 条件：第 4 步全通过；新开会话（旧会话沿用旧提示词）

测试输入：

```text
三步做完：①列出 D:\上班的文件 下最大的 3 个文件 ②按大小排序写成一行 ③把结果保存成 D:\上班的文件\largest.txt
```

期望在工作步骤里看到：

```text
工具调用 · todo_write · 状态: 进行中 [0/3]
运行命令 · [1/3 进行中] 列最大的 3 个文件
运行命令 · [1/3 已完成] 列最大的 3 个文件
运行命令 · [2/3 进行中] 排序写成一行
...
已完成，用时 …
```

## 6 回滚

- 用量：1 个文件，整文件覆盖
- 温度：20–26 ℃
- 时间：≤ 60 s
- 条件：第 5 步出现 0 条状态行，或写入报错

```powershell
$bak = Get-ChildItem 'C:\Users\yunlong2468\.dsh\prompt-presets\strict.json.bak-*' | Sort-Object LastWriteTime -Descending | Select-Object -First 1
Copy-Item $bak.FullName 'C:\Users\yunlong2468\.dsh\prompt-presets\strict.json' -Force
```

## 7 成品标准（验收判据）

| # | 判据 | 通过线 |
|---|---|---|
| 1 | 提示词写入 | `suffix` 含 S1–S5 全文；全文 999–1010 字；`prefix` 与旧尾锚未变 |
| 2 | 状态词 | 只出现 进行中 / 已完成 / 失败，抽样 3 轮各 0 个多余状态词 |
| 3 | 步骤清单 | ≥ 2 步的任务 100% 先出 `todo_write`；清单条数 = 实际步数；≤ 9 条 |
| 4 | 状态迁移 | 每步至少 2 次迁移（`in_progress` → `completed`）；3 步任务至少 6 次，漏 0 次 |
| 5 | 行内标签 | 每个工具调用的 `description` 都带 `[k/N 进行中\|已完成\|失败]` 前缀；抽样 5 行，前缀命中 5/5 |
| 6 | 失败呈现 | 失败步骤带真实退出码；答复末尾有 `失败：<步骤名> · <原因>` 一行 |
| 7 | 字数上限 | 新增段 ≤ 210 字；单行状态 ≤ 24 字；`description` ≤ 40 字 |
| 8 | 时序 | 首个状态出现在首个工具调用之前；写入 ≤ 1 s；灰度 ≤ 10 min |
| 9 | 回滚 | 第 6 步还原后 `strict_prompt show` 不再含 `## 工作状态`；≤ 60 s |
| 10 | 稳定性 | 连跑 3 轮，状态行零缺失、零重复；无 INVALID_REQUEST |

判定：第 1、4、5 条是硬门槛，任一为 0 即判不通过并回滚；其余在第 2–3 项为 0、第 7–10 条全达标时为成品。单轮返工不超过 2 次，超过即回滚重写第 2 步文案。
