---
name: model-switch
description: 用一句话切换或新增 pi 的模型（无需 /model 斜杠命令，适合飞书等纯文本交互）。当用户说「切换模型 / 换模型 / 换成 xxx / 切到原生 deepseek flash / 换到 opencode go / 用官方 deepseek / 现在是什么模型 / 有哪些模型可选 / 添加模型 / 加一个 xxx 模型 / 接一个新 provider / 给某模型配 key」时使用。覆盖同一模型的不同来源，例如 DeepSeek 官方（provider deepseek）与 opencode go 网关（opencode-go / cc-switch-open-code-go / oc-sdk-go）。
---

# 文字切换模型（model switch）

本技能通过两个工具完成，**不依赖 `/model` 斜杠命令**，因此在飞书这类只能发文字的通道里同样可用：

- `switch_model`：切换会话模型（别名 / `provider/model` / 口语）；
- `add_model`：新增或更新一个 provider+model，写进 `~/.pi/agent/models.json`，并在当前会话立即注册。

## 硬规则

1. 只要用户意图是「换模型 / 用另一个模型跑」，**直接调用 `switch_model` 工具**，不要：
   - 让用户自己输入 `/model`；
   - 手动编辑 `~/.pi/agent/settings.json` 或 `models.json`；
   - 重开一个 pi 进程。
2. 切换后**用一两句话回答**：新模型（`provider/model`）+ 是否已设为新会话默认。不要复述整张别名表。
3. 用户没说清来源（例如只说「换成 flash」而 flash 在多个 provider 下都有）时：先 `switch_model`（`target` 留空）看候选，或直接用带来源的说法再调一次；**必要时一次性列出候选让用户点一个**，不要猜着切。
4. 切换只影响**当前会话**；`persist=true`（默认）才写入新会话默认。
5. 用户要「加一个模型 / 接一个新 provider」时用 `add_model`，不要手改 `models.json`；**key 绝不自己编**，用户没给就不传 `apiKey`，并提示他们补。

## 别名与语义映射

| 用户说法 | 传参 |
| --- | --- |
| 原生 / 官方 / 直连 / 官方 deepseek + flash | `target: "native"` |
| 原生 / 官方 + pro | `target: "native-pro"` |
| opencode go / go 网关 / go + flash | `target: "go"` |
| go + pro | `target: "go-pro"` |
| cc-switch / cc + flash | `target: "cc"` |
| qwen token plan | `target: "qwen"` |
| 内网 ai-proxy 的 flash | `target: "ai-proxy"` |
| 明确的 `provider/model` | 原样传 `target` |
| 「现在用的什么模型」「有哪些可选」 | `target` 留空 |

别名定义在 `~/.pi/agent/model-switch.json`（可选，形如 `{"aliases":{"名字":{"provider":"...","model":"..."}}}`），扩展内置的默认别名在 `~/.pi/agent/extensions/model-switch/core.ts` 的 `DEFAULT_ALIASES` 里。

## 调用示例

```
switch_model({ target: "native" })                       // DeepSeek 官方 flash
switch_model({ target: "原生 deepseek flash" })           // 同上，口语也行
switch_model({ target: "go" })                            // opencode go 的 deepseek-v4.1-flash
switch_model({ target: "deepseek-v4-pro", provider: "opencode-go" })
switch_model({ target: "", persist: false })              // 只看当前模型与候选
```

## 添加模型（add_model）

```
add_model({ provider: "my-proxy", model: "claude-sonnet-4", baseUrl: "https://proxy.example.com/v1", apiKey: "$PROXY_API_KEY" })
add_model({ provider: "deepseek", model: "deepseek-v4-pro" })          // provider 已存在，只加模型
add_model({ provider: "deepseek", model: "deepseek-flash", switch: false })  // 只加不切
```

参数取舍：

| 情况 | 必填 | 说明 |
| --- | --- | --- |
| 新 provider | `provider` + `model` + `baseUrl` | `api` 默认 `openai-completions`，Anthropic 兼容填 `anthropic-messages` |
| 已有 provider 加模型 | `provider` + `model` | 不需要 `baseUrl` |
| 缺凭据 | 加 `apiKey` | 字面量 `sk-...` 会写进 `auth.json`；`$ENV_VAR` 写进 `models.json` 作环境变量引用 |

调用后确认：`models.json` 已写入、`auth.json`（若给 key）、以及是否已切过去。用户没说要切就先别切（`switch: false`）。

## 返回与异常处理

- `✅ 已切换模型：provider/model` → 简短确认即可。
- `⚠️ 需要指定 provider` / 候选列表 → 让用户从候选里选一个，再调一次（带上 `provider` 或完整 `provider/model`）。
- `⚠️ 未检测到凭据`（例如原生 DeepSeek）→ 告诉用户三选一：
  1. 设置环境变量 `DEEPSEEK_API_KEY`；
  2. 确认 `~/.pi/agent/settings.json` 的 `enabledModels` 含 `deepseek/*`（切换时会自动补）；
  3. 在 `~/.pi/agent/auth.json` 加 `"deepseek": {"type":"api_key","key":"sk-..."}`。
  然后重新切换一次。
- `❌ 模型目录里没有 ...` → 用 `target: ""` 查一下真实可用的 `provider/model`，别自己拼。
- `❌ 缺少 provider / 缺少 model / 需要同时给出 baseUrl` → 按提示补齐再调一次，别猜。
- `❌ 已添加成功但切换失败` → 添加是成功的，把失败原因（通常是凭据）转述给用户。
- 工具不存在（本技能被复制到没装扩展的机器）→ 明确说：需要把 `model-switch` 扩展目录放到 `~/.pi/agent/extensions/` 并重载/重启 pi，然后才能文字切换。

## 环境事实（本机）

- 官方 DeepSeek：provider `deepseek`，flash 模型 id 为 `deepseek-flash`（`https://api.deepseek.com`），需要 key。
- opencode go 网关：`opencode-go/deepseek-v4.1-flash`（别名 `go`）、`opencode-go/deepseek-v4-pro`（`go-pro`）；另有 `cc-switch-open-code-go/deepseek-v4.1-flash`（`cc`）。
- `oc-sdk-go/*`、`opencode-free/*` 目前没有可用模型，别名里不再提供；需要时用完整 `provider/model`。
