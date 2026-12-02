/**
 * Model Switch 扩展
 *
 * 让 pi 用「说话」切模型：飞书/微信等纯文本场景没有 /model 斜杠命令，
 * 用户在对话里说「切到原生 deepseek flash」「换成 opencode go」，agent 调用
 * switch_model 工具即可切换当前会话模型，并（默认）写回 settings.json，
 * 让新会话也保持。
 *
 * 组成：
 *  - 工具 switch_model（LLM 可调用：别名 / provider/model / 模糊词 / list）
 *  - 命令 /mswitch（TUI 手动切换）
 *  - 别名文件 ~/.pi/agent/model-switch.json（可选：{ "aliases": { "名字": { provider, model } } }）
 */

import { copyFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import {
	buildModelEntry,
	DEFAULT_ALIASES,
	describeAliases,
	ensureEnabledPattern,
	formatCandidates,
	formatModelList,
	normalizeApi,
	resolveTarget,
	validateAddModel,
	type AddModelInput,
	type AliasDef,
	type ModelConfigEntry,
	type ModelEntry,
	type ProviderConfig,
} from "./core.ts";

const AGENT_DIR = process.env.PI_CODING_AGENT_DIR || join(homedir(), ".pi", "agent");
const SETTINGS_PATH = join(AGENT_DIR, "settings.json");
const MODELS_PATH = join(AGENT_DIR, "models.json");
const AUTH_PATH = join(AGENT_DIR, "auth.json");
const ALIAS_PATH = join(AGENT_DIR, "model-switch.json");

type Settings = Record<string, unknown> & {
	defaultProvider?: string;
	defaultModel?: string;
	enabledModels?: string[];
};

function readJson(path: string): unknown {
	try {
		if (!existsSync(path)) return undefined;
		return JSON.parse(readFileSync(path, "utf8"));
	} catch {
		return undefined;
	}
}

function writeJson(path: string, data: unknown): void {
	writeFileSync(path, `${JSON.stringify(data, null, 2)}\n`, "utf8");
}

function loadAliases(): Record<string, AliasDef> {
	const merged: Record<string, AliasDef> = { ...DEFAULT_ALIASES };
	const raw = readJson(ALIAS_PATH);
	const table = raw && typeof raw === "object" ? ((raw as { aliases?: unknown }).aliases ?? raw) : {};
	if (table && typeof table === "object") {
		for (const [key, value] of Object.entries(table as Record<string, unknown>)) {
			if (!value || typeof value !== "object") continue;
			const v = value as { provider?: unknown; model?: unknown; note?: unknown };
			if (typeof v.provider !== "string" || typeof v.model !== "string") continue;
			merged[key.toLowerCase()] = {
				provider: v.provider,
				model: v.model,
				note: typeof v.note === "string" ? v.note : undefined,
			};
		}
	}
	return merged;
}

function catalogOf(ctx: ExtensionContext): ModelEntry[] {
	try {
		return ctx.modelRegistry.getAvailable().map((m) => ({
			provider: String(m.provider),
			id: String(m.id),
			name: typeof m.name === "string" ? m.name : undefined,
		}));
	} catch {
		return [];
	}
}

function hasAuth(ctx: ExtensionContext, model: unknown): boolean {
	try {
		return ctx.modelRegistry.hasConfiguredAuth(model as never);
	} catch {
		return true;
	}
}

/** 在切换前先把 provider 放进 enabledModels，否则 setModel 会被 session 作用域拦下。 */
function ensureEnabled(provider: string, id: string): string | undefined {
	const current = (readJson(SETTINGS_PATH) as Settings | undefined) ?? {};
	if (!Array.isArray(current.enabledModels) || current.enabledModels.length === 0) return undefined;
	const result = ensureEnabledPattern(current.enabledModels, provider, id);
	if (!result.added) return undefined;
	writeJson(SETTINGS_PATH, { ...current, enabledModels: result.patterns });
	return result.added;
}

function persistDefault(provider: string, id: string, addedPattern?: string): string | undefined {
	const current = (readJson(SETTINGS_PATH) as Settings | undefined) ?? {};
	const next: Settings = { ...current, defaultProvider: provider, defaultModel: id };
	let added = addedPattern;
	if (Array.isArray(current.enabledModels)) {
		const result = ensureEnabledPattern(current.enabledModels, provider, id);
		next.enabledModels = result.patterns;
		added = added ?? result.added;
	}
	writeJson(SETTINGS_PATH, next);
	return added;
}

interface Result {
	ok: boolean;
	text: string;
	details?: Record<string, unknown>;
}

function currentLine(ctx: ExtensionContext): string {
	const provider = ctx.model?.provider ?? process.env.PI_PROVIDER ?? "?";
	const id = ctx.model?.id ?? process.env.PI_MODEL ?? "?";
	const thinking = ctx.thinkingLevel ? `，思考等级 ${ctx.thinkingLevel}` : "";
	return `${provider}/${id}${thinking}`;
}

async function handle(
	pi: ExtensionAPI,
	ctx: ExtensionContext,
	input: { target?: string; provider?: string; model?: string; persist?: boolean },
): Promise<Result> {
	const aliases = loadAliases();
	const catalog = catalogOf(ctx);
	const target = (input.target ?? "").trim();
	const providerArg = (input.provider ?? "").trim();

	// 无参数 / list：报告现状与候选
	const wantsList = target === "" || /^(list|列表|\?|help)$/i.test(target);
	if (wantsList && !providerArg) {
		const aliasText = describeAliases(aliases);
		if (target === "") {
			return {
				ok: true,
				text: `当前模型：${currentLine(ctx)}\n\n可用别名：\n${aliasText}\n\n（切模型：switch_model target="native" 或 "opencode-go/deepseek-v4.1-flash"；列全部：target="list"）`,
				details: { action: "info", provider: ctx.model?.provider, model: ctx.model?.id },
			};
		}
		return {
			ok: true,
			text: `共 ${catalog.length} 个可用模型（前 40）：\n${formatModelList(catalog)}\n\n别名：\n${aliasText}`,
			details: { action: "list", count: catalog.length },
		};
	}

	// 解析目标
	let provider = providerArg;
	let id = (input.model ?? "").trim();
	let via = providerArg ? "explicit" : "";

	if (!id) {
		const probe = providerArg ? (target ? `${providerArg}/${target}` : providerArg) : target;
		const resolution = resolveTarget(probe, catalog, aliases);
		if (resolution.kind === "ambiguous") {
			return { ok: false, text: `⚠️ ${formatCandidates(resolution.candidates, resolution.message)}`, details: { action: "ambiguous" } };
		}
		if (resolution.kind === "unknown") {
			const hint = resolution.suggestions.length > 0
				? `\n可能相关：\n${formatModelList(resolution.suggestions, 12)}`
				: `\n可用别名：\n${describeAliases(aliases)}`;
			return {
				ok: false,
				text: `❌ ${resolution.message}${hint}${NL}${NL}（要新增模型：用 add_model 工具，给出 provider + model + baseUrl）`,
				details: { action: "unknown" },
			};
		}
		provider = resolution.provider;
		id = resolution.id;
		via = resolution.via;
	}

	// 真正切换
	const model = ctx.modelRegistry.find(provider, id);
	if (!model) {
		const sameProvider = catalog.filter((e) => e.provider.toLowerCase() === provider.toLowerCase());
		const hint = sameProvider.length > 0
			? `\n${provider} 下已配置的模型：\n${formatModelList(sameProvider, 15)}`
			: `\n该 provider 目前没有可用模型（可能没启用或没配凭据）。\n可用别名：\n${describeAliases(aliases)}`;
		return { ok: false, text: `❌ 找不到模型 ${provider}/${id}${hint}`, details: { action: "not-found", provider, model: id } };
	}

	const before = currentLine(ctx);
	const authed = hasAuth(ctx, model);
	let addedPattern: string | undefined;
	if (input.persist !== false) {
		try {
			addedPattern = ensureEnabled(provider, id);
		} catch {
			// 写 settings 失败不影响本次切换
		}
	}
	let switched = false;
	try {
		switched = await pi.setModel(model);
	} catch (error) {
		return { ok: false, text: `❌ 切换异常：${(error as Error)?.message ?? String(error)}`, details: { action: "error" } };
	}
	if (!switched) {
		return {
			ok: false,
			text: `❌ 切换失败：${provider}/${id}。provider 未启用或缺凭据（enabledModels / API key）。`,
			details: { action: "rejected", provider, model: id },
		};
	}

	let persistNote = "未持久化：只影响当前会话";
	if (input.persist !== false) {
		try {
			const added = persistDefault(provider, id, addedPattern);
			persistNote = `已写入 settings.json（新会话默认用它）${added ? `，并把 ${added} 加入 enabledModels` : ""}`;
		} catch (error) {
			persistNote = `持久化失败：${(error as Error)?.message ?? String(error)}`;
		}
	}
	const authWarn = authed ? "" : `\n⚠️ ${provider} 还没有可用凭据，下一条请求可能报鉴权错误（设置环境变量或 ~/.pi/agent/auth.json 里的 key）。`;

	return {
		ok: true,
		text: `✅ 已切换模型：${before}\n→ 现在是 ${provider}/${id}\n来源：${via}\n持久化：${persistNote}${authWarn}`,
		details: { action: "switched", provider, model: id, via, persisted: input.persist !== false, authed },
	};
}

const NL = String.fromCharCode(10);

function backupOnce(path: string): void {
	const backup = `${path}.bak`;
	try {
		if (existsSync(path) && !existsSync(backup)) copyFileSync(path, backup);
	} catch {
		// 备份失败不阻塞主流程
	}
}

interface ModelsFile {
	providers?: Record<string, ProviderConfig>;
	[key: string]: unknown;
}

function readModelsFile(): ModelsFile {
	const raw = readJson(MODELS_PATH);
	return raw && typeof raw === "object" ? (raw as ModelsFile) : {};
}

function writeAuthKey(provider: string, key: string): void {
	const auth = (readJson(AUTH_PATH) as Record<string, unknown> | undefined) ?? {};
	backupOnce(AUTH_PATH);
	writeJson(AUTH_PATH, { ...auth, [provider]: { type: "api_key", key } });
}

function persistProviders(file: ModelsFile): void {
	backupOnce(MODELS_PATH);
	writeJson(MODELS_PATH, file);
}

/** 把 registry 里该 provider 现有模型转成 models.json 的配置形态，供运行时合并注册。 */
function providerModelsFromRegistry(ctx: ExtensionContext, provider: string): ModelConfigEntry[] {
	try {
		return ctx.modelRegistry
			.getAvailable()
			.filter((m) => String(m.provider) === provider)
			.map((m) => {
				const loose = m as unknown as Partial<ModelConfigEntry> & { id: string };
				return {
					id: String(m.id),
					name: typeof loose.name === "string" ? loose.name : String(m.id),
					reasoning: loose.reasoning === true,
					input: Array.isArray(loose.input) ? (loose.input as Array<"text" | "image">) : (["text", "image"] as Array<"text" | "image">),
					cost: loose.cost ?? { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
					contextWindow: Number(loose.contextWindow ?? 128000),
					maxTokens: Number(loose.maxTokens ?? 8192),
				} satisfies ModelConfigEntry;
			});
	} catch {
		return [];
	}
}

async function addModel(
	pi: ExtensionAPI,
	ctx: ExtensionContext,
	input: AddModelInput & { switch?: boolean; persist?: boolean },
): Promise<Result> {
	const provider = String(input.provider ?? "").trim();
	const model = String(input.model ?? "").trim();
	const modelsFile = readModelsFile();
	const providers = modelsFile.providers ?? {};
	const existing = providers[provider];
	const inCatalog = catalogOf(ctx).some((e) => e.provider.toLowerCase() === provider.toLowerCase());

	const invalid = validateAddModel(input, Boolean(existing) || inCatalog);
	if (invalid) return { ok: false, text: `❌ ${invalid}` };

	const normalized = normalizeApi(input.api ?? existing?.api);
	const built = buildModelEntry(input);
	const entry = built.entry;

	const literalKey = input.apiKey && !input.apiKey.startsWith("$") ? input.apiKey : undefined;
	const envKey = input.apiKey && input.apiKey.startsWith("$") ? input.apiKey : undefined;

	const providerConfig: ProviderConfig = { ...(existing ?? {}) };
	providerConfig.name = providerConfig.name ?? provider;
	if (input.baseUrl && input.baseUrl.trim()) providerConfig.baseUrl = input.baseUrl.trim();
	providerConfig.api = normalized.api;
	if (envKey) providerConfig.apiKey = envKey;

	const previous = Array.isArray(providerConfig.models) ? providerConfig.models : [];
	const models = previous.some((m) => m.id === entry.id)
		? previous.map((m) => (m.id === entry.id ? entry : m))
		: [...previous, entry];
	providerConfig.models = models;

	const persist = input.persist !== false;
	const notes: string[] = [];
	if (persist) {
		persistProviders({ ...modelsFile, providers: { ...providers, [provider]: providerConfig } });
		notes.push(`已写入 models.json（${provider} 现有 ${models.length} 个模型）`);
		if (literalKey) {
			try {
				writeAuthKey(provider, literalKey);
				notes.push("凭据写入 auth.json");
			} catch (error) {
				notes.push(`凭据写入失败：${(error as Error)?.message ?? String(error)}`);
			}
		}
	} else if (literalKey) {
		notes.push("未持久化：key 仅用于本次运行时注册");
	}

	const merged = new Map<string, ModelConfigEntry>();
	for (const m of providerModelsFromRegistry(ctx, provider)) merged.set(m.id, m);
	for (const m of models) merged.set(m.id, m);
	try {
		pi.registerProvider(provider, {
			name: providerConfig.name,
			baseUrl: providerConfig.baseUrl,
			api: providerConfig.api,
			...(literalKey
				? { apiKey: literalKey }
				: providerConfig.apiKey
					? { apiKey: providerConfig.apiKey }
					: {}),
			models: [...merged.values()],
		});
		notes.push("已在本会话注册 provider（无需重启）");
	} catch (error) {
		notes.push(`运行时注册失败：${(error as Error)?.message ?? String(error)}（重启后仍可用）`);
	}

	const warnings = [normalized.warning, ...built.warnings].filter(Boolean) as string[];
	const lines: string[] = [
		`✅ 已添加模型 ${provider}/${entry.id}${entry.name === entry.id ? "" : `（${entry.name}）`}`,
		...notes.map((n) => `- ${n}`),
	];
	if (warnings.length > 0) lines.push(`⚠️ ${warnings.join("；")}`);

	let switchNote = "未切换（switch=false）";
	if (input.switch !== false) {
		const switched = await handle(pi, ctx, { provider, model, persist });
		switchNote = switched.ok ? switched.text : `⚠️ 添加成功，但切换失败：${switched.text}`;
	}
	lines.push("", switchNote);

	return {
		ok: true,
		text: lines.join(NL),
		details: { action: "added", provider, model: entry.id, persisted: persist, switched: input.switch !== false },
	};
}

export default function modelSwitchExtension(pi: ExtensionAPI) {
	pi.registerTool({
		name: "switch_model",
		label: "Switch model",
		description:
			"切换当前会话使用的模型（无需 /model 命令，适合纯文本渠道如飞书）。" +
			"当用户说「切换模型 / 换模型 / 换成原生 deepseek flash / 用 opencode go 的 flash / 改回 cc / 现在什么模型」时调用。" +
			"target 可填别名（native、native-pro、go、go-pro、cc、ai-proxy、qwen）、完整 provider/model（如 deepseek/deepseek-flash）、" +
			"或口语（如「原生 deepseek flash」）；target 留空返回当前模型与别名；target=\"list\" 列出可用模型。" +
			"默认会把选择写回 settings.json，作为新会话默认模型。",
		parameters: Type.Object({
			target: Type.Optional(Type.String({ description: "别名 / provider/model / 口语描述 / 留空查询当前 / \"list\" 列模型" })),
			provider: Type.Optional(Type.String({ description: "显式指定 provider（与 model 搭配）" })),
			model: Type.Optional(Type.String({ description: "显式指定 model id（与 provider 搭配）" })),
			persist: Type.Optional(Type.Boolean({ description: "是否写回 settings.json（默认 true）；只想本次会话生效传 false" })),
		}),
		async execute(_toolCallId, params, _signal, _onUpdate, ctx) {
			const result = await handle(pi, ctx, params as { target?: string; provider?: string; model?: string; persist?: boolean });
			return {
				content: [{ type: "text" as const, text: result.text }],
				details: result.details ?? {},
				isError: !result.ok,
			};
		},
	});

	pi.registerTool({
		name: "add_model",
		label: "Add model",
		description:
			"新增或更新一个模型，产出一个可切换的 provider+model（适用于「把 xxx 加进来」「给我接一个 xxx 模型」）。" +
			"会写入 ~/.pi/agent/models.json（provider 配置与模型列表），字面量 apiKey 写入 auth.json，" +
			"并在当前会话里立刻注册该 provider，无需重启即可切换。" +
			"新 provider 必须同时给 baseUrl；已存在（models.json 或模型目录里已有）的 provider 只需 provider + model。" +
			"api 可选 openai-completions（默认）/ openai-responses / anthropic-messages / google-generative-ai。" +
			"apiKey 传「$ENV_VAR」形式则作为环境变量引用写进 models.json。默认添加完直接切换过去（switch=false 只添加）。",
		parameters: Type.Object({
			provider: Type.String({ description: "provider id，例如 deepseek、my-proxy（不含斜杠）" }),
			model: Type.String({ description: "模型 id，例如 deepseek-flash" }),
			name: Type.Optional(Type.String({ description: "展示名，默认用 model id" })),
			baseUrl: Type.Optional(Type.String({ description: "接口地址，新 provider 必填，例如 https://api.deepseek.com/v1" })),
			api: Type.Optional(Type.String({ description: "接口类型，默认 openai-completions" })),
			apiKey: Type.Optional(Type.String({ description: "密钥字面量（写 auth.json），或「$ENV_VAR」引用环境变量" })),
			contextWindow: Type.Optional(Type.Number({ description: "上下文窗口，默认 128000" })),
			maxTokens: Type.Optional(Type.Number({ description: "最大输出 token，默认 8192" })),
			reasoning: Type.Optional(Type.Boolean({ description: "是否推理模型，默认 false" })),
			switch: Type.Optional(Type.Boolean({ description: "添加后是否立刻切过去，默认 true" })),
			persist: Type.Optional(Type.Boolean({ description: "是否写入配置文件，默认 true" })),
		}),
		async execute(_toolCallId, params, _signal, _onUpdate, ctx) {
			const result = await addModel(pi, ctx, params as AddModelInput & { switch?: boolean; persist?: boolean });
			return {
				content: [{ type: "text" as const, text: result.text }],
				details: result.details ?? {},
				isError: !result.ok,
			};
		},
	});

	pi.registerCommand("mswitch", {
		description: "切换模型：/mswitch native | go | cc | provider/model | list",
		handler: async (args, ctx) => {
			const target = String(args ?? "").trim();
			const result = await handle(pi, ctx, { target, persist: true });
			try {
				ctx.ui.notify(result.text, result.ok ? "info" : "warning");
			} catch {
				// 无 UI（headless / 网关）时忽略
			}
		},
	});
}
