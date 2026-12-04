# SIGNAL-99 寻呼机

[English](README.en.md) · [公开 Showcase](https://leftlive.github.io/signal99/showcase/) · [Kiro Crew 插件](https://github.com/leftlive/signal99-crew)

SIGNAL-99 让开发事件先经过你设定的频道规则，需要你处理时才发一条短电文。用 Web 或 Mac 接收机按 **ACK** 表示已收到，事项继续留在待处理清单，直到结案。电文连同三位报码和一个空格最多 40 字符。

请使用同一版本的安装包。[SIGNAL-99 发布页](https://github.com/leftlive/signal99/releases)提供 CLI Skill、运行时和 Mac 接收机。[Crew 插件发布页](https://github.com/leftlive/signal99-crew/releases)提供 Crew 安装包。

## 安装

### Kiro CLI、Claude Code 和 Codex CLI

取得对应 SIGNAL-99 版本的 `signal99-skill.tar.gz` 并解压。把下面这段话复制到当前项目的常规 CLI 会话，然后按该宿主的界面完成项目或命令信任确认。启动器使用 Node.js 24，或 Node.js 22.12 及以上的 22.x 版本。

```text
请帮我设置 SIGNAL-99。读取我提供的同一版本安装包里的 skills/signal99/SKILL.md。
识别当前运行的是 Kiro CLI、Claude Code 还是 Codex CLI，用包内的
scripts/install-skill.mjs 把该 Skill 安装到当前项目的宿主识别目录，
再运行已安装脚本 scripts/start.mjs start。告诉我实际启动的 Exchange、
频道、同频道 Web Receiver、当前规则和分诊连接状态。
分诊客户端保留实例当前选择，新实例默认 Kiro。仅在我明确选择时切换。
若宿主要求信任、审核 Hook 或原生登录，请让我在宿主界面确认。
在我同意后再安装 Mac 接收机、修改规则或发送测试电文。
```

已有项目的 `signal99-start` 入口会转交给共用脚本。重复运行沿用原实例、频道、规则和已登记的审批 Hook。

### Kiro Crew

1. 使用 Kiro Crew 0.14.1 或更高版本。解压同版 `signal99-crew.tar.gz`，在 Crew App Store 用本地路径选择其中的 `signal99` 目录。
2. 核对执行权限，在 Crew 原生界面信任并启用 App。在侧栏打开 **SIGNAL-99**，按设置区提示操作。
3. 核对当前频道、分诊客户端和 Web Receiver。需要授权或切换客户端时，在网关所在机器和账户完成。Mac 接收机的安装命令在用户本机执行。远程网关可直接使用同频道 Web Receiver。
4. 分诊就绪后，点 **Verify triage and delivery**。两条示例都走真实分诊，在侧栏查看各自理由。阻塞电文到达后，在同页寻呼机按 **ACK**。

## 选择接收机

- **Web Receiver** 直接打开设置页显示的同频道链接。它在未安装原生 App 时可用，也可与原生 App 并行查看同一个频道。
- **Mac Receiver** 在你同意后下载匹配架构的包，校验版本和 SHA-256，安装到用户的 `Applications`，写入当前实例与频道并尝试打开。有公证包时优先选择。校验通过的未公证包走同一安装流程。首次可选择显示 Dan，升级或重装时保留原来的选择。之后可在 **S99 → Settings → Show Dan on desktop** 中更改。

如果 macOS 提示无法验证开发者：

> 确认下载来源是 SIGNAL-99 的正式发布页后，先尝试打开一次 App。若 macOS 拦截，前往『系统设置 → 隐私与安全性』，找到 SIGNAL-99，点『仍要打开』并确认。

安装流程显示安装结果和接收机连接状态。若校验失败、系统报告损坏或设备策略阻止启动，可继续用 Web Receiver。 [Apple 的首次打开说明](https://support.apple.com/en-us/102445)

## 规则与支持范围

在 **Shift rules** 查看或修改当前频道规则。**After hours** 只为致命生产事故发 `911`，过滤其他普通进线。**Connect** 可以提交一条普通测试进线。HTTP 202 表示服务收到事件，随后查看同一条记录的 **PENDING**、**PASS** 或 **DROP**。明确授权的电文和固定审批通知走直接投递。

| 入口 | 审批通知和明确发报 | 普通入站分诊 |
| --- | --- | --- |
| Kiro CLI | 本地受权 Operator 支持明确发报和 duty 交接。 | 实例默认值。使用专用授权和受限 ACP。真实 Kiro 已验证 PASS、DROP、规则保存和 ACK。 |
| Claude Code | 可选装 `PermissionRequest` Hook，固定发 `404`。合成审批已验证运输，原生审批事件待验。 | 可明确绑定。候选对 2.1.335 验证独立单轮请求的工具清单为空。真实账户授权与在线决策待验。 |
| Codex CLI | 0.172 系列可选装 `PermissionRequest` Hook，固定发 `404`。合成审批已验证运输，原生审批事件待验。 | 可明确绑定。候选对 0.173.0 验证独立单轮请求的工具清单为空。需通过专用入口授权 ChatGPT，真实账户在线决策待验。 |
| Kiro Crew | Dead-Line Dan 可按用户明确要求向同频道发报。真实隔离网关已验证接收、ACK 和回执。 | 与 CLI 共用队列、规则和分诊约束。已有 Apple Silicon 隔离验收覆盖真实 Kiro 的 DROP 与 PASS。 |

一台 Exchange 实例一次绑定一个已选择的客户端。实例的事件接收、规则、排队、电文状态和 ACK 由本机服务处理。Crew 的本机是网关运行所在的机器。选定的客户端可能向其模型服务发送规则和事件摘要。未授权、离线、超时或回复无效时，事件留在待分析队列，可在恢复连接后重试。

## 演示与开发

- **Showcase** 可在本地 Exchange 的 `/showcase` 打开。对外站点使用静态离线演示，勿代理日常 Exchange。
- [贡献者构建与本地打包](docs/onboarding-contributors.md)
- [审批接入](docs/dev-hooks.md) · [发布验收范围](.kiro/specs/08-release-hardening/tasks.md)
- [MIT 许可证](LICENSE)

### D1 接收机外壳

网页 `/pager`、TX-01、画中画、Crew、Mac 和 Showcase 共用
`apps/web/public/assets/pager/` 的透明外壳与热区。Mac 打包时复制这两份资源，
离线页直接从签名包内嵌入。接收机按 1200 × 812 等比缩放，基准为 340 × 230。

用 Python 3 和 Pillow 执行
`python3 scripts/build-pager-d1.py /path/to/signal99_pager_d1_final_transparent.png`
可从已批准的源 PNG 重建。脚本验证源文件散列，只在骷髅挂件露出的轮廓下加黑边。
安装包构建读取已生成的 PNG，无需 Pillow 或源设计稿。
