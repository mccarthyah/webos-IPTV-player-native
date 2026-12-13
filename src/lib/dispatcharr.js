/*
 * Dispatcharr API client.
 *
 * Auth: JWT via POST /api/accounts/token/  ->  { access, refresh }
 * - Access token expires; refresh with POST /api/accounts/token/refresh/ { refresh }
 *   (token refresh is attempted first; a full login is the fallback).
 *
 * End points used:
 *   GET  /api/channels/channels/   (no pagination params -> full array)
 *   GET  /api/channels/groups/
 *   GET  /api/channels/logos/?ids=1,2,3
 *   GET  /api/epg/grid/?start=&end= -> { data: [...] }  (or paginated)
 *   GET  /output/epg/<profile>     -> XMLTV text (public, profile-scoped)
 *   GET  /proxy/ts/stream/<uuid>   -> MPEG-TS live stream (no auth header, network-gated)
 */
(function (root) {
  'use strict';

  var STATE = root || globalThis;

  function normalizeBase(url) {
    return String(url || '').trim().replace(/\s+/g, '').replace(/\/+$/, '');
  }

  function decodeJwtPayload(token) {
    try {
      var parts = String(token).split('.');
      if (parts.length < 2) return null;
      var payload = parts[1].replace(/-/g, '+').replace(/_/g, '/');
      while (payload.length % 4) payload += '=';
      var json = decodeURIComponent(escape(atob(payload)));
      return JSON.parse(json);
    } catch (e) { return null; }
  }

  function expiryMs(token) {
    var p = decodeJwtPayload(token);
    if (!p || typeof p.exp !== 'number') return null;
    return p.exp * 1000;
  }

  function ApiError(message, status, body) {
    var err = new Error(message);
    err.name = 'ApiError';
    err.status = status;
    err.body = body;
    return err;
  }

  function errorMessageFromBody(body, fallback) {
    if (!body) return fallback;
    if (typeof body === 'string') {
      var t = body.trim();
      if (t.length < 300) return t;
      return fallback;
    }
    if (typeof body === 'object') {
      if (typeof body.detail === 'string') return body.detail;
      if (typeof body.error === 'string') return body.error;
      if (Array.isArray(body.detail) && body.detail.length) return String(body.detail[0]);
      // SimpleJWT errors: {"detail":"..."}
      try {
        var s = JSON.stringify(body);
        if (s.length < 240) return s;
      } catch (e) { /* ignore */ }
    }
    return fallback;
  }

  function DispatcharrClient(settings, store) {
    this.settings = settings;
    this.base = normalizeBase(settings.serverUrl);
    this.store = store || (root && root.WebosIptvSettings);
    this.access = null;
    this.refresh = null;
    this.exp = null;
    this._restored = false;
  }

  /* ---------------- token handling ---------------- */

  DispatcharrClient.prototype._persistToken = function () {
    if (this.store) {
      this.store.saveToken({ access: this.access, refresh: this.refresh, exp: this.exp });
    }
  };

  DispatcharrClient.prototype._restoreToken = function () {
    if (this._restored) return;
    this._restored = true;
    if (!this.store) return;
    var saved = this.store.loadToken();
    if (saved && saved.access) {
      this.access = saved.access;
      this.refresh = saved.refresh || null;
      this.exp = saved.exp || expiryMs(saved.access);
    }
  };

  DispatcharrClient.prototype.clearToken = function () {
    this.access = null;
    this.refresh = null;
    this.exp = null;
    this._restoreToken = function () {};
    if (this.store) this.store.clearToken();
  };

  DispatcharrClient.prototype.login = async function () {
    if (!this.base) throw ApiError('Server URL is not configured.', 0, null);
    if (!this.settings.username) throw ApiError('Username is not configured.', 0, null);
    var resp;
    try {
      resp = await fetch(this.base + '/api/accounts/token/', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: this.settings.username, password: this.settings.password || '' })
      });
    } catch (e) {
      throw ApiError('Cannot reach the Dispatcharr server at ' + this.base + '. ' + (e && e.message ? e.message : ''), 0, null);
    }
    var body = await readBody(resp);
    if (!resp.ok) {
      throw ApiError(errorMessageFromBody(body, 'Login failed (HTTP ' + resp.status + ')'), resp.status, body);
    }
    var data = body && typeof body === 'object' ? body : {};
    if (!data.access) throw ApiError('Login response did not contain an access token.', resp.status, body);
    this.access = data.access;
    this.refresh = data.refresh || this.refresh;
    this.exp = expiryMs(data.access);
    this._persistToken();
    return data.access;
  };

  DispatcharrClient.prototype.refreshToken = async function () {
    if (!this.refresh) return false;
    var resp;
    try {
      resp = await fetch(this.base + '/api/accounts/token/refresh/', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ refresh: this.refresh })
      });
    } catch (e) { return false; }
    var body = await readBody(resp);
    if (!resp.ok) return false;
    var data = body && typeof body === 'object' ? body : {};
    if (!data.access) return false;
    this.access = data.access;
    this.exp = expiryMs(data.access);
    this._persistToken();
    return true;
  };

  DispatcharrClient.prototype.ensureToken = async function () {
    this._restoreToken();
    var nearExpiry = !this.exp || this.exp - Date.now() < 60000;
    if (this.access && !nearExpiry) return this.access;
    if (this.refresh) {
      var ok = await this.refreshToken();
      if (ok) return this.access;
    }
    this.clearToken();
    return await this.login();
  };

  /* ---------------- fetch helpers ---------------- */

  async function readBody(resp) {
    var text = await resp.text();
    if (!text) return null;
    try { return JSON.parse(text); } catch (e) { return text; }
  }

  /**
   * JSON fetch with auth. Retried once after token refresh on 401.
   */
  DispatcharrClient.prototype._apiFetch = async function (path, options) {
    options = options || {};
    var attempt = 0;
    var lastError = null;
    while (attempt < 2) {
      attempt++;
      var token = await this.ensureToken();
      var headers = Object.assign({
        'Authorization': 'Bearer ' + token,
        'Accept': 'application/json'
      }, options.headers || {});
      var resp;
      try {
        resp = await fetch(this.base + path, {
          method: options.method || 'GET',
          headers: headers,
          body: options.body || undefined
        });
      } catch (e) {
        throw ApiError('Cannot reach the Dispatcharr server at ' + this.base + '. ' + (e && e.message ? e.message : ''), 0, null);
      }
      var body = await readBody(resp);
      if (resp.status === 401 && attempt === 1) {
        // Token rejected: refresh/login once, then retry.
        this.clearToken();
        await this.ensureToken();
        lastError = ApiError('Session expired.', 401, body);
        continue;
      }
      if (!resp.ok) {
        throw ApiError(errorMessageFromBody(body, 'Request failed (HTTP ' + resp.status + ')'), resp.status, body);
      }
      return body;
    }
    throw lastError || ApiError('Authentication failed.', 401, null);
  };

  function normalizeList(body) {
    if (Array.isArray(body)) return body;
    if (body && Array.isArray(body.results)) return body.results;
    if (body && Array.isArray(body.data)) return body.data;
    return null;
  }

  /* ---------------- endpoints ---------------- */

  DispatcharrClient.prototype.listChannels = async function () {
    var body = await this._apiFetch('/api/channels/channels/');
    var list = normalizeList(body);
    if (!list) throw ApiError("Unexpected channel list response from Dispatcharr.", 0, body);
    return list;
  };

  DispatcharrClient.prototype.listGroups = async function () {
    try {
      var body = await this._apiFetch('/api/channels/groups/');
      var list = normalizeList(body);
      if (Array.isArray(list)) return list;
    } catch (e) { /* groups are best-effort */ }
    return [];
  };

  /** GET logo entries for the given numeric ids (single request). */
  DispatcharrClient.prototype.listLogos = async function (ids) {
    ids = (ids || []).filter(function (id) { return id != null && !isNaN(Number(id)); });
    if (!ids.length) return [];
    var body = await this._apiFetch('/api/channels/logos/?ids=' + ids.join(','));
    var list = normalizeList(body);
    return Array.isArray(list) ? list : [];
  };

  /**
   * GET EPG grid programs overlapping [startMs, endMs].
   * Returns normalized programs.
   */
  DispatcharrClient.prototype.getGrid = async function (startMs, endMs) {
    var startIso = new Date(startMs).toISOString().replace(/\.\d{3}Z$/, 'Z');
    var endIso = new Date(endMs).toISOString().replace(/\.\d{3}Z$/, 'Z');
    var body = await this._apiFetch('/api/epg/grid/?start=' + encodeURIComponent(startIso) + '&end=' + encodeURIComponent(endIso));
    var list = normalizeList(body);
    if (!list) throw ApiError('Unexpected EPG grid response from Dispatcharr.', 0, body);
    return list;
  };

  /** GET a public XMLTV EPG profile (no Authorization header). */
  DispatcharrClient.prototype.fetchXmlTv = async function (profile, days) {
    var base = this.base;
    var url = base + '/output/epg/' + encodeURIComponent(profile);
    if (days) url += '?days=' + encodeURIComponent(String(days));
    var resp;
    try {
      resp = await fetch(url, { method: 'GET', headers: { 'Accept': 'application/xml, text/xml, text/plain' } });
    } catch (e) {
      throw ApiError('Cannot reach the Dispatcharr server at ' + base + '. ' + (e && e.message ? e.message : ''), 0, null);
    }
    if (!resp.ok) {
      var t = await resp.text();
      throw ApiError(errorMessageFromBody(t, 'EPG fetch failed (HTTP ' + resp.status + ')'), resp.status, t);
    }
    return await resp.text();
  };

  /**
   * The stream URL for a channel. Mirrors the Dispatcharr live-stream proxy.
   * No auth header is sent (it is a plain video source) and it is gated by
   * Dispatcharr's network-access settings.
   */
  DispatcharrClient.prototype.streamUrl = function (channel) {
    if (!channel || !channel.uuid) return null;
    return this.base + '/proxy/ts/stream/' + encodeURIComponent(channel.uuid);
  };

  /** Absolute URL for a channel logo (may 404 if the server does not allow it). */
  DispatcharrClient.prototype.logoUrlFor = function (logoId) {
    if (logoId == null || isNaN(Number(logoId))) return null;
    return this.base + '/api/channels/logos/' + Number(logoId) + '/cache';
  };

  root.DispatcharrClient = DispatcharrClient;
  root.DispatcharrError = ApiError;
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = { DispatcharrClient: DispatcharrClient, ApiError: ApiError, normalizeList: normalizeList };
  }
})(typeof self !== 'undefined' ? self : globalThis);
