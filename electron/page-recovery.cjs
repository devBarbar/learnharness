/** macOS or Chromium can end a window's page process, for example when memory is short. The window then stays
 * open and shows only its background, black in the dark theme. Load the page again. A page that keeps ending
 * is tried less and less often, but never given up. */
const WAITS_MS = [0, 1_000, 5_000, 30_000];
const CALM_MS = 60_000;

function recoverPage(win, { log = () => {}, now = Date.now, later = setTimeout } = {}) {
	let ended = [];
	win.webContents.on("render-process-gone", (_event, { reason }) => {
		// The page ends like this too when the window or the app closes.
		if (reason === "clean-exit") return;
		const wait = WAITS_MS[Math.min(ended.filter(at => now() - at < CALM_MS).length, WAITS_MS.length - 1)];
		ended = [...ended, now()].slice(-WAITS_MS.length);
		log(`The page ended (${reason}). Loading it again in ${wait} ms.`);
		later(() => { if (!win.isDestroyed()) win.webContents.reload(); }, wait);
	});
}
module.exports = { recoverPage };
