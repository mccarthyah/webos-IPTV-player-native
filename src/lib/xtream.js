/*
 * Xtream Codes (XC) client — for Dispatcharr's Xtream-style endpoints.
 *
 *   Channels:  GET /player_api.php?username=&password=&action=get_live_streams
 *   Categories: GET /player_api.php?username=&password=&action=get_live_categories
 *   EPG:       GET /xmltv.php?username=&password=
 *   Stream URL: <base>/live/<username>/<password>/<stream_id>.ts
 *
 * Same normalized channel shape as the Dispatcharr client, so the rest of
 * the app (grid, guide, player) works unchanged across sources.
 *
 * UMD: browser (global XtremeClient) and Node (module.exports).
 */
(function (root, factory) {
  var api = factory();
  if (typeof module !== 'undefined' && module.exports) { module.exports = api; }
  if (typeof root !== 'undefined') { root.XtremeClient = api; }
})(typeof self !== 'undefined' ? self : globalThis, function () {
  'use strict';

  function normalizeBase(url) { return String(url || '').trim().replace(/\s+/g, '').replace(/\/+$/, ''); }
  function q(s) { return encodeURIComponent(String(s == null ? '' : s)); }

  function buildUrl(base, path, params) {
    var url = normalizeBase(base) + path + '?';
    if (!params) return url;
    var parts = [];
    Object.keys(params).forEach(function (k) { parts.push(k + '=' + q(params[k])); });
    return url + parts.join('&');
  }

  function buildStreamUrl(base, username, password, streamId) {
    return normalizeBase(base) + '/live/' + q(username) + '/' + q(password) + '/' + q(streamId) + '.ts';
  }

  function toNum(v) {
    var n = Number(v);
    return isFinite(n) ? n : null;
  }

  function normalizeStream(raw) {
    raw = raw || {};
    var num = toNum(raw.num != null ? raw.num : raw.channel_number);
    var name = raw.name ? String(raw.name) : 'Channel';
    var epgId = raw.epg_channel_id != null ? String(raw.epg_channel_id) : null;
    var streamId = raw.stream_id != null ? raw.stream_id : null;
    return {
      id: streamId,
      stream_id: streamId,
      name: name,
      effective_name: name,
      channel_number: num,
      effective_channel_number: num,
      channel_group_id: raw.category_id != null ? String(raw.category_id) : null,
      groupId: raw.category_id != null ? String(raw.category_id) : null,
      logo_id: null,
      effective_logo_id: null,
      tvg_id: epgId,
      effective_tvg_id: epgId,
      logoUrl: raw.stream_icon ? String(raw.stream_icon) : null,
      hidden_from_output: false,
      is_radio: false,
      raw: raw
    };
  }

  function normalizeCategory(raw) {
    raw = raw || {};
    var id = raw.category_id != null ? String(raw.category_id) : (raw.id != null ? String(raw.id) : null);
    var name = raw.category_name ? String(raw.category_name) : (raw.name ? String(raw.name) : null);
    if (id == null) return null;
    return { id: id, name: name || ('Category ' + id) };
  }

  function XtremeClient(settings, store) {
    this.settings = settings || {};
    this.base = normalizeBase(this.settings.serverUrl);
    this.store = store || null;
  }

  XtremeClient.prototype.ensureToken = async function () { return null; };

  XtremeClient.prototype.clearToken = function () {};

  XtremeClient.prototype.streamUrl = function (channel) {
    if (!channel) return null;
    var id = channel.stream_id != null ? channel.stream_id : channel.id;
    if (id == null) return null;
    return buildStreamUrl(this.base, this.settings.username, this.settings.password, id);
  };

  XtremeClient.prototype.logoUrlFor = function () { return null; };

  async function fetchJson(url) {
    var resp = await fetch(url, { method: 'GET', headers: { 'Accept': 'application/json' } });
    var text = await resp.text();
    if (!resp.ok) throw new Error('HTTP ' + resp.status + ' from ' + url.split('?')[0]);
    try { return JSON.parse(text); } catch (e) { return null; }
  }

  XtremeClient.prototype.listChannels = async function () {
    var url = buildUrl(this.base, '/player_api.php', {
      username: this.settings.username,
      password: this.settings.password,
      action: 'get_live_streams'
    });
    var body = await fetchJson(url);
    if (!Array.isArray(body)) throw new Error('Unexpected XTREME stream list response.');
    return body.filter(function (c) { return c && typeof c === 'object'; }).map(normalizeStream);
  };

  XtremeClient.prototype.listGroups = async function () {
    var url = buildUrl(this.base, '/player_api.php', {
      username: this.settings.username,
      password: this.settings.password,
      action: 'get_live_categories'
    });
    var body;
    try { body = await fetchJson(url); } catch (e) { return []; }
    if (!Array.isArray(body)) return [];
    var out = [];
    body.forEach(function (c) {
      var g = normalizeCategory(c);
      if (g) out.push(g);
    });
    return out;
  };

  XtremeClient.prototype.fetchXmlTv = async function () {
    var url = buildUrl(this.base, '/xmltv.php', {
      username: this.settings.username,
      password: this.settings.password
    });
    var resp = await fetch(url, { method: 'GET', headers: { 'Accept': 'application/xml, text/xml, text/plain' } });
    if (!resp.ok) throw new Error('EPG fetch failed (HTTP ' + resp.status + ')');
    return await resp.text();
  };

  XtremeClient.prototype.getGrid = async function () {
    throw new Error('XTREME mode uses XMLTV EPG.');
  };

  // pure helpers (also used by tests)
  XtremeClient.buildUrl = buildUrl;
  XtremeClient.buildStreamUrl = buildStreamUrl;
  XtremeClient.normalizeStream = normalizeStream;
  XtremeClient.normalizeCategory = normalizeCategory;

  return XtremeClient;
});
