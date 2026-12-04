# SIGNAL-99 构建与本地候选

使用仓库指定的 Node.js 24，在项目根目录运行：

```sh
npm ci
npm run build --workspaces
npm test --workspaces --if-present
```

本地开发分别启动 `npm run dev:server` 和 `npm run dev:web`，浏览器访问 Vite 输出的地址。构建和测试包括服务、Web、MCP 和 duty。Mac 打包需要 Xcode 或其命令行工具，已打包的 Mac App 安装只用 macOS 自带工具。

## 本地候选

从干净提交构建。在当前架构使用独立 bundle ID，避免接管日常接收机。

```sh
mkdir -p .signal99/onboarding/release
SIGNAL99_APP_OUTPUT="$PWD/.signal99/onboarding/Signal99Pager.app" \
  SIGNAL99_BUNDLE_ID=live.left.signal99.pager.candidate.onboarding \
  sh apps/mac/build-app.sh
node scripts/package-onboarding.mjs .signal99/onboarding/release \
  http://127.0.0.1:18943 .signal99/onboarding/Signal99Pager.app
SIGNAL99_RELEASE_MANIFEST="$PWD/.signal99/onboarding/release/release.json" npm run build:crew
tar -czf .signal99/onboarding/release/signal99-crew.tar.gz -C crew-app/dist/dan-prototype signal99
python3 -m http.server 18943 --bind 127.0.0.1 --directory .signal99/onboarding/release
```

将资产 HTTP 服务保持运行。在另一个终端运行下列命令。Mac 测试会尝试打开独立 bundle ID 的候选应用。

```sh
node scripts/onboarding-install-test.mjs .signal99/onboarding/release .signal99/onboarding/Applications
node crew-app/smoke.mjs
swift test --package-path apps/mac
```

同一路径安装普通版本时，发布 Skill 中的 `release.json` 绑定版本、提交、运行时 SHA-256 和Mac 包 SHA-256。正式资产用相同版本真实存在的项目发布下载目录和生产 bundle ID。双架构产物可用经过验证的通用 App，在发布元数据中也可分别为两种架构登记产物。只有实际完成公证的包才能标记为 `notarized`。Crew 打包时传入同一份元数据。

正式产物使用固定的公开提交和 `.nvmrc` 中的 Node 版本。在干净 checkout 中构建。发布模式将 Swift 源路径映射到 `/signal99-source`，保留源提交标记，剥离链接器调试记录，再进行 ad hoc 签名和严格校验。

```sh
npm ci
SIGNAL99_RELEASE_BUILD=1 SIGNAL99_MAC_UNIVERSAL=1 \
  SIGNAL99_APP_OUTPUT="$MAC_APP" sh apps/mac/build-app.sh
node scripts/package-onboarding.mjs "$MAIN_ASSETS" \
  "https://github.com/leftlive/signal99/releases/download/$RELEASE_TAG" \
  "$MAC_APP" unnotarized
(cd "$MAIN_ASSETS" && shasum -a 256 -c SHA256SUMS)
```

可改为分别构建并传入 arm64 和 x86_64 的 App。使用新的输出目录。主仓
`leftlive/signal99` 上传 `release.json`、`signal99-runtime.tar.gz`、
`signal99-skill.tar.gz`、清单中的 Mac ZIP 和 `SHA256SUMS`。打包脚本会
核对 App 的提交、版本、双架构覆盖与签名，并扫描展开后的归档。

[独立 Crew 仓](https://github.com/leftlive/signal99-crew) 的
`SIGNAL99_SOURCE_REVISION` 固定同一主仓提交。用该仓的 `build.sh`，
通过 `SIGNAL99_RELEASE_MANIFEST` 传入上一步的 `release.json`。
Crew 仓上传它自己构建的 `signal99-crew.tar.gz` 和 `SHA256SUMS`；
该安装包内嵌相同的主仓清单。主仓的资产先发布，Crew 的可选 Mac 安装
从主仓下载。Showcase 单独发布到 GitHub Pages，日常 Exchange 保持回环。

对于现有 Git 安装回归，只在新的测试目录显式设置 `SIGNAL99_START_HOME`、`SIGNAL99_START_SOURCE` 和完整 `SIGNAL99_START_REV`。普通用户安装走预编译包。

## 隔离验收命令

```sh
node scripts/kiro-first-use-test.mjs
node scripts/approval-hooks-test.mjs
node scripts/probe-triage-tools.mjs claude "$(command -v claude)"
node scripts/probe-triage-tools.mjs codex "$(command -v codex)"
```

探针使用假凭据和回环模型替身，检查真实客户端的网络请求工具清单。用 `scripts/onboarding-kiro-live.mjs` 复验真实 Kiro 时只传入已经为本项目授权的专用配置目录。缺少授权时先生成专用原生入口，保留用户现有配置和会话。

浏览器窄屏回归需先启动一个隔离候选服务，再设定 `PLAYWRIGHT_CORE` 和 `CHROMIUM_EXECUTABLE`，运行 `node scripts/browser-onboarding.mjs <loopback-origin> [截图目录]`。实际 Crew 安装和 Electron 桥模拟流程见 [Crew 桌面验证](../crew-app/desktop/README.md)。

### GitHub Pages

Use the Node version in `.nvmrc`, then run `npm ci` and
`npm run build:pages -w apps/web`. Serve `apps/web/dist-pages` under
`/signal99/` and open `/signal99/showcase/`. The build contains a
dedicated HTML entry and packages the authored offline walkthrough and
Strategy Lab. Pager tones are synthesized locally with Web Audio.

The [Pages workflow](../.github/workflows/showcase.yml) deploys from
`main` after **Settings → Pages → Source** is set to **GitHub Actions**.
