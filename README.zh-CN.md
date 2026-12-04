# SIGNAL-99

**为你的 AI 编程代理打造的 90 年代单向寻呼机。交接班次，放心离席。**

[在线演示 (Showcase)](https://leftlive.github.io/signal99/showcase/) · [Kiro Crew 插件](https://github.com/leftlive/signal99-crew) · [版本发布 (v0.2.2)](https://github.com/leftlive/signal99/releases/tag/v0.2.2) · [English](README.md)

<!-- 上传 YouTube 演示视频后取消下方注释 -->
<!-- ▶ **[观看 2:30 演示视频](YOUR_YOUTUBE_URL)** -->

---

同时运行多个编程代理，屏幕很快就会被构建日志和状态消息刷满——直到某条静默的权限审批弹窗卡死整轮任务。

现代通知成本太低，结果什么都在打断你。**SIGNAL-99** 复活了 90 年代的单向寻呼机：专职的 Kiro 自定义代理（`signal99-triage`）读懂你用自然语言写下的值班规则，过滤日常噪音，只在真正发生事故或需要人工拍板时向桌面响铃**一次**。

## 为什么是 90 年代寻呼机？

- **单向短报，最多 40 字符。** 没有聊天线程，没有通知疲劳——只有三位报码与一行利落摘要，一眼读完。
- **自然语言分诊，而非脆弱的关键词规则。** 用一句话定下当前班次规则（例如*「只寻呼生产事故和阻塞项」*），代理会结合意图与风险判断，并给出理由。
- **`ACK` 只静音，不消单。** 按下 `ACK` 停止响铃，事项会继续以 `ACKED - PENDING` 留在 Dead-Line Dan 的黑板待办中，直到你处理完毕（或在会话里回复后自动结案）。
- **复用现有登录，无需额外 API 密钥。** 直接通过你已登录的 Kiro 账号运行（或接入 Claude Code / Codex）。事件、班次规则与回执全部留在本地 Exchange。

## 四组报码

| 报码 | 含义 | 响铃时机 |
| :--- | :--- | :--- |
| **`911`** | 生产事故 | 服务中断、支付故障、正在发生的安全事件（穿透所有班次） |
| **`404`** | 需要你决策 | 权限审批弹窗、迁移门禁或等待人工拍板的阻塞项 |
| **`200`** | 已验证交付 | 构建完成、测试套件通过或发布里程碑（发布班次） |
| **`001`** | 直接升级 | 高优先级人工升级通知（值守班次） |

---

## 快速开始

> 请使用配套的 **v0.2.2** 安装包，分别从 [SIGNAL-99 发布页](https://github.com/leftlive/signal99/releases/tag/v0.2.2) 与 [Crew 插件发布页](https://github.com/leftlive/signal99-crew/releases/tag/v0.2.2) 下载。

### 方式一：Kiro Crew 插件（推荐）

需要 **Kiro Crew 0.14.1+**。

1. 从 [Crew 发布页](https://github.com/leftlive/signal99-crew/releases/tag/v0.2.2) 下载并解压 `signal99-crew.tar.gz`。
2. 在 Kiro Crew 中选择从本地路径安装，选中解压后的 `signal99` 目录，并批准一次信任提示。
3. **立即上岗。** SIGNAL-99 会复用你已登录的 Kiro 账号，在 Crew 中打开 TX-01 控制面板，并自动开始盯守你的会话。
4. 随时点击 **Chat with Dan, the on-call assistant**，用自然语言修改值班规则、忽略特定会话，或接入 Codex、Claude Code 与 CI Webhook。

### 方式二：Kiro CLI、Claude Code 或 Codex CLI

需要 **Node.js 22.12+ 或 24**。

从 [发布页](https://github.com/leftlive/signal99/releases/tag/v0.2.2) 下载并解压 `signal99-skill.tar.gz`，然后将下面这段提示粘贴到你的 CLI 会话中：

```text
请使用解压后的发布包中的 skills/signal99/SKILL.md 为我配置 SIGNAL-99。
通过 scripts/install-skill.mjs 为当前宿主（Kiro CLI、Claude Code 或 Codex CLI）安装该 Skill，
然后运行 scripts/start.mjs start，并汇报当前生效的频道、Web Receiver 链接、班次规则和分诊状态。
在安装 macOS 接收机、修改班次规则或发送测试寻呼前，请先征询我的确认。
```

### 桌面接收机（Web 或 macOS）

- **Web 接收机：** 直接打开设置页显示的频道链接——任何操作系统均可即开即用，可独立使用，也可与原生应用并行查看。
- **macOS 应用（可选）：** 原生悬浮 D1 寻呼机与 Dead-Line Dan 桌面伴侣（可在 `S99 → Settings → Show Dan on desktop` 切换）。未公证的发布包首次请先尝试打开一次，再前往 **系统设置 → 隐私与安全性 → 仍要打开** 确认。

---

## 支持的客户端

| 客户端 | 审批通知与明确发报 | 入站语义分诊 |
| :--- | :--- | :--- |
| **Kiro Crew** | 原生 TX-01 面板、Dead-Line Dan 助手、`@signal99-pager` MCP 服务器 | 自动盯守 Crew 会话；你回复后自动结案 |
| **Kiro CLI** | 内置值班 Operator 与交接流程 | 默认分诊客户端（复用你已登录的 Kiro 账号） |
| **Claude Code** | `PermissionRequest` Hook → 直发 `404` | 可选分诊客户端绑定 |
| **Codex CLI** | `PermissionRequest` Hook → 直发 `404` | 可选分诊客户端绑定 |

---

## 基于 Kiro 构建 *（Kiroween 2026 · Resurrection）*

- **规范驱动开发：** [8 份规范](.kiro/specs/)（`01-triage-engine` 至 `08-release-hardening`），将各个子系统拆分为需求、设计与可追踪任务。
- **引导文件：** [4 份引导文档](.kiro/steering/)，锁定架构守则、40 字符寻呼协议、TX-01/D1 硬件设计与产品基线。
- **自定义代理与 MCP：** 专职事件研判的 [`signal99-triage`](.kiro/agents/) 代理，以及 [Kiro Crew](https://github.com/leftlive/signal99-crew) 中经由 `@signal99-pager` MCP 服务器发报的 **Dead-Line Dan**。
- **代理钩子：** 在规范任务完成后自动运行验证检查的 [回归钩子](.kiro/hooks/)。

---

## 隐私与本地架构

本地 Exchange 将事件、班次规则和回执保存在本机回环地址（`127.0.0.1`）。仅会将班次规则与脱敏后的事件摘要发往你已授权的编程客户端用于分诊——不会发给任何第三方 SIGNAL-99 服务器，也无需额外的模型 API 密钥。

公开的 [Showcase](https://leftlive.github.io/signal99/showcase/) 以纯静态离线演示运行。

## 参与贡献与许可证

[贡献者构建与打包指南](docs/onboarding-contributors.md) · [审批 Hook 指南](docs/dev-hooks.md) · [MIT 许可证](LICENSE)
