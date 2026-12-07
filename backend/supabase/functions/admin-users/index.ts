// admin-users: admin-only maintainer management.
// Security model (every request):
//   1. Platform verifies the JWT (verify_jwt = true).
//   2. We re-validate the token with Auth (getUser) and require aal2 (2FA completed).
//   3. Caller must have an ACTIVE profile with role = 'admin' and no pending password change.
//   4. Only maintainer accounts can be managed here. Admin accounts are never touched by this function.
import { createClient } from "npm:@supabase/supabase-js@2";

const SUPABASE_URL = Deno.env.get("SUPABASE_URL")!;
const SERVICE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const ALLOWED_ORIGINS = (Deno.env.get("ALLOWED_ORIGINS") ?? "").split(",").map((s) => s.trim()).filter(Boolean);

if (ALLOWED_ORIGINS.length === 0) {
  // Fail-open fallback kept for compatibility: set the ALLOWED_ORIGINS function secret (comma-separated https origins).
  console.warn("admin-users: ALLOWED_ORIGINS is empty; CORS falls back to '*' and origin checks are skipped");
}

const db = createClient(SUPABASE_URL, SERVICE_KEY, { auth: { persistSession: false, autoRefreshToken: false } });

function corsHeaders(origin: string | null) {
  const allow = ALLOWED_ORIGINS.length === 0 ? "*" : (origin && ALLOWED_ORIGINS.includes(origin) ? origin : "");
  const h: Record<string, string> = {
    "Access-Control-Allow-Headers": "authorization, apikey, content-type",
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Access-Control-Max-Age": "600",
    "Vary": "Origin",
  };
  if (allow) h["Access-Control-Allow-Origin"] = allow;
  return h;
}

function json(req: Request, status: number, body: unknown) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders(req.headers.get("origin")), "Content-Type": "application/json", "Cache-Control": "no-store" },
  });
}

function decodeClaims(token: string): Record<string, unknown> {
  const part = token.split(".")[1] ?? "";
  const b64 = part.replace(/-/g, "+").replace(/_/g, "/").padEnd(Math.ceil(part.length / 4) * 4, "=");
  return JSON.parse(atob(b64));
}

function tempPassword(): string {
  const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789";
  const bytes = new Uint8Array(20);
  crypto.getRandomValues(bytes);
  let out = "";
  for (const b of bytes) out += alphabet[b % alphabet.length];
  return out + "-7";
}

const EMAIL_RE = /^[^\s@]{1,64}@[^\s@]{1,190}\.[^\s@]{2,}$/;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// Returns false (and logs) when the audit row could not be written; the caller reports it, never hides it.
async function audit(actor: string, action: string, target: string, detail: Record<string, unknown>): Promise<boolean> {
  const { error } = await db.from("audit_log").insert({ actor, action, table_name: "profiles", row_id: target, detail });
  if (error) { console.error("admin-users: audit insert failed", action, target, error.message); return false; }
  return true;
}

Deno.serve(async (req: Request) => {
  const origin = req.headers.get("origin");
  if (ALLOWED_ORIGINS.length > 0 && origin && !ALLOWED_ORIGINS.includes(origin)) {
    return new Response(JSON.stringify({ error: "origin not allowed" }), { status: 403, headers: { "Content-Type": "application/json" } });
  }
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: corsHeaders(origin) });
  if (req.method !== "POST") return json(req, 405, { error: "method not allowed" });

  // ---- authenticate ----
  const token = (req.headers.get("authorization") ?? "").replace(/^Bearer\s+/i, "");
  if (!token) return json(req, 401, { error: "unauthorized" });
  const { data: userData, error: userErr } = await db.auth.getUser(token);
  if (userErr || !userData.user) return json(req, 401, { error: "unauthorized" });
  let aal = "";
  try { aal = String(decodeClaims(token).aal ?? ""); } catch { return json(req, 401, { error: "unauthorized" }); }
  if (aal !== "aal2") return json(req, 403, { error: "two-step verification required" });

  const caller = userData.user;
  const { data: me } = await db.from("profiles").select("role, active, must_change_password").eq("id", caller.id).maybeSingle();
  if (!me || me.role !== "admin" || !me.active || me.must_change_password) return json(req, 403, { error: "forbidden" });

  // ---- parse ----
  const raw = await req.text();
  if (raw.length > 4096) return json(req, 413, { error: "payload too large" });
  let body: Record<string, unknown>;
  try { body = JSON.parse(raw); } catch { return json(req, 400, { error: "invalid json" }); }
  const action = String(body.action ?? "");

  try {
    if (action === "create") {
      const email = String(body.email ?? "").trim().toLowerCase();
      const fullName = String(body.full_name ?? "").trim().slice(0, 80);
      if (!EMAIL_RE.test(email)) return json(req, 400, { error: "invalid email" });
      if (!fullName) return json(req, 400, { error: "name required" });
      const password = tempPassword();
      const { data: created, error: cErr } = await db.auth.admin.createUser({
        email, password, email_confirm: true, user_metadata: { full_name: fullName },
      });
      if (cErr || !created.user) return json(req, 400, { error: cErr?.message?.includes("already") ? "email already registered" : "could not create user" });
      const { error: pErr } = await db.from("profiles").insert({
        id: created.user.id, email, full_name: fullName, role: "maintainer", created_by: caller.id,
      });
      if (pErr) {
        await db.auth.admin.deleteUser(created.user.id);
        return json(req, 500, { error: "could not create profile" });
      }
      const auditOk = await audit(caller.id, "ADMIN_CREATE_MAINTAINER", created.user.id, { email });
      return json(req, 200, { user: { id: created.user.id, email, full_name: fullName }, temporary_password: password, ...(auditOk ? {} : { audit_warning: true }) });
    }

    // remaining actions target an existing maintainer
    const targetId = String(body.user_id ?? "");
    if (!UUID_RE.test(targetId)) return json(req, 400, { error: "invalid user_id" });
    if (targetId === caller.id) return json(req, 400, { error: "cannot manage your own account here" });
    const { data: target } = await db.from("profiles").select("id, role, email").eq("id", targetId).maybeSingle();
    if (!target || target.role !== "maintainer") return json(req, 404, { error: "maintainer not found" });

    if (action === "set_active") {
      // `active` must be an explicit boolean: a missing field must never silently deactivate an account.
      if (typeof body.active !== "boolean") return json(req, 400, { error: "active must be true or false" });
      const active = body.active;
      const setBan = (on: boolean) => db.auth.admin.updateUserById(targetId, { ban_duration: on ? "876000h" : "none" });
      const setProfileActive = (a: boolean) => db.from("profiles").update({ active: a }).eq("id", targetId);

      if (!active) {
        // Deactivate: cut database access FIRST. private.is_staff() checks profiles.active on every request,
        // so existing sessions lose all write access immediately; the ban then stops token refresh / new sign-ins.
        const { error: pErr } = await setProfileActive(false);
        if (pErr) return json(req, 500, { error: "could not update profile" });
        const { error: uErr } = await setBan(true);
        if (uErr) {
          // Fail secure: the account stays deactivated in the database. Report the partial state so it is retried.
          await audit(caller.id, "ADMIN_DEACTIVATE_PARTIAL", targetId, { email: target.email });
          return json(req, 500, { error: "deactivated in database but sign-in block failed; retry", partial: true });
        }
      } else {
        // Activate: lift the ban first, then restore the profile; if that fails, re-ban so Auth and DB agree.
        const { error: uErr } = await setBan(false);
        if (uErr) return json(req, 500, { error: "could not update user" });
        const { error: pErr } = await setProfileActive(true);
        if (pErr) {
          await setBan(true);
          return json(req, 500, { error: "could not update profile" });
        }
      }
      const auditOk = await audit(caller.id, active ? "ADMIN_ACTIVATE" : "ADMIN_DEACTIVATE", targetId, { email: target.email });
      return json(req, 200, { ok: true, ...(auditOk ? {} : { audit_warning: true }) });
    }

    if (action === "reset_password") {
      const password = tempPassword();
      const { error: uErr } = await db.auth.admin.updateUserById(targetId, { password });
      if (uErr) return json(req, 500, { error: "could not reset password" });
      // ORDER MATTERS: the profiles trigger snapshots the CURRENT password hash when must_change_password is set,
      // so the password must already be the new temporary one before this update (that snapshot proves a later change).
      let pErr = (await db.from("profiles").update({ must_change_password: true, temp_password_hash: null }).eq("id", targetId)).error;
      if (pErr) pErr = (await db.from("profiles").update({ must_change_password: true, temp_password_hash: null }).eq("id", targetId)).error; // one retry
      if (pErr) {
        // The password has already changed in Auth; tell the admin plainly so they reset again rather than guess.
        await audit(caller.id, "ADMIN_RESET_PASSWORD_PARTIAL", targetId, { email: target.email });
        return json(req, 500, { error: "password was changed but the profile update failed; run reset_password again", partial: true });
      }
      const auditOk = await audit(caller.id, "ADMIN_RESET_PASSWORD", targetId, { email: target.email });
      return json(req, 200, { temporary_password: password, ...(auditOk ? {} : { audit_warning: true }) });
    }

    if (action === "reset_mfa") {
      const { data: f, error: lErr } = await db.auth.admin.mfa.listFactors({ userId: targetId });
      if (lErr) return json(req, 500, { error: "could not list factors" });
      let removed = 0;
      let failed = 0;
      for (const factor of f?.factors ?? []) {
        const { error: dErr } = await db.auth.admin.mfa.deleteFactor({ id: factor.id, userId: targetId });
        if (dErr) failed++; else removed++;
      }
      const auditOk = await audit(caller.id, "ADMIN_RESET_MFA", targetId, { email: target.email, removed, failed });
      // Never report success while a factor is still enrolled.
      if (failed > 0) return json(req, 500, { error: "some factors could not be removed; retry", removed, failed });
      return json(req, 200, { ok: true, removed, ...(auditOk ? {} : { audit_warning: true }) });
    }

    return json(req, 400, { error: "unknown action" });
  } catch (_e) {
    return json(req, 500, { error: "internal error" });
  }
});
