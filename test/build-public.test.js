import test from "node:test";
import assert from "node:assert/strict";
import { assertPublicContent, isPublicBuildPath } from "../scripts/build-public.mjs";

test("public build allowlist accepts only intended public paths", () => {
  assert.equal(isPublicBuildPath("src/server.js"), true);
  assert.equal(isPublicBuildPath(".github/workflows/ci.yml"), true);
  assert.equal(isPublicBuildPath("docs/LOCAL_DEVELOPMENT.md"), true);
  assert.equal(isPublicBuildPath("RESEARCH_CHARTER.md"), true);
  assert.equal(isPublicBuildPath("RESEARCH_SPECIALIZATION.md"), true);
  assert.equal(isPublicBuildPath(".research/research-profile.json"), true);
  assert.equal(isPublicBuildPath(".env"), false);
  assert.equal(isPublicBuildPath(".env.production"), false);
  assert.equal(isPublicBuildPath("src/private-r2-store.js"), false);
  assert.equal(isPublicBuildPath("secrets/token.txt"), false);
  assert.equal(isPublicBuildPath("../outside.txt"), false);
  assert.equal(isPublicBuildPath("media/sample.mp4"), false);
});

test("public content scanner rejects high-confidence credential material", () => {
  assert.equal(assertPublicContent("README.md", "# public docs"), true);
  assert.equal(assertPublicContent("RESEARCH_SPECIALIZATION.md", "# Research specialization"), true);
  assert.equal(assertPublicContent(".research/research-profile.json", "{\"primary_domains\":[\"video_processing_and_rendering\"]}"), true);
  assert.throws(() => assertPublicContent("docs/key.md", ["-----BEGIN", "PRIVATE KEY-----"].join(" ")), /PUBLIC_BUILD_SECRET_PATTERN/);
  assert.throws(() => assertPublicContent("docs/token.md", ["ghp_", "ABCDEFGHIJKLMNOPQRSTUVWXYZ1234567890"].join("")), /PUBLIC_BUILD_SECRET_PATTERN/);
});

test("public build rejects unapproved path even when text is harmless", () => {
  assert.throws(() => assertPublicContent(".env.example", "SAFE=placeholder"), /PUBLIC_BUILD_PATH_REJECTED/);
});
