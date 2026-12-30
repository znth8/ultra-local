import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const profile = JSON.parse(readFileSync(new URL("../.research/research-profile.json", import.meta.url), "utf8"));

test("primary domains and supporting methods are unique", () => {
  assert.ok(profile.primary_domains.length > 0);
  assert.equal(new Set(profile.primary_domains).size, profile.primary_domains.length);
  assert.ok(profile.primary_domains.every((item) => /^[a-z][a-z0-9_]*$/.test(item)));
  assert.equal(new Set(profile.supporting_methods).size, profile.supporting_methods.length);
});

test("ownership contract distinguishes owned and non-owned work", () => {
  assert.ok(profile.ownership_contract.owns.length > 0);
  assert.ok(profile.ownership_contract.does_not_own.length > 0);
  assert.ok(profile.ownership_contract.collaboration_rule.length > 0);
});

test("artifact production is a shared delivery capability", () => {
  assert.ok(profile.shared_capabilities.includes("artifact_creation_and_packaging"));
  assert.ok(profile.shared_capabilities.includes("sha256_integrity_manifest_generation"));
  assert.ok(!profile.primary_domains.includes("artifact_creation_and_packaging"));
});

test("routing does not claim unconnected Factory or KIT integration", () => {
  assert.equal(profile.routing_rules.primary_owner_selection,
    "research_task_method_and_deliverable_not_academic_subject_name");
  assert.ok(profile.routing_rules.execution_boundary.includes("no_shared_compute"));
  assert.equal(profile.routing_rules.factory_integration_status, "not_connected_or_runtime_verified");
  assert.equal(profile.routing_rules.kit_integration_status, "not_connected_or_runtime_verified");
});
