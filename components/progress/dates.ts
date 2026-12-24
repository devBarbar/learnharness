/** The interface is English, so dates inside its sentences are too. The
 * region keeps its own order: 9 December in Germany, December 9 in the US. */
let locale: string | undefined;
export function dateText(date: Date | number, options: Intl.DateTimeFormatOptions) {
	locale ??= "en-" + (new Intl.Locale(typeof navigator === "undefined" ? "en-GB" : navigator.language || "en-GB").maximize().region ?? "GB");
	return new Date(date).toLocaleString(locale, options);
}
