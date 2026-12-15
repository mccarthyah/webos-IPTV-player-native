/*
 * EPG/schedule logic: program normalization + now/next/progress math.
 * UMD — usable in the browser and in Node for unit tests.
 *
 * Program model (plain objects):
 *   { id, startMs, endMs, title, subtitle, description, tvgId, isLive, isNew, isPremiere }
 */
(function (root, factory) {
  var api = factory(typeof module !== 'undefined' && module.exports ? require('./util.js') : null);
  if (typeof module !== 'undefined' && module.exports) { module.exports = api; }
  if (typeof root !== 'undefined') { root.WebosIptvEpg = api; }
})(typeof self !== 'undefined' ? self : globalThis, function (util) {
  'use strict';

  function nowMs() { return Date.now(); }

  function toMs(value) {
    if (value == null) return null;
    if (typeof value === 'number') return isFinite(value) ? value : null;
    var ms = Date.parse(value);
    if (!isNaN(ms)) return ms;
    try {
      var parsed = util && util.parseXmlTime ? util.parseXmlTime(value) : null;
      return parsed;
    } catch (e) { return null; }
  }

  /** Normalize any grid/XMLTV program into the internal shape. Returns null when unusable. */
  function normalizeProgram(raw) {
    if (!raw) return null;
    // idempotent: already in internal shape?
    if (typeof raw.startMs === 'number' && typeof raw.endMs === 'number') {
      if (raw.endMs <= raw.startMs) return null;
      return {
        id: raw.id != null ? raw.id : null,
        startMs: raw.startMs,
        endMs: raw.endMs,
        title: raw.title || '',
        subtitle: raw.subtitle || '',
        description: raw.description || '',
        tvgId: raw.tvgId || null,
        season: raw.season != null ? raw.season : null,
        episode: raw.episode != null ? raw.episode : null,
        isLive: !!raw.isLive,
        isNew: !!raw.isNew,
        isPremiere: !!raw.isPremiere,
        isFinale: !!raw.isFinale,
        raw: raw.raw || raw
      };
    }
    var startMs = toMs(raw.start_time != null ? raw.start_time : raw.start);
    var endMs = toMs(raw.end_time != null ? raw.end_time : raw.end);
    if (startMs == null || endMs == null || endMs <= startMs) return null;
    return {
      id: raw.id != null ? raw.id : null,
      startMs: startMs,
      endMs: endMs,
      title: raw.title || '',
      subtitle: raw.sub_title || raw.subtitle || '',
      description: raw.description || '',
      tvgId: raw.tvg_id || raw.tvgId || null,
      season: raw.season != null ? raw.season : null,
      episode: raw.episode != null ? raw.episode : null,
      isLive: !!raw.is_live,
      isNew: !!raw.is_new,
      isPremiere: !!raw.is_premiere,
      isFinale: !!raw.is_finale,
      raw: raw
    };
  }

  /** Normalize a full array of programs, dropping unusable rows, then sort by start. */
  function normalizePrograms(list) {
    var out = [];
    (list || []).forEach(function (p) {
      var n = normalizeProgram(p);
      if (n) out.push(n);
    });
    out.sort(function (a, b) { return a.startMs - b.startMs || (a.endMs - b.endMs); });
    return out;
  }

  /** Assign each visible channel its list of programs. Returns Map(tvgId => Program[]). */
  function buildChannelProgramMap(channels, programs) {
    var map = new Map();
    var list = normalizePrograms(programs);
    (channels || []).forEach(function (ch) {
      var tvg = channelTvgIdOf(ch);
      if (tvg) map.set(tvg, []);
    });
    list.forEach(function (p) {
      if (p.tvgId && map.has(p.tvgId)) map.get(p.tvgId).push(p);
    });
    // Make sure each channel ends with a sorted, de-overlapping-ish list
    map.forEach(function (v) {
      v.sort(function (a, b) { return a.startMs - b.startMs; });
    });
    return map;
  }

  function channelTvgIdOf(ch) {
    if (!ch) return null;
    return ch.effective_tvg_id || ch.tvg_id || null;
  }

  function programAt(programs, atMs) {
    if (!programs || !programs.length) return null;
    for (var i = 0; i < programs.length; i++) {
      if (atMs >= programs[i].startMs && atMs < programs[i].endMs) return programs[i];
    }
    return null;
  }

  function nextProgram(programs, atMs) {
    if (!programs || !programs.length) return null;
    for (var i = 0; i < programs.length; i++) {
      if (programs[i].endMs > atMs && programs[i].startMs > atMs) return programs[i];
    }
    return null;
  }

  function progress(program, atMs) {
    if (!program) return 0;
    var span = program.endMs - program.startMs;
    if (span <= 0) return 0;
    var p = (atMs - program.startMs) / span;
    return Math.max(0, Math.min(1, p));
  }

  /** Hour marks (epoch ms) that fully cover [startMs, endMs], aligned to the local hour. */
  function hourTicks(startMs, endMs) {
    var out = [];
    if (startMs == null || endMs == null || endMs <= startMs) return out;
    var d = new Date(startMs);
    d.setMinutes(0, 0, 0);
    if (d.getTime() < startMs) d.setHours(d.getHours() + 1);
    while (d.getTime() <= endMs) {
      out.push(d.getTime());
      d.setHours(d.getHours() + 1);
    }
    return out;
  }

  /** Percent position 0..1 of time t within a window. */
  function positionPercent(t, startMs, endMs) {
    if (endMs == null || startMs == null || endMs <= startMs) return 0;
    return clamp((t - startMs) / (endMs - startMs), 0, 1);
  }

  function clamp(n, lo, hi) { return Math.max(lo, Math.min(hi, n)); }

  function toLocaleTime(ms) {
    try { return new Date(ms).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }); }
    catch (e) { return ''; }
  }

  return {
    nowMs: nowMs,
    normalizeProgram: normalizeProgram,
    normalizePrograms: normalizePrograms,
    buildChannelProgramMap: buildChannelProgramMap,
    channelTvgIdOf: channelTvgIdOf,
    programAt: programAt,
    nextProgram: nextProgram,
    progress: progress,
    hourTicks: hourTicks,
    positionPercent: positionPercent,
    toLocaleTime: toLocaleTime,
    clamp: clamp
  };
});
