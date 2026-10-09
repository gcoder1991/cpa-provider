/** Exact ID first, then longest ID prefix at a suffix separator. Provider preference breaks ties. */
export function findMetadata<T extends { id: string; provider: string }>(
	id: string,
	models: readonly T[],
	preferredProviders: readonly string[],
): T | undefined {
	const priority = (provider: string) => {
		const index = preferredProviders.indexOf(provider);
		return index < 0 ? Infinity : index;
	};
	let best: T | undefined;
	for (const model of models) {
		if (!model.id || !id.startsWith(model.id)) continue;
		// Don't mistake version continuations (e.g. glm-5.30) for channel suffixes.
		if (id !== model.id && !/^[-_:/]/u.test(id.slice(model.id.length))) continue;
		if (
			!best ||
			model.id.length > best.id.length ||
			(model.id.length === best.id.length && priority(model.provider) < priority(best.provider))
		) {
			best = model;
		}
	}
	return best;
}
