import data from "../../changelog.json";

/** One released version of this app, newest first in `changelog.json`.
 *  `app` marks a version whose changes reach iPhone and iPad only with a
 *  new TestFlight build; the others take effect once the Mac serves them. */
export type ChangelogVersion = {
	version: string;
	/** Release day as YYYY-MM-DD. */
	date: string;
	app?: boolean;
	points: string[];
};

export const changelog: readonly ChangelogVersion[] = data.versions;

/** The version the server is running. TestFlight builds carry the same number. */
export const currentVersion = changelog[0]?.version ?? "";

/** Negative when `a` is the older version. Parts compare as numbers, so 1.10 follows 1.9. */
export function compareVersions(a: string, b: string) {
	const left = a.split(".").map(Number), right = b.split(".").map(Number);
	for (let i = 0; i < Math.max(left.length, right.length); i++) {
		const difference = (left[i] ?? 0) - (right[i] ?? 0);
		if (difference) return difference;
	}
	return 0;
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** "2026-12-26" reads "26 Dec 2026" in every locale and time zone. */
export function formatChangelogDate(date: string) {
	const [year, month, day] = date.split("-").map(Number);
	return `${day} ${MONTHS[(month ?? 1) - 1]} ${year}`;
}
