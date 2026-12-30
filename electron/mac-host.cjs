const { spawn } = require("node:child_process");
const { waitForDevServer } = require("./dev-server-readiness.cjs");

// Only a client build sets this metadata. The target never comes from a link or renderer.
function tunnelArgs(destination, port) {
	if (!/^[a-z_][\w.-]*@[a-z0-9][a-z0-9.-]*$/i.test(destination)) throw new Error("Invalid SSH destination");
	if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new Error("Invalid local port");
	return ["-T", "-o", "BatchMode=yes", "-o", "StrictHostKeyChecking=yes", "-o", "ExitOnForwardFailure=yes",
		"-o", "ConnectTimeout=10", "-o", "ServerAliveInterval=15", "-o", "ServerAliveCountMax=3",
		"-L", `127.0.0.1:${port}:127.0.0.1:3180`, destination, "echo ready && cat >/dev/null"];
}

async function connectHost({ destination, freePort, app, disconnected }) {
	const port = destination === "local" ? 3180 : await freePort();
	const url = `http://127.0.0.1:${port}`;
	const startup = new AbortController();
	let tunnel;
	let connected = false;
	const stop = () => {
		connected = false;
		startup.abort();
		tunnel?.kill();
	};
	app.once("before-quit", stop);
	if (destination !== "local") {
		tunnel = spawn(process.platform === "win32" ? "ssh.exe" : "ssh", tunnelArgs(destination, port), { windowsHide: true });
		const failed = () => {
			startup.abort(new Error("Lost the SSH connection to the Learning Harness server."));
			if (connected) {
				connected = false;
				disconnected();
			}
		};
		tunnel.once("error", failed);
		tunnel.once("exit", failed);
		tunnel.stderr.resume();
		// ssh reports ready only after authentication and a successful loopback bind.
		await new Promise((resolve, reject) => {
			startup.signal.addEventListener("abort", () => reject(startup.signal.reason), { once: true });
			tunnel.stdout.once("data", resolve);
		});
	}
	await waitForDevServer(url, { signal: startup.signal });
	startup.signal.throwIfAborted();
	connected = true;
	return url;
}
module.exports = { connectHost, tunnelArgs };
