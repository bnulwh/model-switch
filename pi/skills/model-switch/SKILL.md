---
name: model-switch
description: 用一句话切换当前 pi 会话的模型（无需 /model 斜杠命令，适合飞书等纯文本交互）。当用户说「切换模型 / 换模型 / 换成 xxx / 切到原生 deepseek flash / 换到 opencode go / 用官方 deepseek / 现在是什么模型 / 有哪些模型可选」时使用。覆盖同一模型的不同来源，例如 DeepSeek 官方（provider deepseek）与 opencode go 网关（opencode-go / cc-switch-open-code-go / oc-sdk-go）。
---

# 文字切换模型（model switch）

本技能通过 `switch_model` 工具完成切换，**不依赖 `/model` 斜杠命令**，因此在飞书这类只能发文字的通道里同样可用。

## 硬规则

1. 只要用户意图是「换模型 / 用另一个模型跑」，**直接调用 `switch_model` 工具**，不要：
   - 让用户自己输入 `/model`；
   - 手动编辑 `~/.pi/agent/settings.json` 或 `models.json`；
   - 重开一个 pi 进程。
2. 切换后**用一两句话回答**：新模型（`provider/model`）+ 是否已设为新会话默认。不要复述整张别名表。
3. 用户没说清来源（例如只说「换成 flash」而 flash 在多个 provider 下都有）时：先 `switch_model`（`target` 留空）看候选，或直接用带来源的说法再调一次；**必要时一次性列出候选让用户点一个**，不要猜着切。
4. 切换只影响**当前会话**；`persist=true`（默认）才写入新会话默认。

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

## 返回与异常处理

- `✅ 已切换模型：provider/model` → 简短确认即可。
- `⚠️ 需要指定 provider` / 候选列表 → 让用户从候选里选一个，再调一次（带上 `provider` 或完整 `provider/model`）。
- `⚠️ 未检测到凭据`（例如原生 DeepSeek）→ 告诉用户三选一：
  1. 设置环境变量 `DEEPSEEK_API_KEY`；
  2. 确认 `~/.pi/agent/settings.json` 的 `enabledModels` 含 `deepseek/*`（切换时会自动补）；
  3. 在 `~/.pi/agent/auth.json` 加 `"deepseek": {"type":"api_key","key":"sk-..."}`。
  然后重新切换一次。
- `❌ 模型目录里没有 ...` → 用 `target: ""` 查一下真实可用的 `provider/model`，别自己拼。
- 工具不存在（本技能被复制到没装扩展的机器）→ 明确说：需要把 `model-switch.ts` 放到 `~/.pi/agent/extensions/` 并重载/重启 pi，然后才能文字切换。

## 环境事实（本机）

- 官方 DeepSeek：provider `deepseek`，flash 模型 id 为 `deepseek-flash`（`https://api.deepseek.com`），需要 key。
- opencode go 网关：`opencode-go/deepseek-v4.1-flash`（别名 `go`）、`opencode-go/deepseek-v4-pro`（`go-pro`）；另有 `cc-switch-open-code-go/deepseek-v4.1-flash`（`cc`）。
- `oc-sdk-go/*`、`opencode-free/*` 目前没有可用模型，别名里不再提供；需要时用完整 `provider/model`。
