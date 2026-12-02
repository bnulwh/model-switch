/**
 * model-switch 纯逻辑层：别名、分词、解析、格式化。
 * 不 import pi 运行时，可用 node --experimental-strip-types 单测。
 */

export interface ModelEntry { provider: string; id: string; name?: string }
export interface AliasDef { provider: string; model: string; note?: string }

export type Resolution =
	| { kind: "model"; provider: string; id: string; via: string }
	| { kind: "ambiguous"; candidates: ModelEntry[]; message: string }
	| { kind: "unknown"; message: string; suggestions: ModelEntry[] };

export const DEFAULT_ALIASES: Record<string, AliasDef> = {
	native: { provider: "deepseek", model: "deepseek-flash", note: "DeepSeek 官方 api.deepseek.com（需 DEEPSEEK_API_KEY）" },
	"native-pro": { provider: "deepseek", model: "deepseek-v4-pro", note: "DeepSeek 官方 Pro" },
	go: { provider: "opencode-go", model: "deepseek-v4.1-flash", note: "opencode go 网关 flash" },
	"go-pro": { provider: "opencode-go", model: "deepseek-v4-pro", note: "opencode go 网关 pro" },
	cc: { provider: "cc-switch-open-code-go", model: "deepseek-v4.1-flash", note: "cc-switch 的 opencode go" },
	"ai-proxy": { provider: "ai-proxy", model: "deepseek-v4-flash", note: "内网 ai-proxy" },
	qwen: { provider: "qwen-token-plan-cn", model: "qwen3.6-flash", note: "qwen token plan" },
};

/** 口语词 -> 规范 token（" " 表示丢弃） */
const WORD_MAP: Array<[string, string]> = [
	["原生", "native"],
	["官方", "native"],
	["直连", "native"],
	["切换", " "],
	["换成", " "],
	["换到", " "],
	["换", " "],
	["改成", " "],
	["模型", " "],
	["一个", " "],
];

const ASCII_TOKEN = /^[a-z0-9][a-z0-9._+-]*$/;

export function tokenize(raw: string): string[] {
	let s = ` ${String(raw ?? "").toLowerCase()} `;
	for (const [zh, rep] of WORD_MAP) s = s.split(zh).join(` ${rep} `);
	return s
		.split(/[^a-z0-9._+-]+/)
		.map((t) => t.replace(/^[._+-]+|[._+-]+$/g, ""))
		.filter((t) => t.length > 0 && ASCII_TOKEN.test(t));
}

function scoreEntry(entry: ModelEntry, tokens: string[]): number | null {
	const id = entry.id.toLowerCase();
	const prov = entry.provider.toLowerCase();
	const name = (entry.name ?? "").toLowerCase();
	const hay = `${prov}/${id}`;
	let score = 0;
	for (const raw of tokens) {
		const t = raw.toLowerCase();
		let best = -1;
		if (id === t) best = 60;
		else if (prov === t) best = 50;
		else if (id.startsWith(t)) best = 35;
		else if (id.includes(t)) best = 25;
		else if (prov.includes(t)) best = 20;
		else if (name.includes(t)) best = 12;
		else if (hay.includes(t)) best = 6;
		if (best < 0) return null;
		score += best;
	}
	return score;
}

function pickBest(entries: ModelEntry[], tokens: string[]): { model?: Resolution; ambiguous?: Resolution } {
	const scored: Array<{ e: ModelEntry; s: number }> = [];
	for (const e of entries) {
		const s = scoreEntry(e, tokens);
		if (s !== null) scored.push({ e, s });
	}
	if (scored.length === 0) return {};
	scored.sort((a, b) => b.s - a.s || a.e.provider.localeCompare(b.e.provider));
	const top = scored[0].s;
	const winners = scored.filter((x) => x.s === top);
	if (winners.length === 1) {
		const w = winners[0].e;
		return { model: { kind: "model", provider: w.provider, id: w.id, via: `match:${tokens.join(" ")}` } };
	}
	return {
		ambiguous: {
			kind: "ambiguous",
			candidates: winners.slice(0, 12).map((w) => w.e),
			message: `「${tokens.join(" ")}」匹配到 ${winners.length} 个模型，需要指定 provider`,
		},
	};
}

export function resolveTarget(
	raw: string,
	catalog: ModelEntry[],
	aliases: Record<string, AliasDef> = DEFAULT_ALIASES,
): Resolution {
	const text = String(raw ?? "").trim();
	const lower = text.toLowerCase();
	if (!text) return { kind: "unknown", message: "没有给出目标模型", suggestions: [] };

	// 1) provider/model 形式
	if (lower.includes("/")) {
		const idx = lower.indexOf("/");
		const pRaw = lower.slice(0, idx).trim();
		const mRaw = lower.slice(idx + 1).trim();
		const exact = catalog.find(
			(e) => e.provider.toLowerCase() === pRaw && e.id.toLowerCase() === mRaw,
		);
		if (exact) return { kind: "model", provider: exact.provider, id: exact.id, via: "provider/model" };
		const loose = catalog.filter(
			(e) => e.provider.toLowerCase().includes(pRaw) && e.id.toLowerCase().includes(mRaw),
		);
		if (loose.length === 1) {
			return { kind: "model", provider: loose[0].provider, id: loose[0].id, via: "provider/model-fuzzy" };
		}
		if (loose.length > 1) {
			return { kind: "ambiguous", candidates: loose.slice(0, 12), message: `「${text}」匹配到多个模型` };
		}
		return {
			kind: "unknown",
			message: `找不到模型 ${text}`,
			suggestions: catalog.filter((e) => e.provider.toLowerCase().includes(pRaw)).slice(0, 12),
		};
	}

	// 2) 别名精确匹配
	const aliasKey = lower.replace(/\s+/g, "-");
	const alias = aliases[aliasKey] ?? aliases[lower];
	if (alias) {
		const hit = catalog.find(
			(e) =>
				e.provider.toLowerCase() === alias.provider.toLowerCase() &&
				e.id.toLowerCase() === alias.model.toLowerCase(),
		);
		if (hit) return { kind: "model", provider: hit.provider, id: hit.id, via: `alias:${aliasKey}` };
		return { kind: "model", provider: alias.provider, id: alias.model, via: `alias:${aliasKey}` };
	}

	// 3) 分词 + 别名提示
	const tokens = tokenize(text);
	if (tokens.length === 0) {
		return { kind: "unknown", message: `无法理解「${text}」`, suggestions: [] };
	}

	const hints: AliasDef[] = [];
	const rest: string[] = [];
	for (const t of tokens) {
		const a = aliases[t];
		if (a) hints.push(a);
		else rest.push(t);
	}

	if (hints.length > 0) {
		const hint = hints[0];
		if (rest.length === 0) {
			return { kind: "model", provider: hint.provider, id: hint.model, via: `alias:${hint.provider}/${hint.model}` };
		}
		const sameProvider = catalog.filter((e) =>
			hints.some((h) => e.provider.toLowerCase() === h.provider.toLowerCase()),
		);
		if (sameProvider.length > 0) {
			const best = pickBest(sameProvider, rest);
			if (best.model) return best.model;
			const want = hint.model.toLowerCase();
			const exact = sameProvider.find((e) => e.id.toLowerCase() === want);
			const allInWant = rest.every((t) => want.includes(t));
			if (exact && allInWant) {
				return { kind: "model", provider: exact.provider, id: exact.id, via: `alias:${exact.provider}/${exact.id}` };
			}
			const hintEntry = sameProvider.find((e) => e.id.toLowerCase() === hint.model.toLowerCase());
			if (hintEntry) {
				return { kind: "model", provider: hintEntry.provider, id: hintEntry.id, via: `alias:${hintEntry.provider}/${hintEntry.id}` };
			}
			if (best.ambiguous) return best.ambiguous;
		}
	}

	const scored = pickBest(catalog, rest.length > 0 ? rest : tokens);
	if (scored.model) return scored.model;
	if (scored.ambiguous) return scored.ambiguous;

	const suggestions = catalog
		.filter((e) => rest.some((t) => `${e.provider}/${e.id}`.toLowerCase().includes(t)))
		.slice(0, 12);
	return { kind: "unknown", message: `找不到匹配「${text}」的模型`, suggestions };
}

export function ensureEnabledPattern(
	enabled: string[] | undefined,
	provider: string,
	id: string,
): { patterns: string[]; added?: string } {
	if (!Array.isArray(enabled) || enabled.length === 0) return { patterns: Array.isArray(enabled) ? enabled : [] };
	const pl = provider.toLowerCase();
	const il = id.toLowerCase();
	const ok = enabled.some((p) => {
		const b = String(p).split(":")[0].trim().toLowerCase();
		return b === "*" || b === "**" || b === `${pl}/*` || b === `${pl}/**` || b === `${pl}/${il}`;
	});
	if (ok) return { patterns: enabled };
	return { patterns: [...enabled, `${provider}/*`], added: `${provider}/*` };
}

export function describeAliases(aliases: Record<string, AliasDef>): string {
	return Object.entries(aliases)
		.map(([k, v]) => `- ${k} → ${v.provider}/${v.model}${v.note ? `（${v.note}）` : ""}`)
		.join("\n");
}

export function formatCandidates(candidates: ModelEntry[], message: string): string {
	const lines = candidates.map((c) => `- ${c.provider}/${c.id}${c.name ? `  (${c.name})` : ""}`);
	return `${message}，请指定 provider 或更精确的名字：\n${lines.join("\n")}`;
}

export function formatModelList(entries: ModelEntry[], limit = 40): string {
	const capped = entries.slice(0, limit);
	const lines = capped.map((e) => `- ${e.provider}/${e.id}${e.name ? `  (${e.name})` : ""}`);
	const more = entries.length > capped.length ? `\n…共 ${entries.length} 个，仅列出前 ${capped.length} 个` : "";
	return `${lines.join("\n")}${more}`;
}

/** 添加模型时用的口子：只做校验和补默认值，不碰文件。 */
export interface AddModelInput {
	provider?: string;
	model?: string;
	name?: string;
	baseUrl?: string;
	api?: string;
	apiKey?: string;
	contextWindow?: number;
	maxTokens?: number;
	reasoning?: boolean;
}

export interface ModelConfigEntry {
	id: string;
	name: string;
	reasoning: boolean;
	input: Array<"text" | "image">;
	cost: { input: number; output: number; cacheRead: number; cacheWrite: number };
	contextWindow: number;
	maxTokens: number;
}

export interface ProviderConfig {
	name?: string;
	baseUrl?: string;
	api?: string;
	apiKey?: string;
	headers?: Record<string, string>;
	models?: ModelConfigEntry[];
}

const API_KINDS = ["openai-completions", "openai-responses", "anthropic-messages", "google-generative-ai"];

export function buildModelEntry(input: AddModelInput): { entry: ModelConfigEntry; warnings: string[] } {
	const model = String(input.model ?? "").trim();
	const warnings: string[] = [];
	const contextWindow = Number(input.contextWindow ?? 128000);
	const maxTokens = Number(input.maxTokens ?? 8192);
	if (!(contextWindow > 0)) warnings.push("contextWindow 非法，已按 128000 处理");
	if (!(maxTokens > 0)) warnings.push("maxTokens 非法，已按 8192 处理");
	return {
		entry: {
			id: model,
			name: String(input.name ?? "").trim() || model,
			reasoning: input.reasoning === true,
			input: ["text", "image"] as Array<"text" | "image">,
			cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
			contextWindow: contextWindow > 0 ? Math.floor(contextWindow) : 128000,
			maxTokens: maxTokens > 0 ? Math.floor(maxTokens) : 8192,
		},
		warnings,
	};
}

export function normalizeApi(input: string | undefined): { api: string; warning?: string } {
	const api = String(input ?? "").trim();
	if (!api) return { api: "openai-completions" };
	if (API_KINDS.includes(api)) return { api };
	return { api: "openai-completions", warning: `未知 api「${api}」，已按 openai-completions 处理` };
}

/** 校验 provider/model 这些必填项，返回错误文案（无错误返回 undefined）。 */
export function validateAddModel(input: AddModelInput, providerExists: boolean): string | undefined {
	const provider = String(input.provider ?? "").trim();
	const model = String(input.model ?? "").trim();
	if (!provider) return "缺少 provider（例如 deepseek、my-proxy）";
	if (!model) return "缺少 model（模型 id，例如 deepseek-flash）";
	if (provider.includes("/")) return `provider 不能带斜杠：${provider}`;
	if (model.includes("/")) return `model 不能带斜杠：${model}`;
	if (!providerExists && !String(input.baseUrl ?? "").trim()) {
		return `provider「${provider}」还不存在，需要同时给出 baseUrl（例如 https://api.deepseek.com/v1）`;
	}
	return undefined;
}
