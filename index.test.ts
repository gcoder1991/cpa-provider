import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import type { Api, Model } from "@earendil-works/pi-ai";
import { getSupportedThinkingLevels } from "@earendil-works/pi-ai/compat";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import cpaExtension from "./index.ts";

async function setup(t: TestContext, cached?: Model<Api>[]) {
	const handlers: Record<string, (event: object, ctx: object) => void> = {};
	const changes: string[] = [];
	const settings = { modelThinkingLevels: {} as Record<string, string> };
	let refreshModels!: (context: object) => Promise<Model<Api>[]>;
	cpaExtension({
		on(name: string, handler: typeof handlers[string]) {
			handlers[name] = handler;
		},
		registerProvider(_name: string, config: { refreshModels: typeof refreshModels }) {
			refreshModels = config.refreshModels;
		},
		registerCommand() {},
		getSettings: () => settings,
		setThinkingLevel: (level: string) => changes.push(level),
	} as unknown as ExtensionAPI);

	t.mock.method(globalThis, "fetch", async () => {
		assert.equal(cached, undefined, "offline refresh must use stored models");
		const ids = ["jev-1.14", "DeepSeek-Flash", "MiniMax-M999", "gemini-2.5-flash-preview-tts", "recraft/recraft-v3"];
		return Response.json({ data: ids.map((id) => ({ id })) });
	});
	const models = await refreshModels({
		allowNetwork: !cached,
		stored: cached && { models: cached },
		signal: new AbortController().signal,
		publish: async () => {},
	});
	const ctx = {
		model: models[0],
		thinkingLevel: "high",
		scopedModels: [],
		sessionManager: { getBranch: () => [{ type: "thinking_level_change" }] },
	};
	return { models, ctx, handlers, changes, settings };
}

test("only unknown chat models get the four fallback levels and default to off, including from cache", async (t) => {
	const fresh = await setup(t);
	const stale = fresh.models.map((m) => ({ ...m, reasoning: false, thinkingLevelMap: undefined }));
	for (const { handlers, ctx, changes, models } of [fresh, await setup(t, stale)]) {
		const [unknown, known, newer, tts, image] = models;
		assert.deepEqual(getSupportedThinkingLevels(unknown), ["off", "low", "medium", "high"]);
		assert.equal(known.reasoning, true);
		assert.equal(newer.reasoning, true);
		assert.deepEqual(getSupportedThinkingLevels(tts), ["off"]);
		assert.deepEqual(getSupportedThinkingLevels(image), ["off"]);
		assert.equal(newer.name, "MiniMax-M999");
		for (const model of [known, newer, tts, image]) {
			handlers.model_select({ model, source: "set" }, { ...ctx, model });
		}
		assert.deepEqual(changes, []);
		handlers.session_start({ reason: "startup" }, ctx);
		handlers.session_start({ reason: "new" }, ctx);
		handlers.model_select({ model: ctx.model, source: "set" }, ctx);
		assert.deepEqual(changes, ["off", "off", "off"]);
	}
});

test("preserves restored sessions, scoped choices and per-model thinking levels", async (t) => {
	const { handlers, ctx, changes, settings } = await setup(t);
	const { model } = ctx;
	handlers.session_start({ reason: "startup" }, {
		...ctx,
		sessionManager: { getBranch: () => [{ type: "message" }] },
	});
	handlers.session_start({ reason: "resume" }, ctx);
	handlers.model_select({ model, source: "restore" }, ctx);
	const scoped = { ...ctx, scopedModels: [{ model, thinkingLevel: "high" }] };
	handlers.session_start({ reason: "startup" }, scoped);
	handlers.model_select({ model, source: "cycle" }, scoped);
	settings.modelThinkingLevels["cpa/jev-1.14"] = "high";
	handlers.session_start({ reason: "new" }, ctx);
	handlers.model_select({ model, source: "set" }, ctx);
	assert.deepEqual(changes, []);
});

for (const args of [["--thinking", "high"], ["--model", "cpa/jev-1.14:high"]]) {
	test(`respects ${args.join(" ")} at startup`, async (t) => {
		const argv = process.argv;
		t.after(() => { process.argv = argv; });
		process.argv = [...argv.slice(0, 2), ...args];
		const { handlers, ctx, changes } = await setup(t);
		handlers.session_start({ reason: "startup" }, ctx);
		assert.deepEqual(changes, []);
	});
}
