/* Mutation check for tf-bridge.js: each mutant must be CAUGHT (bridge.test.js exits non-zero).
 * Every replacement must match exactly once, otherwise the mutation did not apply and the harness fails loudly. */
"use strict";
const fs = require("fs"), os = require("os"), path = require("path"), cp = require("child_process");
const src = fs.readFileSync(path.join(__dirname, "..", "assets", "js", "tf-bridge.js"), "utf8");
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "bridge-mut-"));

const MUTANTS = [
  ["M1 PATCH drops the updated_at condition (last-writer-wins)",
    'query: idFilter + "&updated_at=eq." + enc(token) + "&" + (table', 'query: idFilter + "&" + (table'],
  ["M2 token not percent-encoded ('+' becomes a space)",
    '"&updated_at=eq." + enc(token) + "&" + (table', '"&updated_at=eq." + token + "&" + (table'],
  ["M3 zero rows treated as success (silent lost update / RLS denial)",
    'if (rowsBack.length === 0) throw await diagnose(table, idFilter, token);', 'if (rowsBack.length === 0) return { data: body.data, updated_at: token };'],
  ["M4 media deleted without the live reference check",
    'try { ref = await isReferenced(paths[i]); } catch (e) { ref = true; }', 'ref = false;'],
  ["M5 fresh upload discarded even after an AMBIGUOUS write",
    'if (err.definite && up) {', 'if (up) {'],
  ["M6 an edit without media drops the existing media",
    'var next = creating ? Object.assign({}, s.createDefaults) : clone(prevRow.data);', 'var next = creating ? Object.assign({}, s.createDefaults) : {};'],
  ["M7 aal2 / session gate removed from the bridge",
    'if (!TF.auth.hasSession() || TF.auth.claims().aal !== "aal2") {', 'if (false) {'],
  ["M8 DELETE no longer conditional on updated_at",
    'idFilter + "&updated_at=eq." + enc(r.token) + "&" + ROW_SELECT', 'idFilter + "&" + ROW_SELECT'],
  ["M9 network / 5xx failures classified as definite",
    'return new BridgeError("ambiguous", "The connection failed, so it is not known whether the change was saved.", e);', 'return new BridgeError("rejected", "x", e);'],
  ["M10 media cleanup runs after a partially successful operation",
    'if (failedUnpins.length) {', 'if (false) {'],
  ["M11 any Storage path may be deleted (no layout allow-list)",
    /var SAFE_PATH = .*;\n/, 'var SAFE_PATH = /.*/;\n'],
  ["M12 deduplicated upload descriptor is discarded",
    'if (!up || up.deduped) return false;', 'if (!up) return false;'],
  ["M13 Storage delete result trusted without looking at the response",
    'if (Array.isArray(resp)) {', 'if (false) {'],
  ["M14 reference check looks at only one table",
    'var hits = await Promise.all(REF_TABLES.map(', 'var hits = await Promise.all(REF_TABLES.slice(0, 1).map(']
];

let survived = 0, n = 0;
const run = file => cp.spawnSync(process.execPath, [path.join(__dirname, "bridge.test.js")], { env: Object.assign({}, process.env, { BRIDGE_PATH: file }), encoding: "utf8" });

const base = path.join(tmp, "unmutated.js"); fs.writeFileSync(base, src);
const sanity = run(base);
if (sanity.status !== 0) { console.error("Unmutated bridge FAILS its own tests:\n" + sanity.stdout + sanity.stderr); process.exit(2); }

for (const [name, from, to] of MUTANTS) {
  const count = typeof from === "string" ? src.split(from).length - 1 : (src.match(new RegExp(from.source, "g")) || []).length;
  if (count !== 1) { console.error("MUTATION DID NOT APPLY EXACTLY ONCE (" + count + "): " + name); process.exit(2); }
  const mutated = typeof from === "string" ? src.replace(from, () => to) : src.replace(from, () => to);
  if (mutated === src) { console.error("mutation changed nothing: " + name); process.exit(2); }
  const f = path.join(tmp, "m" + (++n) + ".js"); fs.writeFileSync(f, mutated);
  const r = run(f);
  const caught = r.status !== 0;
  console.log((caught ? "caught   " : "SURVIVED ") + name);
  if (!caught) survived++;
}
fs.rmSync(tmp, { recursive: true, force: true });
if (survived) { console.error("\n" + survived + " mutant(s) survived"); process.exit(1); }
console.log("MUTATION TESTS PASSED (" + MUTANTS.length + "/" + MUTANTS.length + " mutants caught; unmutated bridge passes)");
