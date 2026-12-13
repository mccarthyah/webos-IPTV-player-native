/*
 * Pure helpers for the IPTV Player.
 * UMD: usable in the browser (global WebosIptvUtil) and in Node (module.exports)
 * so the time/schedule logic can be unit-tested.
 */
(function (root, factory) {
  var api = factory();
  if (typeof module !== 'undefined' && module.exports) { module.exports = api; }
  if (typeof root !== 'undefined') { root.WebosIptvUtil = api; }
})(typeof self !== 'undefined' ? self : globalThis, function () {
  'use strict';

  function clamp(n, lo, hi) {
    return Math.max(lo, Math.min(hi, n));
  }

  /**
   * Parse anything dateish into milliseconds since epoch.
   * Returns null when the value cannot be parsed.
   */
  function toEpochMs(value) {
    if (value == null || value === '') return null;
    if (typeof value === 'number') return isFinite(value) ? value : null;
    if (typeof value === 'string') {
      var trimmed = value.trim();
      var ms = Date.parse(trimmed);
      if (!isNaN(ms)) return ms;
    }
    return null;
  }

  /**
   * Parse an XMLTV timestamp into epoch ms.
   * Accepts "YYYYMMDDhhmmss", "YYYYMMDDhhmmss ±ZZZZ" (with or without colon).
   * When no offset is present, UTC is assumed.
   */
  function parseXmlTime(input) {
    if (!input) return null;
    var s = String(input).trim();
    if (!s) return null;
    var m = s.match(/^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})(?:\s*([+-])(\d{2})(\d{2})?)?$/);
    if (!m) {
      var fallback = Date.parse(s);
      return isNaN(fallback) ? null : fallback;
    }
    var y = +m[1], mo = +m[2], d = +m[3], h = +m[4], mi = +m[5], sec = +m[6];
    // range-check the fields (catches month 13, hour 24, etc. before Date.UTC wraps)
    if (mo < 1 || mo > 12 || d < 1 || d > 31 || h > 23 || mi > 59 || sec > 59) return null;
    var base = Date.UTC(y, mo - 1, d, h, mi, sec);
    if (isNaN(base)) return null;
    // verify the round trip (catches e.g. Feb 31)
    var check = new Date(base);
    if (check.getUTCFullYear() !== y || check.getUTCMonth() !== mo - 1 || check.getUTCDate() !== d) return null;
    if (!m[7]) return base;
    var sign = m[7] === '+' ? 1 : -1;
    var oh = m[8] ? +m[8] : 0;
    var om = m[9] ? +m[9] : 0;
    if (oh > 23 || om > 59) return null;
    var offMinutes = sign * (oh * 60 + om);
    return base - offMinutes * 60000;
  }

  function fmtClock(ms) {
    if (!ms) return '';
    try {
      return new Date(ms).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
    } catch (e) { return ''; }
  }

  function fmtDay(ms) {
    if (!ms) return '';
    try {
      return new Date(ms).toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric' });
    } catch (e) { return ''; }
  }

  /** "in 5 min" / "in 45 min" / "in 2 hr" style relative label. */
  function fmtRelative(ms, nowMs) {
    if (ms == null || nowMs == null) return '';
    var delta = ms - nowMs;
    var future = delta >= 0;
    var abs = Math.abs(delta);
    var minutes = Math.round(abs / 60000);
    var label;
    if (minutes < 1) label = 'now';
    else if (minutes < 60) label = minutes + ' min';
    else {
      var hours = Math.round(minutes / 60);
      var remMin = minutes - hours * 60;
      label = hours + ' hr' + (remMin >= 15 ? ' ' + remMin + ' min' : '');
    }
    return future ? ('in ' + label) : (label + ' ago');
  }

  function channelDisplayName(channel) {
    if (!channel) return 'Unknown';
    return channel.effective_name || channel.name || ('Channel #' + channel.id) || 'Unknown';
  }

  function channelNumber(channel) {
    if (!channel) return null;
    var raw = channel.effective_channel_number != null ? channel.effective_channel_number : channel.channel_number;
    var n = parseFloat(raw);
    return isNaN(n) ? null : n;
  }

  function channelTvgId(channel) {
    if (!channel) return null;
    return channel.effective_tvg_id || channel.tvg_id || null;
  }

  function channelUuid(channel) {
    return channel && channel.uuid ? channel.uuid : null;
  }

  function channelIsHidden(channel) {
    return !!(channel && channel.hidden_from_output);
  }

  function channelIsRadio(channel) {
    return !!(channel && (channel.effective_is_radio != null ? channel.effective_is_radio : channel.is_radio));
  }

  function channelHasEpg(channel) {
    return !!(channel && channel.effective_epg_data_id != null);
  }

  /**
   * Sort by effective channel number (asc), null numbers last, ties by name.
   */
  function sortChannels(channels) {
    return (channels || []).slice().sort(function (a, b) {
      var an = channelNumber(a);
      var bn = channelNumber(b);
      if (an == null && bn == null) {
        return channelDisplayName(a).localeCompare(channelDisplayName(b), undefined, { sensitivity: 'base' });
      }
      if (an == null) return 1;
      if (bn == null) return -1;
      if (an !== bn) return an - bn;
      return channelDisplayName(a).localeCompare(channelDisplayName(b), undefined, { sensitivity: 'base' });
    });
  }

  /** Group a string into a searchable token set for fuzzy matching. */
  function tokenize(s) {
    return String(s || '').toLowerCase().replace(/[^a-z0-9\s]/g, ' ').split(/\s+/).filter(Boolean);
  }

  /** Case-insensitive substring match on several candidate fields. */
  function matchesQuery(item, fields, query) {
    if (!query) return true;
    var q = String(query).trim().toLowerCase();
    if (!q) return true;
    var tokenHits = tokenize(q).every(function (t) {
      return fields.some(function (f) { return String(f || '').toLowerCase().indexOf(t) >= 0; });
    });
    return tokenHits;
  }

  return {
    clamp: clamp,
    toEpochMs: toEpochMs,
    parseXmlTime: parseXmlTime,
    fmtClock: fmtClock,
    fmtDay: fmtDay,
    fmtRelative: fmtRelative,
    channelDisplayName: channelDisplayName,
    channelNumber: channelNumber,
    channelTvgId: channelTvgId,
    channelUuid: channelUuid,
    channelIsHidden: channelIsHidden,
    channelIsRadio: channelIsRadio,
    channelHasEpg: channelHasEpg,
    sortChannels: sortChannels,
    matchesQuery: matchesQuery
  };
});
