/*
 * M3U playlist client — pulls channels straight from an M3U playlist
 * (e.g. Dispatcharr's /output/m3u) and EPG from the playlist's advertised
 * (or explicit) XMLTV URL.
 *
 * Same normalized channel shape as the other sources, so the rest of the
 * app works unchanged. Stream URLs are used exactly as the playlist writes
 * them (relative URLs are resolved against the playlist URL).
 *
 * UMD: browser (global M3uClient) + Node (module.exports).
 */
(function (root, factory) {
  var playlist = (typeof module !== 'undefined' && module.exports)
    ? require('./playlist.js')
    : root.WebosIptvPlaylist;
  var api = factory(playlist);
  if (typeof module !== 'undefined' && module.exports) { module.exports = api; }
  if (typeof root !== 'undefined') { root.M3uClient = api; }
})(typeof self !== 'undefined' ? self : globalThis, function (playlist) {
  'use strict';

  function normalizeBase(url) { return String(url || '').trim().replace(/\s+/g, '').replace(/\/+$/, ''); }

  function M3uClient(settings, store) {
    this.settings = settings || {};
    this.base = normalizeBase(this.settings.serverUrl);
    this.store = store || null;
  }

  /** Playlist URL: explicit setting, else derived from serverUrl. */
  M3uClient.prototype.playlistUrl = function () {
    var explicit = String(this.settings.playlistUrl || '').trim();
    if (explicit) return explicit;
    if (this.base) return this.base + '/output/m3u';
    return '';
  };

  /** EPG URL: explicit setting, else the playlist's advertised x-tvg-url, else same origin + /output/epg. */
  M3uClient.prototype.epgUrl = function (playlistText) {
    var explicit = String(this.settings.epgUrl || '').trim();
    if (explicit) return playlist.resolveUrl(this.playlistUrl(), explicit);
    var playlistUrl = this.playlistUrl();
    if (playlistText) {
      var advertised = playlist.extractEpgUrl(playlistText);
      if (advertised) return playlist.resolveUrl(playlistUrl, advertised);
    }
    var origin = playlist.originOf(playlistUrl);
    if (origin) return origin + '/output/epg';
    return '';
  };

  M3uClient.prototype.ensureToken = async function () { return null; };

  M3uClient.prototype.clearToken = function () {};

  M3uClient.prototype.listChannels = async function () {
    var url = this.playlistUrl();
    if (!url) throw new Error('Playlist URL is not configured.');
    var resp = await fetch(url, { method: 'GET', headers: { 'Accept': 'text/plain' } });
    if (!resp.ok) throw new Error('Playlist fetch failed (HTTP ' + resp.status + ')');
    var text = await resp.text();
    var parsed = playlist.parsePlaylist(text, url);
    this._playlistText = text;
    this._epgUrlResolved = this.epgUrl(text);
    var channels = parsed.channels.map(function (c) {
      return {
        id: c.num,
        name: c.name,
        effective_name: c.name,
        channel_number: c.num,
        effective_channel_number: c.num,
        tvg_id: c.tvgId,
        effective_tvg_id: c.tvgId,
        channel_group_id: null,
        groupName: c.groupTitle || null,
        logoUrl: c.logo || null,
        streamUrl: c.url,
        logo_id: null,
        effective_logo_id: null,
        hidden_from_output: false,
        is_radio: false,
        raw: c
      };
    });
    this._channels = channels;
    return channels;
  };

  M3uClient.prototype.listGroups = async function () {
    if (!this._channels) return [];
    var seen = {};
    var out = [];
    this._channels.forEach(function (c) {
      var key = c.groupName;
      if (!key || seen[key]) return;
      seen[key] = true;
      out.push({ id: key, name: key });
    });
    return out;
  };

  M3uClient.prototype.fetchXmlTv = async function () {
    var url = this._epgUrlResolved || this.epgUrl(this._playlistText || '');
    if (!url) throw new Error('EPG URL is not configured.');
    var resp = await fetch(url, { method: 'GET', headers: { 'Accept': 'application/xml, text/xml, text/plain' } });
    if (!resp.ok) throw new Error('EPG fetch failed (HTTP ' + resp.status + ')');
    return await resp.text();
  };

  M3uClient.prototype.getGrid = async function () {
    throw new Error('M3U mode uses XMLTV EPG.');
  };

  M3uClient.prototype.streamUrl = function (channel) {
    if (!channel) return null;
    if (channel.streamUrl) return channel.streamUrl;
    if (channel.raw && channel.raw.url) return channel.raw.url;
    return null;
  };

  M3uClient.prototype.logoUrlFor = function () { return null; };

  return M3uClient;
});
