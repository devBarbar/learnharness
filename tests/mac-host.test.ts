import assert from "node:assert/strict";
import { test } from "node:test";
import { createRequire } from "node:module";
const { tunnelArgs } = createRequire(import.meta.url)("../electron/mac-host.cjs");

test("the desktop only forwards loopback to the Mac service, with strict host verification", () => {
	const args = tunnelArgs("user@macbook", 53111);
	assert.ok(args.includes("127.0.0.1:53111:127.0.0.1:3180"));
	for (const opt of ["BatchMode=yes", "StrictHostKeyChecking=yes", "ExitOnForwardFailure=yes"]) {
		assert.ok(args.includes(opt));
	}
	for (const bad of ["-oProxyCommand=foo", "a@b -R", "https://example.com", ""]) {
		assert.throws(() => tunnelArgs(bad, 53222));
	}
	assert.throws(() => tunnelArgs("user@macbook", 0));
});
