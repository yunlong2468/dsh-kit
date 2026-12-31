# DSH Kit · 严格指令套件

给 [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness)（DSH）桌面端用的本地插件套件：三个预设模式，加上消息编辑、提示词编辑、意图识别、伪装与电脑操作授权。

> 适配宿主：**`0.4.0-rc.2`**（`engines.dsh` = `^0.4.0-rc.2`）。自 1.32.0 起只兼容当前宿主版本，旧版本不再维护。

## 功能

| 模块 | 说明 |
|---|---|
| **三档预设** | `strict` 严格指令 / `ptc-unrestricted` 无限制 PTC / `cordis-unrestricted` 无限制创造。声明见 `cordis.patch.yml`。 |
| **消息编辑** | 已发送的用户消息可以改完重发；重写时保留原消息里的图片与文件附件。 |
| **提示词编辑** | 在界面里改人设 / 系统提示词文案，带历史与恢复。 |
| **意图识别** | 对模型回复做拒绝意图判定（打分 + 执行证据抵扣），命中后可丢弃并重写。「意图识别配置」页签有阈值、证据、最近判定、诊断 JSON 导出；`tools/intent-report.mjs` 读同一份数据。 |
| **审批 / 伪装** | 输入栏两个拉杆。审批：命中判定时先问你（丢弃重写 / 放行）还是直接重写。伪装：请求去掉 harness 身份（`user-agent` 换普通客户端、删 `x-deepseek-harness-*`）。 |
| **电脑操作授权** | 原始 cua（自动电脑操作）工具只对三个预设 + 官方 `ptc` 开放，其它预设收回（cua-presets）。 |
| **其余** | 工作步骤状态行、会话归档（workspace-archive）、工作区上下文静音（harness-mute）、预设意图提示。 |

设计记录与每次宿主版本的兼容核对见 [docs/DETAIL.md](docs/DETAIL.md)、[docs/UPGRADE.md](docs/UPGRADE.md)。

## 安装

1. 从 [Releases](https://github.com/yunlong2468/dsh-kit/releases) 下载 `dsh-suite-<版本>.zip` —— 内含 `dsh-kit`、配套的 [dsh-repair](https://github.com/yunlong2468/dsh-repair)、一键安装脚本与检查工具。
2. 解压后双击 `一键安装.cmd`；或打开 DSH →「插件」→「添加插件」→ 填 `dsh-kit` 文件夹的绝对路径。
3. **完全退出 DSH 再启动**。模式列表应出现三个预设；对话输入栏右侧出现「审批」「伪装」两个拉杆，上方多出「意图识别配置」页签。

提前退出 / 卸载：发行包内有 `一键卸载.cmd`。装完想确认宿主契约没变，双击 `检查兼容性.cmd`（当前版本：检查 36 项，失败 0 项）。

## 目录

```
cordis.patch.yml        三个预设 + 行声明
lib/message-edit/       消息编辑、客户端界面（审批/伪装拉杆、意图识别配置页签）
lib/refusal-reverse/    意图判定、记录、重写
lib/prompt-editor/      提示词编辑
lib/disguise/           请求伪装
lib/cua-presets/        电脑操作授权
lib/preset-strict/      strict 预设的人设
lib/workspace-archive/  会话归档
lib/harness-mute/       预设级工作区上下文静音
tools/                  兼容性检查、意图报告、升级工具
test/                   单元测试
```

## 自检

```powershell
node test/run.mjs        # 258 项单元测试
```

36 项宿主契约检查要用**宿主自己的 electron** 跑（`app.asar` 只有能读 asar 的 fs 才读得到）：

```cmd
set ELECTRON_RUN_AS_NODE=1
"D:\APP\DSH\DeepSeek Harness.exe" tools\check-host-compat.mjs --app "D:\APP\DSH"
```

## 兼容性备忘

- **只兼容 `0.4.0-rc.2`**（2026-12-29 stable 通道当前版本）。`engines.dsh`（dsh-kit 与 dsh-repair 都是）已收紧为 `^0.4.0-rc.2`；老版本（0.3.0-rc.x、0.4.0-rc.1）会被宿主判「版本不兼容·未运行」——按「只维护当前版本」的约定，这是预期行为。
- 0.4.0-rc.2 相对 0.4.0-rc.1 的官方升级指南只有一项 POSIX 新文本文件权限 0644（Windows 不适用）；套件依赖的 36 项契约在解包的 rc.2 上 36/36 通过，无需改适配代码。
- 宿主再升级（如 0.4.0-rc.3+）时，套件也要跟着发新版本；旧套件会被判「版本不兼容·未运行」。

## 许可

MIT。见 [LICENSE](LICENSE)。
