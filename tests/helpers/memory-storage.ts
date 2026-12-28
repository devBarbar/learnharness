/** A browser storage for one test. Returns what puts the old one back. */
export function memoryStorage() {
	const before = Object.getOwnPropertyDescriptor(globalThis, "localStorage"), items = new Map<string, string>();
	Object.defineProperty(globalThis, "localStorage", { configurable: true, value: {
		getItem: (key: string) => items.get(key) ?? null, setItem: (key: string, value: string) => { items.set(key, value); },
	} });
	return () => {
		if (before) Object.defineProperty(globalThis, "localStorage", before);
		else Reflect.deleteProperty(globalThis, "localStorage");
	};
}
