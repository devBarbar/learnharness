import { useCallback, useEffect, useRef, useState } from "react";
import { useNotifyHub } from "./server-events";

/** Loads `url`, and again whenever lessons, turns or sources change, on focus
 * and once a minute. Nothing loads while `hold` is set. */
export function useFresh<T>(url: string) {
	const hub = useNotifyHub();
	const [value, setValue] = useState<T>();
	const [failed, setFailed] = useState(false);
	const [version, setVersion] = useState(0);
	const hold = useRef(false);
	const refresh = useCallback(() => setVersion(v => v + 1), []);
	useEffect(() => {
		let cancelled = false;
		let sequence = 0;
		async function load() {
			if (document.hidden || hold.current) return;
			const request = ++sequence;
			try {
				const response = await fetch(url, { cache: "no-store" });
				if (!response.ok) throw new Error();
				const result = await response.json();
				if (!cancelled && request === sequence) {
					setValue(result);
					setFailed(false);
				}
			} catch {
				if (!cancelled && request === sequence) setFailed(true);
			}
		}
		void load();
		let debounce: ReturnType<typeof setTimeout>;
		function changed() {
			sequence++;
			clearTimeout(debounce);
			debounce = setTimeout(load, 120);
		}
		const unsubscribe = hub ? [
			hub.subscribe("record-changed", changed), hub.subscribe("turn-settled", changed),
			hub.subscribe("chats-changed", changed), hub.subscribe("sources-changed", changed),
			hub.onResync(changed),
		] : [];
		const timer = setInterval(load, 60_000);
		window.addEventListener("focus", load);
		return () => {
			cancelled = true;
			clearInterval(timer);
			clearTimeout(debounce);
			for (const off of unsubscribe) off();
			window.removeEventListener("focus", load);
		};
	}, [url, version, hub]);
	return { value, failed, refresh, hold };
}
