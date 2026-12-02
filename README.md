# model-switch

给 [pi coding agent](https://github.com/badlogic/pi) 加两个能力：**用一句话切换当前会话的模型**，以及**用一句话新增模型 / provider**。

飞书 / 微信 / 自定义网关这类纯文本通道发不出 `/model` 斜杠命令，但你可以直接说：

> 切到原生 deepseek flash
> 换成 opencode go 的 deepseek flash
> 现在是什么模型？
> 把这个模型加进来：provider my-proxy，baseUrl https://proxy.example.com/v1，模型 claude-sonnet-4

agent 会调用 `switch_model` 切换模型（并把选择写回 `settings.json`，让新会话也沿用），或调用 `add_model` 新增 provider/model（写 `models.json`，字面量 key 写 `auth.json`，当前会话立即生效）。

## 它解决什么问题

同一个模型往往有多个来源，价格、额度、稳定性都不同：

| 来源 | provider | model |
| --- | --- | --- |
| DeepSeek 官方 | `deepseek` | `deepseek-flash` / `deepseek-v4-pro` |
| opencode go 网关 | `opencode-go` | `deepseek-v4.1-flash` / `deepseek-v4-pro` |
| cc-switch 的 opencode go | `cc-switch-open-code-go` | `deepseek-v4.1-flash` |

平时要改 `settings.json` 或重启，现在一句话即可，并且能随时切回去。

## 组成

```
pi/extensions/model-switch/index.ts   扩展：switch_model / add_model 工具 + /mswitch 命令
pi/extensions/model-switch/core.ts    纯逻辑：别名、口语分词、模糊匹配、enabledModels 补全
pi/skills/model-switch/SKILL.md       技能：把「换模型 / 加模型」类说法路由到对应工具
```

扩展放 `~/.pi/agent/extensions/`，技能放 `~/.pi/agent/skills/`。两者都在 pi 启动时加载，**装完要重启 pi**（TUI 里 `/reload` 也行）。

## 安装

### 脚本安装

```bash
# Linux / macOS / Git Bash
./install.sh
```

```powershell
# Windows PowerShell
pwsh -File install.ps1
```

### 手动安装

```bash
mkdir -p ~/.pi/agent/extensions/model-switch ~/.pi/agent/skills/model-switch
cp pi/extensions/model-switch/*.ts ~/.pi/agent/extensions/model-switch/
cp pi/skills/model-switch/SKILL.md ~/.pi/agent/skills/model-switch/
```

然后重启 pi。

## 用法

在对话里说人话即可，也可以直接给模型：

| 说法 | 结果 |
| --- | --- |
| `切到原生 deepseek flash` / `native` | `deepseek/deepseek-flash` |
| `native-pro` | `deepseek/deepseek-v4-pro` |
| `换到 opencode go 的 flash` / `go` | `opencode-go/deepseek-v4.1-flash` |
| `go-pro` | `opencode-go/deepseek-v4-pro` |
| `改回 cc` | `cc-switch-open-code-go/deepseek-v4.1-flash` |
| `ai-proxy` | `ai-proxy/deepseek-v4-flash` |
| `qwen` | `qwen-token-plan-cn/qwen3.6-flash` |
| `opencode-go/deepseek-v4-pro` | 直接按 provider/model 切 |
| `现在什么模型` | 报告当前模型 + 别名表 |
| `有哪些模型` / `target: "list"` | 列出可用模型 |

工具签名（LLM 侧）：

```
switch_model({ target?: string, provider?: string, model?: string, persist?: boolean })
```

- `target`：别名 / `provider/model` / 口语短语 / 留空查询当前 / `"list"` 列模型
- `provider` + `model`：显式指定，跳过解析
- `persist`：默认 `true`，写回 `settings.json` 的 `defaultProvider` / `defaultModel`；`false` 只影响当前会话

TUI 里还有等价命令：`/mswitch native`、`/mswitch list`。

## 添加模型

同一套文字接口也能加模型，不用手改 JSON：

```
add_model({ provider: "my-proxy", model: "claude-sonnet-4",
            baseUrl: "https://proxy.example.com/v1", api: "anthropic-messages",
            apiKey: "$PROXY_API_KEY" })
add_model({ provider: "deepseek", model: "deepseek-v4-pro" })          // provider 已存在：只加模型
add_model({ provider: "deepseek", model: "deepseek-flash", switch: false })  // 只加不切
```

| 参数 | 说明 |
| --- | --- |
| `provider` / `model` | 必填。`model` 是模型 id，`name` 可选（默认同 id） |
| `baseUrl` | 新 provider 必填（如 `https://api.deepseek.com/v1`）；已有 provider 可省略 |
| `api` | 默认 `openai-completions`；另支持 `openai-responses` / `anthropic-messages` / `google-generative-ai` |
| `apiKey` | 字面量写进 `auth.json`；`"$ENV_VAR"` 形式写进 `models.json` 作环境变量引用 |
| `contextWindow` / `maxTokens` / `reasoning` | 可选，默认 `128000` / `8192` / `false` |
| `switch` / `persist` | 默认都 `true`：`switch=false` 只添加不切换，`persist=false` 只做运行时注册 |

行为：

1. 写 `~/.pi/agent/models.json` 的 `providers.<provider>`（已有 provider 只追加/覆盖同名模型，不动其他模型）；
2. 字面量 `apiKey` 写入 `~/.pi/agent/auth.json`；
3. 调用 `pi.registerProvider()` 在当前会话立即注册（**无需重启**），随后默认直接切换过去；
4. 写文件前会留一份 `*.bak`（仅在首次时生成）。

## 自定义别名

写到 `~/.pi/agent/model-switch.json`（可选，会覆盖同名内置别名）：

```json
{
  "aliases": {
    "flash": { "provider": "opencode-go", "model": "deepseek-v4.1-flash" },
    "官方":  { "provider": "deepseek", "model": "deepseek-flash", "note": "DeepSeek 官方" }
  }
}
```

内置别名在 `core.ts` 的 `DEFAULT_ALIASES`。

## 解析规则

1. `provider/model` 精确匹配，失败则按子串宽松匹配；
2. 别名精确匹配（大小写不敏感，空格可换成 `-`）；
3. 其余走分词打分：「原生 / 官方 / 直连」映射为 `native`，中文虚词丢弃，每个 token 必须命中 `provider`/`model id`/展示名，取最高分；
4. 最高分并列时**不猜**，返回候选列表让 agent 追问，避免把模型切到错误来源。

## 行为说明

- 切换前会把 provider 补进 `settings.json` 的 `enabledModels`（否则 `setModel` 会被会话作用域拦掉）；
- 扩展会检查 provider 是否有可用凭据，没有就切换后附警告；
- 目标 provider 尚未配置 key 时，切换会失败并给出提示，不会静默改配置；
- 不需要构建：pi 直接跑 TypeScript 扩展。

## 已验证

- 本地假 provider 回环：工具注册 → 模型发起 `switch_model` 调用 → `pi.setModel` 成功（下一条请求已落到新模型）→ `settings.json` 写入默认模型；
- 真实 agent 目录：别名 `cc` 解析并切换成功，`persist=false` 不改配置；会话日志里同时出现 `model-switch`（技能已加载）与 `switch_model`（工具已注册）；
- `add_model` 回环：假 provider 上新增 `fake2/fake2-model` → `models.json` + `auth.json` 写入、运行时注册成功、下一条请求确实打到新模型、`settings.json` 默认值更新；
- `tsc --noEmit` 对 pi 的 `d.ts` 通过；`core.ts` 覆盖别名、`provider/model`、中文口语、并列歧义、未知目标、add_model 校验与默认值。

## 限制

- 只能在 pi 扩展 API 提供 `setModel` / `modelRegistry` 的版本上工作（pi 1.5.x）；
- 模型必须有凭据，否则切过去下一条请求会鉴权失败（工具会提前警告）；
- 只覆盖 `~/.pi/agent` 下的配置，`PI_CODING_AGENT_DIR` 会跟随该环境变量；
- `add_model` 只写 `models.json` / `auth.json`，不修改 `models-store.json`（那是远端目录缓存）；
- 运行时注册的 provider 在重启后由 `models.json` 重新加载，行为一致。

## License

MIT
