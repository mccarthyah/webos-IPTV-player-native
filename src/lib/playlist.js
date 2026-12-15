/*
 * M3U playlist parser — pure, no I/O.
 * UMD: browser (global WebosIptvPlaylist) + Node (module.exports).
 *
 * Parses a Dispatcharr-style /output/m3u playlist into normalized channels:
 *   { name, num, groupTitle, tvgId, logo, url, rawIndex }
 *
 * Also extracts the EPG URL advertised by the #EXTM3U header
 * (x-tvg-url / url-tvg / xmltv-url), which is how Dispatcharr tells a
 * playlist where its XMLTV guide lives.
 */
(function (root, factory) {
  var api = factory();
  if (typeof module !== 'undefined' && module.exports) { module.exports = api; }
  if (typeof root !== 'undefined') { root.WebosIptvPlaylist = api; }
})(typeof self !== 'undefined' ? self : globalThis, function () {
  'use strict';

  function unquote(v) {
    v = String(v == null ? '' : v).trim();
    if (v.length >= 2) {
      var first = v.charAt(0), last = v.charAt(v.length - 1);
      if ((first === '"' && last === '"') || (first === "'" && last === "'")) return v.slice(1, -1);
    }
    return v;
  }

  function parseAttrValue(token) {
    token = String(token || '').trim();
    var m = token.match(/^([^\s=]+)=(.*)$/);
    if (!m) return null;
    return { key: m[1], value: unquote(m[2]) };
  }

  /** Split "-1 tvg-id="x" group-title="g"" from its display name at the
   *  first top-level comma (respecting quoted attributes). */
  function splitExtInfPayload(payload) {
    var quote = null;
    for (var i = 0; i < payload.length; i++) {
      var c = payload.charAt(i);
      if (c === '"' || c === "'") { quote = (quote === c) ? null : (quote || c); }
      else if (c === ',' && !quote) {
        return { params: payload.slice(0, i), name: payload.slice(i + 1).trim() };
      }
    }
    return { params: payload, name: '' };
  }

  /** Parse an #EXTINF line payload (the part after "#EXTINF:"). */
  function parseExtInf(payload) {
    var parts = splitExtInfPayload(payload);
    var name = parts.name;
    var attrs = {};
    var params = parts.params || '';

    // strip the leading duration token (e.g. "-1 ")
    var dur = params.match(/^(-?\d+(?:\.\d+)?)\s*/);
    if (dur) params = params.slice(dur[0].length);

    var quote = null, token = '';
    for (var i = 0; i < params.length; i++) {
      var c = params.charAt(i);
      if (c === '"' || c === "'") { quote = (quote === c) ? null : (quote || c); token += c; continue; }
      if (quote) { token += c; continue; }
      if (c === ' ' || c === '\t') {
        if (token) {
          var parsed = parseAttrValue(token);
          if (parsed) attrs[parsed.key] = parsed.value;
          token = '';
        }
        continue;
      }
      token += c;
    }
    if (token) {
      var parsedLast = parseAttrValue(token);
      if (parsedLast) attrs[parsedLast.key] = parsedLast.value;
    }
    if (!name) name = attrs.name || attrs['tvg-name'] || attrs['tvg-name'] || attrs.title || '';
    return { attrs: attrs, name: name };
  }

  /** Extract the EPG URL advertised by the #EXTM3U header, if any. */
  function extractEpgUrl(text) {
    var m = String(text || '').match(/^#EXTM3U([^\n]*)/m);
    if (!m) return null;
    var header = m[1];
    var patterns = [/url-tvg=["']([^"']+)["']/i, /x-tvg-url=["']([^"']+)["']/i, /url-tvg=([^\s"';]+)/i, /x-tvg-url=([^\s"';]+)/i, /xmltv-url=["']([^"']+)["']/i, /xmltv-url=([^\s"';]+)/i];
    for (var i = 0; i < patterns.length; i++) {
      var found = header.match(patterns[i]);
      if (found && found[1]) return unquote(found[1]);
    }
    return null;
  }

  /** Origin (scheme + host) of a URL. */
  function originOf(url) {
    var m = String(url || '').match(/^(https?:\/\/[^\/]+)/i);
    return m ? m[1] : null;
  }

  /** Resolve a possibly-relative URL against the playlist URL. */
  function resolveUrl(base, url) {
    url = String(url == null ? '' : url).trim();
    if (!url) return null;
    if (/^https?:\/\//i.test(url)) return url;
    if (!base) return url;
    try { return new URL(url, String(base)).toString(); } catch (e) {
      var origin = originOf(base);
      if (!origin) return url;
      if (url.charAt(0) === '/') return origin + url;
      var m = String(base).match(/^(https?:\/\/[^\/]+)\/[^/]*/i);
      var dir = m ? m[1] + '/' : origin + '/';
      return dir + url;
    }
  }

  /**
   * Parse playlist text into { epgUrl, comment, channels }.
   * Channel order is kept; `num` is position-based (1-based).
   */
  function parsePlaylist(text, baseUrl) {
    var channels = [];
    var result = { epgUrl: extractEpgUrl(text), comments: [], channels: channels };
    if (!text) return result;
    var lines = String(text).split(/\r?\n/);
    var pending = null;
    var currentGroup = null;
    for (var i = 0; i < lines.length; i++) {
      var line = lines[i].trim();
      if (!line) continue;
      if (line.charAt(0) === '#') {
        var upper = line.toUpperCase();
        if (upper.indexOf('#EXTINF:') === 0) {
          pending = parseExtInf(line.slice(8));
          continue;
        }
        if (upper.indexOf('#EXTGRP:') === 0) {
          currentGroup = line.slice(8).trim() || null;
          continue;
        }
        result.comments.push(line);
        continue;
      }
      // non-comment, non-empty line: a stream URL
      var channel = {
        name: (pending && pending.name) || ('Channel ' + (channels.length + 1)),
        num: channels.length + 1,
        groupTitle: (pending && pending.attrs['group-title']) || currentGroup || null,
        tvgId: (pending && pending.attrs['tvg-id']) || null,
        tvgName: (pending && pending.attrs['tvg-name']) || null,
        logo: (pending && (pending.attrs['tvg-logo'] || pending.attrs['logo'] || pending.attrs['tvg-logo-url'])) || null,
        url: resolveUrl(baseUrl, line),
        rawIndex: i,
        hidden_from_output: false,
        is_radio: false
      };
      channels.push(channel);
      pending = null;
      currentGroup = null;
    }
    return result;
  }

  return {
    parsePlaylist: parsePlaylist,
    parseExtInf: parseExtInf,
    extractEpgUrl: extractEpgUrl,
    resolveUrl: resolveUrl,
    originOf: originOf
  };
});
