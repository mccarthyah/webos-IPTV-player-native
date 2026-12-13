/*
 * Minimal XMLTV parser — no DOM, works in Hermes and Node.
 * Returns { programs: [], channels: [], error: null|string }
 * with programs in the internal shape { startMs, endMs, title, description, tvgId }.
 */
(function (root, factory) {
  var api = factory();
  if (typeof module !== 'undefined' && module.exports) { module.exports = api; }
  if (typeof root !== 'undefined') { root.WebosIptvXmlTvParser = api; }
})(typeof self !== 'undefined' ? self : globalThis, function () {
  'use strict';

  var util = (typeof module !== 'undefined' && module.exports) ? require('./util.js') : root.WebosIptvUtil;

  function decodeEntities(s) {
    return String(s == null ? '' : s)
      .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"')
      .replace(/&apos;/g, "'").replace(/&#39;/g, "'").replace(/&amp;/g, '&');
  }

  function attr(tag, name) {
    var m = tag.match(new RegExp('\\b' + name + '\\s*=\\s*"([^"]*)"', 'i'));
    if (m) return m[1];
    m = tag.match(new RegExp('\\b' + name + '\\s*=\\s*\'([^\']*)\'', 'i'));
    return m ? m[1] : null;
  }

  function innerTag(block, name) {
    var m = block.match(new RegExp('<' + name + '\\b[^>]*>([\\s\\S]*?)<\\/' + name + '>', 'i'));
    return m ? m[1] : null;
  }

  function firstChild(block, name) {
    var m = block.match(new RegExp('<' + name + '\\b[^>]*>([\\s\\S]*?)<\\/' + name + '>|<' + name + '\\b[^>]*/>', 'i'));
    if (!m) return null;
    return decodeEntities(m[1] != null ? m[1].replace(/<[^>]+>/g, '') : '').trim();
  }

  function parseXmlTv(xmlText) {
    var programs = [];
    var channels = [];
    var error = null;
    if (!xmlText || !String(xmlText).trim()) return { programs: [], channels: [], error: 'Empty EPG document.' };
    var raw = String(xmlText);

    // channels
    var chanRe = /<channel\b([^>]*)>([\s\S]*?)<\/channel>|<channel\b([^>]*)\/>/gi;
    var m;
    while ((m = chanRe.exec(raw)) !== null) {
      var attrs = m[1] || m[3] || '';
      var id = attr(attrs, 'id');
      if (!id) continue;
      var name = null;
      if (m[1] != null && m[2]) {
        var dn = innerTag(m[2], 'display-name');
        if (dn != null) name = decodeEntities(dn.replace(/<[^>]+>/g, '')).trim();
      }
      channels.push({ id: id, name: name });
    }

    // programmes
    var progRe = /<programme\b([^>]*)>([\s\S]*?)<\/programme>/gi;
    while ((m = progRe.exec(raw)) !== null) {
      var attrs2 = m[1];
      var body = m[2];
      var start = util && util.parseXmlTime ? util.parseXmlTime(attr(attrs2, 'start')) : null;
      var stop = util && util.parseXmlTime ? util.parseXmlTime(attr(attrs2, 'stop')) : null;
      if (start == null || stop == null || stop <= start) continue;
      var tvgId = attr(attrs2, 'channel');
      if (!tvgId) continue;
      var title = innerTag(body, 'title');
      var desc = innerTag(body, 'desc');
      programs.push({
        startMs: start,
        endMs: stop,
        title: title ? decodeEntities(title).replace(/<[^>]+>/g, '').trim() : '',
        subtitle: '',
        description: desc ? decodeEntities(desc).replace(/<[^>]+>/g, '').trim() : '',
        tvgId: tvgId
      });
    }

    programs.sort(function (a, b) { return a.startMs - b.startMs || (a.endMs - b.endMs); });
    return { programs: programs, channels: channels, error: error };
  }

  return { parseXmlTv: parseXmlTv };
});
