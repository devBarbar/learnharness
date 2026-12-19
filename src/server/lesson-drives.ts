import { execFile } from "node:child_process";
import path from "node:path";

// Enumerate fixed, removable, optical and RAM drives without opening any
// volume. Windows may block filesystem calls on disconnected network drives.
// The command is constant and contains no request or filesystem input.
const command = "foreach ($disk in [IO.DriveInfo]::GetDrives()) { if ([int]$disk.DriveType -in 2,3,5,6) { $disk.Name } }";
export class DriveDiscoveryError extends Error {
	constructor() { super("Cannot list Windows drives. Check that PowerShell is available on the PC and try again."); }
}

let pending: Promise<string[]> | undefined;
let cache: { roots: string[]; expires: number } | undefined;

export function localDrives(): Promise<string[]> {
	if (process.platform !== "win32") return Promise.resolve(["/"]);
	if (cache && Date.now() < cache.expires) return Promise.resolve(cache.roots);
	if (!pending) {
		const exe = path.join(/* turbopackIgnore: true */ process.env.SystemRoot ?? "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
		pending = new Promise<string[]>((resolve, reject) => {
			execFile(/* turbopackIgnore: true */ exe, ["-NoLogo", "-NoProfile", "-NonInteractive", "-Command", command],
				{ windowsHide: true, timeout: 6000 }, (err, stdout) => {
					const roots = stdout.split(/\r?\n/).filter(s => /^[A-Z]:\\$/i.test(s));
					if (err || !roots.length) reject(new DriveDiscoveryError());
					else {
						cache = { roots, expires: Date.now() + 5_000 };
						resolve(roots);
					}
				});
		}).finally(() => { pending = undefined; });
	}
	return pending;
}

export function onLocalDrive(file: string, drives: string[]) {
	return drives.some(root => file.slice(0, root.length).replaceAll("/", "\\").toUpperCase() === root.replaceAll("/", "\\").toUpperCase());
}
