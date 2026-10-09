import assert from "node:assert/strict";
import { test } from "node:test";
import { findMetadata } from "./model-metadata.ts";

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

test("only separator-delimited suffixes are matched", () => {
	const base = model("glm-5.3");
	for (const suffix of ["-ali", "_ali", ":ali", "/ali"]) {
		assert.equal(findMetadata(base.id + suffix, [base], []), base);
	}
	for (const id of ["glm-5.30", "glm-5.3.1", "glm-5.3x", "glm-5.4", "GLM-5.3"]) {
		assert.equal(findMetadata(id, [base], []), undefined);
	}
});

test("unknown, empty, prefixed and sibling IDs are not guessed", () => {
	assert.equal(findMetadata("unknown", [model("")], []), undefined);
	assert.equal(findMetadata("", [], []), undefined);
	assert.equal(findMetadata("qwen/qwen3.8-max", [model("qwen3.8-max")], []), undefined);
	assert.equal(findMetadata("qwen3.8-flash", [model("qwen3.8-max")], []), undefined);
});
