import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const capability = JSON.parse(
  await readFile(new URL("../capability.json", import.meta.url), "utf8")
);

test("public capability manifest declares its repository and local-only boundary", () => {
  assert.equal(capability.schema_version, "1.0");
  assert.equal(capability.repository, "znth8/ultra-local");
  assert.equal(capability.visibility, "public");
  assert.equal(capability.execution_scope, "repository_local");
  assert.equal(capability.external_intake_enabled, false);
  assert.equal(capability.security.private_source_access, false);
  assert.equal(capability.security.remote_dispatch, false);
  assert.equal(capability.security.cross_repository_access, false);
});

test("capability ids are unique and expose evidence", () => {
  const ids = capability.capabilities.map((entry) => entry.id);
  assert.ok(ids.length > 0);
  assert.equal(new Set(ids).size, ids.length);
  for (const entry of capability.capabilities) {
    assert.ok(entry.description.length > 0);
    assert.ok(["implemented", "implemented_owner_device_acceptance_pending", "ci_verified"].includes(entry.status));
    assert.ok(entry.service_modes.includes("native"));
    assert.ok(entry.service_modes.includes("universal"));
    assert.ok(Array.isArray(entry.evidence) && entry.evidence.length > 0);
  }
});
