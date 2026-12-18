function familyProviders(raw: string): string[] {
	const value = raw.toLowerCase();
	if (value.includes("claude") || value.includes("anthropic")) return ["anthropic"];
	if (value.includes("gemini") || value.includes("google")) return ["google"];
	if (value.includes("glm") || value.includes("zai") || value.includes("z-ai")) return ["zai", "zai-coding-cn"];
	if (value.includes("kimi") || value.includes("moonshot")) return ["moonshotai", "moonshotai-cn", "kimi-coding"];
	if (value.includes("minimax")) return ["minimax", "minimax-cn"];
	if (value.includes("grok") || value.includes("xai")) return ["xai"];
	if (value.includes("deepseek")) return ["deepseek"];
	if (value.includes("qwen")) {
		return ["qwen-token-plan", "qwen-token-plan-cn", "qwen-token-plan-individual", "qwen-token-plan-individual-cn"];
	}
	if (value.includes("gpt") || value.includes("codex") || value.includes("openai")) {
		return ["openai", "openai-codex"];
	}
	return [];
}

/** Prefer model ID over ownedBy so channel names (e.g. owned_by: "anthropic") don't hijack other model families. */
export function metadataProviderIds(model: { id: string; ownedBy?: string }): string[] {
	const byId = familyProviders(model.id);
	return byId.length > 0 ? byId : familyProviders(model.ownedBy ?? "");
}

const NON_CHAT_MODEL_PATTERN =
	/(^|[-_:/])(image|embedding|embed|audio|tts|asr|whisper|realtime|moderation|rerank(?:er)?|transcribe|speech|video)($|[-_:/])/iu;

export const DEFAULT_CHAT_THINKING_LEVEL_MAP = {
	minimal: null,
	low: "low",
	medium: "medium",
	high: "high",
	xhigh: null,
	max: null,
} as const;

export function isNonChatModel(id: string): boolean {
	return NON_CHAT_MODEL_PATTERN.test(id);
}

interface VersionTemplate {
	skeleton: string;
	versions: number[][];
}

function parseVersionTemplate(id: string): VersionTemplate | undefined {
	const versions: number[][] = [];
	const skeleton = id
		.toLowerCase()
		.replace(/(^|[-_:/]|[a-z])(\d+(?:[.-]\d+)*)(?=$|[-_:/])/gu, (_match, prefix: string, num: string) => {
			versions.push(num.split(/[.-]/u).map(Number));
			return `${prefix}#`;
		});
	if (versions.length === 0 || skeleton.replace(/[#\-_:/]/gu, "").length === 0) return undefined;
	return { skeleton, versions };
}

function compareVersionTuples(a: readonly number[], b: readonly number[]): number {
	const length = Math.max(a.length, b.length);
	for (let i = 0; i < length; i++) {
		const diff = (a[i] ?? 0) - (b[i] ?? 0);
		if (diff !== 0) return diff;
	}
	return 0;
}

function compareVersionLists(a: readonly (readonly number[])[], b: readonly (readonly number[])[]): number {
	const length = Math.min(a.length, b.length);
	for (let i = 0; i < length; i++) {
		const diff = compareVersionTuples(a[i], b[i]);
		if (diff !== 0) return diff;
	}
	return a.length - b.length;
}

function isMinorVersionContinuation(baseId: string, suffix: string): boolean {
	// Treat e.g. claude-opus-5-6 as a minor version of claude-opus-5, not a channel suffix,
	// while still allowing date snapshots such as -20251101.
	return /\d$/u.test(baseId) && /^-\d{1,2}(?=$|[-_:/])/u.test(suffix);
}

/**
 * Match a CPA model ID against bundled catalog metadata:
 * 1. Exact ID or, for chat models, longest separator-delimited prefix (case-insensitive).
 * 2. For uncatalogued chat model versions (e.g. MiniMax-M4, kimi-k2.8-code),
 *    fall back to the closest same-series version template.
 */
export function findMetadata<T extends { id: string; provider: string }>(
	id: string,
	models: readonly T[],
	preferredProviders: readonly string[],
): T | undefined {
	const normalizedId = id.toLowerCase();
	const nonChat = isNonChatModel(id);
	const priority = (provider: string) => {
		const index = preferredProviders.indexOf(provider);
		return index < 0 ? Infinity : index;
	};
	let best: T | undefined;
	let bestExactCase = false;
	for (const model of models) {
		if (!model.id) continue;
		const normalizedModelId = model.id.toLowerCase();
		if (!normalizedId.startsWith(normalizedModelId)) continue;
		const suffix = normalizedId.slice(normalizedModelId.length);
		if (nonChat && suffix) continue;
		// Don't mistake version continuations (e.g. glm-5.30 or claude-opus-5-6) for channel suffixes.
		if (suffix && (!/^[-_:/]/u.test(suffix) || isMinorVersionContinuation(normalizedModelId, suffix))) continue;
		const exactCase = id.startsWith(model.id);
		const isBetter =
			!best ||
			model.id.length > best.id.length ||
			(model.id.length === best.id.length &&
				(priority(model.provider) < priority(best.provider) ||
					(priority(model.provider) === priority(best.provider) && exactCase && !bestExactCase)));
		if (isBetter) {
			best = model;
			bestExactCase = exactCase;
		}
	}
	if (best || nonChat) return best;

	const target = parseVersionTemplate(id);
	if (!target) return undefined;

	let bestFallback:
		| {
				model: T;
				skeletonLength: number;
				providerPriority: number;
				notNewer: boolean;
				versions: number[][];
		  }
		| undefined;

	for (const model of models) {
		if (!model.id || isNonChatModel(model.id)) continue;
		const candidate = parseVersionTemplate(model.id);
		if (!candidate) continue;
		if (!target.skeleton.startsWith(candidate.skeleton)) continue;
		const suffix = target.skeleton.slice(candidate.skeleton.length);
		if (suffix && !/^[-_:/]/u.test(suffix)) continue;

		const targetPrefixVersions = target.versions.slice(0, candidate.versions.length);
		const notNewer = compareVersionLists(candidate.versions, targetPrefixVersions) <= 0;
		const providerPriority = priority(model.provider);
		const skeletonLength = candidate.skeleton.length;

		const isBetter =
			!bestFallback ||
			skeletonLength > bestFallback.skeletonLength ||
			(skeletonLength === bestFallback.skeletonLength &&
				(providerPriority < bestFallback.providerPriority ||
					(providerPriority === bestFallback.providerPriority &&
						(notNewer !== bestFallback.notNewer
							? notNewer
							: notNewer
								? compareVersionLists(candidate.versions, bestFallback.versions) > 0
								: compareVersionLists(candidate.versions, bestFallback.versions) < 0))));

		if (isBetter) {
			bestFallback = {
				model,
				skeletonLength,
				providerPriority,
				notNewer,
				versions: candidate.versions,
			};
		}
	}
	return bestFallback?.model;
}
