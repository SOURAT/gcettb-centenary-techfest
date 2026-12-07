/* Minimal Supabase client (Auth + TOTP 2FA + PostgREST + Storage + Edge Function).
 * Plain fetch, no third-party dependency. Tokens live in memory and in
 * sessionStorage only (cleared when the tab closes). */
(function () {
  "use strict";
  var C = window.TF_CONFIG;
  var KEY = "tf_session_v1";
  var AUTH = C.SUPABASE_URL + "/auth/v1";
  var REST = C.SUPABASE_URL + "/rest/v1";
  var session = null;
  var refreshing = null;

  function ApiError(message, status, code) {
    this.name = "ApiError"; this.message = message; this.status = status || 0; this.code = code || "";
  }
  ApiError.prototype = Object.create(Error.prototype);

  function claims(token) {
    try {
      var p = String(token || "").split(".")[1] || "";
      p = p.replace(/-/g, "+").replace(/_/g, "/");
      while (p.length % 4) p += "=";
      return JSON.parse(atob(p));
    } catch (e) { return {}; }
  }

  function persist(s) {
    session = s;
    try { sessionStorage.setItem(KEY, JSON.stringify(s)); } catch (e) {}
  }
  function clear() {
    session = null; refreshing = null;
    try { sessionStorage.removeItem(KEY); } catch (e) {}
  }
  function restore() {
    try {
      var raw = sessionStorage.getItem(KEY);
      if (!raw) return false;
      var s = JSON.parse(raw);
      if (!s || !s.access_token || !s.refresh_token) return false;
      session = s; return true;
    } catch (e) { return false; }
  }
  function fromTokenResponse(d) {
    if (!d || !d.access_token) throw new ApiError("Unexpected response", 0);
    persist({
      access_token: d.access_token,
      refresh_token: d.refresh_token,
      expires_at: d.expires_at || (Math.floor(Date.now() / 1000) + (d.expires_in || 3600))
    });
  }

  /* ---- Retry policy: exponential backoff with FULL jitter, Retry-After honoured -------------------
   * delay = random(0, min(cap, base * 2^attempt)); if the server sent Retry-After it is used as a floor
   * (bounded by cap). What is retried:
   *   429                      any method (the request was rejected before it was processed)
   *   network error, 502-504   only requests that are safe to repeat: GET/HEAD, or o.idempotent === true
   * Never retried: other 4xx, anything aborted by the caller. Writes (POST/PATCH/DELETE) are never
   * repeated after an ambiguous failure, so a lost response can never double-apply a change. */
  var RETRY = { attempts: 4, baseMs: 400, capMs: 8000 };
  var sleepImpl = function (ms) { return new Promise(function (r) { setTimeout(r, ms); }); };
  var randomImpl = function () { return Math.random(); };

  function backoffDelay(attempt, retryAfterMs) {
    var exp = Math.min(RETRY.capMs, RETRY.baseMs * Math.pow(2, attempt));
    var d = Math.floor(randomImpl() * exp);
    if (retryAfterMs != null && isFinite(retryAfterMs)) d = Math.max(d, Math.min(retryAfterMs, RETRY.capMs));
    return d;
  }
  function parseRetryAfter(h) {
    if (h == null || h === "") return null;
    var n = Number(h);
    if (isFinite(n)) return Math.max(0, n * 1000);
    var t = Date.parse(h);
    return isNaN(t) ? null : Math.max(0, t - Date.now());
  }
  function abortedError() { return new ApiError("Cancelled", 0, "aborted"); }
  function waitAbortable(ms, signal) {
    if (signal && signal.aborted) return Promise.reject(abortedError());
    return new Promise(function (resolve, reject) {
      var done = false;
      function onAbort() { if (done) return; done = true; reject(abortedError()); }
      if (signal && signal.addEventListener) signal.addEventListener("abort", onAbort, { once: true });
      sleepImpl(ms).then(function () {
        if (done) return; done = true;
        if (signal && signal.removeEventListener) signal.removeEventListener("abort", onAbort);
        resolve();
      });
    });
  }

  function toApiError(res, text, data) {
    var msg = (data && (data.msg || data.message || data.error_description || data.error)) || ("Request failed (" + res.status + ")");
    var err = new ApiError(String(msg), res.status, (data && (data.error_code || data.code)) || "");
    err.retryAfterMs = parseRetryAfter(res.headers && res.headers.get ? res.headers.get("retry-after") : null);
    return err;
  }
  function parseBody(text) {
    if (!text) return null;
    try { return JSON.parse(text); } catch (e) { return text; }
  }

  /* One attempt over fetch. */
  async function sendFetch(url, method, headers, body, signal) {
    var res;
    try {
      res = await fetch(url, { method: method, headers: headers, body: body, cache: "no-store", credentials: "omit", signal: signal });
    } catch (e) {
      if (signal && signal.aborted) throw abortedError();
      throw new ApiError("Network error", 0, "network");
    }
    var text = await res.text(), data = parseBody(text);
    if (!res.ok) throw toApiError(res, text, data);
    return data;
  }

  /* One attempt over XMLHttpRequest (fetch has no upload progress). Only used when the caller wants progress. */
  function sendXhr(url, method, headers, body, signal, onProgress) {
    return new Promise(function (resolve, reject) {
      var xhr = new XMLHttpRequest();
      var settled = false;
      function finish(fn, v) { if (settled) return; settled = true; if (signal && signal.removeEventListener) signal.removeEventListener("abort", onAbort); fn(v); }
      function onAbort() { try { xhr.abort(); } catch (e) {} finish(reject, abortedError()); }
      if (signal) {
        if (signal.aborted) { reject(abortedError()); return; }
        if (signal.addEventListener) signal.addEventListener("abort", onAbort, { once: true });
      }
      xhr.open(method, url, true);
      Object.keys(headers).forEach(function (k) { xhr.setRequestHeader(k, headers[k]); });
      if (xhr.upload) {
        xhr.upload.onprogress = function (ev) {
          if (onProgress && ev && ev.lengthComputable) { try { onProgress(ev.loaded, ev.total); } catch (e) {} }
        };
      }
      xhr.onerror = function () { finish(reject, new ApiError("Network error", 0, "network")); };
      xhr.ontimeout = function () { finish(reject, new ApiError("Network error", 0, "network")); };
      xhr.onabort = function () { finish(reject, abortedError()); };
      xhr.onload = function () {
        var text = xhr.responseText || "", data = parseBody(text);
        var res = { status: xhr.status, headers: { get: function (n) { return xhr.getResponseHeader(n); } } };
        if (xhr.status >= 200 && xhr.status < 300) finish(resolve, data);
        else finish(reject, toApiError(res, text, data));
      };
      xhr.send(body);
    });
  }

  async function http(url, o) {
    o = o || {};
    var method = String(o.method || "GET").toUpperCase();
    var headers = Object.assign({ apikey: C.SUPABASE_KEY }, o.headers || {});
    if (o.token) headers.Authorization = "Bearer " + o.token;
    var body = o.body;
    if (body !== undefined && !(typeof Blob !== "undefined" && body instanceof Blob)) {
      headers["Content-Type"] = "application/json";
      body = JSON.stringify(body);
    }
    var safeToRepeat = o.idempotent === true || method === "GET" || method === "HEAD";
    var useXhr = typeof o.onProgress === "function" && typeof XMLHttpRequest !== "undefined";
    var attempt = 0;
    for (;;) {
      if (o.signal && o.signal.aborted) throw abortedError();
      try {
        return useXhr
          ? await sendXhr(url, method, headers, body, o.signal, o.onProgress)
          : await sendFetch(url, method, headers, body, o.signal);
      } catch (e) {
        var retryable = e.status === 429 || (safeToRepeat && (e.code === "network" || e.status === 502 || e.status === 503 || e.status === 504));
        if (!retryable || e.code === "aborted" || attempt + 1 >= (o.attempts || RETRY.attempts)) throw e;
        await waitAbortable(backoffDelay(attempt, e.retryAfterMs), o.signal);
        if (o.onRetry) { try { o.onRetry(attempt + 1, e); } catch (e2) {} }
        attempt++;
      }
    }
  }

  async function refresh() {
    if (refreshing) return refreshing;
    var rt = session && session.refresh_token;
    if (!rt) throw new ApiError("Not signed in", 401);
    refreshing = (async function () {
      try {
        var d = await http(AUTH + "/token?grant_type=refresh_token", { method: "POST", body: { refresh_token: rt } });
        fromTokenResponse(d);
      } catch (e) {
        if (e.status >= 400 && e.status < 500) clear();
        throw e;
      } finally { refreshing = null; }
    })();
    return refreshing;
  }
  async function accessToken() {
    if (!session) return null;
    if (session.expires_at - Date.now() / 1000 < 60) await refresh();
    return session ? session.access_token : null;
  }
  async function authed(url, o) {
    o = Object.assign({}, o || {});
    var t = await accessToken();
    if (!t) throw new ApiError("Not signed in", 401);
    o.token = t;
    try { return await http(url, o); }
    catch (e) {
      if (e.status === 401 && session) { await refresh(); o.token = session.access_token; return http(url, o); }
      throw e;
    }
  }

  var auth = {
    restore: restore,
    clear: clear,
    hasSession: function () { return !!session; },
    claims: function () { return session ? claims(session.access_token) : {}; },
    ensureFresh: async function () { await accessToken(); },
    signIn: async function (email, password) {
      clear();
      var d = await http(AUTH + "/token?grant_type=password", { method: "POST", body: { email: email, password: password } });
      fromTokenResponse(d);
    },
    signOut: async function () {
      var t = session && session.access_token;
      if (t) { try { await http(AUTH + "/logout?scope=local", { method: "POST", token: t }); } catch (e) {} }
      clear();
    },
    mfaStatus: async function () {
      var u = await authed(AUTH + "/user");
      var f = (u.factors || []).filter(function (x) { return x.factor_type === "totp"; });
      return {
        verified: f.filter(function (x) { return x.status === "verified"; }),
        unverified: f.filter(function (x) { return x.status !== "verified"; })
      };
    },
    mfaEnroll: async function () {
      var st = await auth.mfaStatus();
      if (st.verified.length) throw new ApiError("Two-step verification is already set up", 400);
      for (var i = 0; i < st.unverified.length; i++) {
        try { await authed(AUTH + "/factors/" + st.unverified[i].id, { method: "DELETE" }); } catch (e) {}
      }
      var d = await authed(AUTH + "/factors", {
        method: "POST",
        body: { factor_type: "totp", friendly_name: "Authenticator " + Date.now().toString(36), issuer: C.MFA_ISSUER }
      });
      return { factorId: d.id, qr: d.totp.qr_code, uri: d.totp.uri, secret: d.totp.secret };
    },
    mfaVerify: async function (factorId, code) {
      var ch = await authed(AUTH + "/factors/" + encodeURIComponent(factorId) + "/challenge", { method: "POST", body: {} });
      var d = await authed(AUTH + "/factors/" + encodeURIComponent(factorId) + "/verify", {
        method: "POST", body: { challenge_id: ch.id, code: String(code) }
      });
      fromTokenResponse(d);
    },
    updatePassword: function (password) { return authed(AUTH + "/user", { method: "PUT", body: { password: password } }); },
    completePasswordChange: function () { return authed(REST + "/rpc/complete_password_change", { method: "POST", body: {} }); },
    profile: async function () {
      var uid = claims(session && session.access_token).sub;
      if (!uid) return null;
      var rows = await authed(REST + "/profiles?select=id,email,full_name,role,active,must_change_password&id=eq." + encodeURIComponent(uid));
      return rows && rows[0] ? rows[0] : null;
    }
  };

  /* PostgREST. opts.auth === false -> anonymous (public published content). */
  async function rest(method, table, opts) {
    opts = opts || {};
    var url = REST + "/" + table + (opts.query ? "?" + opts.query : "");
    var headers = Object.assign({}, opts.headers || {});
    if (opts.prefer) headers.Prefer = opts.prefer;
    var o = { method: method, headers: headers, body: opts.body, signal: opts.signal };
    if (opts.auth === false) return http(url, o);
    return authed(url, o);
  }

  /* Storage uploads are safe to repeat: every object has a fresh UUID path and x-upsert is false, so a
   * repeat can never overwrite anything. If a retry hits "already exists", an earlier attempt whose
   * response was lost actually stored the file -> treat as success. */
  function isDuplicate(e) {
    return e && (e.status === 409 || (e.status === 400 && /already exists|duplicate/i.test(String(e.message || ""))));
  }

  var storage = {
    publicBase: C.SUPABASE_URL + "/storage/v1/object/public/" + C.MEDIA_BUCKET + "/",
    publicUrl: function (path) { return storage.publicBase + path; },
    pathFromUrl: function (url) {
      url = String(url || "");
      return url.indexOf(storage.publicBase) === 0 ? url.slice(storage.publicBase.length) : "";
    },
    /* opts: { onProgress(loadedBytes, totalBytes), signal (AbortSignal) } */
    upload: async function (path, blob, opts) {
      opts = opts || {};
      var retried = false;
      try {
        await authed(C.SUPABASE_URL + "/storage/v1/object/" + C.MEDIA_BUCKET + "/" + path, {
          method: "POST",
          headers: { "Content-Type": blob.type, "x-upsert": "false", "cache-control": "max-age=31536000" },
          body: blob,
          idempotent: true,
          signal: opts.signal,
          onProgress: opts.onProgress,
          onRetry: function () { retried = true; }
        });
      } catch (e) {
        if (!(retried && isDuplicate(e))) throw e;
      }
      return storage.publicUrl(path);
    },
    remove: function (paths) {
      if (!paths.length) return Promise.resolve();
      return authed(C.SUPABASE_URL + "/storage/v1/object/" + C.MEDIA_BUCKET, { method: "DELETE", body: { prefixes: paths } });
    }
  };

  function adminUsers(action, payload) {
    return authed(C.SUPABASE_URL + "/functions/v1/" + C.ADMIN_FUNCTION, {
      method: "POST", body: Object.assign({ action: action }, payload || {})
    });
  }

  window.TF = {
    ApiError: ApiError, auth: auth, rest: rest, storage: storage, adminUsers: adminUsers,
    /* test seams (deterministic backoff); not used by the app */
    _retry: { config: RETRY, backoffDelay: backoffDelay, parseRetryAfter: parseRetryAfter,
      setSleep: function (f) { sleepImpl = f; }, setRandom: function (f) { randomImpl = f; } }
  };
})();
