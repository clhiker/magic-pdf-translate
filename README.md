# Magic PDF Translate

面向 VS Code 兼容编辑器（VS Code、Qoder IDE 等）的 PDF 阅读与划词翻译扩展。基于 Mozilla PDF.js 提供 PDF 预览与批注能力，并接入阿里云百炼（DashScope）OpenAI 兼容接口，在 **PDF 预览、Markdown 预览、纯文本编辑器** 中提供划词翻译，译文统一展示在侧边栏的「划词翻译」面板中。

## 功能特性

- **PDF 自定义编辑器**（`magicPdf.preview`）：主题跟随 / 暗色模式、页面颜色反转、书签大纲树、状态栏页码与缩放跳转、批注与表单填写及保存（`Ctrl/Cmd+S`）。
- **PDF 划词翻译**：在 PDF 预览中选中文字自动翻译；按住拼接键（默认 `Cmd`，可配置 `Ctrl` / `Alt`）连续划选可把多段拼成一段一起翻译。
- **Markdown 预览划词翻译**：通过 VS Code 内置 Markdown 预览脚本接口注入划词监听，支持预览内选区翻译与拼接。预览脚本通过仅监听 `127.0.0.1` 的本地桥接接口把文本传回扩展，接口带每次会话随机生成的 token 校验。
- **文本编辑器划词翻译**：支持 `.md`、`.tex` 等文件（由 `magicPdfTranslate.editorLanguages` 控制），选中后延迟自动翻译；也可以手动执行命令 `Magic PDF Translate: 翻译编辑器选区` 或按 `Cmd+Alt+T`（Windows/Linux 为 `Ctrl+Alt+T`）。
- **「划词翻译」侧边栏视图**：流式展示译文，支持在面板顶部切换模型与目标语言、手动输入文本翻译（`Cmd/Ctrl+Enter`）、停止请求、清空当前显示、一键设置 API Key。

## 项目来源与许可证

- 本工程是 [ELS4NTA/vscode-magic-pdf](https://github.com/ELS4NTA/vscode-magic-pdf)（作者 Daniel Santanilla）的二次开发版本，在原版 PDF 阅读器基础上新增了基于百炼 API 的侧边栏划词翻译、编辑器划词翻译和 Markdown 预览翻译。
- 遵循 **Apache License 2.0**（见 [LICENSE](LICENSE)）。第三方图标与示例文档署名见 [CREDITS.md](CREDITS.md)。
- PDF 渲染使用 Mozilla PDF.js 预构建版本（Apache-2.0），其许可证见 `lib/LICENSE`。
- 与上游原版的差异：原版 PDF 内翻译依赖 `vscode.lm`（GitHub Copilot），本版本改为调用 OpenAI 兼容的 Chat Completions 接口（默认阿里云百炼），并扩展了侧边栏面板、Markdown 预览和编辑器划词翻译。

## 安装

### 使用预构建 VSIX

在扩展面板右上角菜单选择 **Install from VSIX...**，选中 `.vsix` 文件即可；或使用命令行：

```bash
code --install-extension magic-pdf-translate-1.2.9.vsix
```

### 从源码构建并打包

需要 Node.js 与 npm（Node 版本见 `.nvmrc`，当前为 24）：

```bash
npm ci
npm run lint
npm run check-types
npm test
npm run package
npx vsce package
```

执行完成后，仓库根目录会生成 `magic-pdf-translate-1.2.9.vsix`。

> 本包的 `publisher` 为 `clhiker`（扩展完整 ID 为 `clhiker.magic-pdf-translate`）。如果你之前安装过 `ELS4NTA.magic-pdf-translate`，两者不会被互相覆盖；建议安装本包后在扩展列表里禁用或卸载旧版本，避免重复接管 `.pdf` 文件。如果你想 fork 后改成自己的身份发布，修改 `package.json` 里的 `publisher` 和 `repository` 字段即可。

## 配置 API Key

默认请求阿里云百炼（DashScope）的 OpenAI 兼容端点：

```
https://dashscope.aliyuncs.com/compatible-mode/v1/chat/completions
```

配置密钥有两种方式（优先使用第 1 种）：

1. 在命令面板执行 **`Magic PDF Translate: 设置百炼 API Key`**（也可点「划词翻译」面板报错框中的「设置 API Key」按钮，或面板右上角标题栏的钥匙图标）。密钥保存在编辑器内置的 SecretStorage（macOS 钥匙串 / 系统凭据库）中，不会写入 `settings.json`。
2. 设置环境变量 **`DASHSCOPE_API_KEY`**（仅当 SecretStorage 中没有密钥时才会读取）。

如需接入其他 OpenAI 兼容服务，可在设置中修改 `magicPdfTranslate.baseUrl`（例如其他兼容 Chat Completions 格式的网关地址），同时确认 `magicPdfTranslate.model` 与 `magicPdfTranslate.promptTemplate` 适用于该模型。

## 支持的模型

| 模型 ID | 说明 |
| --- | --- |
| `qwen-mt-uni` | 全模态翻译专用（默认；非流式，译文整体返回） |
| `qwen-mt-plus` | 翻译专用（流式输出，观感更流畅） |
| `qwen3.8-flash` | 通用极速模型（自动关闭思考；质量与速度兼顾） |
| `deepseek-v4.1-flash` | 通用极速模型（自动关闭思考；DeepSeek 系） |

说明：

- `qwen-mt-uni` / `qwen-mt-plus` 属于翻译专用模型，走百炼 MT 参数格式（`translation_options` / `input`），不套用 `promptTemplate`；其中 `qwen-mt-uni` 为非流式接口，译文整体返回。
- 通用模型（`qwen3.8-flash`、`deepseek-v4.1-flash`）使用 `promptTemplate` 提示词模板，默认请求参数带 `temperature` 和 `enable_thinking: false`。如需附加参数（如自定义 `enable_thinking`），可通过 `magicPdfTranslate.extraParams` 传入（同名键会覆盖默认值）。

## 使用要点

1. **打开 PDF**：直接在资源管理器双击 `.pdf` 文件。如果默认用的是系统其他 PDF 编辑器，右键文件选择 **Open With...（打开方式）** 并选 `Magic PDF`。
2. **显示翻译面板**：如果划词后没有看到结果窗口，按 `Cmd+Shift+P` 执行 `View: Open View...`（视图: 打开视图...），搜索并打开 **`划词翻译`**。若面板所在容器标题右键菜单里取消了「划词翻译」勾选，重新勾选即可。
3. **自动弹出策略**：`magicPdfTranslate.autoReveal` 默认是 `"first"`（每个窗口生命周期只在首次翻译时自动尝试聚焦一次面板）。希望每次翻译都自动弹出面板时，把它设为 `"always"`；设为 `"never"` 则从不自动打开。
4. **编辑器选区限制**：文本编辑器内选中超过 1200 字符不会自动触发翻译（避免误翻整篇），可手动按 `Cmd+Alt+T` / `Ctrl+Alt+T` 翻译。

## 全部翻译配置项（`magicPdfTranslate.*`）

| 配置项 | 默认值 | 说明 |
| --- | --- | --- |
| `magicPdfTranslate.enabled` | `true` | 启用划词翻译（关闭后划词与手动翻译都不再发起请求）。 |
| `magicPdfTranslate.baseUrl` | 见配置文件默认提示词 | OpenAI 兼容的 Chat Completions 端点。默认阿里云百炼（DashScope）。 |
| `magicPdfTranslate.model` | `qwen-mt-uni` | 划词翻译使用的模型（下拉可选）。`qwen-mt-*` 为翻译专用模型（直接按目标语言翻译，不套用提示词模板）；`qwen3.8-flash` / `deepseek-v4.1-flash` 为通用模型（自动关闭思考，套用提示词模板）。 |
| `magicPdfTranslate.sourceLang` | `auto` | 源语言提示，`auto` 表示自动识别（仅用于提示词）。 |
| `magicPdfTranslate.targetLang` | `zh` | 翻译目标语言。 |
| `magicPdfTranslate.promptTemplate` | 见配置文件默认提示词 | 翻译提示词模板，支持 `{text}`、`{targetLang}`、`{sourceLang}` 占位符（`qwen-mt-*` 翻译专用模型不使用模板）。 |
| `magicPdfTranslate.temperature` | `0.2` | 采样温度。 |
| `magicPdfTranslate.timeoutMs` | `60000` | 单次请求超时（毫秒）。 |
| `magicPdfTranslate.extraParams` | `{}` | 附加请求参数（JSON），例如思考型模型可传 `{ "enable_thinking": false }`。 |
| `magicPdfTranslate.autoTranslateDelay` | `600` | 划词后自动翻译的延迟（毫秒）。0 表示关闭自动翻译，改用工具栏按钮或快捷键 Ctrl/Cmd+Alt+T 触发。 |
| `magicPdfTranslate.editorLanguages` | `["markdown", "latex", "tex"]` | 在哪些纯文本语言的文件里启用编辑器内划词翻译（VSCode language id，如 `markdown`、`latex`、`plaintext`）。设为 `[]` 可关闭。注意：编辑器里选中超过 1200 字符不会自动触发，避免误翻整篇。 |
| `magicPdfTranslate.concatKey` | `cmd` | 按住该键划词时，把新选区拼接为一段一起翻译（Zotero 式拼接）。 |
| `magicPdfTranslate.autoReveal` | `first` | 何时自动打开右侧的“划词翻译”面板。 |

## 隐私与安全

- **文本外发**：被翻译的选中文本和提示词模板会发送到你配置的 `magicPdfTranslate.baseUrl`（默认是阿里云百炼公网接口）。涉密或未公开的论文、商业代码请注意数据外发合规要求。
- **密钥保护**：API Key 不会写入 `settings.json`；仓库已忽略 `.env` / `.env.*`，VSIX 打包也会排除它们。
- **本地桥接配置**：运行时会在 `dist/` 下生成 `markdown-preview-config.js`（含本地回环端口和会话随机 token，仅监听 `127.0.0.1`）。该文件已被 `.gitignore` 和 `.vscodeignore` 排除，不会进入 git 仓库或 VSIX 安装包。

## 常见问题排查

- **日志在哪里**：输出面板中选择 `Magic PDF` 日志通道（也可在 `Logs` 窗口查看扩展宿主日志）。
- **请求失败但日志里没报错**：插件的 HTTP 错误（401 鉴权失败、404 模型名不存在、429 限流、400 参数错误等）直接显示在「划词翻译」面板的红色错误区域里，不会写入日志文件。请先看面板上的具体 HTTP 状态码和返回信息。
- **选了一段文字没反应**：检查目标语言/模型下拉框是否有值、面板是否被隐藏、`magicPdfTranslate.enabled` 是否为 `true`，以及编辑器语言是否在 `magicPdfTranslate.editorLanguages` 列表中。

## 开发与测试

- `npm run lint`：ESLint 检查 `src/`。
- `npm run check-types`：宿主端与 webview 端 TypeScript 类型检查。
- `npm test`：运行 Vitest 单元测试。
- `npm run watch:esbuild`：监听构建扩展宿主、PDF 预览脚本、翻译面板脚本和 Markdown 预览脚本。
- `scripts/` 下提供了几个独立的模型探测脚本（通过 `process.env.DASHSCOPE_API_KEY` 读取密钥，仅用于开发期验证模型接口连通性，不打包进 VSIX）。
