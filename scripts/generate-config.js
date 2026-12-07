"use strict";

const fs = require("node:fs");
const path = require("node:path");

const ROOT = path.resolve(__dirname, "..");
const ENV_FILE = path.join(ROOT, ".env");
const DEFAULT_OUTPUT = path.join(
  ROOT,
  "partner-ui",
  "gcettb1",
  "assets",
  "js",
  "config.js"
);

function parseEnvFile(file) {
  if (!fs.existsSync(file)) return {};

  const result = {};

  for (const rawLine of fs.readFileSync(file, "utf8").replace(/^\uFEFF/, "").split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;

    const match = line.match(/^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/);
    if (!match) continue;

    let value = match[2].trim();

    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
      if (rawLine.includes('"')) {
        value = value.replace(/\\n/g, "\n").replace(/\\"/g, '"').replace(/\\\\/g, "\\");
      }
    } else {
      value = value.replace(/\s+#.*$/, "").trim();
    }

    result[match[1]] = value;
  }

  return result;
}

function fail(message) {
  console.error("CONFIG GENERATION FAILED: " + message);
  process.exit(1);
}

function main() {
  const args = process.argv.slice(2);
  let output = DEFAULT_OUTPUT;

  if (args.length) {
    if (args.length !== 2 || args[0] !== "--output") {
      fail("Usage: node scripts/generate-config.js [--output path]");
    }
    output = path.resolve(process.cwd(), args[1]);
  }

  // Explicit process environment takes precedence over local .env.
  const env = { ...parseEnvFile(ENV_FILE), ...process.env };

  const config = {
    SUPABASE_URL: env.SUPABASE_URL,
    SUPABASE_KEY: env.SUPABASE_PUBLISHABLE_KEY || env.SUPABASE_KEY,
    MEDIA_BUCKET: env.MEDIA_BUCKET,
    ADMIN_FUNCTION: env.ADMIN_FUNCTION,
    MFA_ISSUER: env.MFA_ISSUER,
    IDLE_TIMEOUT_MINUTES: Number(env.IDLE_TIMEOUT_MINUTES),
    MAX_UPLOAD_BYTES: Number(env.MAX_UPLOAD_BYTES)
  };

  for (const key of [
    "SUPABASE_URL",
    "SUPABASE_KEY",
    "MEDIA_BUCKET",
    "ADMIN_FUNCTION",
    "MFA_ISSUER"
  ]) {
    if (typeof config[key] !== "string" || !config[key].trim()) {
      fail("Missing required setting: " + key);
    }
  }

  let parsedUrl;
  try {
    parsedUrl = new URL(config.SUPABASE_URL);
  } catch {
    fail("SUPABASE_URL must be a valid URL.");
  }

  if (
    parsedUrl.protocol !== "https:" ||
    parsedUrl.username ||
    parsedUrl.password ||
    parsedUrl.search ||
    parsedUrl.hash ||
    parsedUrl.pathname !== "/"
  ) {
    fail("SUPABASE_URL must be a clean HTTPS project URL.");
  }

  const key = config.SUPABASE_KEY;

  if (/sb_secret_|service_role/i.test(key)) {
    fail("A secret/service-role key cannot be used in browser configuration.");
  }

  // Also reject legacy JWT-form service-role keys.
  if (key.split(".").length === 3) {
    try {
      const payload = JSON.parse(
        Buffer.from(key.split(".")[1], "base64url").toString("utf8")
      );
      if (payload.role === "service_role") {
        fail("A service-role JWT cannot be used in browser configuration.");
      }
    } catch (error) {
      if (String(error.message).includes("service-role")) throw error;
      // Non-JWT publishable keys are allowed.
    }
  }

  if (!/^[A-Za-z0-9_-]+$/.test(config.MEDIA_BUCKET)) {
    fail("MEDIA_BUCKET contains invalid characters.");
  }

  if (!/^[a-z0-9-]+$/.test(config.ADMIN_FUNCTION)) {
    fail("ADMIN_FUNCTION must be a valid Edge Function slug.");
  }

  if (
    !Number.isSafeInteger(config.IDLE_TIMEOUT_MINUTES) ||
    config.IDLE_TIMEOUT_MINUTES < 1 ||
    config.IDLE_TIMEOUT_MINUTES > 1440
  ) {
    fail("IDLE_TIMEOUT_MINUTES must be an integer from 1 to 1440.");
  }

  if (
    !Number.isSafeInteger(config.MAX_UPLOAD_BYTES) ||
    config.MAX_UPLOAD_BYTES < 1
  ) {
    fail("MAX_UPLOAD_BYTES must be a positive safe integer.");
  }

  const generated =
    "// Generated file. Do not commit this file.\n" +
    "window.TF_CONFIG = Object.freeze(" +
    JSON.stringify(config, null, 2) +
    ");\n";

  fs.mkdirSync(path.dirname(output), { recursive: true });
  fs.writeFileSync(output, generated, { encoding: "utf8", mode: 0o644 });

  console.log("Configuration generated successfully.");
  console.log("Output: " + path.relative(ROOT, output));
  console.log("Validated fields: " + Object.keys(config).length);
}

main();
