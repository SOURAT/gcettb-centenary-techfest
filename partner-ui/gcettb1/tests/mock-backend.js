/* Isolated mock of the parts of Supabase the partner UI talks to. NOTHING here touches a network.
 * Emulates, deliberately strictly:
 *   - PostgREST: select= projection, id/updated_at eq filters, or=(data->>f.eq."v") reference filters, limit,
 *     return=representation, 409 on duplicate id, 400 on inline data: blobs and on an unparseable timestamp filter
 *   - the private.touch() trigger: every UPDATE sets a NEW microsecond updated_at (always rendered with "+00:00")
 *   - RLS: anonymous reads; writes need an aal2 token for an active, password-changed staff profile.
 *     A blocked INSERT is 403; a blocked UPDATE/DELETE silently touches 0 rows (200 []), like real RLS.
 *   - Storage upload / delete, Auth password + TOTP (aal1 -> aal2), profile read, complete_password_change RPC
 *   - failure injection for ambiguous outcomes (lost responses, 5xx after apply, network drop before apply) */
"use strict";

module.exports = function createBackend(opts) {
  opts = opts || {};
  global.window = global;
  global.TF_CONFIG = Object.freeze({
    SUPABASE_URL: "https://mock-project.invalid", SUPABASE_KEY: "sb_publishable_MOCK_NOT_REAL", MEDIA_BUCKET: "media",
    ADMIN_FUNCTION: "admin-users", MFA_ISSUER: "GCETTB Techfest", IDLE_TIMEOUT_MINUTES: 20, MAX_UPLOAD_BYTES: 5242880
  });
  global.atob = global.atob || (s => Buffer.from(s, "base64").toString("binary"));
  if (!global.crypto) global.crypto = require("crypto").webcrypto;
  const store = {};
  global.sessionStorage = { getItem: k => (k in store ? store[k] : null), setItem: (k, v) => { store[k] = String(v); }, removeItem: k => { delete store[k]; } };

  let clock = 1796539212123456n;               // microseconds since epoch (Dec 2026)
  const tick = () => { clock += 1000003n; return clock; };   // always advances, never lands on a round value
  const fmt = us => new Date(Number(us / 1000n)).toISOString().slice(0, 19) + "." + String(us % 1000000n).padStart(6, "0") + "+00:00";
  const parseTs = s => {
    const m = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})(?:\.(\d{1,6}))?\+00:00$/.exec(String(s));
    if (!m) return null;
    return BigInt(Date.parse(m[1] + "Z")) * 1000n + BigInt((m[2] || "0").padEnd(6, "0"));
  };

  const db = { notices: [], events: [], gallery_items: [], videos: [], site_settings: [] };
  const files = new Map();
  const ctl = {
    db, files, calls: [], storageDeleted: [], profile: { id: "u1", email: "staff@test", full_name: "Test Staff", role: "maintainer", active: true, must_change_password: false },
    password: "good", code: "123456", injections: [], user: { factors: [] }, aalNow: "aal1", seq: 0, signupBlocked: true
  };

  ctl.seed = (table, id, data, extra) => {
    const t = tick();
    const row = Object.assign({ id, data, created_at: fmt(t), updated_at: fmt(t), created_by: null, updated_by: null }, extra || {});
    db[table].unshift(row);
    const base = TF_CONFIG.SUPABASE_URL + "/storage/v1/object/public/media/";   // a real row's objects exist in Storage
    Object.keys(data).forEach(k => {
      const v = data[k];
      if (typeof v !== "string") return;
      if (v.startsWith(base)) files.set(v.slice(base.length), true);
      if ((k === "storagePath" || k === "thumbnailPath") && v) files.set(v, true);
    });
    return row;
  };
  db.site_settings.push({ id: true, data: { name: "CENTENARY TECHFEST", dateLabel: "Dates TBA", tagline: "T" }, updated_at: fmt(tick()) });
  ctl.row = (table, id) => db[table].find(r => String(r.id) === String(id));
  ctl.touchExternally = (table, id, patch) => {     // simulate ANOTHER maintainer's write
    const r = ctl.row(table, id); r.data = Object.assign({}, r.data, patch); r.updated_at = fmt(tick()); return r;
  };
  ctl.inject = inj => { ctl.injections.push(Object.assign({ times: 1 }, inj)); };
  ctl.reset = () => { ctl.calls.length = 0; ctl.storageDeleted.length = 0; ctl.injections.length = 0; };
  ctl.writes = () => ctl.calls.filter(c => c.method !== "GET");

  const jwt = c => "x." + Buffer.from(JSON.stringify(c)).toString("base64url") + ".y";
  const issue = aal => { ctl.aalNow = aal; ctl.seq++; return { access_token: jwt({ sub: ctl.profile.id, aal, exp: 9e9, n: ctl.seq }), refresh_token: "r" + ctl.seq, expires_in: 3600 }; };
  ctl.signInStaff = (aal) => {                       // shortcut for bridge tests: an established session
    const t = issue(aal || "aal2");
    sessionStorage.setItem("tf_session_v1", JSON.stringify({ access_token: t.access_token, refresh_token: t.refresh_token, expires_at: Math.floor(Date.now() / 1000) + 3600 }));
    TF.auth.restore();
  };
  ctl.signOutLocal = () => { sessionStorage.removeItem("tf_session_v1"); TF.auth.clear(); };

  const J = (code, body, headers) => ({ ok: code < 300, status: code, headers: { get: h => (headers || {})[String(h).toLowerCase()] || null }, text: async () => (body === undefined ? "" : JSON.stringify(body)) });

  function project(row, select) {
    if (!select) return JSON.parse(JSON.stringify(row));
    const out = {}; select.split(",").forEach(c => { if (c in row) out[c] = JSON.parse(JSON.stringify(row[c])); }); return out;
  }
  function matches(row, sp) {
    const id = sp.get("id"); if (id !== null && "eq." + row.id !== id && !(row.id === true && id === "eq.true")) return false;
    const up = sp.get("updated_at");
    if (up !== null) {
      const want = parseTs(up.replace(/^eq\./, ""));
      if (want === null) throw { code: 400, body: { code: "22007", message: "invalid input syntax for type timestamp with time zone" } };
      if (parseTs(row.updated_at) !== want) return false;
    }
    const or = sp.get("or");
    if (or !== null) {
      const inner = or.replace(/^\(/, "").replace(/\)$/, "");
      const terms = inner.split(",").map(t => /^data->>([A-Za-z]+)\.eq\."(.*)"$/.exec(t));
      if (terms.some(t => !t)) throw { code: 400, body: { code: "PGRST100", message: "bad or= syntax" } };
      if (!terms.some(t => row.data && typeof row.data[t[1]] === "string" && row.data[t[1]] === t[2])) return false;
    }
    return true;
  }
  function staffOk(tok) {
    if (!tok) return false;
    let c; try { c = JSON.parse(Buffer.from(tok.split(".")[1], "base64url").toString()); } catch (e) { return false; }
    return c.aal === "aal2" && ctl.profile.active && !ctl.profile.must_change_password;
  }

  global.fetch = async (url, o = {}) => {
    const u = new URL(url), m = (o.method || "GET").toUpperCase(), sp = u.searchParams;
    const rec = { method: m, path: u.pathname, search: u.search, body: o.body && typeof o.body === "string" ? o.body : undefined };
    ctl.calls.push(rec);
    const inj = ctl.injections.find(i => i.times > 0 && i.match(m, u.pathname, u.search, rec));
    if (inj) inj.times--;
    if (inj && inj.mode === "network-before") throw new TypeError("network down");
    const tok = ((o.headers || {}).Authorization || "").replace("Bearer ", "");
    let res;
    try { res = await handle(u, m, sp, o, tok); } catch (e) { if (e && e.code && e.body) res = J(e.code, e.body); else throw e; }
    if (inj && inj.mode === "network-after") throw new TypeError("connection reset (response lost)");
    if (inj && /^status-after:/.test(inj.mode)) return J(Number(inj.mode.split(":")[1]), { message: "gateway" });
    return res;
  };

  async function handle(u, m, sp, o, tok) {
    // ---------------- Auth
    if (u.pathname === "/auth/v1/token") {
      const b = JSON.parse(o.body);
      if (sp.get("grant_type") === "password") return b.password === ctl.password ? J(200, issue("aal1")) : J(400, { error_code: "invalid_credentials", msg: "Invalid login credentials" });
      return J(200, issue(ctl.aalNow));
    }
    if (u.pathname === "/auth/v1/user") { if (m === "PUT") { ctl.passwordChanged = true; return J(200, {}); } return J(200, ctl.user); }
    if (u.pathname === "/auth/v1/factors" && m === "POST") { ctl.user.factors = [{ id: "f1", factor_type: "totp", status: "unverified" }]; return J(200, { id: "f1", totp: { qr_code: "x", uri: "otpauth://totp/GCETTB?secret=SECRET", secret: "SECRET" } }); }
    if (u.pathname.startsWith("/auth/v1/factors/") && m === "DELETE") { ctl.user.factors = []; return J(200, {}); }
    if (u.pathname.endsWith("/challenge")) return J(200, { id: "c1" });
    if (u.pathname.endsWith("/verify")) {
      const b = JSON.parse(o.body);
      if (b.code !== ctl.code) return J(400, { error_code: "mfa_verification_failed", msg: "Invalid TOTP code" });
      ctl.user.factors = [{ id: "f1", factor_type: "totp", status: "verified" }]; return J(200, issue("aal2"));
    }
    if (u.pathname === "/auth/v1/logout") return J(204);
    if (u.pathname === "/auth/v1/signup") return J(422, { error_code: "signup_disabled", msg: "Signups not allowed" });
    if (u.pathname === "/rest/v1/rpc/complete_password_change") { ctl.profile.must_change_password = false; return J(200, null); }
    if (u.pathname === "/rest/v1/profiles") return J(200, ctl.profile.active ? [ctl.profile] : []);
    // ---------------- Storage
    if (u.pathname.startsWith("/storage/v1/object/media/") && m === "POST") {
      if (!staffOk(tok)) return J(403, { message: "denied" });
      const p = decodeURIComponent(u.pathname.replace("/storage/v1/object/media/", ""));
      if (files.has(p)) return J(409, { message: "already exists" });
      files.set(p, true); return J(200, { Key: p });
    }
    if (u.pathname === "/storage/v1/object/media" && m === "DELETE") {
      if (!staffOk(tok)) return J(200, []);
      const gone = [];
      for (const p of JSON.parse(o.body).prefixes) { if (files.delete(p)) { ctl.storageDeleted.push(p); gone.push({ name: p, bucket_id: "media" }); } }
      return J(200, gone);
    }
    // ---------------- PostgREST
    if (u.pathname.startsWith("/rest/v1/")) {
      const t = u.pathname.split("/")[3]; const rows = db[t];
      if (!rows) return J(404, { message: "no table " + t });
      const select = sp.get("select");
      if (m === "GET") {
        let out = rows.filter(r => matches(r, sp));
        if (sp.get("limit")) out = out.slice(0, Number(sp.get("limit")));
        return J(200, out.map(r => project(r, select)));
      }
      if (!staffOk(tok)) return m === "POST" ? J(403, { code: "42501", message: "new row violates row-level security policy" }) : J(200, []);
      if (m === "POST") {
        const b = JSON.parse(o.body);
        if (/data:(image|application)\//i.test(JSON.stringify(b.data))) return J(400, { code: "23514", message: "no_inline_blobs" });
        if (rows.some(r => r.id === b.id)) return J(409, { code: "23505", message: "duplicate key" });
        const tt = tick(); const row = { id: b.id, data: b.data, created_at: fmt(tt), updated_at: fmt(tt), created_by: ctl.profile.id, updated_by: ctl.profile.id };
        rows.unshift(row); return J(201, [project(row, select)]);
      }
      const hit = rows.filter(r => matches(r, sp));
      if (m === "PATCH") {
        if (!hit.length) return J(200, []);
        const b = JSON.parse(o.body);
        if (/data:(image|application)\//i.test(JSON.stringify(b.data))) return J(400, { code: "23514", message: "no_inline_blobs" });
        hit.forEach(r => { r.data = b.data; r.updated_at = fmt(tick()); r.updated_by = ctl.profile.id; });   // private.touch()
        return J(200, hit.map(r => project(r, select)));
      }
      if (m === "DELETE") {
        hit.forEach(r => rows.splice(rows.indexOf(r), 1));
        return J(200, hit.map(r => project(r, select)));
      }
    }
    return J(404, { message: "nf " + u.pathname });
  }

  ctl.fmt = fmt;
  return ctl;
};
