"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const vm = require("node:vm");
const { spawnSync } = require("node:child_process");

const root = path.resolve(__dirname, "..");
const generator = path.join(__dirname, "generate-config.js");
const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "tf-config-test-"));
const output = path.join(tempDir, "config.js");

const testEnv = {
  ...process.env,
  SUPABASE_URL: "https://test-project.supabase.co",
  SUPABASE_PUBLISHABLE_KEY: "sb_publishable_test_placeholder",
  MEDIA_BUCKET: "test-media",
  ADMIN_FUNCTION: "admin-users",
  MFA_ISSUER: "Test Issuer",
  IDLE_TIMEOUT_MINUTES: "30",
  MAX_UPLOAD_BYTES: "10485760"
};

try {
  const result = spawnSync(
    process.execPath,
    [generator, "--output", output],
    { cwd: root, env: testEnv, encoding: "utf8" }
  );

  assert.equal(result.status, 0, result.stderr || result.stdout);
  assert.ok(fs.existsSync(output), "Generated file should exist.");

  const context = { window: {} };
  vm.runInNewContext(fs.readFileSync(output, "utf8"), context);

  const config = JSON.parse(JSON.stringify(context.window.TF_CONFIG));

  assert.equal(config.SUPABASE_URL, testEnv.SUPABASE_URL);
  assert.equal(config.SUPABASE_KEY, testEnv.SUPABASE_PUBLISHABLE_KEY);
  assert.equal(config.MEDIA_BUCKET, testEnv.MEDIA_BUCKET);
  assert.equal(config.ADMIN_FUNCTION, testEnv.ADMIN_FUNCTION);
  assert.equal(config.MFA_ISSUER, testEnv.MFA_ISSUER);
  assert.equal(config.IDLE_TIMEOUT_MINUTES, 30);
  assert.equal(config.MAX_UPLOAD_BYTES, 10485760);

  assert.equal(
    Object.isFrozen(context.window.TF_CONFIG),
    true,
    "Generated configuration should be frozen."
  );

  console.log("CONFIG GENERATOR TESTS PASSED");
  console.log("All seven fields and their types verified.");
} finally {
  fs.rmSync(tempDir, { recursive: true, force: true });
}
