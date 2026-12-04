---
name: signal99
description: Install, start, resume, or stop SIGNAL-99 and set up its Kiro operator. Use for "Start SIGNAL-99", "启动 SIGNAL-99", or "开始值班". Interpret a bare "开始" or "启动" only when SIGNAL-99 is the current topic or this skill has been explicitly invoked.
compatibility: Kiro CLI, Claude Code, Codex CLI, or the SIGNAL-99 Crew app. The CLI launcher requires Node.js 24 or 22.12+ on 22.x.
---

# Start SIGNAL-99

Use the Skill shipped in the same release as the runtime. For CLI installation, run `node <release-skill>/scripts/install-skill.mjs kiro|claude|codex /absolute/current/project` with the actual host name and project. Run commands from the returned installed Skill path. Node 24 can also run the launcher through `npx --yes --package=node@24 -- node` if the current Node version is unsupported. Respect the host’s project trust and permission prompts.

1. For CLI, run `node <skill>/scripts/start.mjs start`. Show the Exchange, same-channel Web Receiver, channel, saved rules and actual triage connection status it returns. For Crew, open **SIGNAL-99** in the Crew sidebar and follow its setup card. Reuse the existing Exchange, channel, and Pager Chat. The Crew gateway owns the service. Run Mac installation on the user’s Mac using the sidebar command only when that Mac can reach the Exchange.
2. Ask whether to use the Web Receiver or install the Mac Receiver, and whether to display Dan on first install. After approval on macOS run `start.mjs install-mac --confirmed show|hide` or use the Crew sidebar local Mac command. Report installed, waiting for system confirmation, or connected using the actual result. Preserve existing Dan settings. A user can manage Dan from the S99 menu. If the Mac package or connection is unavailable, open the same-channel Web Receiver.
3. Ask whether to keep the saved rules. Run `start.mjs configure "<confirmed directive>"` only for an expressly approved change. Keep the instance's current triage client unless the user selects another. New instances default to Kiro. Use `start.mjs triage-client kiro|claude|codex` for an explicit selection, `start.mjs triage-login kiro|claude|codex --prepare` to prepare native authorization, and `start.mjs verify-triage` for a synthetic check without a page. Use `start.mjs status` to report the result. Claude Code 2.1.335 and Codex CLI 0.173.0 require dedicated sign-in and tool-free verification. Codex uses its native ChatGPT sign-in. Ordinary events remain pending when the bound client is unavailable. Never treat an HTTP receipt as a successful classification.
   - In Crew, prepend `--crew /absolute/path/to/apps/signal99/data` to the three triage commands. Resolve the path from the trusted gateway's app installation, normally `~/.kiro/crew/apps/signal99/data`. Run these on the gateway under the account that owns it. In a remote gateway without a graphical session, use the visible host's terminal for native login. The terminals and browser authorization belong to the user.
4. In Crew, once triage is ready, select **Verify triage and delivery**. Both examples use real triage and show the reasons in the sidebar. Ask the user to ACK the blocker when it reaches the same-channel pager. In CLI, open the receiver and run `start.mjs test-page --confirmed` only after consent, then use `start.mjs check` to confirm ACK. The CLI test page is a delivery check. Verify semantic triage separately with ordinary inputs.
5. The Kiro duty operator remains available through `start.mjs operator` in an interactive terminal. Use the existing `signal99-duty-handoff` Skill there and obtain per-task approval for any execution. `start.mjs stop` stops the managed CLI service and preserves its channel, rules and integrations.

## Optional Codex CLI and Claude Code approvals

In the ordinary Kiro session, after successful start and health checks, run
`node <skill>/scripts/start.mjs approvals detect` from the user's current project.
In one message show executable/version, project, available scopes and any
specific diagnostic. Offer current project as the default and let the user
choose the clients or skip. Use `user` only if they explicitly choose global
integration. Keep the normal saved-filter and operator flow on skip or failure.

- For each choice run `node <skill>/scripts/start.mjs approvals install codex project`
  (or `claude`, and `user` only if selected). Report the returned read-back and
  non-paging self-check. Codex requires the user to review the hook in its
  native `/hooks` UI and trust the project for project scope. For Claude, reopen
  the client if needed and inspect `/hooks`. Report any native trust or policy
  issue as pending. The installer cannot read all effective host policies.
- Use `approvals status <client> [project|user]` to read the latest permission
  event receipt and health. Confirm real delivery only when a native approval
  was observed and the matching 404 was received once in the pager. Receiving
  a synthetic or receiver-test event does not establish native delivery.
- Only after the user explicitly requests an audible or visible test, use
  `approvals test <client> <scope> --confirmed`. This sends a labelled 200.
  Use the existing operator test flow if no external client is selected.
- Use `approvals revoke <client> [project|user]` from the original scope to
  remove the owned hook and revoke its credential. If the hook was edited,
  report the conflict and leave those edits in place. Stopping the service
  pauses delivery until the next start.

Keep these commands in the ordinary Kiro session. The operator's permissions
and handoff remain as documented above.

## Candidate testing

Use a fresh `SIGNAL99_START_HOME` and a locally staged release manifest via `SIGNAL99_RELEASE_MANIFEST`. Use the contributor instructions for compiling and packaging a candidate.

## 固定版本升级与接收回执

从旧安装升级时，先用新的发行包更新 Skill。如果当前实例仍使用旧运行时，按提示执行 `stop`、`upgrade-runtime`、`start`。更新前核对资产 SHA-256，原频道、分诊绑定、规则、进线和 ACK 由现有实例目录继续管理。

`install-mac --confirmed show|hide` 返回 `status=connected` 或 `status=waiting_approval`。系统首次批准后用相同参数继续。若要恢复等待批准前的安装，追加 `--cancel-pending`。用 `test-page --confirmed` 检查接收，分诊结果从普通进线的回执核对。

Codex 和 Claude 的 Hook 操作默认使用当前项目。用户级安装或撤销必须明确同意，命令需追加 `user --confirmed`。配置回读、原生宿主信任、收到 404 是三个独立状态。
