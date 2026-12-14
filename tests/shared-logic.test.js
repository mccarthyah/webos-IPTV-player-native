// Unit tests for the shared native logic (playlist/xmlparser/settings).
const test = require('node:test');
const assert = require('node:assert');
const playlist = require('../src/lib/playlist.js');
const xmlparser = require('../src/lib/xmlparser.js');
const settings = require('../src/lib/settings.js');
const xtream = require('../src/lib/xtream.js');
const settingsNative = require('../src/lib/settings.js');
const dataNative = require('../src/lib/data.js');
const dispatcharr = require('../src/lib/dispatcharr.js');
const packageInfo = require('../package.json');
const appInfo = require('../webos/appinfo.json');

test('package and webOS app versions stay in sync', function () {
  assert.strictEqual(appInfo.version, packageInfo.version);
});

test('playlist: parses + resolves URLs', function () {
  var text = [
    '#EXTM3U x-tvg-url="http://h:9191/output/epg"',
    '#EXTINF:-1 tvg-id="espn.uk" group-title="Sports",ESPN UK',
    '/proxy/ts/stream/uuid-espn',
    ''
  ].join('\n');
  var out = playlist.parsePlaylist(text, 'http://h:9191/output/m3u');
  assert.strictEqual(out.channels.length, 1);
  assert.strictEqual(out.channels[0].url, 'http://h:9191/proxy/ts/stream/uuid-espn');
  assert.strictEqual(out.channels[0].groupTitle, 'Sports');
  assert.strictEqual(out.epgUrl, 'http://h:9191/output/epg');
});

test('xmlparser: parses programmes + channels', function () {
  var xml = '<?xml version="1.0"?><tv>' +
    '<channel id="espn.uk"><display-name>ESPN UK</display-name></channel>' +
    '<programme start="20261213080000 +0000" stop="20261213090000 +0000" channel="espn.uk"><title>Sports</title></programme>' +
    '</tv>';
  var out = xmlparser.parseXmlTv(xml);
  assert.strictEqual(out.channels.length, 1);
  assert.strictEqual(out.channels[0].id, 'espn.uk');
  assert.strictEqual(out.programs.length, 1);
  assert.strictEqual(out.programs[0].tvgId, 'espn.uk');
  assert.strictEqual(out.programs[0].title, 'Sports');
});

test('settings: normalize + per-source isConfigured', function () {
  var normalized = settings.normalize({ playlistSource: 'junk', serverUrl: 'http://h:9191/', username: 'u', password: 'p', gridDays: 99 });
  assert.strictEqual(normalized.playlistSource, 'api');
  assert.strictEqual(normalized.serverUrl, 'http://h:9191');
  assert.strictEqual(normalized.gridDays, 7);
  assert.ok(!settings.isConfigured({ playlistSource: 'xtreme', serverUrl: 'http://h:9191', username: 'u' }));
  assert.ok(settings.isConfigured({ playlistSource: 'xtreme', serverUrl: 'http://h:9191', username: 'u', password: 'p' }));
  assert.ok(settings.isConfigured({ playlistSource: 'm3u', playlistUrl: 'http://h:9191/output/m3u' }));
  assert.ok(!settings.isConfigured({ playlistSource: 'api', serverUrl: 'http://h:9191', username: 'u' }));
  assert.ok(settings.isConfigured({ playlistSource: 'api', serverUrl: 'http://h:9191', username: 'u', password: 'p' }));
  assert.ok(!settings.isConfigured({ playlistSource: 'api', serverUrl: 'http://h:9191', username: 'u', password: 'p', epgSource: 'xmltv' }));
  assert.ok(settings.isConfigured({ playlistSource: 'api', serverUrl: 'http://h:9191', username: 'u', password: 'p', epgSource: 'xmltv', epgProfile: 'family' }));
});

test('settings: normalize SSH launch setup parameters', function () {
  var imported = settings.fromLaunchParams({
    iptvSetup: { playlistSource: 'xtreme', serverUrl: 'http://tv.local:9191/', username: 'viewer', password: 'secret' }
  });
  assert.deepStrictEqual(imported, Object.assign(settings.defaults(), {
    playlistSource: 'xtreme', serverUrl: 'http://tv.local:9191', username: 'viewer', password: 'secret'
  }));
  assert.strictEqual(settings.fromLaunchParams({}), null);
  assert.strictEqual(settings.fromLaunchParams({ iptvSetup: 'not-an-object' }), null);
});

test('settings: playlistUrl derivation', function () {
  assert.strictEqual(settings.playlistUrl({ playlistSource: 'm3u', serverUrl: 'http://h:9191/' }), 'http://h:9191/output/m3u');
  assert.strictEqual(settings.epgUrl({ playlistSource: 'm3u', serverUrl: 'http://h:9191' }), 'http://h:9191/output/epg');
});

test('xtream: buildUrl + streamUrl + normalizeStream', function () {
  var url = xtream.buildUrl('http://h:9191/', '/player_api.php', { username: 'u', password: 'p', action: 'get_live_streams' });
  assert.strictEqual(url, 'http://h:9191/player_api.php?username=u&password=p&action=get_live_streams');
  assert.strictEqual(xtream.buildStreamUrl('http://h:9191', 'us er', 'p@ss', 9), 'http://h:9191/live/us%20er/p%40ss/9.ts');
  var c = xtream.normalizeStream({ stream_id: 9, num: 7, name: 'BBC', epg_channel_id: 'tvg.bbc', category_id: 3 });
  assert.strictEqual(c.channel_group_id, '3');
  assert.strictEqual(c.effective_tvg_id, 'tvg.bbc');
});

test('native settings: AsyncStorage token persistence and clear', async function () {
  var values = {};
  var storage = {
    getItem: async key => values[key] || null,
    setItem: async (key, value) => { values[key] = value; },
    removeItem: async key => { delete values[key]; }
  };
  await settingsNative.save({ playlistSource: 'xtreme', serverUrl: 'http://tv.local', username: 'viewer', password: 'secret' }, storage);
  await settingsNative.saveToken({ access: 'access', refresh: 'refresh', exp: 123 }, storage);
  assert.deepStrictEqual(await settingsNative.loadToken(storage), { access: 'access', refresh: 'refresh', exp: 123 });
  const defaults = await settingsNative.clear(storage);
  assert.strictEqual(settingsNative.isConfigured(defaults), false);
  assert.strictEqual(await settingsNative.loadToken(storage), null);
  assert.strictEqual(await settingsNative.load(storage).then(value => value.username), '');
});

test('Dispatcharr client: stream URL and native source selection', function () {
  var client = new dispatcharr.DispatcharrClient({ serverUrl: 'http://tv.local:8000/', username: 'viewer' }, null);
  assert.strictEqual(client.streamUrl({ uuid: 'live channel/1' }), 'http://tv.local:8000/proxy/ts/stream/live%20channel%2F1');
  assert.strictEqual(dataNative.makeClient({ playlistSource: 'api', serverUrl: 'http://tv.local', username: 'u' }).constructor.name, 'DispatcharrClient');
});

test('native data: Dispatcharr loads channels, groups, logo and EPG', async function () {
  var oldFetch = global.fetch;
  var values = {};
  var storage = {
    getItem: async key => values[key] || null,
    setItem: async (key, value) => { values[key] = value; },
    removeItem: async key => { delete values[key]; }
  };
  var now = Date.now();
  var jwt = `header.${Buffer.from(JSON.stringify({ exp: Math.floor(now / 1000) + 3600 })).toString('base64url')}.signature`;
  var progressEvents = [];
  var eventOrder = [];
  var channelSnapshots = [];
  global.fetch = async function (url, options) {
    url = String(url);
    if (url.endsWith('/api/accounts/token/')) return response({ access: jwt, refresh: 'refresh-token' });
    if (url.includes('/api/channels/channels/')) return response([{ id: 7, uuid: 'stream-7', name: 'North News', channel_number: 7, effective_tvg_id: 'north.news', effective_logo_id: 4 }]);
    if (url.includes('/api/channels/groups/')) return response([{ id: 2, name: 'News' }]);
    if (url.includes('/api/channels/logos/')) return response([{ id: 4, cache_url: 'http://tv.local/logo/4' }]);
    if (url.includes('/api/epg/grid/')) return response({ data: [{ id: 91, start_time: now - 60000, end_time: now + 1800000, title: 'The Bulletin', tvg_id: 'north.news' }] });
    throw new Error(`Unexpected request: ${url}`);
  };
  try {
    var result = await dataNative.loadData({ playlistSource: 'api', serverUrl: 'http://tv.local', username: 'user', password: 'pass', epgSource: 'api', gridPrevHours: 1, gridDays: 1 }, storage, event => {
      progressEvents.push(event);
      if (event.stage === 'guide') eventOrder.push('guide');
    }, partial => {
      channelSnapshots.push(partial);
      if (eventOrder.indexOf('channels-ready') < 0) eventOrder.push('channels-ready');
    });
    assert.strictEqual(result.channels.length, 1);
    assert.strictEqual(result.groups['2'], 'News');
    assert.strictEqual(result.logos['4'].cache_url, 'http://tv.local/logo/4');
    assert.strictEqual(result.programs[0].title, 'The Bulletin');
    assert.strictEqual(result.epgError, '');
    assert.ok(progressEvents.some(event => event.stage === 'channels'));
    assert.ok(progressEvents.some(event => event.stage === 'guide'));
    assert.ok(channelSnapshots.length >= 2);
    assert.strictEqual(channelSnapshots[0].channels.length, 1);
    assert.ok(eventOrder.indexOf('channels-ready') < eventOrder.indexOf('guide'));
    assert.strictEqual(progressEvents[progressEvents.length - 1].progress, 100);
    assert.ok(result.client.streamUrl(result.channels[0]).endsWith('/stream/stream-7'));
    assert.ok(await settingsNative.loadToken(storage));
  } finally {
    global.fetch = oldFetch;
  }
});

test('native data: M3U EPG failure does not hide playable channels', async function () {
  var oldFetch = global.fetch;
  global.fetch = async function (url) {
    if (String(url).includes('playlist.m3u')) return response('#EXTM3U x-tvg-url="https://provider.test/epg.xml"\n#EXTINF:-1 tvg-id="one" group-title="News",One News\nhttps://provider.test/one.m3u8\n');
    return response('EPG endpoint unavailable', 503);
  };
  try {
    var result = await dataNative.loadData({ playlistSource: 'm3u', playlistUrl: 'https://provider.test/playlist.m3u' });
    assert.strictEqual(result.channels.length, 1);
    assert.strictEqual(result.channels[0].groupName, 'News');
    assert.match(result.epgError, /503/);
  } finally {
    global.fetch = oldFetch;
  }
});

function response(body, status) {
  status = status || 200;
  var text = typeof body === 'string' ? body : JSON.stringify(body);
  return { ok: status >= 200 && status < 300, status: status, text: async function () { return text; } };
}
