import assert from "node:assert/strict";
import { test } from "node:test";
import { DEFAULT_CHAT_THINKING_LEVEL_MAP, findMetadata, isNonChatModel, metadataProviderIds } from "./model-metadata.ts";

const model = (id: string, provider = "zai") => ({ id, provider });

test("exact Qwen ID is found without any provider preference", () => {
	const qwen = model("qwen3.8-max", "qwen-token-plan");
	assert.equal(findMetadata(qwen.id, [model("qwen3.8-flash"), qwen], []), qwen);
});

test("exact global match beats a preferred-provider prefix", () => {
	const exact = model("glm-5.3-ali", "other");
	assert.equal(findMetadata(exact.id, [model("glm-5.3"), exact], ["zai"]), exact);
});

test("longest prefix wins before provider preference, independent of order", () => {
	const short = model("qwen3.8-max", "preferred");
	const long = model("qwen3.8-max-prime");
	for (const models of [[short, long], [long, short]]) {
		assert.equal(findMetadata("qwen3.8-max-prime-ali", models, ["preferred"]), long);
	}
});

test("provider preferences break equal-ID ties for exact and prefix matches", () => {
	const fallback = model("qwen3.8-max", "opencode");
	const preferred = model("qwen3.8-max", "qwen-token-plan");
	for (const id of ["qwen3.8-max", "qwen3.8-max-ali"]) {
		for (const models of [[fallback, preferred], [preferred, fallback]]) {
			assert.equal(findMetadata(id, models, ["qwen-token-plan", "opencode"]), preferred);
		}
	}
});

test("unpreferred equal-ID ties keep catalog order", () => {
	const first = model("same", "a");
	assert.equal(findMetadata("same", [first, model("same", "b")], []), first);
});

test("only separator-delimited suffixes are matched in direct prefix pass", () => {
	const base = model("glm-5.3");
	for (const suffix of ["-ali", "_ali", ":ali", "/ali"]) {
		assert.equal(findMetadata(base.id + suffix, [base], []), base);
	}
	assert.equal(findMetadata("glm-5.3x", [base], []), undefined);
});

test("uncatalogued newer chat versions fall back to closest same-series model", () => {
	const m27 = model("MiniMax-M2.7", "minimax");
	const m3 = model("MiniMax-M3", "minimax");
	const m3Opencode = model("minimax-m3", "opencode");
	const m31Flash = model("MiniMax-M3.1-Flash", "minimax");
	assert.equal(findMetadata("MiniMax-M4", [m27, m3Opencode, m3, m31Flash], ["minimax"]), m3);
	assert.equal(findMetadata("minimax-m4", [m27, m3Opencode, m3, m31Flash], ["minimax"]), m3);
	assert.equal(findMetadata("MiniMax-M4-Flash", [m27, m3, m31Flash], ["minimax"]), m31Flash);

	const k26 = model("kimi-k2.6", "moonshotai");
	const k27Code = model("kimi-k2.7-code", "moonshotai");
	const k3 = model("kimi-k3", "moonshotai");
	assert.equal(findMetadata("kimi-k2.8-code", [k26, k27Code, k3], ["moonshotai"]), k27Code);
	assert.equal(findMetadata("kimi-k2.8", [k26, k27Code, k3], ["moonshotai"]), k26);
	assert.equal(findMetadata("kimi-k3.2", [k26, k27Code, k3], ["moonshotai"]), k3);

	const opus5 = model("claude-opus-5", "anthropic");
	const opus55 = model("claude-opus-5-5", "anthropic");
	assert.equal(findMetadata("claude-opus-5-6", [opus5, opus55], ["anthropic"]), opus55);
	assert.equal(findMetadata("claude-opus-5-20251101", [opus5, opus55], ["anthropic"]), opus5);

	const glm54 = model("glm-5.4", "zai");
	assert.equal(findMetadata("glm-5.5-ali", [model("glm-5.3", "zai"), glm54], ["zai"]), glm54);
});

test("non-chat models never fall back to chat reasoning templates", () => {
	const catalog = [
		model("gpt-6.2-sol", "openai"),
		model("qwen4-max", "qwen-token-plan"),
		model("gemini-2.5-flash", "google"),
		model("gemini-4-argon", "google"),
	];
	for (const id of [
		"Gemini-2.5-Flash-Image",
		"gemini-2.5-flash-preview-tts",
		"Qwen3-Reranker-8B",
		"bge-reranker-v2-m3",
		"gpt-image-3.0",
		"qwen-image-3.0-pro",
		"qwen3-embedding-8b",
		"gemini-embedding-2",
		"qwen-audio-3.0-tts-plus",
		"qwen-audio-3.0-asr-flash",
		"qwen-audio-3.0-realtime-plus",
	]) {
		assert.equal(isNonChatModel(id), true);
		assert.equal(findMetadata(id, catalog, ["openai", "qwen-token-plan", "google"]), undefined);
	}
	assert.equal(isNonChatModel("jev-1.14"), false);
	assert.deepEqual(DEFAULT_CHAT_THINKING_LEVEL_MAP, {
		minimal: null,
		low: "low",
		medium: "medium",
		high: "high",
		xhigh: null,
		max: null,
	});
});

test("a dual-purpose model keeps only its exact chat catalog match", () => {
	const dual = model("google/gemini-3-pro-image", "openrouter");
	assert.equal(findMetadata("google/Gemini-3-Pro-Image", [dual], []), dual);
	assert.equal(findMetadata("google/gemini-3-pro-image-preview", [dual], []), undefined);
});

test("matches model IDs and prefixes case-insensitively", () => {
	const deepseek = model("deepseek-flash", "deepseek");
	const glm = model("glm-5.3", "zai");
	assert.equal(findMetadata("DeepSeek-Flash", [deepseek], ["deepseek"]), deepseek);
	assert.equal(findMetadata("GLM-5.3", [glm], ["zai"]), glm);
	assert.equal(findMetadata("GLM-5.3-ALI", [glm], ["zai"]), glm);
});

test("provider preference beats exact case, and exact case breaks equal-priority ties", () => {
	const preferredLower = model("deepseek-flash", "deepseek");
	const otherExact = model("DeepSeek-Flash", "other");
	for (const models of [[preferredLower, otherExact], [otherExact, preferredLower]]) {
		assert.equal(findMetadata("DeepSeek-Flash", models, ["deepseek"]), preferredLower);
	}

	const lowerA = model("deepseek-flash", "a");
	const exactB = model("DeepSeek-Flash", "b");
	for (const models of [[lowerA, exactB], [exactB, lowerA]]) {
		assert.equal(findMetadata("DeepSeek-Flash", models, []), exactB);
	}
});

test("metadataProviderIds prefers model ID over channel ownedBy", () => {
	assert.deepEqual(metadataProviderIds({ id: "DeepSeek-Flash", ownedBy: "anthropic" }), ["deepseek"]);
	assert.deepEqual(metadataProviderIds({ id: "MiniMax-M3.1-Flash", ownedBy: "anthropic" }), [
		"minimax",
		"minimax-cn",
	]);
	assert.deepEqual(metadataProviderIds({ id: "custom-model", ownedBy: "anthropic" }), ["anthropic"]);
});

test("unknown, empty, prefixed and sibling IDs are not guessed", () => {
	assert.equal(findMetadata("unknown", [model("")], []), undefined);
	assert.equal(findMetadata("", [], []), undefined);
	assert.equal(findMetadata("qwen/qwen3.8-max", [model("qwen3.8-max")], []), undefined);
	assert.equal(findMetadata("qwen3.8-flash", [model("qwen3.8-max")], []), undefined);
});
