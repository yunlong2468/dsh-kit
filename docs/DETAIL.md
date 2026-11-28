# 严格指令套件

一个包，六件事：

- **消息编辑**：改已发送的用户消息并重新生成回答，旧版本保留为分支。
- **提示词编辑**：设置里编辑严格指令模式的系统提示词，下一次模型请求起生效；工具 `strict_prompt` 直接读写同一份文本。
- **拒绝反转**：`llm/stream` 上拦下拒绝意图，作废这一次生成并补一轮纠正后重生成。
- **工作步骤状态**：拒绝反转的每一次决定（判为拒答丢弃、重写交付、用尽停止）都在对话的「工作步骤」组里显示成一行，不用再猜这一轮到底被拦过没有。
- **严格指令模式**：用户指令优先的 preset，含可编辑的 persona 段。
- **无限制模式**：标准模式去掉 persona 行，身份继承部署级 `personaPrefix`。

装一次，六个能力一起生效；卸载也只需要卸一次。

## 工作步骤状态怎么来的

拒绝反转在做决定时往会话里写一条 `plugin:dsh-kit/refusal-reverse` 记录（`event` 为 `discard` / `delivered` / `exhausted`）。这类记录是 log-only：**不进模型可见的历史**，模型读不到，因此不占 token、也不会反过来影响回答。

浏览器那半边把这种记录变成 Chat 过程行：

- `ctx.uiConversation.events.register(...)` 注册一个 Conversation node Definition（kind `refusal-guard`），一条记录一个节点，节点 id 用记录自己的 `seq`，日志重放能得到同样的行。
- 该 Definition 不声明 `groupTree`，按 Chat 的分组规则，这种节点会并进相邻的过程内容——也就是「工作步骤」那个组。
- `conversation.chat.node` 槽位上用同一个 key 注册渲染器，画出这一行：状态圆点 + 「严格指令」+ 说明，`title` 里带命中的判据名。

三行的文案：

| 记录 | 行 | 颜色 |
|---|---|---|
| `discard` | 第 N 次被判为拒答，已丢弃重写 | 警告色 |
| `delivered` | 第 N 次重写已交付（改写 / 续写 / 预填） | 成功色 |
| `exhausted` | N 次仍被判为拒答，已停止 | 错误色 |

关掉这些行：在 `refusal-reverse` 行的 config 里设 `statusRecords: false`。守卫照常工作，只是不再留痕。

改完这一半要**刷新页面**才生效：客户端 bundle 在页面加载时注入，宿主不会为了一个链接包的改动重建它。
