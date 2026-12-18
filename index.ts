/**
 * CLIProxyAPI provider for pi.
 *
 * Install: ~/.pi/agent/extensions/cpa-provider/index.ts
 * Configure: /login cpa
 * Optional endpoint override: CPA_BASE_URL=http://127.0.0.1:8317
 */

import type { Api, Model } from "@earendil-works/pi-ai";
import * as catalog from "@earendil-works/pi-ai/providers/all";
import { openAIResponsesApi } from "@earendil-works/pi-ai/compat";
import { parseArgs, type ExtensionAPI, type ExtensionContext } from "@earendil-works/pi-coding-agent";
import { DEFAULT_CHAT_THINKING_LEVEL_MAP, findMetadata, isNonChatModel, metadataProviderIds } from "./model-metadata.ts";

const PROVIDER_ID = "cpa";
const DEFAULT_SERVER_URL = "http://127.0.0.1:8317";
const DEFAULT_CONTEXT_WINDOW = 128000;
const DEFAULT_MAX_TOKENS = 16384;
interface CpaModel {
	id: string;
	name?: string;
	ownedBy?: string;
}

function normalizeServerUrl(value: string): string {
	const url = new URL(value.trim());
	if (url.protocol !== "http:" && url.protocol !== "https:") {
		throw new Error("CLIProxyAPI URL must use http or https");
	}
	url.hash = "";
	url.search = "";
	url.pathname = url.pathname.replace(/\/+$/u, "").replace(/\/v1$/u, "") || "/";
	return url.toString().replace(/\/$/u, "");
}

const serverUrl = normalizeServerUrl(process.env.CPA_BASE_URL ?? DEFAULT_SERVER_URL);
const inferenceUrl = `${serverUrl}/v1`;

async function fetchJson(url: string, apiKey: string | undefined, signal?: AbortSignal): Promise<unknown> {
	const headers = new Headers({ accept: "application/json" });
	if (apiKey) headers.set("Authorization", `Bearer ${apiKey}`);
	const timeout = AbortSignal.timeout(15_000);
	const response = await fetch(url, {
		headers,
		signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
	});
	if (!response.ok) throw new Error(`Request failed: HTTP ${response.status}`);
	return response.json();
}

function parseModelList(payload: unknown): CpaModel[] {
	if (typeof payload !== "object" || payload === null || !Array.isArray((payload as { data?: unknown }).data)) {
		throw new Error("CLIProxyAPI returned an invalid /v1/models response");
	}
	return (payload as { data: unknown[] }).data.flatMap((entry) => {
		if (typeof entry !== "object" || entry === null || typeof (entry as { id?: unknown }).id !== "string") return [];
		const model = entry as { id: string; name?: unknown; display_name?: unknown; owned_by?: unknown };
		const name =
			typeof model.name === "string"
				? model.name
				: typeof model.display_name === "string"
					? model.display_name
					: undefined;
		return [
			{
				id: model.id,
				...(name ? { name } : {}),
				...(typeof model.owned_by === "string" ? { ownedBy: model.owned_by } : {}),
			},
		];
	});
}

function useResponsesApi(model: CpaModel): boolean {
	const value = `${model.ownedBy ?? ""}/${model.id}`.toLowerCase();
	return (value.includes("openai") || value.includes("gpt") || value.includes("codex")) && !value.includes("image");
}

const providers = catalog.getBuiltinProviders().sort();
const metadata: Model<Api>[] = providers.flatMap((provider) => catalog.getBuiltinModels(provider));
// Older pi releases only expose the chat catalog.
const imageOnlyIds = new Set(
	providers.flatMap((provider) => catalog.getBuiltinImageModels?.(provider).map((model) => model.id.toLowerCase()) ?? []),
);
for (const model of metadata) imageOnlyIds.delete(model.id.toLowerCase());

function resolveMetadata(entry: CpaModel) {
	const providerIds = metadataProviderIds(entry);
	const imageOnly = imageOnlyIds.has(entry.id.toLowerCase());
	const source = imageOnly ? undefined : findMetadata(entry.id, metadata, providerIds);
	const fallbackReasoning = !source && !imageOnly && !isNonChatModel(entry.id);
	return { source, providerIds, fallbackReasoning };
}

function buildModel(entry: CpaModel | Model<Api>): Model<Api> {
	const cached = "api" in entry ? entry : undefined;
	const { source, providerIds, fallbackReasoning } = resolveMetadata(entry);
	const exact = source?.id.toLowerCase() === entry.id.toLowerCase();
	// Kimi rejects the OpenAI "developer" role.
	const compat = providerIds.includes("moonshotai") ? { supportsDeveloperRole: false } : undefined;
	return {
		id: entry.id,
		name: entry.name ?? (exact ? source.name : entry.id),
		api: cached?.api ?? (useResponsesApi(entry) ? "openai-responses" : "openai-completions"),
		provider: PROVIDER_ID,
		baseUrl: inferenceUrl,
		reasoning: source?.reasoning ?? fallbackReasoning,
		thinkingLevelMap: fallbackReasoning ? { ...DEFAULT_CHAT_THINKING_LEVEL_MAP } : source?.thinkingLevelMap,
		compat: compat ? { ...source?.compat, ...compat } : source?.compat ?? cached?.compat,
		input: source?.input ?? ["text"],
		cost: source?.cost ?? { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
		contextWindow: source?.contextWindow ?? DEFAULT_CONTEXT_WINDOW,
		maxTokens: source?.maxTokens ?? DEFAULT_MAX_TOKENS,
	};
}

export default function cpaExtension(pi: ExtensionAPI): void {
	let fastMode = /^(1|true|on)$/iu.test(process.env.CPA_FAST_MODE ?? "");
	const responsesApi = openAIResponsesApi();

	const applyThinkingDefault = (ctx: ExtensionContext, source: "startup" | "new" | "set" | "cycle") => {
		const model = ctx.model;
		if (model?.provider !== PROVIDER_ID || !model.reasoning || model.thinkingLevelMap?.off === null) return;
		if (!resolveMetadata(model).fallbackReasoning) return;
		const key = `${model.provider}/${model.id}`;
		if (pi.getSettings?.().modelThinkingLevels?.[key] !== undefined) return;
		if (source === "startup" || source === "new") {
			// CLI resume also emits "startup" after pi has restored the transcript.
			if (ctx.sessionManager.getBranch().some((entry) => entry.type === "message")) return;
			const args = parseArgs(process.argv.slice(2));
			if (args.thinking) return;
			const spec = args.model?.trim().toLowerCase();
			if (
				spec && spec !== key.toLowerCase() && spec !== model.id.toLowerCase() &&
				/:(off|minimal|low|medium|high|xhigh|max)$/u.test(spec)
			) return;
		}
		const scoped = ctx.scopedModels.find((s) => s.model.provider === model.provider && s.model.id === model.id);
		if (source !== "set" && scoped?.thinkingLevel !== undefined) return;
		pi.setThinkingLevel("off");
	};

	pi.on("model_select", (event, ctx) => {
		if (event.source !== "restore") applyThinkingDefault(ctx, event.source);
	});

	pi.on("session_start", (event, ctx) => {
		if (event.reason === "startup" || event.reason === "new") applyThinkingDefault(ctx, event.reason);
	});

	pi.registerCommand("cpa-fast", {
		description: "Toggle OpenAI Fast mode for CPA requests",
		getArgumentCompletions: (prefix) =>
			["on", "off", "status"]
				.filter((value) => value.startsWith(prefix.trim().toLowerCase()))
				.map((value) => ({ value, label: value })),
		handler: async (args, context) => {
			const value = args.trim().toLowerCase();
			if (value === "on") fastMode = true;
			else if (value === "off") fastMode = false;
			else if (value && value !== "status") {
				context.ui.notify("Usage: /cpa-fast on|off|status", "warning");
				return;
			}
			context.ui.notify(`CPA Fast mode: ${fastMode ? "on" : "off"}`, "info");
		},
	});

	pi.registerCommand("cpa-info", {
		description: "Show CPA provider status",
		handler: async (_args, context) => {
			const model = context.model?.provider === PROVIDER_ID ? context.model.id : "not selected";
			context.ui.notify(
				[
					`CPA_BASE_URL: ${serverUrl}`,
					`Fast mode: ${fastMode ? "on" : "off"}`,
					`Model: ${model}`,
				].join("\n"),
				"info",
			);
		},
	});

	pi.registerProvider(PROVIDER_ID, {
		name: "CLIProxyAPI",
		baseUrl: inferenceUrl,
		apiKey: "$CPA_API_KEY",
		api: "openai-responses",
		models: [],
		streamSimple: (model, context, options) =>
			responsesApi.streamSimple(model, context, {
				...options,
				onPayload: async (payload, currentModel) => {
					const transformed = (await options?.onPayload?.(payload, currentModel)) ?? payload;
					if (!fastMode || typeof transformed !== "object" || transformed === null) return transformed;
					return { ...transformed, service_tier: "priority" };
				},
			}),
		refreshModels: async (context) => {
			if (!context.allowNetwork || context.signal.aborted) {
				return (context.stored?.models ?? []).filter(
					(model): model is Model<Api> =>
						model.provider === PROVIDER_ID && typeof model.id === "string" &&
						(model.api === "openai-responses" || model.api === "openai-completions"),
				).map(buildModel);
			}
			const apiKey = context.credential?.type === "api_key" ? context.credential.key : undefined;
			const payload = await fetchJson(`${inferenceUrl}/models`, apiKey, context.signal);
			const models = parseModelList(payload).map(buildModel);
			if (!context.signal.aborted) {
				await context.publish({ persist: { models, checkedAt: Date.now() } });
			}
			return models;
		},
	});
}
