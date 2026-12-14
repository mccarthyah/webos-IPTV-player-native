/*
 * Native settings persistence (AsyncStorage + memory fallback).
 * Same shape + normalization rules as the web app's settings module; the
 * storage backend is async because AsyncStorage is async.
 * UMD: browser/node (memory) + RN (AsyncStorage injected).
 */
(function (root, factory) {
  var api = factory();
  if (typeof module !== 'undefined' && module.exports) { module.exports = api; }
  if (typeof root !== 'undefined') { root.WebosIptvSettingsNative = api; }
})(typeof self !== 'undefined' ? self : globalThis, function () {
  'use strict';

  var SETTINGS_KEY = 'webos-iptv.native.settings.v1';
  var TOKEN_KEY = 'webos-iptv.native.token.v1';

  var DEFAULTS = {
    playlistSource: 'api',   // 'api' | 'xtreme' | 'm3u'
    serverUrl: '',
    username: '',
    password: '',
    playlistUrl: '',
    epgUrl: '',
    epgSource: 'api',        // 'api' | 'xmltv' (only used by the Dispatcharr API source)
    epgProfile: '',
    gridPrevHours: 1,
    gridDays: 1,
    refreshSeconds: 300
  };

  var _memory = null;

  function memoryBackend() {
    if (!_memory) {
      _memory = { data: {} };
      _memory.getItem = function (k) { return Object.prototype.hasOwnProperty.call(_memory.data, k) ? _memory.data[k] : null; };
      _memory.setItem = function (k, v) { _memory.data[k] = String(v); };
      _memory.removeItem = function (k) { delete _memory.data[k]; };
      _memory.clear = function () { _memory.data = {}; };
    }
    return _memory;
  }

  function backend(storage) {
    if (storage) return storage;
    return memoryBackend();
  }

  function defaults() { return JSON.parse(JSON.stringify(DEFAULTS)); }

  function normalize(raw) {
    var out = defaults();
    if (!raw || typeof raw !== 'object') return out;
    var src = raw;
    out.playlistSource = ['api', 'xtreme', 'm3u'].indexOf(src.playlistSource) >= 0 ? src.playlistSource : 'api';
    out.serverUrl = String(src.serverUrl || '').trim().replace(/\s+/g, '').replace(/\/+$/, '');
    out.username = String(src.username || '').trim();
    out.password = String(src.password || '');
    out.playlistUrl = String(src.playlistUrl || '').trim().replace(/\s+/g, '');
    out.epgUrl = String(src.epgUrl || '').trim().replace(/\s+/g, '');
    out.epgSource = (src.epgSource === 'xmltv') ? 'xmltv' : 'api';
    out.epgProfile = String(src.epgProfile || '').trim();
    var prev = Number(src.gridPrevHours);
    out.gridPrevHours = isFinite(prev) && prev >= 0 ? Math.min(prev, 24) : 1;
    var days = Number(src.gridDays);
    out.gridDays = isFinite(days) && days > 0 ? Math.min(Math.round(days), 7) : 1;
    var refresh = Number(src.refreshSeconds);
    out.refreshSeconds = isFinite(refresh) ? Math.max(30, Math.min(refresh, 3600)) : 300;
    return out;
  }

  function isConfigured(s) {
    if (!s) return false;
    var source = s.playlistSource || 'api';
    if (source === 'xtreme') return !!(s.serverUrl && /^https?:\/\//.test(s.serverUrl) && s.username && s.password);
    if (source === 'm3u') return /^https?:\/\//i.test(playlistUrl(s));
    return !!(s.serverUrl && /^https?:\/\//i.test(s.serverUrl) && s.username && s.password && (s.epgSource !== 'xmltv' || s.epgProfile));
  }

  function playlistUrl(s) {
    var explicit = String((s && s.playlistUrl) || '').trim();
    if (explicit) return explicit;
    var base = String((s && s.serverUrl) || '').trim().replace(/\/+$/, '');
    return base ? base + '/output/m3u' : '';
  }

  function origin(url) { var m = String(url || '').match(/^(https?:\/\/[^\/]+)/i); return m ? m[1] : ''; }

  function epgUrl(s) {
    var explicit = String((s && s.epgUrl) || '').trim();
    if (explicit) return explicit;
    return origin(playlistUrl(s)) + '/output/epg';
  }

  function fromLaunchParams(params) {
    var raw = params && params.iptvSetup;
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
    return normalize(raw);
  }

  async function load(storage) {
    try {
      var raw = await backend(storage).getItem(SETTINGS_KEY);
      if (!raw) return defaults();
      return normalize(JSON.parse(raw));
    } catch (e) { return defaults(); }
  }

  async function save(settings, storage) {
    var s = normalize(settings);
    try { await backend(storage).setItem(SETTINGS_KEY, JSON.stringify(s)); } catch (e) {}
    return s;
  }

  async function loadToken(storage) {
    try {
      var raw = await backend(storage).getItem(TOKEN_KEY);
      if (!raw) return null;
      var token = JSON.parse(raw);
      return token && token.access ? { access: token.access, refresh: token.refresh || null, exp: typeof token.exp === 'number' ? token.exp : null } : null;
    } catch (e) { return null; }
  }

  async function saveToken(token, storage) {
    try {
      if (!token) { await backend(storage).removeItem(TOKEN_KEY); return; }
      await backend(storage).setItem(TOKEN_KEY, JSON.stringify(token));
    } catch (e) {}
  }

  async function clear(storage) {
    try { await backend(storage).removeItem(SETTINGS_KEY); } catch (e) {}
    try { await backend(storage).removeItem(TOKEN_KEY); } catch (e) {}
    return defaults();
  }

  return {
    DEFAULTS: DEFAULTS,
    SETTINGS_KEY: SETTINGS_KEY,
    TOKEN_KEY: TOKEN_KEY,
    defaults: defaults,
    normalize: normalize,
    isConfigured: isConfigured,
    fromLaunchParams: fromLaunchParams,
    playlistUrl: playlistUrl,
    epgUrl: epgUrl,
    load: load,
    save: save,
    loadToken: loadToken,
    saveToken: saveToken,
    clear: clear
  };
});
