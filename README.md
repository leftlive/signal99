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
2. 在 Crew 原生弹窗里确认一次执行信任。弹窗会列出 App 读取的会话列表路径 `=/api/chat/slots`。启用后 SIGNAL-99 开始盯你的 Crew 会话：会话开始等你时送一次分诊，按班次规则决定是否响铃。只有需要分诊的会话会把截短的标题和最后一条消息预览交给已选分诊客户端，发送前应用常见凭证格式的脱敏。预览只短时保留在内存，接收机显示固定格式电文。会话经列表确认不再等待才自动结案。列表缺项时保留待办，工作已完成可手动结案。
3. Kiro 没登录时，SIGNAL-99 页面只显示一个 **Sign in to Kiro** 按钮。需要授权或切换客户端时，在网关所在机器和账户完成。Mac 接收机的安装命令在用户本机执行。远程网关可直接使用同频道 Web Receiver。
4. 点 **Chat with Dan, the on-call assistant** 看上岗消息。之后直接用自己的话告诉他：忽略某个会话、换班次、接 Codex 或 Claude Code、接 CI。

0.2.2 的 Crew 侧栏显示 TX-01 控制面板，D1 独立打开。默认复用 Kiro 登录。同机 CLI 项目可[接入 Crew 的同一 Exchange](crew-app/README.md#cli-hosts-on-the-same-machine)。原地更新时批准新增权限，提示重启时退出并重新打开 Crew，让 Dan 加载新版工具。见[更新指引](crew-app/README.md#updating-in-place)。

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
| Kiro CLI | 本地受权 Operator 支持明确发报和 duty 交接。 | 实例默认值。复用普通 Kiro 登录并使用受限 ACP。真实 Kiro 已验证 PASS、DROP、规则保存和 ACK。 |
| Claude Code | 可选装 `PermissionRequest` Hook，固定发 `404`。合成审批已验证运输，原生审批事件待验。 | 可明确绑定。候选对 2.1.335 验证独立单轮请求的工具清单为空。真实账户授权与在线决策待验。 |
| Codex CLI | 项目 Hook 支持 0.172 和 0.173 系列。先前隔离验收中，新开的受信任 Codex 会话触发过一次原生审批寻呼。 | 可明确绑定。真实账户在线分诊待验。 |
| Kiro Crew | 先前在隔离 Crew 0.14.1 网关验证了同服务的 CLI 审批夹具、投递、ACK 和回执。 | 先前用已登录 Kiro 验证了 Dan 上岗、会话等待时只发一次寻呼，以及原地更新后保留聊天和规则。 |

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
