import React, {useCallback, useEffect, useMemo, useRef, useState} from 'react';
import {
  ActivityIndicator, BackHandler, FlatList, Image, Pressable, ScrollView,
  StatusBar, StyleSheet, Text, TextInput, View,
} from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import {Video, useTVEventHandler, getLaunchParams, addRelaunchListener} from 'react-native-webos-core';
import settingsLib from './lib/settings';
import dataLib from './lib/data';
import util from './lib/util';
import epg from './lib/epg';

const APP_VERSION = require('../webos/appinfo.json').version;
const FAVORITES_KEY = 'webos-iptv.native.favorites.v1';
const SYNC_LOG_KEY = 'webos-iptv.native.sync-log.v1';
const FALLBACK_COLOR = '#4fc3f7';
const HOUR_MS = 60 * 60 * 1000;
const GUIDE_WINDOW_HOURS = 6;
const GUIDE_WINDOW_MS = GUIDE_WINDOW_HOURS * HOUR_MS;
const GUIDE_HOUR_WIDTH = 235;
const GUIDE_TIMELINE_WIDTH = GUIDE_WINDOW_HOURS * GUIDE_HOUR_WIDTH;

export default function App() {
  const [screen, setScreen] = useState('boot'); // boot | settings | channels | guide | player
  const [settings, setSettings] = useState(null);
  const [channels, setChannels] = useState([]);
  const [groups, setGroups] = useState({});
  const [logos, setLogos] = useState({});
  const [programs, setPrograms] = useState([]);
  const [epgError, setEpgError] = useState('');
  const [selectedId, setSelectedId] = useState(null);
  const [favoriteIds, setFavoriteIds] = useState([]);
  const [favoritesLoaded, setFavoritesLoaded] = useState(false);
  const [query, setQuery] = useState('');
  const [activeGroup, setActiveGroup] = useState('all');
  const [playback, setPlayback] = useState(null);
  const [previewChannel, setPreviewChannel] = useState(null);
  const [previousScreen, setPreviousScreen] = useState('channels');
  const [error, setError] = useState('');
  const [status, setStatus] = useState('Starting…');
  const [loading, setLoading] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [syncProgress, setSyncProgress] = useState(0);
  const [syncEvents, setSyncEvents] = useState([]);
  const [syncStartedAt, setSyncStartedAt] = useState(null);
  const [syncElapsed, setSyncElapsed] = useState(0);
  const [now, setNow] = useState(Date.now());
  const active = useRef(true);
  const syncRunRef = useRef(0);
  const bootResetRef = useRef(0);
  const visibleChannelsRef = useRef([]);
  const rowRefs = useRef([]);
  const listRef = useRef(null);
  const syncEventsRef = useRef([]);
  const syncLogWrite = useRef(Promise.resolve());

  const programMap = useMemo(() => epg.buildChannelProgramMap(channels, programs), [channels, programs]);
  const sortedGroups = useMemo(() => Object.entries(groups).sort((a, b) => a[1].localeCompare(b[1])), [groups]);
  const visibleChannels = useMemo(() => {
    const favoritesOnly = screen === 'favorites';
    return channels.filter(channel => {
      const group = getGroupName(channel, groups);
      const matchesGroup = activeGroup === 'all' || group === activeGroup;
      const matchesFavorite = !favoritesOnly || favoriteIds.includes(channelKey(channel));
      const searchable = `${channel.effective_name || channel.name || ''} ${channel.channel_number || ''} ${group || ''}`;
      return matchesGroup && matchesFavorite && util.matchesQuery(channel, [searchable], query);
    });
  }, [channels, groups, activeGroup, screen, favoriteIds, query]);
  visibleChannelsRef.current = visibleChannels;
  const selectedIndex = visibleChannels.findIndex(channel => channelKey(channel) === selectedId);

  const appendSyncEvent = useCallback(event => {
    const next = [...syncEventsRef.current, {
      message: safeSyncMessage(event?.message || event?.stage || 'Working…'),
      at: event?.at || Date.now(),
      kind: event?.kind || 'info',
    }].slice(-30);
    syncEventsRef.current = next;
    setSyncEvents(next);
    syncLogWrite.current = syncLogWrite.current.catch(() => {}).then(() =>
      AsyncStorage.setItem(SYNC_LOG_KEY, JSON.stringify(next)),
    ).catch(() => {});
  }, []);

  const recordSyncProgress = useCallback(event => {
    if (!event) return;
    setSyncProgress(Math.max(0, Math.min(100, Number(event.progress) || 0)));
    if (event.message) setStatus(event.message);
    appendSyncEvent(event);
  }, [appendSyncEvent]);

  const loadData = useCallback(async (nextSettings, {stayOnScreen = false, isRefresh = false} = {}) => {
    if (!nextSettings) return;
    const runId = ++syncRunRef.current;
    const isCurrent = () => active.current && syncRunRef.current === runId;
    setLoading(true);
    setRefreshing(isRefresh);
    setError('');
    setSyncProgress(0);
    setSyncStartedAt(Date.now());
    setSyncElapsed(0);
    appendSyncEvent({message: isRefresh ? 'Refresh started.' : 'Initial sync started.', at: Date.now(), kind: 'info'});
    setStatus(isRefresh ? 'Refreshing channels and guide…' : 'Connecting to your TV service…');
    try {
      const result = await dataLib.loadData(nextSettings, AsyncStorage, event => {
        if (isCurrent()) recordSyncProgress(event);
      }, partial => {
        if (!isCurrent()) return;
        setChannels(partial.channels || []);
        setGroups(partial.groups || {});
        setLogos(partial.logos || {});
        if (!isRefresh) { setPrograms([]); setEpgError(''); }
        setSelectedId(current => partial.channels?.some(channel => channelKey(channel) === current) ? current : (partial.channels?.[0] ? channelKey(partial.channels[0]) : null));
        if (!stayOnScreen) setScreen('channels');
      });
      if (!isCurrent()) return;
      setChannels(result.channels || []);
      setGroups(result.groups || {});
      setLogos(result.logos || {});
      setPrograms(result.programs || []);
      setEpgError(result.epgError || '');
      setSelectedId(current => result.channels?.some(channel => channelKey(channel) === current) ? current : (result.channels?.[0] ? channelKey(result.channels[0]) : null));
      setStatus('');
      if (!stayOnScreen) setScreen('channels');
    } catch (e) {
      if (!isCurrent()) return;
      const message = e?.message || String(e);
      setError(message);
      appendSyncEvent({message: 'Sync failed: ' + message, at: Date.now(), kind: 'error'});
      setStatus('');
      if (!stayOnScreen) setScreen('settings');
    } finally {
      if (isCurrent()) { setLoading(false); setRefreshing(false); }
    }
  }, [recordSyncProgress, appendSyncEvent]);

  const resetSavedSettings = useCallback(async () => {
    syncRunRef.current += 1;
    bootResetRef.current += 1;
    const defaults = await settingsLib.clear(AsyncStorage);
    setSettings(defaults);
    setChannels([]);
    setGroups({});
    setLogos({});
    setPrograms([]);
    setEpgError('');
    setSelectedId(null);
    setPlayback(null);
    setPreviewChannel(null);
    setQuery('');
    setActiveGroup('all');
    setError('');
    setStatus('');
    setLoading(false);
    setRefreshing(false);
    setSyncProgress(0);
    setSyncStartedAt(null);
    setSyncElapsed(0);
    setScreen('settings');
  }, []);

  const importLaunchSetup = useCallback(async rawSettings => {
    const next = settingsLib.normalize(rawSettings);
    if (!settingsLib.isConfigured(next)) {
      setError('SSH setup parameters are incomplete. Include a valid source, server URL, username, and password.');
      setStatus('');
      setScreen('settings');
      return;
    }
    const saved = await settingsLib.save(next, AsyncStorage);
    setSettings(saved);
    setActiveGroup('all');
    setQuery('');
    await loadData(saved);
  }, [loadData]);

  useEffect(() => {
    const subscription = addRelaunchListener(params => {
      if (params?.iptvReset === true || params?.iptvReset === 'true') {
        resetSavedSettings().catch(error => setError(error?.message || String(error)));
        return;
      }
      if (!Object.prototype.hasOwnProperty.call(params || {}, 'iptvSetup')) return;
      const imported = settingsLib.fromLaunchParams(params);
      if (!imported || !settingsLib.isConfigured(imported)) {
        setError('SSH setup parameters are incomplete. Include a valid source, server URL, username, and password.');
        setStatus('');
        setScreen('settings');
        return;
      }
      importLaunchSetup(imported).catch(error => setError(error?.message || String(error)));
    });
    return () => subscription.remove();
  }, [importLaunchSetup, resetSavedSettings]);

  useEffect(() => {
    if (!loading || syncStartedAt == null) return undefined;
    const updateElapsed = () => setSyncElapsed(Math.max(0, Math.floor((Date.now() - syncStartedAt) / 1000)));
    updateElapsed();
    const timer = setInterval(updateElapsed, 1000);
    return () => clearInterval(timer);
  }, [loading, syncStartedAt]);

  useEffect(() => {
    active.current = true;
    const bootGeneration = bootResetRef.current;
    (async () => {
      try {
        const launchParams = getLaunchParams();
        const hasResetRequest = launchParams?.iptvReset === true || launchParams?.iptvReset === 'true';
        if (hasResetRequest) {
          await resetSavedSettings();
          return;
        }
        const hasLaunchSetup = Object.prototype.hasOwnProperty.call(launchParams || {}, 'iptvSetup');
        const launchSettings = settingsLib.fromLaunchParams(launchParams);
        const [storedSettings, rawFavorites, rawSyncLog] = await Promise.all([
          settingsLib.load(AsyncStorage), AsyncStorage.getItem(FAVORITES_KEY), AsyncStorage.getItem(SYNC_LOG_KEY),
        ]);
        if (!active.current || bootResetRef.current !== bootGeneration) return;
        try {
          const savedEvents = rawSyncLog ? JSON.parse(rawSyncLog) : [];
          syncEventsRef.current = Array.isArray(savedEvents) ? savedEvents.slice(-30) : [];
          setSyncEvents(syncEventsRef.current);
        } catch { syncEventsRef.current = []; setSyncEvents([]); }
        if (hasLaunchSetup && (!launchSettings || !settingsLib.isConfigured(launchSettings))) {
          setSettings(storedSettings);
          setError('SSH setup parameters are incomplete. Include a valid source, server URL, username, and password.');
          setStatus('');
          setFavoritesLoaded(true);
          setScreen('settings');
          return;
        }
        const saved = hasLaunchSetup ? await settingsLib.save(launchSettings, AsyncStorage) : storedSettings;
        if (!active.current || bootResetRef.current !== bootGeneration) return;
        setSettings(saved);
        try { const parsed = rawFavorites ? JSON.parse(rawFavorites) : []; setFavoriteIds(Array.isArray(parsed) ? parsed : []); } catch { setFavoriteIds([]); }
        setFavoritesLoaded(true);
        if (!settingsLib.isConfigured(saved)) {
          setScreen('settings');
          setStatus('Choose a playlist source and enter your connection details.');
          return;
        }
        await loadData(saved);
      } catch (e) {
        if (!active.current) return;
        setError(e?.message || 'Could not restore app settings.');
        setScreen('settings');
      }
    })();
    const clock = setInterval(() => setNow(Date.now()), 30000);
    return () => { active.current = false; clearInterval(clock); };
  }, [loadData, resetSavedSettings]);

  useEffect(() => {
    if (!favoritesLoaded) return;
    AsyncStorage.setItem(FAVORITES_KEY, JSON.stringify(favoriteIds)).catch(() => {});
  }, [favoriteIds, favoritesLoaded]);

  useEffect(() => {
    if (!settings || !settingsLib.isConfigured(settings) || !['channels', 'guide', 'favorites'].includes(screen)) return undefined;
    const interval = Math.max(30, Number(settings.refreshSeconds) || 300) * 1000;
    const timer = setInterval(() => loadData(settings, {stayOnScreen: true, isRefresh: true}), interval);
    return () => clearInterval(timer);
  }, [settings, screen, loadData]);

  const openPlayer = useCallback((channel, from = screen) => {
    if (!channel) return;
    setPreviousScreen(from === 'player' ? previousScreen : from);
    setPlayback(channel);
    setSelectedId(channelKey(channel));
    setScreen('player');
  }, [screen, previousScreen]);

  const closePlayer = useCallback(() => {
    if (playback) setPreviewChannel(playback);
    setPlayback(null);
    setScreen(previousScreen || 'channels');
  }, [previousScreen, playback]);

  const toggleFavorite = useCallback(channel => {
    const id = channelKey(channel);
    setFavoriteIds(current => current.includes(id) ? current.filter(item => item !== id) : [...current, id]);
  }, []);

  const handleBack = useCallback(() => {
    if (screen === 'player') { closePlayer(); return true; }
    if (screen === 'guide' || screen === 'favorites') { setScreen('channels'); setActiveGroup('all'); setQuery(''); return true; }
    if (screen === 'settings' && settings && settingsLib.isConfigured(settings) && channels.length) { setScreen('channels'); return true; }
    return false;
  }, [screen, settings, channels.length, closePlayer]);

  useEffect(() => {
    const subscription = BackHandler.addEventListener('hardwareBackPress', handleBack);
    return () => subscription.remove();
  }, [handleBack]);

  const focusChannel = useCallback((index, list = visibleChannelsRef.current) => {
    if (!list.length) return;
    const target = (index + list.length) % list.length;
    setSelectedId(channelKey(list[target]));
    requestAnimationFrame(() => {
      listRef.current?.scrollToIndex?.({index: target, animated: true, viewPosition: 0.4});
      rowRefs.current[target]?.focus?.();
    });
  }, []);

  useTVEventHandler(event => {
    if (!event || event.eventKeyAction !== 0) return;
    const key = event.eventType;
    if (key === 'back') { handleBack(); return; }
    if (screen === 'channels' || screen === 'guide' || screen === 'favorites') {
      if (key === 'channelUp') focusChannel(selectedIndex < 0 ? visibleChannelsRef.current.length - 1 : selectedIndex - 1);
      else if (key === 'channelDown') focusChannel(selectedIndex < 0 ? 0 : selectedIndex + 1);
    } else if (screen === 'player' && channels.length && (key === 'channelUp' || key === 'channelDown')) {
      const current = channels.findIndex(channel => channelKey(channel) === channelKey(playback));
      const direction = key === 'channelUp' ? -1 : 1;
      const next = channels[(Math.max(0, current) + direction + channels.length) % channels.length];
      setPlayback(next);
      setSelectedId(channelKey(next));
    } else if (screen === 'settings' && key === 'back') {
      if (settings && settingsLib.isConfigured(settings) && channels.length) setScreen('channels');
    }
  });

  const refresh = () => loadData(settings, {stayOnScreen: true, isRefresh: true});
  const saveSettings = async draft => {
    const normalized = settingsLib.normalize(draft);
    if (!settingsLib.isConfigured(normalized)) {
      setError('Check the server URL, playlist URL, username and password for the selected source.');
      return;
    }
    const saved = await settingsLib.save(normalized, AsyncStorage);
    setSettings(saved);
    setActiveGroup('all');
    setQuery('');
    await loadData(saved);
  };

  const handleChannelPick = channel => {
    if (previewChannel && channelKey(previewChannel) === channelKey(channel)) openPlayer(channel, screen);
    else setPreviewChannel(channel);
  };

  const channelListProps = {
    channels: visibleChannels, groups, programs, programMap, logos, now, settings,
    selectedId, onSelect: setSelectedId, onOpen: channel => openPlayer(channel, screen),
    favoriteIds, onToggleFavorite: toggleFavorite, refreshing, onRefresh: refresh,
    query, onQuery: setQuery, activeGroup, onGroup: setActiveGroup,
    sortedGroups, epgError, error, loading, syncProgress, syncEvents, syncElapsed, listRef, rowRefs,
  };

  return (
    <View style={styles.root}>
      <StatusBar hidden />
      {screen === 'boot' && <LoadingScreen title="IPTV Player" detail={status} progress={syncProgress} events={syncEvents} elapsed={syncElapsed} onSettings={() => setScreen('settings')} />}
      {screen === 'settings' && (
        <SettingsScreen
          settings={settings || settingsLib.defaults()}
          error={error}
          status={loading ? status : ''}
          loading={loading}
          progress={syncProgress}
          events={syncEvents}
          elapsed={syncElapsed}
          onSave={saveSettings}
          onReset={resetSavedSettings}
          onBack={handleBack}
          canGoBack={!!(settings && settingsLib.isConfigured(settings) && channels.length)}
        />
      )}
      {screen === 'channels' && <ChannelsScreen {...channelListProps} title="Live channels" previewChannel={previewChannel} onOpen={handleChannelPick} onFullscreen={channel => openPlayer(channel, screen)} onGuide={() => setScreen('guide')} onFavorites={() => { setScreen('favorites'); setActiveGroup('all'); }} onSettings={() => setScreen('settings')} onSelectAll={() => { setScreen('channels'); setActiveGroup('all'); }} />}
      {screen === 'favorites' && <ChannelsScreen {...channelListProps} title="Favourites" previewChannel={previewChannel} onOpen={handleChannelPick} onFullscreen={channel => openPlayer(channel, screen)} onGuide={() => setScreen('guide')} onFavorites={() => setScreen('channels')} onSettings={() => setScreen('settings')} onSelectAll={() => { setScreen('channels'); setActiveGroup('all'); }} />}
      {screen === 'guide' && <GuideScreen {...channelListProps} onChannels={() => setScreen('channels')} onFavorites={() => setScreen('favorites')} onSettings={() => setScreen('settings')} />}
      {screen === 'player' && playback && (
        <PlayerScreen
          key={channelKey(playback)} channel={playback} channels={channels} groups={groups} settings={settings}
          programMap={programMap} now={now} favoriteIds={favoriteIds}
          onToggleFavorite={toggleFavorite} onBack={closePlayer}
          onChangeChannel={channel => { setPlayback(channel); setSelectedId(channelKey(channel)); }}
        />
      )}
    </View>
  );
}

function SettingsScreen({settings, error, status, loading, progress, events, elapsed, onSave, onReset, onBack, canGoBack}) {
  const [draft, setDraft] = useState(settings);
  const [message, setMessage] = useState('');
  const [confirmReset, setConfirmReset] = useState(false);
  const source = draft.playlistSource || 'api';
  useEffect(() => { setDraft(settings); }, [settings]);

  const patch = (key, value) => setDraft(current => ({...current, [key]: value}));
  async function save() {
    setMessage('');
    const normalized = settingsLib.normalize(draft);
    if (!settingsLib.isConfigured(normalized)) {
      setMessage(source === 'm3u' ? 'Enter a valid playlist URL.' : source === 'api' && draft.epgSource === 'xmltv' && !draft.epgProfile ? 'Enter the XMLTV profile name.' : 'Enter a valid server URL, username, and password.');
      return;
    }
    setMessage('');
    await onSave(normalized);
  }

  return (
    <ScrollView contentContainerStyle={styles.settingsWrap}>
      <View style={styles.settingsTop}>
        <View><Text style={styles.eyebrow}>IPTV PLAYER · SETUP · v{APP_VERSION}</Text><Text style={styles.title}>Connect your service</Text><Text style={styles.subTitle}>Your credentials are saved locally on this TV.</Text></View>
        {canGoBack && <ActionButton label="Back to channels" onPress={onBack} />}
      </View>
      <View style={styles.settingsPanel}>
        <Text style={styles.sectionLabel}>PLAYLIST SOURCE</Text>
        <View style={styles.sourceRow}>
          {[
            ['api', 'Dispatcharr API'], ['xtreme', 'Xtream Codes'], ['m3u', 'M3U playlist'],
          ].map(([value, label]) => <ChoiceButton key={value} label={label} active={source === value} onPress={() => { patch('playlistSource', value); setMessage(''); }} />)}
        </View>
        {source === 'm3u' ? (
          <>
            <LabeledInput label="Playlist URL" value={draft.playlistUrl} onChangeText={value => patch('playlistUrl', value)} placeholder="https://provider.example/playlist.m3u" />
            <LabeledInput label="XMLTV EPG URL (optional)" value={draft.epgUrl} onChangeText={value => patch('epgUrl', value)} placeholder="https://provider.example/guide.xml" />
          </>
        ) : (
          <>
            <LabeledInput label="Server URL" value={draft.serverUrl} onChangeText={value => patch('serverUrl', value)} placeholder="http://192.168.1.10:8080" />
            <LabeledInput label="Username" value={draft.username} onChangeText={value => patch('username', value)} placeholder="Service username" />
            <LabeledInput label="Password" value={draft.password} onChangeText={value => patch('password', value)} placeholder="Service password" secureTextEntry />
          </>
        )}
        {source === 'api' && (
          <>
            <Text style={[styles.sectionLabel, styles.epgLabel]}>PROGRAM GUIDE</Text>
            <View style={styles.sourceRow}>
              <ChoiceButton label="Dispatcharr API" active={draft.epgSource !== 'xmltv'} onPress={() => patch('epgSource', 'api')} />
              <ChoiceButton label="XMLTV profile" active={draft.epgSource === 'xmltv'} onPress={() => patch('epgSource', 'xmltv')} />
            </View>
            {draft.epgSource === 'xmltv' && <LabeledInput label="XMLTV profile name" value={draft.epgProfile} onChangeText={value => patch('epgProfile', value)} placeholder="family" />}
          </>
        )}
        {message ? <Text style={styles.noticeText}>{message}</Text> : null}
        {status ? <Text style={styles.noticeText}>{status}</Text> : null}
        {error ? <Text style={styles.errorText}>{error}</Text> : null}
        {events && events.length > 0 ? <SyncProgressPanel progress={progress} events={events} elapsed={elapsed} loading={loading} compact /> : null}
        <View style={styles.formActions}>
          <Pressable onPress={save} disabled={!!status} style={({focused}) => [styles.primaryButton, focused && styles.focusedButton, status && styles.disabledButton]}>
            {status ? <ActivityIndicator color="#071018" /> : <Text style={styles.primaryButtonText}>Save & load channels</Text>}
          </Pressable>
          <Text style={styles.settingsFoot}>Sources: Dispatcharr API, Xtream Codes, or standard M3U.</Text>
        </View>
        {confirmReset ? <View style={styles.resetConfirm}>
          <Text style={styles.resetConfirmText}>Stop the current sync and clear the saved server URL, username, password, and API token? Your favourites and sync history will stay.</Text>
          <View style={styles.resetActions}>
            <Pressable onPress={() => setConfirmReset(false)} style={({focused}) => [styles.secondaryButton, focused && styles.playerButtonFocused]}><Text style={styles.secondaryButtonText}>Keep settings</Text></Pressable>
            <Pressable onPress={async () => { setConfirmReset(false); await onReset(); }} style={({focused}) => [styles.resetButton, focused && styles.playerButtonFocused]}><Text style={styles.resetButtonText}>Clear saved setup</Text></Pressable>
          </View>
        </View> : <Pressable onPress={() => { setMessage(''); setConfirmReset(true); }} style={({focused}) => [styles.resetLink, focused && styles.playerButtonFocused]}><Text style={styles.resetLinkText}>Clear saved setup…</Text></Pressable>}
      </View>
    </ScrollView>
  );
}

function LabeledInput({label, value, onChangeText, placeholder, secureTextEntry}) {
  return <View style={styles.field}>
    <Text style={styles.fieldLabel}>{label}</Text>
    <TextInput style={styles.input} value={value || ''} onChangeText={onChangeText} placeholder={placeholder} placeholderTextColor="#758398" secureTextEntry={!!secureTextEntry} autoCapitalize="none" autoCorrect={false} selectTextOnFocus />
  </View>;
}

function ChannelsScreen(props) {
  const {title, onGuide, onFavorites, onSettings, onSelectAll} = props;
  const busy = props.refreshing || props.loading;
  // Avoid FlatList's native RefreshControl while syncing: on webOS it can steal focus/touches.
  // The sync panel and top-bar refresh button provide progress and refresh feedback instead.
  return <View style={styles.root}>
    <TopBar title={title} active={title === 'Favourites' ? 'favorites' : 'channels'} onChannels={onSelectAll} onGuide={onGuide} onFavorites={onFavorites} onSettings={onSettings} onRefresh={props.onRefresh} refreshing={busy} />
    {props.error ? <NoticeBanner text={`Refresh failed: ${props.error}`} error /> : null}
    {props.epgError ? <NoticeBanner text={`Guide data is unavailable: ${props.epgError}`} /> : null}
    {props.loading && props.channels.length > 0 ? <SyncProgressPanel progress={props.syncProgress} events={props.syncEvents} elapsed={props.syncElapsed} loading compact /> : null}
    <View style={styles.searchRow}>
      <TextInput style={styles.searchInput} value={props.query} onChangeText={props.onQuery} placeholder="Search channels or groups" placeholderTextColor="#778396" returnKeyType="search" />
      {props.query ? <Pressable onPress={() => props.onQuery('')} style={styles.clearSearch}><Text style={styles.clearSearchText}>Clear</Text></Pressable> : null}
      <Text style={styles.channelCount}>{props.channels.length} channels</Text>
    </View>
    <ScrollView horizontal style={styles.groupFilterScroll} showsHorizontalScrollIndicator={false} contentContainerStyle={styles.groupFilters}>
      <ChoiceButton label="All groups" active={props.activeGroup === 'all'} onPress={() => props.onGroup('all')} compact />
      {props.sortedGroups.map(([id, name]) => <ChoiceButton key={id} label={name} active={props.activeGroup === name} onPress={() => props.onGroup(name)} compact />)}
    </ScrollView>
    {props.loading && !props.channels.length ? <LoadingScreen title="Loading channels" detail="Fetching your lineup and guide…" progress={props.syncProgress} events={props.syncEvents} elapsed={props.syncElapsed} onSettings={onSettings} /> : <View style={styles.channelWorkspace}>
      <View style={styles.channelBrowserPane}>
        {props.channels.length ? <FlatList
          ref={props.listRef} data={props.channels} keyExtractor={channelKey} extraData={`${props.selectedId}|${props.favoriteIds.join(',')}|${props.programs.length}`}
          contentContainerStyle={styles.channelList} showsVerticalScrollIndicator={false}
          onScrollToIndexFailed={info => setTimeout(() => props.listRef.current?.scrollToIndex?.({index: info.index, animated: true}), 250)}
          renderItem={({item, index}) => <ChannelRow
            ref={node => { props.rowRefs.current[index] = node; }} channel={item} index={index} groups={props.groups} logos={props.logos}
            selected={channelKey(item) === props.selectedId} favorite={props.favoriteIds.includes(channelKey(item))}
            now={props.now} programs={programsFor(item, props.programMap)} onSelect={() => props.onSelect(channelKey(item))}
            onOpen={() => props.onOpen(item)} onToggleFavorite={() => props.onToggleFavorite(item)}
          />}
        /> : <EmptyState title={title === 'Favourites' ? 'No saved channels' : 'No matching channels'} detail={title === 'Favourites' ? 'Use the heart button on a channel to add it here.' : 'Try another search or group, or check your playlist settings.'} />}
      </View>
      <ChannelPreviewPane
        key={props.previewChannel ? channelKey(props.previewChannel) : 'no-preview'}
        channel={props.previewChannel} settings={props.settings} groups={props.groups} programMap={props.programMap} now={props.now}
        onFullscreen={props.onFullscreen} />
    </View>}
    <BottomHint count={props.channels.length} />
  </View>;
}

function GuideScreen(props) {
  const [windowStart, setWindowStart] = useState(() => floorGuideWindow(Date.now()));
  const prevHours = Math.max(GUIDE_WINDOW_HOURS, Number(props.settings?.gridPrevHours) || 0);
  const days = Math.max(1, Number(props.settings?.gridDays) || 1);
  const minStart = floorGuideWindow(props.now - prevHours * HOUR_MS);
  const maxStart = floorGuideWindow(props.now + days * 24 * HOUR_MS);
  const windowEnd = windowStart + GUIDE_WINDOW_MS;
  const canPrev = windowStart > minStart;
  const canNext = windowStart < maxStart;
  const changeWindow = delta => setWindowStart(value => Math.max(minStart, Math.min(maxStart, value + delta * GUIDE_WINDOW_MS)));
  const ticks = Array.from({length: GUIDE_WINDOW_HOURS + 1}, (_, index) => windowStart + index * HOUR_MS);
  const rangeLabel = `${util.fmtDay(windowStart)}  ·  ${util.fmtClock(windowStart)} – ${util.fmtClock(windowEnd)}`;
  return <View style={styles.root}>
    <TopBar title="Program guide" active="guide" onChannels={props.onChannels} onGuide={() => {}} onFavorites={props.onFavorites} onSettings={props.onSettings} onRefresh={props.onRefresh} refreshing={props.refreshing} />
    {props.error ? <NoticeBanner text={`Refresh failed: ${props.error}`} error /> : null}
    {props.epgError ? <NoticeBanner text={`Guide data is unavailable: ${props.epgError}`} /> : null}
    <View style={styles.guideToolbar}>
      <View><Text style={styles.guideIntroTitle}>TV Guide</Text><Text style={styles.guideRange}>{rangeLabel}</Text></View>
      <View style={styles.guideNavButtons}>
        <ActionButton label="‹  6 hours" disabled={!canPrev} onPress={() => changeWindow(-1)} />
        <ActionButton label="Now" onPress={() => setWindowStart(floorGuideWindow(props.now))} />
        <ActionButton label="6 hours  ›" disabled={!canNext} onPress={() => changeWindow(1)} />
      </View>
    </View>
    <View style={styles.guideTableHeader}>
      <Text style={styles.guideColumnHeading}>CHANNEL</Text>
      <View style={[styles.timeScale, {width: GUIDE_TIMELINE_WIDTH}]}>
        {ticks.map((tick, index) => index < GUIDE_WINDOW_HOURS ? <View key={tick} style={[styles.timeTick, {left: index * GUIDE_HOUR_WIDTH}]}><Text style={styles.timeTickText}>{util.fmtClock(tick)}</Text></View> : null)}
        <View style={[styles.timeEndTick, {left: GUIDE_TIMELINE_WIDTH - 1}]} />
      </View>
      <View style={styles.guideHeartSpacer} />
    </View>
    {props.channels.length ? <FlatList
      ref={props.listRef} data={props.channels} keyExtractor={channelKey} contentContainerStyle={styles.guideList} showsVerticalScrollIndicator={false}
      renderItem={({item, index}) => <GuideRow
        ref={node => { props.rowRefs.current[index] = node; }} channel={item} groups={props.groups} now={props.now}
        programs={programsFor(item, props.programMap)} windowStart={windowStart} windowEnd={windowEnd}
        selected={channelKey(item) === props.selectedId} favorite={props.favoriteIds.includes(channelKey(item))}
        onSelect={() => props.onSelect(channelKey(item))} onOpen={() => props.onOpen(item)}
        onToggleFavorite={() => props.onToggleFavorite(item)}
      />}
      getItemLayout={(_, index) => ({length: 111, offset: 111 * index, index})}
    /> : <EmptyState title="Guide is empty" detail={props.epgError || 'No channel data is available yet.'} />}
    <BottomHint count={props.channels.length} guide />
  </View>;
}

function TopBar({title, active, onChannels, onGuide, onFavorites, onSettings, onRefresh, refreshing}) {
  return <View style={styles.topBar}>
    <View style={styles.brandBlock}><View style={styles.brandMark}><View style={[styles.brandMarkBar, {height: 12, opacity: 0.62}]}/><View style={[styles.brandMarkBar, {height: 21, opacity: 0.82}]}/><View style={[styles.brandMarkBar, {height: 28}]}/></View><View><Text style={styles.brand}>IPTV <Text style={styles.brandGold}>PLAYER</Text></Text><Text style={styles.brandSub}>{title.toUpperCase()} · v{APP_VERSION}</Text></View></View>
    <View style={styles.topActions}>
      <ActionButton label="Channels" active={active === 'channels'} onPress={onChannels} />
      <ActionButton label="Guide" active={active === 'guide'} onPress={onGuide} />
      <ActionButton label="Favourites" active={active === 'favorites'} onPress={onFavorites} />
      <ActionButton label={refreshing ? 'Refreshing…' : 'Refresh'} onPress={onRefresh} disabled={refreshing} />
      <ActionButton label="Settings" onPress={onSettings} />
    </View>
  </View>;
}

const ChannelRow = React.forwardRef(function ChannelRow({channel, index, groups, logos, selected, favorite, now, programs, onSelect, onOpen, onToggleFavorite}, ref) {
  const current = epg.programAt(programs, now);
  const next = epg.nextProgram(programs, now);
  const currentProgress = current ? epg.progress(current, now) : 0;
  const logoUrl = channel.logoUrl || logoImageUrl(channel, logos);
  return <View style={[styles.channelRow, selected && styles.channelRowSelected]}>
    <Pressable ref={ref} onFocus={onSelect} onPress={onOpen} style={({focused}) => [styles.channelPrimary, focused && styles.channelRowFocused]}>
      <View style={styles.rowNumber}><Text style={styles.rowNumberText}>{channel.effective_channel_number ?? channel.channel_number ?? index + 1}</Text></View>
      <View style={styles.logoShell}>{logoUrl ? <Image source={{uri: logoUrl}} style={styles.logoImage} resizeMode="contain" /> : <Text style={styles.logoFallback}>{initials(channel.effective_name || channel.name)}</Text>}</View>
      <View style={styles.channelMain}>
        <View style={styles.channelTitleRow}><Text numberOfLines={1} style={styles.channelTitle}>{channel.effective_name || channel.name || 'Channel'}</Text><Text style={styles.groupPill}>{getGroupName(channel, groups) || 'LIVE'}</Text></View>
        <Text numberOfLines={1} style={styles.programLine}>{current ? `${util.fmtClock(current.startMs)}  ${current.title || 'Live programme'}` : 'Programme information unavailable'}</Text>
        {current ? <View style={styles.progressTrack}><View style={[styles.progressFill, {width: `${Math.round(currentProgress * 100)}%`}]} /></View> : null}
        <Text numberOfLines={1} style={styles.nextLine}>{next ? `NEXT  ${util.fmtClock(next.startMs)}  ·  ${next.title || 'Untitled'}` : (current ? 'No further listings' : 'Press OK to watch live')}</Text>
      </View>
      <Text style={styles.openArrow}>›</Text>
    </Pressable>
    <Pressable onPress={onToggleFavorite} onFocus={onSelect} style={styles.heartButton} accessibilityLabel={favorite ? 'Remove favourite' : 'Add favourite'}><Text style={[styles.heartText, favorite && styles.heartOn]}>{favorite ? '♥' : '♡'}</Text></Pressable>
  </View>;
});

const GuideRow = React.forwardRef(function GuideRow({channel, groups, now, programs, windowStart, windowEnd, selected, favorite, onSelect, onOpen, onToggleFavorite}, ref) {
  const visible = programs.filter(program => program.endMs > windowStart && program.startMs < windowEnd);
  const id = channelKey(channel);
  return <View style={[styles.guideRow, selected && styles.channelRowSelected]}>
    <Pressable ref={ref} onFocus={onSelect} onPress={onOpen} style={({focused}) => [styles.guideChannelButton, focused && styles.channelRowFocused]}>
      <Text style={styles.guideNumber}>{channel.effective_channel_number ?? channel.channel_number ?? '—'}</Text>
      <Text numberOfLines={1} style={styles.guideChannelName}>{channel.effective_name || channel.name || 'Channel'}</Text>
      <Text numberOfLines={1} style={styles.guideGroup}>{getGroupName(channel, groups) || 'Live channel'}</Text>
    </Pressable>
    <View style={[styles.timelineTrack, {width: GUIDE_TIMELINE_WIDTH}]}>
      {Array.from({length: GUIDE_WINDOW_HOURS + 1}, (_, index) => <View key={`tick-${index}`} pointerEvents="none" style={[styles.timelineGridLine, {left: index * GUIDE_HOUR_WIDTH}]} />)}
      {visible.map((program, index) => {
        const clippedStart = Math.max(program.startMs, windowStart);
        const clippedEnd = Math.min(program.endMs, windowEnd);
        const left = ((clippedStart - windowStart) / GUIDE_WINDOW_MS) * GUIDE_TIMELINE_WIDTH;
        const width = Math.max(44, ((clippedEnd - clippedStart) / GUIDE_WINDOW_MS) * GUIDE_TIMELINE_WIDTH - 3);
        const live = program.startMs <= now && program.endMs > now;
        return <Pressable key={`${id}-${program.startMs}-${index}`} onFocus={onSelect} onPress={onOpen} style={({focused}) => [styles.programBlock, {left, width}, live && styles.programBlockLive, focused && styles.programBlockFocused]}>
          <Text numberOfLines={2} style={styles.programBlockTitle}>{program.title || 'Untitled programme'}</Text>
          <Text numberOfLines={1} style={styles.programBlockTime}>{util.fmtClock(program.startMs)} – {util.fmtClock(program.endMs)}</Text>
          {live ? <View style={styles.programLiveMark}><View style={styles.liveDot}/><Text style={styles.programLiveText}>NOW</Text></View> : null}
        </Pressable>;
      })}
      {visible.length === 0 ? <Text style={styles.noGuideText}>No programme data for this window</Text> : null}
    </View>
    <Pressable onPress={onToggleFavorite} onFocus={onSelect} style={styles.guideHeart} accessibilityLabel={favorite ? 'Remove favourite' : 'Add favourite'}><Text style={[styles.heartText, favorite && styles.heartOn]}>{favorite ? '♥' : '♡'}</Text></Pressable>
  </View>;
});

function ChannelPreviewPane({channel, settings, groups, programMap, now, onFullscreen}) {
  const [loadError, setLoadError] = useState('');
  const [buffering, setBuffering] = useState(true);
  const [attempt, setAttempt] = useState(0);
  const streamUrl = useMemo(() => {
    if (!channel) return null;
    try { return dataLib.makeClient(settings).streamUrl(channel); }
    catch (e) { return null; }
  }, [channel, settings, attempt]);
  if (!channel) return <View style={[styles.channelPreviewPane, styles.previewEmpty]}>
    <Text style={styles.previewEmptyTitle}>Channel preview</Text>
    <Text style={styles.previewEmptyText}>Select a channel on the left once to start previewing. Select it again or choose Full screen to watch.</Text>
  </View>;

  const programList = programsFor(channel, programMap);
  const currentProgram = epg.programAt(programList, now);
  const nextProgram = epg.nextProgram(programList, now);
  return <View style={styles.channelPreviewPane}>
    <View style={styles.previewHeadingRow}>
      <View style={styles.previewHeadingText}>
        <Text style={styles.previewEyebrow}>CHANNEL PREVIEW</Text>
        <Text numberOfLines={1} style={styles.previewChannelTitle}>{channel.effective_name || channel.name || 'Live channel'}</Text>
        <Text style={styles.previewChannelMeta}>{channel.effective_channel_number ?? channel.channel_number ?? '—'}  ·  {getGroupName(channel, groups) || 'LIVE'}</Text>
      </View>
      <Pressable onPress={() => onFullscreen(channel)} style={({focused}) => [styles.previewFullscreenButton, focused && styles.playerButtonFocused]}>
        <Text style={styles.previewFullscreenText}>Full screen</Text>
      </Pressable>
    </View>
    <View style={styles.previewVideoFrame}>
      {streamUrl ? <Video
        key={`${channelKey(channel)}-${attempt}`}
        source={{uri: streamUrl}}
        style={styles.previewVideo}
        resizeMode="contain"
        paused={false}
        repeat
        loadTimeout={45000}
        onLoad={() => { setBuffering(false); setLoadError(''); }}
        onBuffer={event => setBuffering(!!event?.isBuffering)}
        onError={event => { setBuffering(false); setLoadError(event?.error?.errorText || event?.error?.errorString || 'The stream could not be played.'); }}
      /> : null}
      {buffering && !loadError ? <View pointerEvents="none" style={styles.previewBuffering}><ActivityIndicator size="large" color={FALLBACK_COLOR}/><Text style={styles.previewBufferingText}>Starting stream…</Text></View> : null}
      {loadError || !streamUrl ? <View style={styles.previewError}>
        <Text style={styles.previewErrorText}>{loadError || 'No stream URL is available for this channel.'}</Text>
        <Pressable onPress={() => { setLoadError(''); setBuffering(true); setAttempt(value => value + 1); }} style={({focused}) => [styles.playerButton, focused && styles.playerButtonFocused]}><Text style={styles.playerButtonText}>Retry</Text></Pressable>
      </View> : null}
    </View>
    <View style={styles.previewProgramme}>
      {currentProgram ? <Text numberOfLines={2} style={styles.previewProgramText}>NOW  {util.fmtClock(currentProgram.startMs)}  ·  {currentProgram.title || 'Live programme'}</Text> : <Text style={styles.previewProgramMuted}>Guide details appear here when available.</Text>}
      {nextProgram ? <Text numberOfLines={1} style={styles.previewProgramMuted}>NEXT  {util.fmtClock(nextProgram.startMs)}  ·  {nextProgram.title || 'Untitled'}</Text> : null}
    </View>
    <Text style={styles.previewHint}>OK on the selected channel again for full screen</Text>
  </View>;
}

function PlayerScreen({channel, channels, groups, settings, programMap, now, favoriteIds, onToggleFavorite, onBack, onChangeChannel}) {
  const [loadError, setLoadError] = useState('');
  const [buffering, setBuffering] = useState(true);
  const [attempt, setAttempt] = useState(0);
  const [showChrome, setShowChrome] = useState(true);
  const [lastInteraction, setLastInteraction] = useState(0);
  const interact = useCallback(() => {
    setShowChrome(true);
    setLastInteraction(value => value + 1);
  }, []);
  useEffect(() => {
    if (!showChrome || buffering || loadError) return undefined;
    const timer = setTimeout(() => setShowChrome(false), 5000);
    return () => clearTimeout(timer);
  }, [showChrome, buffering, loadError, lastInteraction]);
  useTVEventHandler(event => {
    if (event && event.eventKeyAction === 0) interact();
  });
  const streamUrl = useMemo(() => {
    try { return dataLib.makeClient(settings).streamUrl(channel); }
    catch (e) { return null; }
  }, [settings, channel, attempt]);
  const channelIndex = channels.findIndex(item => channelKey(item) === channelKey(channel));
  const programList = programsFor(channel, programMap);
  const currentProgram = epg.programAt(programList, now);
  const nextProgram = epg.nextProgram(programList, now);
  const favorite = favoriteIds.includes(channelKey(channel));
  const chromeVisible = showChrome || buffering || !!loadError;
  const moveChannel = delta => {
    if (!channels.length || typeof onChangeChannel !== 'function') return;
    const next = (Math.max(0, channelIndex) + delta + channels.length) % channels.length;
    setLoadError('');
    setBuffering(true);
    setAttempt(value => value + 1);
    onChangeChannel(channels[next]);
  };
  return <View style={styles.playerRoot}>
    {streamUrl ? <Video
      key={`${channelKey(channel)}-${attempt}`}
      source={{uri: streamUrl}}
      style={styles.video}
      resizeMode="contain"
      paused={false}
      repeat
      loadTimeout={45000}
      onLoad={() => { setBuffering(false); setLoadError(''); }}
      onBuffer={event => setBuffering(!!event?.isBuffering)}
      onError={event => { setBuffering(false); setLoadError(event?.error?.errorText || event?.error?.errorString || 'The stream could not be played.'); }}
    /> : null}
    {!chromeVisible ? <Pressable focusable={false} onPress={interact} onHoverIn={interact} style={styles.playerRevealSurface} /> : null}
    {buffering && !loadError ? <View pointerEvents="none" style={styles.playerLoading}><ActivityIndicator size="large" color={FALLBACK_COLOR}/><Text style={styles.playerLoadingText}>Starting live stream…</Text></View> : null}
    {loadError || !streamUrl ? <View style={styles.playerFailure}><Text style={styles.playerFailureTitle}>Stream unavailable</Text><Text style={styles.playerFailureText}>{loadError || 'No stream URL is available for this channel.'}</Text><Pressable onPress={() => { interact(); setLoadError(''); setBuffering(true); setAttempt(value => value + 1); }} onFocus={interact} onHoverIn={interact} style={({focused}) => [styles.playerButton, focused && styles.playerButtonFocused]}><Text style={styles.playerButtonText}>Retry</Text></Pressable></View> : null}
    {chromeVisible ? <>
      <View style={styles.playerTop}>
        <Pressable onPress={() => { interact(); onBack(); }} onFocus={interact} onHoverIn={interact} style={({focused}) => [styles.playerButton, focused && styles.playerButtonFocused]}><Text style={styles.playerButtonText}>‹  Channels</Text></Pressable>
        <View style={styles.playerActions}>
          <Pressable onPress={() => { interact(); moveChannel(-1); }} onFocus={interact} onHoverIn={interact} style={({focused}) => [styles.playerButton, focused && styles.playerButtonFocused]}><Text style={styles.playerButtonText}>‹ Previous</Text></Pressable>
          <Pressable onPress={() => { interact(); moveChannel(1); }} onFocus={interact} onHoverIn={interact} style={({focused}) => [styles.playerButton, focused && styles.playerButtonFocused]}><Text style={styles.playerButtonText}>Next ›</Text></Pressable>
          <Pressable onPress={() => { interact(); onToggleFavorite(channel); }} onFocus={interact} onHoverIn={interact} style={({focused}) => [styles.playerButton, focused && styles.playerButtonFocused]}><Text style={styles.playerButtonText}>{favorite ? '♥ Favourite' : '♡ Favourite'}</Text></Pressable>
        </View>
      </View>
      <View pointerEvents="none" style={styles.playerBottom}>
        <View style={styles.playerInfo}>
          <Text style={styles.playerChannelNumber}>{channel.effective_channel_number ?? channel.channel_number ?? channelIndex + 1}  ·  {getGroupName(channel, groups) || 'LIVE'}</Text>
          <Text numberOfLines={1} style={styles.playerChannelTitle}>{channel.effective_name || channel.name || 'Live channel'}</Text>
          <View style={styles.playerLive}><View style={styles.liveDot}/><Text style={styles.playerLiveText}>{buffering ? 'CONNECTING' : 'LIVE'}</Text></View>
          {currentProgram ? <Text numberOfLines={1} style={styles.playerProgram}>{util.fmtClock(currentProgram.startMs)}  {currentProgram.title || 'Live programme'}</Text> : null}
          {nextProgram ? <Text numberOfLines={1} style={styles.playerNext}>NEXT  {util.fmtClock(nextProgram.startMs)}  ·  {nextProgram.title || 'Untitled'}</Text> : null}
          {loadError ? <Text style={styles.playerErrorText}>{loadError}</Text> : null}
        </View>
      </View>
      <Text pointerEvents="none" style={styles.playerHint}>BACK  CHANNELS  ·  CHANNEL UP/DOWN TO ZAP</Text>
    </> : null}
  </View>;
}

function ActionButton({label, onPress, active, disabled}) {
  return <Pressable onPress={onPress} disabled={disabled} style={({focused}) => [styles.actionButton, active && styles.actionButtonActive, focused && styles.actionButtonFocused, disabled && styles.disabledButton]}><Text style={[styles.actionText, active && styles.actionTextActive]}>{label}</Text></Pressable>;
}
function ChoiceButton({label, active, onPress, compact}) {
  return <Pressable onPress={onPress} style={({focused}) => [styles.choiceButton, active && styles.choiceButtonActive, focused && styles.choiceButtonFocused, compact && styles.choiceButtonCompact]}><Text numberOfLines={1} style={[styles.choiceText, active && styles.choiceTextActive, compact && styles.choiceTextCompact]}>{label}</Text></Pressable>;
}
function NoticeBanner({text, error: isError}) { return <View style={[styles.noticeBanner, isError && styles.errorBanner]}><Text style={[styles.noticeBannerText, isError && styles.errorBannerText]}>{text}</Text></View>; }
function EmptyState({title, detail}) { return <View style={styles.empty}><Text style={styles.emptyTitle}>{title}</Text><Text style={styles.emptyDetail}>{detail}</Text></View>; }
function LoadingScreen({title, detail, progress, events, elapsed, onSettings}) {
  return <View style={styles.center}>
    <ActivityIndicator size="large" color={FALLBACK_COLOR}/>
    <Text style={[styles.big, {marginTop: 22}]}>{title}</Text>
    <Text style={styles.syncPercent}>Version {APP_VERSION}</Text>
    <Text style={styles.dim}>{detail}</Text>
    {events && events.length > 0 ? <SyncProgressPanel progress={progress} events={events} elapsed={elapsed} loading /> : null}
    {onSettings ? <Pressable onPress={onSettings} style={({focused}) => [styles.actionButton, styles.loadingSettingsButton, focused && styles.actionButtonFocused]}><Text style={styles.actionText}>Open Settings</Text></Pressable> : null}
  </View>;
}
function SyncProgressPanel({progress, events, elapsed, loading, compact}) {
  const percent = Math.max(0, Math.min(100, Number(progress) || 0));
  const recent = (events || []).slice(-5);
  return <View style={compact ? styles.syncPanelCompact : styles.syncPanel}>
    <View style={styles.syncHeader}>
      <Text style={styles.syncHeading}>SYNC DETAILS</Text>
      <Text style={styles.syncPercent}>{Math.round(percent)}%  ·  {formatElapsed(elapsed)}</Text>
    </View>
    <View style={styles.syncTrack}><View style={[styles.syncFill, {width: `${percent}%`}]} /></View>
    <View style={styles.syncEvents}>
      {recent.map((event, index) => <View key={`${event.at || index}-${index}`} style={styles.syncEventRow}>
        <Text style={styles.syncTime}>{formatLogTime(event.at)}</Text>
        <Text style={[styles.syncBullet, event.kind === 'error' && styles.syncError, event.kind === 'warning' && styles.syncWarning]}>{event.kind === 'error' ? '×' : event.kind === 'warning' ? '!' : '•'}</Text>
        <Text numberOfLines={2} style={[styles.syncEventText, event.kind === 'error' && styles.syncError]}>{event.message}</Text>
      </View>)}
      {loading && recent.length === 0 ? <Text style={styles.syncEventText}>Waiting for the first server response…</Text> : null}
    </View>
  </View>;
}
function safeSyncMessage(value) {
  return String(value || '')
    .replace(/(https?:\/\/)[^/\s:@]+:[^/\s@]+@/gi, '$1[redacted]@')
    .replace(/([?&](?:username|password|token|access_token)=)[^&\s]*/gi, '$1[redacted]')
    .slice(0, 220);
}
function formatElapsed(seconds) {
  const value = Math.max(0, Number(seconds) || 0);
  const minutes = Math.floor(value / 60);
  const remainder = value % 60;
  return minutes ? `${minutes}m ${String(remainder).padStart(2, '0')}s` : `${remainder}s`;
}
function formatLogTime(value) {
  try { return new Date(value).toLocaleTimeString([], {hour: '2-digit', minute: '2-digit', second: '2-digit'}); }
  catch (e) { return ''; }
}
function BottomHint({count, guide}) { return <View style={styles.bottomHint}><Text style={styles.bottomHintText}>{count} CHANNELS</Text><Text style={styles.bottomHintText}>{guide ? 'OK WATCH  ·  BACK CHANNELS' : '↑ ↓ BROWSE  ·  OK WATCH  ·  BACK'}</Text></View>; }
function floorGuideWindow(value) { return Math.floor(value / GUIDE_WINDOW_MS) * GUIDE_WINDOW_MS; }
function getGroupName(channel, groups) {
  if (!channel) return '';
  if (channel.groupName) return channel.groupName;
  const id = channel.channel_group_id ?? channel.groupId;
  return id != null ? (groups?.[String(id)] || '') : '';
}
function channelKey(channel) { return String(channel?.uuid || channel?.stream_id || channel?.streamUrl || channel?.id || channel?.name || 'unknown'); }
function programsFor(channel, map) {
  const tvgId = epg.channelTvgIdOf(channel);
  return tvgId ? (map.get(tvgId) || []) : [];
}
function initials(name) { return String(name || 'TV').split(/\s+/).slice(0, 2).map(part => part[0] || '').join('').toUpperCase(); }
function logoImageUrl(channel, logos) {
  const id = channel.effective_logo_id ?? channel.logo_id;
  const logo = id != null ? logos?.[String(id)] : null;
  return logo?.cache_url || logo?.url || logo?.image || logo?.logo_url || null;
}

const styles = StyleSheet.create({
  root: {flex: 1, backgroundColor: '#0b1016'},
  center: {flex: 1, alignItems: 'center', justifyContent: 'center', padding: 50, backgroundColor: '#0b1016'},
  big: {color: '#edf2f8', fontSize: 38, fontWeight: '700'},
  dim: {color: '#95a2b5', fontSize: 20, marginTop: 8},
  syncPanel: {width: 760, maxWidth: '92%', marginTop: 28, padding: 20, borderRadius: 10, borderWidth: 1, borderColor: '#293748', backgroundColor: '#111a24'},
  syncPanelCompact: {width: '100%', marginTop: 12, padding: 12, borderRadius: 7, borderWidth: 1, borderColor: '#293748', backgroundColor: '#111a24'},
  loadingSettingsButton: {marginTop: 18},
  syncHeader: {flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginBottom: 10},
  syncHeading: {color: '#9ba9ba', fontSize: 11, fontWeight: '800', letterSpacing: 1.5},
  syncPercent: {color: '#e5d0a5', fontSize: 13, fontWeight: '700'},
  syncTrack: {height: 8, backgroundColor: '#243141', borderRadius: 5, overflow: 'hidden'},
  syncFill: {height: 8, backgroundColor: '#50c4f2', borderRadius: 5},
  syncEvents: {marginTop: 10, gap: 4},
  syncEventRow: {flexDirection: 'row', alignItems: 'flex-start', gap: 7},
  syncTime: {width: 60, color: '#647487', fontSize: 10, lineHeight: 17, fontVariant: ['tabular-nums']},
  syncBullet: {color: '#6fb8d6', width: 13, fontSize: 14, fontWeight: '800'},
  syncWarning: {color: '#e5bf69'},
  syncError: {color: '#ff9f9a'},
  syncEventText: {color: '#aab7c6', fontSize: 12, lineHeight: 17, flexShrink: 1},
  title: {color: '#edf2f8', fontSize: 40, fontWeight: '700'},
  subTitle: {color: '#9ba8b9', fontSize: 19, marginTop: 10},
  topBar: {height: 92, paddingHorizontal: 42, borderBottomWidth: 1, borderBottomColor: '#212c3a', backgroundColor: '#101720', flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between'},
  brandBlock: {flexDirection: 'row', alignItems: 'center', gap: 14},
  brandMark: {width: 30, height: 30, flexDirection: 'row', alignItems: 'flex-end', gap: 4},
  brandMarkBar: {width: 6, backgroundColor: '#d8bd83', borderRadius: 4},
  brand: {fontSize: 19, color: '#f0eee8', fontWeight: '800', letterSpacing: 1.2},
  brandGold: {color: '#d8bd83'},
  brandSub: {color: '#8992a0', fontSize: 9, letterSpacing: 2, marginTop: 4},
  topActions: {flexDirection: 'row', alignItems: 'center', gap: 9},
  actionButton: {paddingHorizontal: 16, paddingVertical: 10, minHeight: 38, borderWidth: 1, borderColor: '#2d3949', borderRadius: 6, backgroundColor: '#17212d', justifyContent: 'center'},
  actionButtonActive: {borderColor: '#b69a65', backgroundColor: '#29271f'},
  actionButtonFocused: {borderColor: '#9cd4ff', backgroundColor: '#23374b'},
  actionText: {color: '#cad3df', fontSize: 13, fontWeight: '600'},
  actionTextActive: {color: '#e6ca91'},
  disabledButton: {opacity: 0.5},
  searchRow: {height: 64, flexDirection: 'row', alignItems: 'center', paddingHorizontal: 46, gap: 16},
  searchInput: {height: 42, flex: 1, maxWidth: 540, backgroundColor: '#151e29', borderColor: '#2b3644', borderWidth: 1, borderRadius: 6, color: '#f1f4f7', fontSize: 16, paddingHorizontal: 16},
  clearSearch: {padding: 8},
  clearSearchText: {color: '#d9bd82', fontSize: 13},
  channelCount: {marginLeft: 'auto', color: '#8591a3', fontSize: 13},
  groupFilterScroll: {height: 46, flexGrow: 0, flexShrink: 0},
  groupFilters: {paddingHorizontal: 42, paddingBottom: 10, gap: 8, alignItems: 'center'},
  choiceButton: {paddingHorizontal: 22, paddingVertical: 11, marginRight: 10, minHeight: 44, justifyContent: 'center', borderWidth: 1, borderColor: '#344152', borderRadius: 6, backgroundColor: '#18222d'},
  choiceButtonActive: {borderColor: '#c5a96f', backgroundColor: '#302d24'},
  choiceButtonFocused: {borderColor: '#9cd4ff', backgroundColor: '#283d51'},
  choiceButtonCompact: {paddingHorizontal: 15, paddingVertical: 8, marginRight: 0, minHeight: 36},
  choiceText: {fontSize: 16, fontWeight: '600', color: '#bdc8d6'},
  choiceTextActive: {color: '#e3c78e'},
  choiceTextCompact: {fontSize: 12},
  settingsWrap: {flexGrow: 1, justifyContent: 'center', paddingHorizontal: 90, paddingVertical: 50, backgroundColor: '#0b1016'},
  settingsTop: {flexDirection: 'row', alignItems: 'flex-end', justifyContent: 'space-between', marginBottom: 25},
  eyebrow: {color: '#c1a875', fontSize: 11, fontWeight: '700', letterSpacing: 2},
  settingsPanel: {maxWidth: 1020, width: '100%', alignSelf: 'center', padding: 32, borderWidth: 1, borderColor: '#263241', borderRadius: 10, backgroundColor: '#111923'},
  sectionLabel: {color: '#8895a5', fontSize: 11, fontWeight: '700', letterSpacing: 1.6},
  sourceRow: {flexDirection: 'row', flexWrap: 'wrap', marginTop: 14, marginBottom: 12},
  epgLabel: {marginTop: 20},
  field: {marginTop: 18},
  fieldLabel: {color: '#a7b2c0', fontSize: 13, fontWeight: '600', marginBottom: 7},
  input: {height: 50, color: '#fff', fontSize: 17, backgroundColor: '#0b1119', borderWidth: 1, borderColor: '#344152', borderRadius: 6, paddingHorizontal: 14},
  formActions: {marginTop: 25, flexDirection: 'row', alignItems: 'center', gap: 20},
  resetLink: {alignSelf: 'flex-start', marginTop: 22, paddingHorizontal: 10, paddingVertical: 9, borderRadius: 5},
  resetLinkText: {color: '#e49b91', fontSize: 13, fontWeight: '600'},
  resetConfirm: {marginTop: 20, padding: 16, borderWidth: 1, borderColor: '#704447', borderRadius: 6, backgroundColor: '#24191c'},
  resetConfirmText: {color: '#f2d4d1', fontSize: 13, lineHeight: 19},
  resetActions: {flexDirection: 'row', gap: 12, marginTop: 14},
  secondaryButton: {minHeight: 40, paddingHorizontal: 16, justifyContent: 'center', borderWidth: 1, borderColor: '#425064', borderRadius: 5},
  secondaryButtonText: {color: '#d4dce5', fontSize: 13, fontWeight: '600'},
  resetButton: {minHeight: 40, paddingHorizontal: 16, justifyContent: 'center', backgroundColor: '#8d3f42', borderRadius: 5},
  resetButtonText: {color: '#fff', fontSize: 13, fontWeight: '700'},
  primaryButton: {minHeight: 52, paddingHorizontal: 24, borderRadius: 6, backgroundColor: '#d8bd83', alignItems: 'center', justifyContent: 'center'},
  focusedButton: {borderWidth: 2, borderColor: '#fff1c7'},
  primaryButtonText: {fontSize: 16, fontWeight: '700', color: '#171810'},
  settingsFoot: {color: '#788697', fontSize: 12},
  noticeText: {color: '#e7c679', fontSize: 14, marginTop: 14},
  errorText: {color: '#ff9f9a', fontSize: 14, lineHeight: 20, marginTop: 12},
  noticeBanner: {paddingVertical: 10, paddingHorizontal: 44, backgroundColor: '#392d1b', borderBottomWidth: 1, borderBottomColor: '#69532f'},
  noticeBannerText: {color: '#edd49c', fontSize: 13},
  errorBanner: {backgroundColor: '#3a2023', borderBottomColor: '#713b40'},
  errorBannerText: {color: '#ffc0b8'},
  channelWorkspace: {flex: 1, minHeight: 0, flexDirection: 'row', paddingHorizontal: 24, paddingBottom: 45, gap: 18},
  channelBrowserPane: {flex: 0.46, minWidth: 0, borderRightWidth: 1, borderRightColor: '#243141', paddingRight: 14},
  channelPreviewPane: {flex: 0.54, minWidth: 0, paddingTop: 16, paddingHorizontal: 8},
  previewEmpty: {alignItems: 'center', justifyContent: 'center', paddingHorizontal: 50},
  previewEmptyTitle: {color: '#e5ebf2', fontSize: 24, fontWeight: '700'},
  previewEmptyText: {maxWidth: 500, color: '#91a0b2', fontSize: 15, textAlign: 'center', lineHeight: 23, marginTop: 12},
  previewHeadingRow: {flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 16, marginBottom: 14},
  previewHeadingText: {flex: 1, minWidth: 0},
  previewEyebrow: {color: '#d8bd83', fontSize: 10, fontWeight: '800', letterSpacing: 1.7},
  previewChannelTitle: {color: '#f2f4f7', fontSize: 22, fontWeight: '700', marginTop: 5},
  previewChannelMeta: {color: '#8795a6', fontSize: 12, marginTop: 4},
  previewFullscreenButton: {paddingHorizontal: 16, paddingVertical: 11, borderRadius: 5, backgroundColor: '#d8bd83'},
  previewFullscreenText: {color: '#171810', fontSize: 13, fontWeight: '800'},
  previewVideoFrame: {width: '100%', aspectRatio: 16 / 9, maxHeight: 560, position: 'relative', alignItems: 'center', justifyContent: 'center', overflow: 'hidden', borderWidth: 1, borderColor: '#293747', borderRadius: 7, backgroundColor: '#000'},
  previewVideo: {position: 'absolute', top: 0, right: 0, bottom: 0, left: 0, width: '100%', height: '100%'},
  previewBuffering: {position: 'absolute', top: '40%', left: 0, right: 0, alignItems: 'center', gap: 10},
  previewBufferingText: {color: '#e6edf5', fontSize: 14, fontWeight: '600'},
  previewError: {position: 'absolute', top: '28%', left: 20, right: 20, alignItems: 'center', padding: 18, backgroundColor: '#171d26ee', borderRadius: 7},
  previewErrorText: {color: '#ffc0b8', fontSize: 13, textAlign: 'center', marginBottom: 12},
  previewProgramme: {marginTop: 15, gap: 8},
  previewProgramText: {color: '#e0e7ee', fontSize: 15, fontWeight: '600'},
  previewProgramMuted: {color: '#8996a7', fontSize: 12},
  previewHint: {color: '#65758a', fontSize: 10, letterSpacing: 0.7, marginTop: 'auto', paddingTop: 20},
  channelList: {paddingHorizontal: 12, paddingTop: 4, paddingBottom: 80},
  channelRow: {minHeight: 111, marginBottom: 9, paddingHorizontal: 17, paddingVertical: 13, borderWidth: 1, borderColor: '#273342', borderRadius: 8, backgroundColor: '#121b25', flexDirection: 'row', alignItems: 'center'},
  channelPrimary: {flex: 1, minWidth: 0, minHeight: 82, flexDirection: 'row', alignItems: 'center'},
  channelRowSelected: {borderColor: '#8c7953', backgroundColor: '#18222d'},
  channelRowFocused: {borderColor: '#9cd4ff', backgroundColor: '#1c2b3a'},
  rowNumber: {width: 75, justifyContent: 'center'},
  rowNumberText: {color: '#8c99a9', fontSize: 17, fontWeight: '700'},
  logoShell: {width: 62, height: 62, borderRadius: 8, backgroundColor: '#202b38', alignItems: 'center', justifyContent: 'center', marginRight: 18, overflow: 'hidden'},
  logoImage: {width: 56, height: 56},
  logoFallback: {color: '#e8d4a5', fontSize: 17, fontWeight: '800'},
  channelMain: {flex: 1, minWidth: 0},
  channelTitleRow: {flexDirection: 'row', alignItems: 'center', gap: 12},
  channelTitle: {color: '#f1f3f6', fontSize: 19, fontWeight: '700', flexShrink: 1},
  groupPill: {color: '#aebbd0', fontSize: 10, letterSpacing: 1, borderWidth: 1, borderColor: '#344253', borderRadius: 20, overflow: 'hidden', paddingHorizontal: 8, paddingVertical: 4},
  programLine: {color: '#c6d0dc', fontSize: 13, marginTop: 6},
  progressTrack: {height: 3, backgroundColor: '#2d3948', borderRadius: 2, marginTop: 6, width: '70%'},
  progressFill: {height: 3, backgroundColor: '#c9ac70', borderRadius: 2},
  nextLine: {color: '#7f8da0', fontSize: 11, marginTop: 5},
  heartButton: {width: 48, height: 48, alignItems: 'center', justifyContent: 'center'},
  heartText: {fontSize: 27, color: '#738198'},
  heartOn: {color: '#dc897b'},
  openArrow: {color: '#8e9aac', fontSize: 30, marginLeft: 4},
  guideToolbar: {height: 78, paddingHorizontal: 42, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between'},
  guideIntroTitle: {color: '#f0f2f5', fontSize: 23, fontWeight: '700'},
  guideRange: {color: '#8996a7', fontSize: 12, marginTop: 4},
  guideNavButtons: {flexDirection: 'row', alignItems: 'center', gap: 8},
  guideTableHeader: {height: 42, marginHorizontal: 42, paddingBottom: 4, flexDirection: 'row', alignItems: 'center'},
  guideColumnHeading: {width: 235, color: '#778698', fontSize: 9, fontWeight: '700', letterSpacing: 1.5},
  timeScale: {height: 38, position: 'relative', backgroundColor: '#121a24', borderTopWidth: 1, borderColor: '#293544'},
  timeTick: {position: 'absolute', top: 0, bottom: 0, width: GUIDE_HOUR_WIDTH, borderLeftWidth: 1, borderColor: '#344253', paddingLeft: 8, justifyContent: 'center'},
  timeTickText: {color: '#aeb8c5', fontSize: 11, fontWeight: '600'},
  timeEndTick: {position: 'absolute', top: 0, bottom: 0, borderLeftWidth: 1, borderColor: '#344253'},
  guideHeartSpacer: {width: 48},
  guideList: {paddingHorizontal: 42, paddingBottom: 80},
  guideRow: {minHeight: 92, marginBottom: 5, paddingVertical: 5, borderWidth: 1, borderColor: '#273342', borderRadius: 6, backgroundColor: '#121b25', flexDirection: 'row', alignItems: 'center'},
  guideChannelButton: {width: 235, height: 80, paddingHorizontal: 13, justifyContent: 'center', borderRightWidth: 1, borderColor: '#273342'},
  guideNumber: {color: '#cbb17d', fontSize: 10, letterSpacing: 1, fontWeight: '700'},
  guideChannelName: {color: '#edf1f5', fontSize: 14, fontWeight: '700', marginTop: 5},
  guideGroup: {color: '#7f8da0', fontSize: 10, marginTop: 3},
  timelineTrack: {height: 80, position: 'relative', overflow: 'hidden', backgroundColor: '#101721'},
  timelineGridLine: {position: 'absolute', top: 0, bottom: 0, borderLeftWidth: 1, borderColor: '#263241'},
  programBlock: {position: 'absolute', top: 5, height: 70, paddingHorizontal: 8, paddingVertical: 7, borderWidth: 1, borderColor: '#3a4859', borderRadius: 4, backgroundColor: '#1b2938', zIndex: 1},
  programBlockLive: {borderColor: '#c3a66d', backgroundColor: '#322e23'},
  programBlockFocused: {borderColor: '#dcecff', backgroundColor: '#29415a', zIndex: 3},
  programBlockTitle: {color: '#e7edf4', fontSize: 11, fontWeight: '600', flexShrink: 1},
  programBlockTime: {color: '#8d9bae', fontSize: 9, marginTop: 4},
  programLiveMark: {position: 'absolute', top: 4, right: 5, flexDirection: 'row', alignItems: 'center', gap: 3},
  programLiveText: {color: '#e7c988', fontSize: 7, fontWeight: '800'},
  noGuideText: {position: 'absolute', left: 12, top: 28, color: '#6f7c8c', fontSize: 11},
  guideHeart: {width: 48, height: 78, alignItems: 'center', justifyContent: 'center'},
  empty: {flex: 1, alignItems: 'center', justifyContent: 'center', padding: 40},
  emptyTitle: {color: '#e5eaf0', fontSize: 23, fontWeight: '700'},
  emptyDetail: {maxWidth: 620, color: '#8996a8', fontSize: 15, textAlign: 'center', marginTop: 10},
  bottomHint: {position: 'absolute', bottom: 0, left: 0, right: 0, height: 38, backgroundColor: '#0d141c', borderTopWidth: 1, borderTopColor: '#202a37', flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', paddingHorizontal: 44},
  bottomHintText: {color: '#68778a', fontSize: 9, letterSpacing: 1.1},
  playerRoot: {flex: 1, backgroundColor: '#000'},
  video: {flex: 1},
  playerRevealSurface: {position: 'absolute', top: 0, right: 0, bottom: 0, left: 0, zIndex: 1},
  playerLoading: {position: 'absolute', top: '42%', left: 0, right: 0, zIndex: 2, alignItems: 'center', gap: 12},
  playerLoadingText: {color: '#e6edf5', fontSize: 16, fontWeight: '600'},
  playerFailure: {position: 'absolute', zIndex: 4, alignSelf: 'center', top: '38%', width: 500, maxWidth: '85%', alignItems: 'center', padding: 25, borderRadius: 8, backgroundColor: '#171d26ee', borderWidth: 1, borderColor: '#693d42'},
  playerFailureTitle: {color: '#fff', fontSize: 22, fontWeight: '700'},
  playerFailureText: {color: '#ffc0b8', fontSize: 14, textAlign: 'center', marginTop: 10, marginBottom: 18},
  playerErrorText: {color: '#ffc0b8', fontSize: 13, marginTop: 12},

  playerTop: {position: 'absolute', top: 30, left: 42, right: 42, flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center'},
  playerBottom: {position: 'absolute', bottom: 27, left: 42, right: 42, padding: 23, borderRadius: 8, backgroundColor: 'rgba(5,9,14,0.88)', borderWidth: 1, borderColor: '#ffffff24'},
  playerInfo: {maxWidth: '72%'},
  playerChannelNumber: {color: '#d0b780', fontSize: 11, letterSpacing: 1.5, fontWeight: '700'},
  playerChannelTitle: {color: '#fff', fontSize: 31, fontWeight: '800', marginTop: 6},
  playerProgram: {color: '#d9e0e8', fontSize: 16, marginTop: 8},
  playerNext: {color: '#9daabc', fontSize: 12, marginTop: 6},
  playerActions: {position: 'absolute', right: 22, top: 22, flexDirection: 'row', gap: 9},
  playerButton: {paddingHorizontal: 15, paddingVertical: 11, borderWidth: 1, borderColor: '#526070', borderRadius: 5, backgroundColor: '#17212dcc'},
  playerButtonText: {color: '#f2f5f8', fontSize: 12, fontWeight: '700'},
  playerButtonFocused: {borderColor: '#d8bd83', backgroundColor: '#2a2d32'},
  playerLive: {flexDirection: 'row', alignItems: 'center', gap: 7},
  playerLiveText: {color: '#fff', fontSize: 11, letterSpacing: 1.3, fontWeight: '700'},
  playerHint: {position: 'absolute', bottom: 9, alignSelf: 'center', color: '#8c98a8', fontSize: 9, letterSpacing: 1},
  playerError: {marginTop: 14, paddingTop: 10, borderTopWidth: 1, borderTopColor: '#ffffff24', flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center'},
  retryText: {color: '#e7cc94', fontSize: 14, fontWeight: '700', paddingHorizontal: 15, paddingVertical: 8},
});
