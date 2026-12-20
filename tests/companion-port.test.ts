import assert from "node:assert/strict";
import { test } from "node:test";
import { companionPort } from "../src/server/companion/tailscale.ts";

test("the companion uses its dedicated port and rejects invalid settings", () => {
	assert.equal(companionPort(undefined), 8443);
	assert.equal(companionPort("8448"), 8448);
	for (const bad of ["443", "0", "8448/other", "65536", "8448.1"]) {
		assert.throws(() => companionPort(bad), /LH_COMPANION_PORT/);
	}
});
