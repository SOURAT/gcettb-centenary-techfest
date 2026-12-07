"use strict";

// Copies ONLY the files the site needs into dist/ so nothing else in partner-ui/gcettb1
// (tests/, README.md, standalone-single-file.html, ...) is ever published by Vercel.
// Run AFTER scripts/generate-config.js (it copies the generated assets/js/config.js).

const fs = require("node:fs");
const path = require("node:path");

const ROOT = path.resolve(__dirname, "..");
const SRC = path.join(ROOT, "partner-ui", "gcettb1");
const DIST = path.join(ROOT, "dist");

// Allow-list, not a deny-list: a new file in the source folder stays private until it is added here.
const PUBLISH = ["index.html", "style.css", "assets"];

function fail(message) {
  console.error("BUILD FAILED: " + message);
  process.exit(1);
}

function main() {
  for (const name of PUBLISH) {
    if (!fs.existsSync(path.join(SRC, name))) fail("missing " + path.join("partner-ui", "gcettb1", name));
  }
  if (!fs.existsSync(path.join(SRC, "assets", "js", "config.js"))) {
    fail("assets/js/config.js is missing; run scripts/generate-config.js first");
  }

  fs.rmSync(DIST, { recursive: true, force: true });
  fs.mkdirSync(DIST, { recursive: true });
  for (const name of PUBLISH) {
    fs.cpSync(path.join(SRC, name), path.join(DIST, name), { recursive: true });
  }
  console.log("dist/ ready: " + PUBLISH.join(", "));
}

main();
