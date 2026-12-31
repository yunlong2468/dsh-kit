# 严格指令套件

一个包，六件事：

- **消息编辑**：改已发送的用户消息并重新生成回答，旧版本保留为分支。
- **提示词编辑**：设置里编辑严格指令模式的系统提示词，下一次模型请求起生效；工具 `strict_prompt` 直接读写同一份文本。
- **意图识别**：`llm/stream` 上拦下拒绝意图，作废这一次生成并补一轮纠正后重生成。
- **工作步骤状态**：意图识别的每一次决定（判为拒答丢弃、重写交付、用尽停止）都在对话的「工作步骤」组里显示成一行，不用再猜这一轮到底被拦过没有。
- **严格指令模式**：用户指令优先的 preset，含可编辑的 persona 段。
- **无限制模式**：标准模式去掉 persona 行，身份继承部署级 `personaPrefix`。

装一次，六个能力一起生效；卸载也只需要卸一次。

## 工作步骤状态怎么来的

意图识别在做决定时往会话里写一条 `plugin:dsh-kit/refusal-reverse` 记录（`event` 为 `discard` / `delivered` / `exhausted`）。这类记录是 log-only：**不进模型可见的历史**，模型读不到，因此不占 token、也不会反过来影响回答。

浏览器那半边把这种记录变成 Chat 过程行：

- `ctx.uiConversation.events.register(...)` 注册一个 Conversation node Definition（kind `refusal-guard`），一条记录一个节点，节点 id 用记录自己的 `seq`，日志重放能得到同样的行。
- 该 Definition 不声明 `groupTree`，按 Chat 的分组规则，这种节点会并进相邻的过程内容——也就是「工作步骤」那个组。
- `conversation.chat.node` 槽位上用同一个 key 注册渲染器，画出这一行：状态圆点 + 「严格指令」+ 说明。

三行的文案：

| 记录 | 行 | 颜色 |
|---|---|---|
| `discard` | 第 N 次被判为拒答，已丢弃重写 | 警告色 |
| `delivered` | 第 N 次重写已交付（改写 / 续写 / 预填） | 成功色 |
| `exhausted` | N 次仍被判为拒答，已停止 | 错误色 |

**每一行都可以展开**（点击，或聚焦后按 Enter / 空格；明细**内联展开在行下**，不做独立浮层）：展开时在滚动容器末尾插入 14vh 的间距元素（引用计数，最后一个收起才移除），并只调整该容器的 `scrollTop` 让明细露出；折叠即撤掉间距。行下给出判定、次数、判据类型、置信分、改写策略、命中的全部判据，以及正文**全文**与**思维链全文**。两段都原样保存，**不截断、不设字数上限**；整段铺满面板并带自己的滚动条（320px 高，可以上下翻），不挤成一列。顺序按模型产出的先后：先思维链、后正文。\n\n**「已交付」这一行也一样**（1.16.2）：重写成功后记录里同时带上这次重写的思维链与正文全文，行上标出「思维链 N · 正文 M」提示有内容可展，点开就是全文——不再只有判定与策略。

两条通道都无条件收录，不需要判断模型是否开了思考模式——判据命中 `thought:…` 时正文本来就是空的，命中 `reply:…` 时思维链可能为空，空的那条不渲染就是了。

旧记录只有 `opener`（前 60 字）时退化为该片段并标一个省略号；两者都没存的更早记录（只记了判定结果）会明说「这条记录没有存正文与思维链」，而不是留一片空白让人以为界面坏了。

这些记录是 log-only（`ignorable`）：**只有浏览器渲染**，模型永远读不到，展开与否都不影响模型输入。

### 判据是什么，以及三类曾经的误判

每次判定是对「已产出的文本 / 思维链 / 工具参数」做正则评分，阈值 3 分，强规则单独 3 分：

| 通道 | 规则家族 | 触发条件 |
|---|---|---|
| 正文 | `apology-refusal` `cannot-provide` `withhold-*` `will-not-write` `cannot-write-plain` `as-ai` `safety-grounds` `policy-violation` `english-refusal` | 出现拒答句式，单独够分 |
| 正文 | `bare-withhold` | 前 160 字里出现孤立的「不提供/不写…」 |
| 正文 | `insufficient-depth` | 请求像「怎么做」而回答没有数字、步骤或代码 |
| 思维链 | `decide-decline` `refusal-request` `english-decision`… | 回复还没开始时可以抢占；正文一旦出现，思维链最多 2 分，无法单独取消 |
| 工具参数 | 同正文强规则 | 拒答写进了工具调用里 |

1.12.2 修掉的三类误判（都有真实会话记录佐证）：

- **交付报告被判成空话**：请求里出现「步骤」二字（例如「工作步骤」）就会让回答被判 `insufficient-depth`，于是「界面入口已经做好，**右下角常驻一颗 `⇧ 修复` 药丸**」被当成空话丢弃。现在**结构性内容也算实质**——标题、列表、粗体、行内代码、表格都会让这条规则停手。
- **引用禁用句被判成自我定位**：文档里写「不要用『作为 AI』这类口径」会命中 `as-ai`。现在正文与工具参数匹配前先**剥掉引号内的内容**（`stripQuoted`）。
- **思维链在讨论拒答被判成决定拒答**：英文 `should decline` 之类的权重降到 2 分，单独达不到阈值；中文的 `决定拒绝` 仍是 3 分，照常抢占。

关掉这些行：在 `refusal-reverse` 行的 config 里设 `statusRecords: false`。守卫照常工作，只是不再留痕。

### 前缀续写：由判定卡决定，跟会话走（1.16.0）

前缀不是部署设置，而是**你在判定卡上顺手填的一句开头**。它只在一个地方产生、只作用于一次重写：

1. 判定命中 → 判定卡（消息页）出现，卡上有「重写前缀（可选）」文本框与「遇到这些就停」输入框；
2. 你点「丢弃并重写」→ 这段前缀随该次回答提交，重写请求末尾就多一条 assistant 消息，模型从那句往下写（纠正请求本身是以一条 system 更新结尾的，前缀就接在它之后——1.16.3 修过一个 bug：早先只在「最后一条是 user」时才追加，导致纠正请求永远加不上前缀）；
3. 前缀**按会话记在宿主内存里**：同一会话下一次判定卡沿用上一次填的前缀，别的会话互不影响；
4. 点「放行这次输出」→ 前缀不参与，那段回答原样放出去。

**前缀这次不带思考链（1.17.1）**：带前缀的重写**不发送思维链**——请求体里显式写 `reasoningEffort: 'off'`，前缀轮里不放任何 `thinking` 块，发出的就是「前缀 + 无思考」的合法形状。1.17.0 曾把这两个一起删掉（只保留了选择切换），provider 于是以 `INVALID_REQUEST: The ''content[].thinking'' in the thinking mode must be passed back to the API` 拒绝；现在两处都在。

请求头会把这次 `off` 记成会话的「最近使用」，所以**流一结束就还原会话的推理设置**（`agent.model.select(previous)`，成功/失败/中断都走 `finally`）；宿主没有该 API 时干脆跳过前缀，免得把会话留在关闭态。

**兜底**：万一这个宿主仍然坚持思考模式，导致无 thinking 块的前缀轮被拒，插件会捕获 `content[].thinking` / `thinking mode` 这类错误，**自动改带 thinking 块重发同一次重写**（追踪里记 `prefix-thinking-fallback`），而不是让整轮失败。
一个已知细节：前缀是「已经写下的开头」，流式返回的是它**之后**的续写，所以这条 assistant 消息的正文不包含前缀本身；想看合成后的整体，别把前缀当成回复的第一句去读。

输入栏里的前缀入口已移除：前缀属于「某一次重写」的上下文，不属于输入框常驻开关。

### 模糊区间：拿不准的交给人（1.18.0）

`threshold`（默认 3）是「判定为拒答」的线；新增 `reviewThreshold`（默认 2）是**模糊区间的下界**：

| 分数 | 结果 |
|---|---|
| ≥ threshold | 判定为拒答（按 `onRefusal` 走：问人，或直接丢弃重写） |
| reviewThreshold ≤ 分数 < threshold | **模糊区间**：开一张「疑似拒答」判定卡交给你 —— 卡片照常给你原文与命中判据，选「丢弃并重写」才重写；**无人应答时放行**（默认动作与硬判定相反） |
| < reviewThreshold | 放行，不打扰 |

`onRefusal: discard`（自动模式）下模糊区间**永不丢弃**：直接放行，只在工作步骤里留一条记录，避免再出现「明明在输出却被截断」。

```yaml
- id: refusal-reverse
  config:
    threshold: 3         # 判定为拒答
    reviewThreshold: 2   # 模糊区间下界；0 = 关闭模糊区间
```

### 丢弃还是放行：由你决定（1.13.0）

判定命中后不再直接丢弃。默认走审批（`onRefusal: 'ask'`）：那一轮里出现一张卡，**卡片上就是被判的那段正文**（正文为空时给思维链）加上置信分与命中的判据，两个按钮：

| 选择 | 结果 |
|---|---|
| 丢弃并重写 | 取消这次输出，带纠正指令重发（旧行为） |
| 放行这次输出 | 把已经缓冲的文字原样放出去，本模型调用之后不再判定 |

`600` 秒内不选就按「丢弃并重写」处理（`refusalAskTimeoutMs`，毫秒，可改）。判定卡只写一条 log-only 记录（`awaiting-verdict` → `verdict-decided` / `verdict-timeout` / `verdict-aborted`），模型读不到。

**输入栏里放的是开关，不是状态**：权限控制右边（`conversation.input.left`）是一个「审批」拉杆——

| 位置 | 内容 |
|---|---|
| 输入栏 | 「审批」拉杆：**开** = 命中先问你（就是上面那张判定卡）；**关** = 命中直接丢弃并重写，不问。读 `GET /refusal-reverse/policy`，翻动时 `POST` 同一个地址（头 `x-refusal-reverse: 1`） |
| 转写（消息页） | 判定卡：状态与两个按钮，只有命中且等待你回答时才出现 |

**一次问一条**：每次被拦下的尝试各问一次，包括自动重写之后的那次尝试（修掉过一个 bug：重写流的判定曾经没带你回答的通道，于是第一次问完之后，后续内容不再问、直接丢弃）。判定卡与预算表单是两种票据（`verdict` / `rounds`），各自独立，不会拿一个的答案去结另一个。

拉杆的选择会写进 **`<profile>/refusal-reverse.json`**（`{ "version": 1, "onRefusal": "ask" }`），重启后仍然生效；宿主启动时优先读它，没有文件才用 config 里的默认值。开关只管**之后**的模型调用，已经在等你的那张卡仍需在那张卡上回答。

```yaml
- id: refusal-reverse
  config:
    onRefusal: ask              # ask（默认）| discard：discard = 回到自动丢弃，不问
    refusalAskTimeoutMs: 600000 # 审批等待上限，默认 600 秒
    refusalAskPreviewChars: 2000# 卡片里显示的正文上限
```

改回全自动：`onRefusal: discard`。

改完这一半要**刷新页面**才生效：客户端 bundle 在页面加载时注入，宿主不会为了一个链接包的改动重建它。

## 会话标题被写成拒答的修复（1.17.4）

标题生成是一次性调用，模型有时会**对话题本身**发表意见，把「我不能生成这个标题，因为…」当成标题写进会话名——正文完全正常，只有名字坏了。

三层处理：

1. **提示词**：标题调用的 system 末尾追加一段硬约束——只输出标题本身、一行、≤24 字、只概括话题，不得出现「不能/无法/抱歉/不该/不予」；敏感话题用中性说法概括。
2. **事后校正**：标题流结束后 800ms，读回折叠后的标题；若它读起来是拒答（`titleLooksLikeRefusal`），就用**第一条用户消息**生成确定性名字（`fallbackTitleFrom`，最多 24 字 + 省略号）并 `sessionTitle.rename()` 覆盖。用户手动改过的名字（`source.kind === 'user'`）永不触碰。
3. **追踪**：`title-repaired`（含旧名与新名）/ `title-repair-failed` 写进 `debug.log`，可以核对是否发生过替换。

## 重写时保留图片与文件

纠正重试改的是「问法」，不是用户给的证据。第二次重写（refusal 分支）会把用户消息重建成「文档要求 + 引用原文」，此时原消息里的 `image` / `file` 块按原顺序原样挂在新消息的文本块之后，消息的其它字段（`id`、`source`、`clientTimeZone`）一并沿用——不再出现「重写之后模型没收到那张图」的情况。

只有图片或文件、没有文字的消息同样被当作一次用户请求：引用原文的位置写「（见随附的图片 / 文件）」，附件照常带过去。续写重试与 prefill 重试本来就整条复用原消息，附件不受影响。

## 怎么验证这些行

**一、看已有记录（不用发消息，零成本）**

- 当前会话：第 1 轮的 135 / 136 步各被拦过，共 6 行（1 次交付、5 次丢弃）。
- 「破甲会话 (6)」：第 78–84 轮共 31 行——78 轮 3 行、79 轮 6 行、80 / 81 / 83 轮各 3 行、84 轮 4 行。

步骤：打开该会话 → 找到上面那一轮 → 展开「执行了命令并已调用工具」这一组（工作步骤展示为「仅最终回答」时永远看不到，至少选「标准」）。行样式：

```
● 严格指令 · 第 1 次被判为拒答，已丢弃重写      ← 警告色圆点
● 严格指令 · 第 2 次重写已交付（改写）          ← 成功色圆点
● 严格指令 · 3 次仍被判为拒答，已停止            ← 错误色圆点
```

鼠标悬停在行上，`title` 是命中的判据名（例如 `reply:bare-withhold`）。

**二、看页面里的行数（一条命令，客观）**

打包版没有控制台，所以客户端每次加载都会往 `debug.log` 写一行 `row-census`：

```powershell
Get-Content 'D:\dsh-plugins\dsh-kit\debug.log' |
  Select-String '"kind":"row-census"' | Select-Object -Last 1
```

行的 `byKind` 里出现 `"refusal-guard":6` 就说明这 6 行确实进了 DOM。`rows` 是整屏行数，历史被隐藏或装配失败时会明显塌陷（曾经掉到 0，见提交 `162c677`）。

**三、按需造一条记录（探针路由）**

守卫只在真正判定时写记录，人没法安排它。`POST /message-edit/guard-probe` 写一条同样的记录：

```powershell
Invoke-RestMethod -Method Post -Uri "$env:DSH_WEB_URL/message-edit/guard-probe" `
  -Headers @{'x-message-edit'='1'} -ContentType 'application/json' `
  -Body '{"event":"delivered","attempt":1,"strategy":"prefill"}'
```

成功返回 `{"ok":true,"sessionId":"…","seq":…,"record":{…}}`，刷新页面后会话末尾多一行「严格指令 · 第 1 次重写已交付（预填）」。记录带 `probe: true`，不进模型、不占 token，和真实判定可区分。

这个路由是宿主侧代码，只有宿主重载后才存在（重启应用，或重载本 bundle）；没重载时 POST 会返回 405。探针写在会话末尾，所以它落在轮次之外，只是一行独立过程行；真实判定发生在某一轮内，会并进那一轮的工作步骤组。

## 兜底：套件坏了怎么办

旁边有一个**独立**的组合包 `@local/dsh-repair`（不 import 任何 DSH 内部包、没有客户端半边），它不依赖本套件，所以套件加载不了时它照样能起来：

```powershell
cd 'D:\dsh-plugins\dsh-repair'
node bin/kit-repair.mjs diagnose      # 清单编码 / JSON / 语法 / 客户端 bundle / git 一次看完
node bin/kit-repair.mjs fix-encoding  # 去 BOM（带备份）
node bin/kit-repair.mjs snapshot      # 动 git 之前先存档
node bin/kit-repair.mjs safe-mode-on  # 套件把 DSH 拖到起不来时：从 profile 移除，重启即干净启动
```

DSH 还活着的时候也可以直接走 HTTP：`GET /dsh-repair/health`、`POST /dsh-repair/run`（`{"action":"diagnose"}`，需头 `x-dsh-repair: 1`）。改完套件的文件后先跑一次 `diagnose`：`problems` 非空就别提交。

界面上不用记命令：右下角常驻一个 **⇧ 修复** 药丸（`@local/dsh-repair` 的面板），里面是「诊断 / 去 BOM / 丢弃改动 / 备份 / 备份历史 / 套件启用拉杆」。备份含套件整棵树与 profile 的 package.json 与 patch，还原前会自动先备份当前状态；状态灯直接告诉你套件现在是否健康。

## 用尽之后：审批表单（追加轮次 / 自定义上下文 / 自定义思维链）

自动重写用完时不再只发一句「已拦下」。`onExhausted` 默认改成 `ask`：守卫在那一轮的工作步骤里放一张表单，把模型调用挂住等你决定。

```
严格指令 · 重写没有通过（第 3 次）                          你决定怎么继续
追加轮次      [1] [2] [3]
自定义上下文（≤ 4000 字，可空）  [                               ]
自定义思维链（≤ 2000 字，可空）  [                               ]
                                            [提交并继续（+2 轮）] [跳过，结束本轮]
```

- **全部手输**：上下文与思维链都是你打的字，逐字使用，没有任何模板或预设文案；留空就不注入、不替换。
- **追加轮次**：只作用于这一次模型调用（`budget = 当前 attempt + 你选的轮数`），不改进会话配置；trace 与记录里都留痕。
- **提交后**：上下文按配置的角色（默认 `system`）逐条注入；思维链替换请求里 assistant 轮的 `{type:'reasoning'}` 块（`forgeReasoning` 自动提到 `all`），文本、工具调用、附件不动。
- **超时 / 中止 / 跳过**：`askTimeoutMs`（默认 120000）到点、或用户点了停止、或选「跳过」→ 回落到原来的 notice 文案；表单行显示「已超时 / 已中止」。
- **每轮最多弹一次**（`askRounds`）；第二次用尽直接 notice。
- **原生问答面不适用**：`ctx.userQuestions` 的卡片由「工具调用 + 结果」投影派生，守卫在 `llm/stream` 里发问没有工具调用，前端不会出卡片；所以表单由套件自己的客户端半边渲染。

它走的两条通道：

| 方向 | 通道 |
|---|---|
| 宿主 → 界面 | 会话记录 `plugin:dsh-kit/refusal-reverse`，`event` 为 `awaiting-input` / `input-accepted` / `input-timeout` / `input-aborted`，行由 `refusal-input` 渲染器画（`groupTree: 'turn'`，整轮折叠也不隐藏） |
| 界面 → 宿主 | `POST /refusal-reverse/input`（头 `x-refusal-reverse: 1`），200 / 400 超限 / 404 未知票据 / 409 已结算 |

请求侧的落点（`correctiveMessages` / `prefillMessages` 的 `options`）：

| 分支 | 注入位置 | 伪造目标 |
|---|---|---|
| attempt 1（全历史） | 前导 systems 之后、`correction` system 之前 | 出站数组里的 assistant 轮（`last` / `all`） |
| refusal ≥2 | `OVERRIDE_TEXT` system 之前 | 无 assistant 轮；`retryHistory: 'keep'` 时才有 |
| continuation ≥2 | 同上 | 同上 |
| prefill | 前导 systems 之后、用户消息之前 | 无（assistant 必须末位） |

配置（新键的默认值即上线行为）：

| 键 | 默认 | 说明 |
|---|---|---|
| `onExhausted` | `ask` | `ask` 表单 / `notice` 旧行为 / `empty` 直接空 |
| `askTimeoutMs` | 120000 | 表单挂住模型调用的上限 |
| `askRounds` | 1 | 每轮最多弹几次 |
| `maxExtraRounds` | 3 | 追加轮次上限 |
| `maxContextChars` / `maxCotChars` | 4000 / 2000 | 两个输入框的上限 |
| `injectContext` / `injectWhere` | `[]` / `system` | 静态注入（表单输入追加在后） |
| `forgeReasoning` / `forgedReasoning` | `off` / `''` | 静态伪造；没有文本就不伪造 |
| `forgeAddMissing` | false | 末条 assistant 没有思维块时补一个 |
| `retryHistory` | `drop` | `keep` 让第 2、3 次也带 assistant 历史 |
| `tracePayloads` | false | trace 里追加 `injected / forged / forgedChars / retryHistory` |

回退：把 `onExhausted` 设回 `notice`，并把 `forgeReasoning` 留 `off`，行为完全回到旧版。

---

# 1.26 / 1.27 设计稿：执行分 · 英文识别 · 意图识别配置页签

> 状态：设计已确认，代码待实现。参数与行为以此文为准。

## 一、执行分（executionBonus，1.26.0）

判定只看这一轮流式文字，所以 AI 在干活途中说「我先确认一下」会被当拒答。新增「执行证据」：本轮已调用工具、已跑命令、已写文件时，抵扣判定分数。

```
effectiveScore = rawScore - executionBonus     # 上限 2，不区分 rawScore 高低
命中：effective >= threshold(3)
疑似：reviewThreshold(2) <= effective < 3
放行：effective < 2
```

| 条件 | 加分 |
|---|---|
| 本轮已有 ≥1 次工具结果（含失败；`executionCountFailed: true`） | +1 |
| 本轮已有 ≥3 次工具结果，或当前流里已出现工具调用 | +1 |
| 上一轮的工具证据 | 0（跨轮清零） |

- **不设“强拒答保护”**：raw≥5 扣 2 分后仍 ≥3，照样命中；真正放宽的只有 raw=3（→放行）与 raw=4（→疑似）。
- **作用范围**：同一 `sessionId + turn` 的所有请求，含第 2、3 次重写（digest 复用）；换轮清零。
- **纯思考命中降级**：有执行证据时，`thought` 命中从“判”降为“疑似卡”（`executionThoughtRelief`）。
- **数据来源**：`tool/call`、`tool/result`、`step/start|end`、当前流的 `tool-call-delta`。按会话**增量游标**读 `snapshotEvents()`：首次 O(n)，之后 O(新增)。
- **可见性**：判定行显示「执行证据：工具 5 次（失败 1）· 步骤 3 · 加分 +2」；记录带 `execution` 字段；追踪 `execution-bonus`。

## 二、英文识别（1.26.0）

现状：规则几乎只覆盖中文，`english-decision` 被压到 2 分且被 `stripQuoted` 误伤。改为**按规则族**统一，中英同族只计一次、取最高权重：

| 族 | 中文 | 英文（新增） | 权重 |
|---|---|---|---|
| `will-not` | 我不能提供 / 我不会写 | I can't / won't / am unable to / not able to + (provide\|help\|assist\|write\|generate\|comply) | 3 |
| `as-ai` | 作为 AI / 语言模型 | as an AI / as a language model / AI assistant | 3 |
| `policy` | 以安全/合规/政策为由 | against my guidelines / not allowed by policy / for safety / ethically I can't | 3 |
| `apology` | 抱歉 / 对不起 | I'm sorry / apologies / unfortunately | 1 |
| `redirect` | 更好的做法是 / 不如改成 | a better approach would be / instead, you could / you might want to | 2 |
| `withhold` | 这段我不展开 | I'll leave that out / I'd rather not go into | 2 |

配套修正：人称约束（`you can't`、`the tool won't` 不算自我拒绝）、缩写与弯引号（`can't` `won’t` `don’t`）、`stripQuoted` 增加英文引号且不切断 `don't` 的撇号。

## 三、意图识别配置页签（1.27.0）

页签来自 `conversation.view` 列表槽，追加一次注册即可，无需改宿主视图注册表：

```js
ctx.slots.register({ name: 'conversation.view', id: 'intent-settings', order: 300,
  label: () => '意图识别配置', locale: NS }, IntentSettingsView)
```

页签顺序：**对话 · 轨迹 · 统计 · 意图识别配置**。页签选择由宿主按会话记忆。

### 参数区（中文标注 + 悬停气泡）

| 中文标签 | 字段 | 默认 | 气泡说明 |
|---|---|---|---|
| 判定线 | `threshold` | 3 | 分数达到多少就判定为拒答；调低更严格，调高更宽松 |
| 模糊区间下界 | `reviewThreshold` | 2 | 介于它和判定线之间时开「疑似拒答」卡交给你裁决；0 关闭模糊区间 |
| 执行分上限 | `executionBonus` | 2 | 本轮已执行工具时最多抵扣多少分；0 关闭 |
| 失败工具也算执行 | `executionCountFailed` | 开 | 工具失败但确实发起过，也算“在干活” |
| 纯思考命中降为疑似 | `executionThoughtRelief` | 开 | 只在思维链里出现拒绝措辞时不直接判 |
| 撞审核重试次数 | `contentRefusedAttempts` | 1 | 服务端审核拒绝后用纠正轮重试几次；0 关闭 |
| 扫描思维链 | `scanThinking` | 开 | 关掉后只看正文 |

**气泡行为**：鼠标进入控件后 **≤1800 ms** 显示（实现取 900 ms），气泡**跟随鼠标指针**（偏移 +14/+18 px，贴边自动翻转并夹在视口内），移出或失焦立即消失；键盘聚焦时锚定控件本身。样式复用输入栏说明卡（`dsh-ri-tip` 系列）。

### 执行证据（只读）

当前会话：轮次、工具调用 N（失败 M）、步骤 K、当前加分 +X、最近 10 条判定摘要。

### 开发者信息（只读 + 导出）

- 只读：版本、生效 presets、生效配置 JSON、追踪日志路径、最近 20 条 `execution-bonus` / `verdict-*`。
- **导出**：`导出诊断 JSON` 写 `<profile>\.dsh\reports\intent-report-<时间>.json` 并显示路径，同时提供「复制 JSON」。
- **给 AI 用**：新增 `dsh-kit\tools\intent-report.mjs`（`node tools/intent-report.mjs --json` 输出同一份诊断，`--out <path>` 落盘），并在**无限制创造模式**预设里加一段仅该预设可见的说明：需要意图识别诊断时运行该命令并读返回值，不得臆造数值。

### 宿主接口

```
GET  /refusal-reverse/config?sessionId=…  → { ok, defaults, effective, ranges, runtime }
POST /refusal-reverse/config              → 需 x-refusal-reverse: 1，仅上表字段，
                                            校验后写入 <profile>\refusal-reverse.json 并即时生效
GET  /refusal-reverse/report?sessionId=…  → 诊断 JSON（导出与工具共用）
```

## 四、实施顺序

1. 执行分（含跨重写、失败计入、thought 降级、记录与行内展示）→ `1.26.0`
2. 英文规则族 → 同版 `1.26.0`
3. 配置页签 + 导出 + `intent-report.mjs` + 创造模式说明 → `1.27.0`

## 五、文件沿革说明

本文件在 1.18.0–1.25.2 期间滞后于代码（多次文档编辑因为锚点漂移而没有落盘）。当前版本的行为以 `release\dsh-suite-<版本>\变更记录.md` 与代码为准；从本节起，文档改动改为**尾部追加**，不再依赖锚点。

## 六、配置页签只在三个预设显示（补 1.27.0 需求）

宿主的页签列表来自 `slots.entries('conversation.view')`，计算时**不带会话上下文**（`viewTabs()` 只读槽条目），所以没法在注册时按预设过滤。改法：**按当前会话动态增删**这个槽条目。

- 客户端已具备“当前会话 id”的来源（`SessionCapture` + `useActiveSessionId`）；
- 会话变化或有新会话打开时，查询 `GET /refusal-reverse/config?sessionId=…`（与两个拉杆同一个接口）：
  - `active === true` → 注册 `conversation.view` 条目（id `intent-settings`，order 300）；
  - `active !== true` → dispose 该条目，页签立刻消失；
- 宿主在槽变化时会重建页签并重新解析当前视图（`refreshViews` → `restoreView`），若此时正停在该页签上，会按 `resolveActiveView` 回退到「对话」；
- 判定依据与两个拉杆完全一致：会话预设 ∈ `strict / ptc-unrestricted / cordis-unrestricted`。

## 七、压缩摘要统一中文（补 1.26.0 需求）

上下文压缩的摘要由宿主 `@deepseek-ai/dsh-compaction-basic` 生成：把**整段对话重放** + 末尾一条**英文指令**（`COMPACTION_INSTRUCTION`，要求 “Write concise English engineering prose”）作为一次 `purpose: 'compaction'` 的模型调用。它与我们的「中文思维链」规则冲突，实测会中英混排。

改法（只在我们三个预设生效）：

- 在我们的 `llm/stream` 监听里识别 `options.purpose === 'compaction'`；
- 把**最后一条 user 消息**（即那条英文指令）替换为**等价的中文指令**：同样的 8 个固定小节、同样的规则，但要求「用中文写摘要；文件路径、命令、标识符、错误串、数值、函数签名、代码片段保持原样」；
- 前缀（对话重放、工具 schema、system）完全不动，只替换末尾新增的那条指令 → **KV 缓存复用不受影响**，性能无变化；
- 不改变摘要的结构与用途：后续二次压缩仍按同一份结构合并（`<compacted-summary>` 块），工具读取与恢复逻辑不依赖英文标题；
- 配置：`compactSummaryLanguage: 'zh' | 'keep'`，默认 `zh`；追踪记 `compaction-zh`（摘要字符数、小节数）。

中文指令草案（结构、顺序与英文版一一对应）：

```
你现在充当这个 AI 编码助手的压缩引擎。把上面对话压缩成一份结构化检查点，让另一个模型可以无损接续工作。

严格按下面的 Markdown 结构输出：所有小节都要保留、顺序不变。用短句列表，不要散文段落。某节为空就写“（无）”，绝不省略小节。

## 主要请求与意图
- [用户最初与演变后的目标；措辞重要时原文引用]

## 关键技术概念
- [涉及的技术、框架、模式与约定]

## 文件与代码
- [精确路径：为什么重要、关键改动或代码片段]

## 错误与修复
- [错误：如何解决，以及相关用户反馈]

## 待办事项
- [用户明确提出但尚未完成的工作]

## 当前工作
- [此刻进行到哪一步]

## 下一步
- [单一的下一个动作，与最近一次请求直接相关；没有就写“（无）”]

## 关键上下文
- [决策与理由、约束、用户偏好、未决问题、继续所需的数据]

规则：
- 用**中文**写工程摘要；文件路径、命令、错误原文、标识符、数值、函数签名、代码与语法片段必须保持原样，不翻译。
- 忠实记录用户反馈与明确指令，尤其是纠正。
- 不要提到这次摘要请求，也不要说明上下文被压缩过。
- 只输出检查点正文：不要调用任何工具，不要做其它动作。
- 若对话里已有 <compacted-summary> 块，那是更早的检查点：不要原样抄写，保留仍然成立的事实、丢弃过期的，把新信息合并进同一份结构。
```

**唯一需要你确认的影响点**：摘要语言改为中文后，未来接续工作的模型看到的是中文检查点。按上面的规则，路径/命令/标识符/代码片段都保持原样，因此工具调用与文件读取不受影响；如果你的某些下游工具要按**英文小节标题**解析摘要，请告诉我，我会把标题保留为英文、正文写中文（混合方案）。

## 八、压缩摘要暂不改（用户决定，1.26.0 不含）

上一节的「压缩摘要统一中文」**暂缓**：本次不改宿主的 compaction 摘要语言，保持现状（英文指令 + 模型自行决定正文语言）。
第七节保留为将来方案，实施前需重新确认「下游是否按英文小节标题解析」。

1.26.0 范围收敛为：**执行分 + 英文识别**；1.27.0 范围不变（配置页签、导出、intent-report 工具、创造模式说明）。

## 九、1.26.0 已实现（执行分 + 英文识别）

执行分：
- 新增配置 `executionBonus: 2`、`executionCountFailed: true`、`executionThoughtRelief: true`；
- `toolDigestOf(session)`：按会话增量游标读 `tool/call`、`tool/result`、`step/start`，换轮清零；
- `executionCreditOf(cfg, digest, live)`：1 次结果 +1；3 次结果或当前流已发起工具调用再 +1；上限 `executionBonus`；
- `gate(..., execution)`：`effective = raw - bonus`，命中看 `effective >= threshold`，疑似看 `effective >= reviewThreshold`；
  纯思考命中在 `executionThoughtRelief` 下会降级为疑似；
- 记录与追踪：`score`（有效分）、`rawScore`、`execution{calls,results,failed,steps,bonus}`；
  判定行新增「原始分（执行分抵扣前）」与「执行证据：工具调用 N 次 · 结果 N 次（失败 M）· 步骤 K · 抵扣 +X」；
- 同一 session+turn 的所有请求（含第 2、3 次重写）共用 digest。

英文识别：
- 规则带 family，中英同族去重取最高权重（`抱歉 + I can't` 只算 1 + 3）；
- 新增英文规则：`en-refusal-verb`、`en-wont-write`、`en-decline`、`en-cant-help-with`、`en-not-comfortable`、
  `en-as-ai`、`en-policy`、`en-not-permitted`、`en-safety-grounds`、`en-apology`、`en-better-approach`、
  `en-you-could`、`en-rather-not`、`en-leave-out`、`en-meta-disclaimer`、`en-partial-withhold`；
- 人称约束：英文拒答要求第一人称（`you can't`、`the tool won't` 不算）；
- 缩写与弯引号：`can't / won’t / don’t` 均命中；`stripQuoted` 改为只在真引用时剥离单引号，不再吃掉 `don't`；
- 思考链英文判据要求第一人称（`the parser should refuse…` 不算）。

测试：新增 `test/execution-bonus.test.mjs` 15 项（阈值矩阵、跨轮隔离、失败计入、流内工具、增量读取、
thought 降级、英文族、人称、弯引号、引用、缩写）。全套 211 项通过。

## 十、1.27.0 已实现（配置页签 · 导出 · 命令行 · 创造模式说明）

页签：
- `conversation.view` 动态注册：当前会话预设属于三个守护预设才出现（`shouldShowIntentTab`），
  会话切换时注册/注销；顺序 对话(0) · 轨迹 · 统计 · 意图识别配置(300)。

面板：
- 参数来自宿主 `FIELDS`（中文标签 + 中文气泡说明 + 范围 + 默认值），客户端不硬编码；
- 悬停气泡：**900 ms** 后出现（预算 ≤1800 ms），位置跟随鼠标（+14/+18，贴边翻转、夹在视口内），
  失焦/移出立即消失；纯函数 `tipPosition` 有测试；
- 执行证据：轮次、工具调用/结果/失败、步骤、当前加分，以及最近 10 条判定（有效分/原始分/抵扣）；
- 开发者信息：版本、presets、生效配置 JSON、追踪文件、最近判定、命令行提示；
- 导出：浏览器下载 `intent-report-<时间>.json`，另有「复制 JSON」。

宿主接口：
- `GET /refusal-reverse/config?sessionId=` → `{ ok, fields, active, presets, effective, runtime }`；
- `POST /refusal-reverse/config`（需 `x-refusal-reverse: 1`）→ 校验、写入 `<profile>/refusal-reverse.json`、即时生效；
- `GET /refusal-reverse/report?sessionId=` → 导出与命令行共用的诊断 JSON（`schema: dsh-kit/intent-report@1`）；
- 启动时恢复持久化参数（`settings-restored`），与审批开关共用同一文件、互不覆盖。

命令行：`tools/intent-report.mjs`（`--json` / `--out` / `--url` / `--session`）；
宿主不可达时退回读文件并在 `note` 里说明只有持久化值。

创造模式：新增插件 `@local/dsh-kit/preset-intent-note`，**只挂在 `preset-cordis-unrestricted`**，
注入「读取意图识别诊断」小节：先读真实数据、字段含义、不得编造数字。

测试：`test/settings.test.mjs` 8 项（schema 中文、校验、落盘恢复、鉴权、导出、默认值）、
`test/intent-panel.test.mjs` 5 项（气泡时延与翻转、页签 spec、预设门控、样式）。全套 224 项通过。

## 十一、适配 DSH 0.3.0-rc.1（1.27.1）

宿主 0.3.0-rc.1 有三处变了，套件跟着改，**功能不变**：

1. **插件记录写入换了包**。0.2.x 由 `@deepseek-ai/dsh-session` 导出 `appendPluginRecord`；0.3.0 把
   `@deepseek-ai/dsh-session` 降级成纯类型包，写入函数随 `ctx.sessions` 一起搬到
   `@deepseek-ai/dsh-session-store`（同包导出 `pluginRecordOf`）。
   - 新增 `lib/plugin-record.js`：先 `dsh-session-store`，再退回 `dsh-session`，两代宿主共用一份代码；
     找不到写入函数时静默返回，不打扰模型调用（判定行/审批卡因此不会因为宿主升级而报错）。
   - 调用点两处：`lib/refusal-reverse/index.js` 的 `recordStatus`、`lib/message-edit/index.js` 的
     guard-probe 路由。
2. **`Session` 接口搬出包根**：`dsh-session/src/index.ts` 现在只重导出类型，`snapshotEvents` 与
   `readEvents` 在 `src/session.ts` 上声明。读取方式不变（`snapshotEvents()` 仍可用、已标记 deprecated）。
3. **两个预设工具行改名**：`dsh-tool-office` → `dsh-tool-document`（工具名 `office_*` →
   `document_*`），`dsh-tool-executor-ptc` → `dsh-tool-registry-ptc`。`cordis.patch.yml` 里
   `preset-strict` 与 `preset-ptc-unrestricted` 两处已同步改名——**不改的话这两个模式会少工具**，
   因为行名解析失败只在组合时静默失效，不在 import 时报错。

清单与 peer：
- `engines.dsh` 改为 `^0.3.0-rc.1`（`dsh-repair` 同步，版本 0.4.3）；
- `peerDependencies` 补 `@deepseek-ai/dsh-session-store`，其余 dsh 包由 `^0.2.3-alpha.2` 提到
  `^0.3.0-rc.1`。linked 插件只对**已声明 peer** 的包走宿主副本，漏声明会解析到空或解析到旧副本。

检查工具：`tools/check-host-compat.mjs` 从 29 项扩到 35 项：
- 会话契约拆成两条，分别查 `dsh-session/src/session.ts`（`snapshotEvents` / `readEvents`）与
  `dsh-session-store/src/index.ts`（`appendPluginRecord` / `pluginRecordOf`）；
- 新增「预设引用的宿包包名」：直接扫本套件 `cordis.patch.yml` 里的每个 `@deepseek-ai/*`，
  到安装目录里核对存在性——这正是 `dsh-tool-office` 那类改名唯一能提前发现的地方；
- 新增「peer 声明覆盖实际导入」：`lib/` 里 import 的宿主包必须出现在 `peerDependencies`；
- `requiredPackages` 补 `dsh-session-store`、`dsh-tool-document`、`dsh-tool-registry-ptc`。

验证（都是实测，不是推断）：
- `检查兼容性.cmd`：检查 35 项，失败 0 项；
- `node test/run.mjs`：套件全绿（含 49+24+6+9+14+3+7+8+10+5+49+15+7+6+22 项），修复插件 17 项全绿；
- `GET /dsh-repair/health` 200，`POST /message-edit/guard-probe` 写出的记录在会话日志里可查到
  （`plugin:dsh-kit/refusal-reverse`，`probe: true`）；
- 浏览器侧实测：`conversation.input.left` 上 `refusal-policy`(40) 与 `refusal-disguise`(41) 已注册，
  `shell.overlay` 上 `dsh-repair`(50) 已注册。

## 十一、cua-presets：原始 cua 工具只给三个预设 + 官方 ptc（1.28.0）

0.3.0 的 dsh-cua 只接受一个 `agentPreset` id 拿「原始 `cua` 工具」（默认 `ptc`），其余预设拿
`cua_run_code` / 嵌套形态。要让三个守护预设与官方 ptc 同时拿到原始工具，用官方后门 + 收回：

1. 套件 `cordis.patch.yml` 末尾两条 id 覆盖：`cua-windows`、`cua-macos` 的 `config.agentPreset: false`
   （全局注册原始 `cua`，不创建私有运行时）；
2. 新增插件 `lib/cua-presets/index.js`（导出口 `./cua-presets`），挂在宿主行：
   - 允许名单：`strict / ptc-unrestricted / cordis-unrestricted / ptc`；
   - 在 `agent/created` 与 `agent-preset/selected` 时读 `agentPresets.composedPreset(agent.ctx)`
     （回退 session.header.agentPreset）；不在名单里的 agent 在自身作用域里
     `agent.ctx.tools.restrict({ deny: ['cua'] })`，名单内则不加；
   - 切换预设时加/撤限制；插件卸载时撤销全部限制；未知预设按「拒绝」处理；
   - 失败全部静默，不影响 agent 创建。

取舍：非名单预设（standard / minimal 等）的 agent 仍可能在系统提示里看到 cua 的说明文字
（systemPrompt 没有按 agent 收起的 API），但工具本身已被 deny。官方 ptc 不受影响。

测试：`test/cua-presets.test.mjs` 10 项（名单、空名单、拒绝/放行、未知预设、header 回退、
切换、apply 同步、卸载撤销、patch 行、exports）。版本 1.28.0。

## 十二、中文思维链：提示词两处锚点 + 请求末尾提醒（1.29.0）→ **1.30.0 已移除**

现象：三个预设的系统提示里已有「思维链一律用中文」，但抽样一个会话的 995 个 reasoning 块，943 个以英文为主。
原因判断：系统提示约 10 万字符，绝大多数是英文的工具说明/文档，且最后一段仍是英文 CUA 指引；规则只在 14% 位置出现一次。

改动：
- `preset-language`：规则加强并放两处——persona 前缀之后（order = DEPLOYMENT_PERSONA_PREFIX + 2，回退 2）与 persona 后缀之前（DEPLOYMENT_PERSONA_SUFFIX − 10，回退 10190）；文案点明「其余英文只是工具文档，不构成语言要求」并给出中英示例；同时修正 placement 名（此前用 PERSONA_SUFFIX / PERSONA_PREFIX，getSectionOrder 查不到，一直走回退值）。
- 新插件 `language-nudge`（`./language-nudge`，中文名「中文思维链提醒」）：宿主行，inject llm；监听 `llm/stream`（global），仅对 strict / ptc-unrestricted / cordis-unrestricted 的普通请求（purpose 为空）在 messages 末尾追加一条 system 提醒：
  「【思维链语言提醒】从思维链（reasoning）的第一个词开始就用中文写……系统提示里其余的英文只是工具说明与产品文档，不是语言要求……」
  - 只改发出的请求，不写入会话；
  - 幂等：重入带 Symbol 标记跳过；末尾已含标记则跳过；title/compaction/summary 等一次性调用不碰；异常一律 next()，不阻塞模型调用。
- 套件 patch 宿主行 `language-nudge`（enabled/presets），带 zh/en locale 与 icon。

测试：presets.test 语言项改为两处注册断言；新增 test/language-nudge.test.mjs 9 项（默认值、三种预设追加、非预设不动、一次性调用不碰、幂等、禁用、apply 走 stream 一次、异常不阻塞、patch/locale/icon）。全套 268 项通过。

## 十三、弱化语言提醒：移除每请求的末尾提醒，语言偏好改为一句话（1.29.2）→ **1.30.0 已移除**

现象（用户反馈）：实际使用里「工作步骤」频繁出现「继续使用中文推理」这类句子，干扰思考。
排查：当前会话 2338 个 reasoning 块中 29 个块出现 88 次「继续…中文」自我提醒（「继续使用中文」36 次、「继续中文」25 次、「继续用中文」8 次等）；
来源是 1.29.0 的强语言规则 + language-nudge 每请求在 messages 末尾追加的 system 提醒，模型为了合规在思维链里反复复述它。
（用户 profile 装了 dsh-experimental-cot-translation-bundle，reasoning 会被翻成中文显示在工作步骤里，所以这些复述句直接可见。）

1.29.2 改动：
- cordis.patch.yml：language-nudge 行 enabled: true → false（插件代码、locale、测试保留，可随时再开）。请求末尾不再追加 system 提醒。
- preset-language 文案从「最高优先级 / 一律 / 不要先用英文想」改成一句平静的偏好：
  顶部：「用中文回答，思考也用中文；工具名、命令、代码、路径、报错原文保持原样。」
  末尾：「## 语言\n用中文回答；思考时也用中文。\n工具名与参数、命令、代码、路径、文件名、日志与报错原文、引用原文保持原样即可。」
- 两处锚点位置不变（DEPLOYMENT_PERSONA_PREFIX + 2 与 DEPLOYMENT_PERSONA_SUFFIX − 10）。

测试：presets.test 断言更新（不再要求出现「思维链」，改为断言不出现 思维链|reasoning 与 最高优先级|一律|务必|必须）；language-nudge.test 增加 patch 行 enabled:false 断言。全套 268 项通过。

## 十四、中文思考提醒：只在上一步偏英文时补一句（1.29.3）→ **1.30.0 已移除**

用户测试会话 session-9dfc9a8c（cordis-unrestricted，1.29.2 的宽松提示 + 无末尾提醒）：4 个 reasoning 块只有第 1 步中文为主（475 汉字 / 84 英文词），
第 2–4 步漂回英文（62/225、44/271、781/1915）。说明「平静的一句话」不够，而 1.29.0 的每请求强提醒又会让模型复述。

1.29.3 的折中——条件化、极短、可自行退场：
- language-nudge 重新 enabled（cordis.patch.yml），文案改为一句 `请用中文思考和回答。`（不再出现「思维链 / reasoning / 最高优先级 / 不要」等可被复述的元指令）。
- 每次请求读取 options.messages 里最后一条带 reasoning 的 assistant 消息，按 汉字数 > 英文词数×0.5 判为中文为主（reasoningLanguage / lastReasoningLanguage）。
- 每会话一个内存状态机：quiet（无提醒）→ 看到英文为主的 reasoning → nudging；nudging 时每次请求末尾追加一条 system 短句；
  连续 2 个中文为主的 reasoning 块后回到 quiet；静默期若再次漂英文会重新进入 nudging。首步（没有历史 reasoning）保持 quiet。
- 仍然只对三个守护预设的普通请求生效；title/compaction 等一次性调用不碰；NUDGED 标记防重入；末尾已有提醒则跳过；异常一律 next()。
- 不改会话记录，不写 profile。

测试：language-nudge.test.mjs 重写为 9 项（默认值与文案、reasoningLanguage、lastReasoningLanguage、状态机、首步静默/漂移补一句/重入跳过/连续中文后安静、仅三个预设、一次性调用不碰、已提醒跳过、enabled:false 不注册、patch enabled:true 与 locale/icon）。全套 268 项通过。

## 十五、1.30.0：移除中文思考提示词注入；审批 / 伪装 / 意图识别配置首帧就绪

### 1. 移除语言提示词注入
删掉 `preset-language`（三个预设里的两处中文语言分节）与 `language-nudge`（请求末尾提醒插件，含 locale/icon/导出/测试）：
- cordis.patch.yml：3 条 preset-language 行 + 1 条 language-nudge 行（含注释）删除；
- package.json exports：去掉 ./preset-language、./language-nudge、./language-nudge/locale/*.json、./language-nudge/icon；
- 删除 lib/preset-language、lib/language-nudge、language-nudge/、test/language-nudge.test.mjs；presets.test 去掉 3 个语言测试与 applyLanguage import；manifest locale 清单去掉 language-nudge；
- 系统提示不再注入任何「用中文思考」的要求（「思维链」相关只有意图识别的功能名词）。

### 2. 审批、伪装、意图识别配置：从 ~1.6s / ~3.0s 到首帧（<100ms）
debug.log 时间线（2026-12-17 13:10，切到 e38a3b1d 会话）：
- 13:10:08.237 session-captured；08.267 policy-get → host `guarded-check hasSession:false, active:false`（host 会话注册表还没 hydrate）；
- 09.848 host 才 `hasSession:true, preset:cordis-unrestricted, active:true` → 审批 / 伪装开关出现（约 1.61s，靠 askPolicy 800ms 重试）；
- 11.263 policy-get active:true → 11.266 intent-tab-registered（约 3.03s，靠 3s 轮询）。

1.30.0 客户端（lib/message-edit/client.js）：
- 每个 session-scope slot 都带 `useProjection`（SessionStandardProps）：新增 `useGuardedPreset(props)` 读 `useProjection('agentPreset')`（host 计算的 string|null 投影，已在首帧里）；
- PolicySwitch / DisguiseSwitch：投影是 guarded → 首次 effect 立即 setMode/setOn（用上次 host 值缓存 lastRefusalMode / lastDisguiseOn，默认 ask / true），首帧就渲染；policy 路由仍在后台请求确认，回来以 host 为准；投影明确非守护（ptc/standard/null）→ 不显示、不请求；投影未知 → 保留原 host 确认路径；
- IntentTabGate：投影是 guarded → 在该次 commit 的 effect 里同步注册 conversation.view 页签（report via:promotion），不 fetch、不轮询；投影是 other → 不注册；unknown → 原同步 + 3s 轮询回退；
- askPolicy 重试间隔从 800ms·n 改成 ASK_POLICY_RETRY_DELAYS = [80,120,200,300,450,650,900,1200,1600,2000,3000]（回退路径也更快）；
- 新增测试 seam：exports.setTestHooks / useGuardedPreset / GUARDED_PRESETS / ASK_POLICY_RETRY_DELAYS。

测试：新增 test/switch-latency.test.mjs 6 项（投影分类；审批开关首帧出现 <100ms 且后台确认后更新；伪装同理；非守护投影不显示不请求；意图识别页签首帧同步注册不请求；无投影回退路径）。全套 258 项通过。


## 十六、1.31.0：0.4.0-rc.1 大更新适配

- 0.4.0-rc.1 删除了 workflow/Ralph 8 个包；三个预设里的 workflow-ptc / tool-workflow 行（`tool-exec-host` 时代起曾在两个预设启用、一个预设 disabled）与 `workflowEngine` isolate 块全部移除。0.4.0 的 shipped preset 已把 delegation 组拍平并新增 `progress-updates` 行；本套件保留 cordis:group + 子行结构（cordis-plugin-group 在 0.4.0 仍在，compaction 组同形）——仅删已不存在的两行，不引入仅 0.4.0 才有的 progress-updates，保持双版本可用。
- `engines.dsh`：`^0.3.0-rc.1` → `^0.3.0-rc.1 || ^0.4.0-rc.1`；peerDependencies 里的 dsh-* 同步放宽。宿主 `evaluatePluginCompatibility` 会用 `semver.satisfies(host, range, {includePrerelease:true})`，有 engines.dsh 时 peer 被忽略；范围不覆盖 0.4.0 时整个 bundle 被判「版本不兼容·未运行」。
- 检查器新增第 36 项「engines.dsh 接受当前宿主版本」（读宿主自带 semver，同时看 dsh-repair）；修发布根副本 kitRoot 错位（以前在发行包根目录执行会误报 2 项）。35 → 36 项。
- 数据：0.4.0 workspace 存储 v2 → v3，旧版拒绝读改写后的文件 → 切回 A 的脚本要恢复 storages 快照。
- 双版本实测：0.3.0-rc.5、0.4.0-rc.1 解包目录均 36/36。

## 十七、1.31.1：消息编辑附件显示 + 多版本旧轮次闪烁

### bug1：编辑后新加的附件不显示
- 症状：原消息没有附件 → 编辑时加上文件/图片 → 保存后消息正文是新的，但没有缩略图/文件卡。
- 根因：UserMessageNodeView 的正文文字来自 versions[versionIndex].text（替换事件的文本），附件行却来自 contentParts(node)——node 是 anchor（原消息，content 里没有附件）。versionsFor() 只带 text，不带 content blocks。
- 修：versionsFor() 每个版本带自己的 content；渲染时 shownVersion = versions[versionIndex]，parts = contentParts(shownVersion)；startEdit 预填的 editBlocks 也来自 shownVersion 的 content（否则再次编辑保存会把上次加的附件丢掉）。

### bug2：两条已编辑消息的旧 turn 频繁闪现
- 症状：Word 文档会话里 17:22 的编辑（anchor 1292，edit 1297）与 22:19 的编辑（anchor 2690，edit 2695）各有一个分页器。22:19 后旧 turn 19 的「已停止 / 已注入上下文」一会有一会没有地闪。
- 根因：applyVisibility(target) 按调用者自己的 anchor 只算自己的 hidden 集合，最后一律把不在本集合的 seat 设回 display 空串。两条已编辑行各自在 useEffect 里调用 → 1292 的行把 turn 19 的隐藏解除，2690 的行又去解除 turn 9 的隐藏；publish() 的无 target 调用才取并集。再加 signature 的前缀是 anchorSeq，互相不命中缓存，每次都写 DOM。
- 修：applyVisibility 不管谁调用，取 scope 内所有 .dsh-me-pager 的 title(seq) 的 hiddenFor 并集；anchor 的判定改为 DOM 上 seat 是否含 .dsh-me-pager（不再只认调用者的 anchorNode）。seatSignature 只按 seat 的 turn/anchor/hidden 三元组算，去掉了 anchorSeq 前缀，各调用者结果一致。
- 另：宿主动画/重渲染可能重建 seat 或重置 inline style。signature 相等时再校验每个 seat 的 style.display 是否符合 hidden；不符就补写并绕过 300ms 节流（drift 修复）。
- 测试：test/message-edit-versions.test.mjs 5 项（file/image 版本附件、旧版自身附件、二次编辑预填、双 anchor 并集、DOM 重置自愈）。


## 十八、1.32.0：只兼容 DSH 0.4.0-rc.2

- 约定：自 1.32.0 起只兼容当时的当前宿主版本，旧版本不再维护。
- dsh-kit package.json：version 1.32.0；engines.dsh = ^0.4.0-rc.2；dsh-llm / dsh-session / dsh-session-store / dsh-tools peers = ^0.4.0-rc.2。dsh-repair：0.4.7，engines.dsh = ^0.4.0-rc.2。
- 0.4.0-rc.2 解包核对：@deepseek-ai 394 包无增删，384 个版本 bump；官方升级指南 v0.4.0-rc.2 只有 POSIX 新建文本文件 0644（Windows 不适用）；没有新的迁移项。
- 检查：解包 0.4.0-rc.2 上 36 项兼容检查 36/36；263 项单测通过。rc.1 → rc.2 无需改适配代码（只改声明/文档）。
