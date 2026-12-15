/*
 * Native data loading — Dispatcharr API, Xtream Codes and M3U.
 * Fetches channels/groups and best-effort EPG/logos; EPG failures never block live TV.
 */
(function (root, factory) {
  var api = factory(
    (typeof module !== 'undefined' && module.exports) ? require('./util.js') : null,
    (typeof module !== 'undefined' && module.exports) ? require('./settings.js') : null,
    (typeof module !== 'undefined' && module.exports) ? require('./xtream.js') : null,
    (typeof module !== 'undefined' && module.exports) ? require('./m3u.js') : null,
    (typeof module !== 'undefined' && module.exports) ? require('./xmlparser.js') : null,
    (typeof module !== 'undefined' && module.exports) ? require('./dispatcharr.js') : null
  );
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (typeof root !== 'undefined') root.WebosIptvData = api;
})(typeof self !== 'undefined' ? self : globalThis, function (util, settingsLib, xtream, m3u, xmlparser, dispatcharr) {
  'use strict';

  function makeClient(settings, store) {
    var source = (settings && settings.playlistSource) || 'api';
    if (source === 'xtreme' && xtream) return new xtream(settings, store || null);
    if (source === 'm3u' && m3u) return new m3u(settings, store || null);
    if (source === 'api' && dispatcharr) return new dispatcharr.DispatcharrClient(settings || {}, store || null);
    throw new Error('Choose a supported playlist source in Settings.');
  }

  async function createTokenStore(storage) {
    var current = await settingsLib.loadToken(storage);
    return {
      loadToken: function () { return current; },
      saveToken: function (token) {
        current = token;
        settingsLib.saveToken(token, storage);
      },
      clearToken: function () {
        current = null;
        settingsLib.saveToken(null, storage);
      }
    };
  }

  function reportProgress(onProgress, progress, stage, message, kind) {
    if (typeof onProgress !== 'function') return;
    try { onProgress({ progress: progress, stage: stage, message: message, kind: kind || 'info', at: Date.now() }); } catch (e) {}
  }

  function publishChannels(onChannelsReady, channels, groups, logos) {
    if (typeof onChannelsReady !== 'function') return;
    try { onChannelsReady({ channels: channels, groups: groups, logos: logos }); } catch (e) {}
  }

  async function loadData(settings, storage, onProgress, onChannelsReady) {
    reportProgress(onProgress, 3, 'connect', 'Preparing service connection.');
    var store = (settings && settings.playlistSource === 'api') ? await createTokenStore(storage) : null;
    var client = makeClient(settings, store);
    reportProgress(onProgress, 8, 'auth', 'Checking account access.');
    await client.ensureToken();

    reportProgress(onProgress, 18, 'channels', 'Requesting channel list.');
    var rawChannels = await client.listChannels();
    var channels = (rawChannels || []).filter(function (channel) {
      return channel && !(util && util.channelIsHidden && util.channelIsHidden(channel));
    });
    if (util && util.sortChannels) channels = util.sortChannels(channels);
    reportProgress(onProgress, 34, 'channels', 'Received ' + channels.length + ' channels.');
    publishChannels(onChannelsReady, channels, {}, {});

    var groupList = [];
    reportProgress(onProgress, 39, 'groups', 'Requesting channel categories.');
    try { groupList = await client.listGroups(); } catch (e) { groupList = []; }
    reportProgress(onProgress, 49, 'groups', 'Received ' + (groupList || []).length + ' categories.');
    var groups = {};
    (groupList || []).forEach(function (group) {
      if (group && group.id != null) groups[String(group.id)] = group.name || ('Group ' + group.id);
    });
    publishChannels(onChannelsReady, channels, groups, {});

    var logos = {};
    if (settings && settings.playlistSource === 'api' && typeof client.listLogos === 'function') {
      var logoIds = Array.from(new Set(channels.map(function (channel) {
        return channel.effective_logo_id != null ? channel.effective_logo_id : channel.logo_id;
      }).filter(function (id) { return id != null; })));
      if (logoIds.length) reportProgress(onProgress, 56, 'logos', 'Loading ' + logoIds.length + ' channel logos.');
      try {
        var logoList = await client.listLogos(logoIds);
        (logoList || []).forEach(function (logo) { if (logo && logo.id != null) logos[String(logo.id)] = logo; });
      } catch (e) { /* logos are optional */ }
      if (logoIds.length) reportProgress(onProgress, 62, 'logos', 'Loaded ' + Object.keys(logos).length + ' channel logos.');
    }
    publishChannels(onChannelsReady, channels, groups, logos);

    var programs = [];
    var epgError = '';
    var now = Date.now();
    var previousHours = Math.max(6, Number(settings && settings.gridPrevHours) || 0);
    var guideWindowMs = 6 * 3600000;
    var start = Math.floor((now - previousHours * 3600000) / guideWindowMs) * guideWindowMs;
    var end = now + (Number(settings && settings.gridDays) || 1) * 86400000;
    try {
      if (settings && settings.playlistSource === 'api' && settings.epgSource !== 'xmltv') {
        reportProgress(onProgress, 68, 'guide', 'Requesting programme guide.');
        programs = await client.getGrid(start, end);
      } else {
        reportProgress(onProgress, 68, 'guide', 'Downloading XMLTV programme guide.');
        var xml = await client.fetchXmlTv(settings && settings.playlistSource === 'api' ? settings.epgProfile : null, settings && settings.gridDays);
        reportProgress(onProgress, 82, 'parse', 'Guide downloaded (' + String(xml || '').length.toLocaleString() + ' characters); parsing listings.');
        var parsed = xmlparser.parseXmlTv(xml);
        if (parsed.error) throw new Error(parsed.error);
        programs = parsed.programs || [];
      }
      reportProgress(onProgress, 93, 'guide', 'Loaded ' + programs.length + ' programme listings.');
    } catch (error) {
      epgError = error && error.message ? error.message : 'EPG is unavailable.';
      reportProgress(onProgress, 92, 'guide', 'Guide unavailable; continuing with channels.', 'warning');
    }

    reportProgress(onProgress, 97, 'finish', 'Finalizing channel list.');
    reportProgress(onProgress, 100, 'complete', 'Sync complete: ' + channels.length + ' channels, ' + programs.length + ' guide listings.');
    return { channels: channels, groups: groups, logos: logos, programs: programs, epgError: epgError, client: client };
  }

  return {
    makeClient: makeClient,
    loadData: loadData,
    parseEpg: function (xmlText) { return xmlparser.parseXmlTv(xmlText).programs; }
  };
});
