const fs = require('fs');
const https = require('https');
const http = require('http');
const {
  joinVoiceChannel,
  createAudioPlayer,
  createAudioResource,
  AudioPlayerStatus,
  VoiceConnectionStatus,
  entersState,
  NoSubscriberBehavior,
  StreamType,
  getVoiceConnection
} = require('@discordjs/voice');
const {
  EmbedBuilder,
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  StringSelectMenuBuilder,
  StringSelectMenuOptionBuilder,
  ChannelType,
  PermissionFlagsBits
} = require('discord.js');
const db = require('../database');

// Configure ffmpeg path safely if ffmpeg-static binary exists on disk (e.g. Render Linux)
try {
  const ffmpegStatic = require('ffmpeg-static');
  if (ffmpegStatic && fs.existsSync(ffmpegStatic)) {
    process.env.FFMPEG_PATH = ffmpegStatic;
  }
} catch (_) {}

const VOICE_CONFIG_KEY = 'pavo_voice_config';
const VOICE_PANEL_DB_KEY = 'pavo_voice_control_panel';

// Reliable 24/7 HTTPS MP3/AAC Radio Streams (work globally including Render cloud IPs)
const RADIO_STATIONS = {
  lofi: {
    key: 'lofi',
    title: 'Lo-Fi Beats 24/7',
    artist: 'Pavo Chill Radio',
    emoji: '☕',
    url: 'https://streams.ilovemusic.de/iloveradio17.mp3'
  },
  phonk: {
    key: 'phonk',
    title: 'Phonk & Drift Radio 24/7',
    artist: 'Pavo Phonk FM',
    emoji: '🔥',
    url: 'https://stream.laut.fm/phonk'
  },
  hiphop: {
    key: 'hiphop',
    title: 'Hip-Hop & Rap Central',
    artist: 'ILoveHipHop 24/7',
    emoji: '🎤',
    url: 'https://streams.ilovemusic.de/iloveradio3.mp3'
  },
  gaming: {
    key: 'gaming',
    title: 'Gaming & Bass Boost Radio',
    artist: 'ILoveMashup / Dance',
    emoji: '🎮',
    url: 'https://streams.ilovemusic.de/iloveradio2.mp3'
  },
  synthwave: {
    key: 'synthwave',
    title: 'Nightride FM — Synthwave',
    artist: 'Nightride 24/7',
    emoji: '🌆',
    url: 'https://stream.nightride.fm/nightride.m4a'
  },
  chill: {
    key: 'chill',
    title: 'Groove Salad — Ambient Chill',
    artist: 'SomaFM',
    emoji: '🌙',
    url: 'https://ice1.somafm.com/groovesalad-128-mp3'
  }
};

const TRIVIA_BANK = [
  {
    q: 'Which audio codec does Discord natively use for all voice channels?',
    options: ['MP3', 'Opus', 'FLAC', 'WAV'],
    answer: 1
  },
  {
    q: 'What is the maximum standard bitrate on a non-boosted Discord voice channel?',
    options: ['64 kbps', '96 kbps', '128 kbps', '384 kbps'],
    answer: 1
  },
  {
    q: 'In Roblox Luau, which service runs code every rendered frame on the client?',
    options: ['TweenService', 'Debris', 'RunService', 'HttpService'],
    answer: 2
  },
  {
    q: 'How many channels maximum can a single Discord category hold?',
    options: ['25', '50', '100', '250'],
    answer: 1
  },
  {
    q: 'Which port protocol is primarily used to transmit real-time Discord voice packets?',
    options: ['UDP', 'FTP', 'SMTP', 'SSH'],
    answer: 0
  }
];

// Per-guild runtime state
const guildStates = new Map();
// Temporary voice rooms: channelId -> { ownerId, guildId, createdAt }
const tempRooms = new Map();
// AFK mute+deaf tracker: `${guildId}:${userId}` -> timestampMs
const deafMuteSince = new Map();
// Active voice trivia games: gameId -> { guildId, voiceChannelId, answerIndex, answeredBy, expiresAt }
const activeTriviaGames = new Map();

let discordClient = null;
let baseBotConfig = null;
let xpTickerStarted = false;
let isShuttingDown = false;
let panelUpdateTimers = new Map();

function markShuttingDown() {
  isShuttingDown = true;
  for (const state of guildStates.values()) {
    state.stay247 = false;
    if (state.player) {
      try {
        state.player.stop(true);
      } catch (_) {}
    }
    if (state.connection) {
      state.connection.removeAllListeners();
    }
  }
}

function getGuildState(guildId, config = {}) {
  if (!guildStates.has(guildId)) {
    guildStates.set(guildId, {
      guildId,
      connection: null,
      player: null,
      currentResource: null,
      voiceChannelId: null,
      stay247: Boolean(config?.pavoVoice?.enabled247 !== false),
      volume: Number(config?.pavoVoice?.defaultVolume || 80),
      djUserId: null,
      currentTrack: null,
      queue: [],
      loop: false,
      reconnecting: false
    });
  }
  return guildStates.get(guildId);
}

async function getVoiceSettings(config = {}) {
  const saved = (await db.getServerConfig(VOICE_CONFIG_KEY, {})) || {};
  const pv = config?.pavoVoice || {};
  return {
    enabled247: saved.enabled247 !== undefined ? Boolean(saved.enabled247) : (pv.enabled247 !== false),
    voiceChannel247Id: saved.voiceChannel247Id || pv.voiceChannel247Id || '',
    controlPanelChannelId: saved.controlPanelChannelId || pv.controlPanelChannelId || '',
    joinToCreateChannelId: saved.joinToCreateChannelId || pv.joinToCreateChannelId || '',
    tempCategoryId: saved.tempCategoryId || pv.tempCategoryId || '',
    afkChannelId: saved.afkChannelId || pv.afkChannelId || '',
    afkTimeoutMinutes: Number(saved.afkTimeoutMinutes || pv.afkTimeoutMinutes || 15),
    djRoleId: saved.djRoleId || pv.djRoleId || '',
    defaultVolume: Number(saved.defaultVolume || pv.defaultVolume || 80)
  };
}

async function saveVoiceSettings(patch) {
  const cur = (await db.getServerConfig(VOICE_CONFIG_KEY, {})) || {};
  const next = { ...cur, ...patch };
  await db.setServerConfig(VOICE_CONFIG_KEY, next);
  return next;
}

function getActiveGuild(client, config) {
  return (
    client.guilds.cache.get('1532173407158800464') ||
    (config?.guildId ? client.guilds.cache.get(config.guildId) : null) ||
    client.guilds.cache.first() ||
    null
  );
}

// ==========================================
// HTTP JSON & STREAM HELPERS
// ==========================================
function fetchJson(url) {
  return new Promise((resolve, reject) => {
    const lib = url.startsWith('https') ? https : http;
    const req = lib.get(url, { headers: { 'User-Agent': 'PavoVoiceBot/2.0' }, timeout: 8000 }, res => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
        return resolve(fetchJson(res.headers.location));
      }
      let raw = '';
      res.on('data', c => (raw += c));
      res.on('end', () => {
        try {
          resolve(JSON.parse(raw));
        } catch (e) {
          reject(e);
        }
      });
    });
    req.on('timeout', () => {
      req.destroy();
      reject(new Error('Search request timed out'));
    });
    req.on('error', reject);
  });
}

function openAudioStream(url, redirectsLeft = 4) {
  return new Promise((resolve, reject) => {
    const lib = url.startsWith('https') ? https : http;
    const req = lib.get(
      url,
      {
        headers: {
          'User-Agent': 'Mozilla/5.0 PavoVoice/2.0',
          'Accept': '*/*',
          'Icy-MetaData': '0'
        },
        timeout: 12000
      },
      res => {
        if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location && redirectsLeft > 0) {
          res.resume();
          const nextUrl = new URL(res.headers.location, url).toString();
          return resolve(openAudioStream(nextUrl, redirectsLeft - 1));
        }
        if (res.statusCode < 200 || res.statusCode >= 300) {
          res.resume();
          return reject(new Error(`Audio stream returned HTTP ${res.statusCode}`));
        }
        resolve(res);
      }
    );
    req.on('timeout', () => {
      req.destroy();
      reject(new Error('Audio stream connection timed out'));
    });
    req.on('error', reject);
  });
}

// Resolve a query (station preset, direct URL, song name, or radio station) into a playable track object
async function resolveTrack(query, requestedBy) {
  const q = String(query || '').trim();
  if (!q) throw new Error('Please enter a song name, station preset, or audio URL.');

  const lower = q.toLowerCase();
  if (RADIO_STATIONS[lower]) {
    const st = RADIO_STATIONS[lower];
    return {
      title: st.title,
      artist: st.artist,
      url: st.url,
      isLive: true,
      requestedBy
    };
  }

  // Direct HTTP/HTTPS stream or audio file
  if (/^https?:\/\//i.test(q)) {
    const cleanName = decodeURIComponent(q.split('/').pop()?.split('?')[0] || 'Custom Audio Stream').slice(0, 70);
    return {
      title: cleanName || 'Direct Audio Stream',
      artist: 'Direct URL',
      url: q,
      isLive: false,
      requestedBy
    };
  }

  // 1. Search iTunes high-quality AAC track streams (fast, global, works 100% on Render cloud IPs!)
  try {
    const itunesUrl = `https://itunes.apple.com/search?term=${encodeURIComponent(q)}&media=music&entity=song&limit=5`;
    const data = await fetchJson(itunesUrl);
    if (data?.results && data.results.length > 0) {
      const hit = data.results.find(r => r.previewUrl) || data.results[0];
      if (hit?.previewUrl) {
        return {
          title: hit.trackName || q,
          artist: hit.artistName || 'Unknown Artist',
          artwork: hit.artworkUrl100 || null,
          url: hit.previewUrl,
          isLive: false,
          requestedBy
        };
      }
    }
  } catch (_) {}

  // 2. Fallback: Radio-Browser global live music streams matching tag/name
  try {
    const rbUrl = `https://de1.api.radio-browser.info/json/stations/byname/${encodeURIComponent(q)}?limit=5&hidebroken=true&order=clickcount&reverse=true`;
    const stations = await fetchJson(rbUrl);
    if (Array.isArray(stations) && stations.length > 0) {
      const st = stations.find(s => s.url_resolved) || stations[0];
      if (st?.url_resolved) {
        return {
          title: st.name?.trim() || q,
          artist: st.country || 'Live Radio',
          url: st.url_resolved,
          isLive: true,
          requestedBy
        };
      }
    }
  } catch (_) {}

  throw new Error(`No playable audio found for "${q}". Try another song title, a station preset (\`lofi\`, \`phonk\`, \`hiphop\`, \`gaming\`), or a direct MP3/stream URL.`);
}

// ==========================================
// VOICE CONNECTION & AUDIO PLAYER ENGINE
// ==========================================
function ensurePlayer(guildId, config) {
  const state = getGuildState(guildId, config);
  if (state.player) return state.player;

  const player = createAudioPlayer({
    behaviors: {
      noSubscriber: NoSubscriberBehavior.Play
    }
  });

  player.on(AudioPlayerStatus.Idle, () => {
    playNextInQueue(guildId, config).catch(err => {
      console.warn('[PAVO VOICE] Queue advance error:', err.message);
    });
  });

  player.on('error', err => {
    console.warn('[PAVO VOICE] Audio player error:', err.message);
    playNextInQueue(guildId, config).catch(() => {});
  });

  state.player = player;
  return player;
}

async function connectToVoice(guild, voiceChannel, config, options = {}) {
  const state = getGuildState(guild.id, config);
  if (typeof options.stay247 === 'boolean') {
    state.stay247 = options.stay247;
  }
  state.voiceChannelId = voiceChannel.id;

  const player = ensurePlayer(guild.id, config);

  const connection = joinVoiceChannel({
    channelId: voiceChannel.id,
    guildId: guild.id,
    adapterCreator: guild.voiceAdapterCreator,
    selfDeaf: false,
    selfMute: false
  });

  connection.subscribe(player);
  state.connection = connection;

  connection.removeAllListeners(VoiceConnectionStatus.Disconnected);
  connection.on(VoiceConnectionStatus.Disconnected, async () => {
    if (isShuttingDown || state.reconnecting) return;
    state.reconnecting = true;
    try {
      await Promise.race([
        entersState(connection, VoiceConnectionStatus.Signalling, 5000),
        entersState(connection, VoiceConnectionStatus.Connecting, 5000)
      ]);
    } catch (_) {
      if (isShuttingDown) return;
      if (state.stay247 && state.voiceChannelId) {
        setTimeout(async () => {
          if (isShuttingDown) return;
          try {
            // If another rolling-deploy instance already holds our 24/7 voice channel, do NOT fight or destroy it!
            const currentBotVc = guild.members.me?.voice?.channelId;
            if (currentBotVc && currentBotVc === state.voiceChannelId && connection.state?.status === VoiceConnectionStatus.Disconnected) {
              return;
            }
            const ch = guild.channels.cache.get(state.voiceChannelId) ||
              await guild.channels.fetch(state.voiceChannelId).catch(() => null);
            if (ch && ch.isVoiceBased()) {
              console.log(`🔄 [PAVO VOICE] Auto-reconnecting 24/7 voice in #${ch.name}...`);
              await connectToVoice(guild, ch, config, { stay247: true });
            }
          } catch (reErr) {
            console.warn('[PAVO VOICE] 24/7 reconnect failed:', reErr.message);
          }
        }, 3000);
      } else if (!isShuttingDown) {
        try {
          connection.destroy();
        } catch (_) {}
        state.connection = null;
        state.voiceChannelId = null;
      }
    } finally {
      state.reconnecting = false;
      schedulePanelRefresh(guild.id);
    }
  });

  // Wait up to 6s for Ready so rolling Render deploys take over the voice state BEFORE old instance receives SIGTERM
  await entersState(connection, VoiceConnectionStatus.Ready, 6000).catch(() => {});

  schedulePanelRefresh(guild.id);
  return state;
}

async function disconnectFromVoice(guildId, config) {
  const state = getGuildState(guildId, config);
  state.stay247 = false;
  state.queue = [];
  state.currentTrack = null;
  if (state.player) {
    try {
      state.player.stop(true);
    } catch (_) {}
  }
  const conn = state.connection || getVoiceConnection(guildId);
  if (conn) {
    try {
      conn.destroy();
    } catch (_) {}
  }
  state.connection = null;
  state.voiceChannelId = null;
  schedulePanelRefresh(guildId);
}

async function startTrackPlayback(guildId, track, config) {
  const state = getGuildState(guildId, config);
  const player = ensurePlayer(guildId, config);

  const rawStream = await openAudioStream(track.url);
  const resource = createAudioResource(rawStream, {
    inputType: StreamType.Arbitrary,
    inlineVolume: true
  });

  if (resource.volume) {
    resource.volume.setVolume(Math.max(0.01, Math.min(2.0, (state.volume || 80) / 100)));
  }

  state.currentTrack = track;
  state.currentResource = resource;
  if (track.requestedBy) {
    state.djUserId = track.requestedBy;
  }
  player.play(resource);
  schedulePanelRefresh(guildId);
}

async function playNextInQueue(guildId, config) {
  const state = getGuildState(guildId, config);
  if (state.loop && state.currentTrack) {
    try {
      await startTrackPlayback(guildId, state.currentTrack, config);
      return;
    } catch (_) {}
  }

  const next = state.queue.shift();
  if (!next) {
    state.currentTrack = null;
    state.currentResource = null;
    schedulePanelRefresh(guildId);
    return;
  }

  try {
    await startTrackPlayback(guildId, next, config);
  } catch (err) {
    console.warn(`[PAVO VOICE] Skipping broken track "${next.title}":`, err.message);
    return playNextInQueue(guildId, config);
  }
}

async function enqueueAndPlay(guild, voiceChannel, query, requestedByUserId, config) {
  const state = getGuildState(guild.id, config);
  if (!state.connection || state.voiceChannelId !== voiceChannel.id) {
    await connectToVoice(guild, voiceChannel, config);
  }

  if (!state.djUserId) {
    state.djUserId = requestedByUserId;
  }

  const track = await resolveTrack(query, requestedByUserId);
  const isPlaying = state.player && state.player.state.status === AudioPlayerStatus.Playing && state.currentTrack;

  if (!isPlaying) {
    await startTrackPlayback(guild.id, track, config);
    return { startedNow: true, track, position: 0 };
  } else {
    state.queue.push(track);
    schedulePanelRefresh(guild.id);
    return { startedNow: false, track, position: state.queue.length };
  }
}

function skipTrack(guildId, config) {
  const state = getGuildState(guildId, config);
  if (!state.player || (!state.currentTrack && state.queue.length === 0)) {
    return false;
  }
  state.loop = false;
  state.player.stop(true);
  schedulePanelRefresh(guildId);
  return true;
}

function stopPlayback(guildId, config) {
  const state = getGuildState(guildId, config);
  state.queue = [];
  state.currentTrack = null;
  state.currentResource = null;
  state.loop = false;
  if (state.player) {
    state.player.stop(true);
  }
  schedulePanelRefresh(guildId);
}

function setVolume(guildId, volPercent, config) {
  const state = getGuildState(guildId, config);
  const clamped = Math.max(1, Math.min(200, Math.round(Number(volPercent) || 80)));
  state.volume = clamped;
  if (state.currentResource?.volume) {
    state.currentResource.volume.setVolume(clamped / 100);
  }
  schedulePanelRefresh(guildId);
  return clamped;
}

// ==========================================
// DJ PERMISSION CHECK
// ==========================================
async function hasDjPermission(member, guildId, config) {
  if (!member) return false;
  if (member.permissions?.has(PermissionFlagsBits.Administrator)) return true;
  if (member.permissions?.has(PermissionFlagsBits.MuteMembers)) return true;

  const staffRoleIds = Object.values(config?.allStaffRoles || config?.staffRoles || {});
  if (staffRoleIds.some(id => id && member.roles.cache.has(String(id)))) return true;

  const settings = await getVoiceSettings(config);
  if (settings.djRoleId && member.roles.cache.has(settings.djRoleId)) return true;
  if (member.roles.cache.some(r => r.name.toLowerCase() === 'dj' || r.name.toLowerCase() === 'pavo dj')) return true;

  const state = getGuildState(guildId, config);
  if (!state.djUserId || state.djUserId === member.id) return true;

  // If current DJ is no longer in the bot's voice channel, anyone listening can control/claim
  if (state.voiceChannelId) {
    const vc = member.guild.channels.cache.get(state.voiceChannelId);
    if (vc && !vc.members.has(state.djUserId)) {
      return true;
    }
  }
  return false;
}

// ==========================================
// 🎙️ PAVO VOICE CONTROL PANEL (Live Updating)
// ==========================================
function getListenersCount(guild, state) {
  if (!guild) return 0;
  if (state.voiceChannelId) {
    const vc = guild.channels.cache.get(state.voiceChannelId);
    if (vc && vc.members) {
      return vc.members.filter(m => !m.user.bot).size;
    }
  }
  // Sum active non-bot listeners across server voice channels if bot is idle
  let total = 0;
  for (const ch of guild.channels.cache.values()) {
    if (ch.isVoiceBased() && ch.members) {
      total += ch.members.filter(m => !m.user.bot).size;
    }
  }
  return total;
}

function buildVoiceControlPanelPayload(guild, config, settings) {
  const state = getGuildState(guild.id, config);
  const listeners = getListenersCount(guild, state);
  const queueCount = state.queue.length;
  const djDisplay = state.djUserId ? `<@${state.djUserId}>` : '*Auto DJ (Click Claim DJ)*';
  const vcDisplay = state.voiceChannelId ? `<#${state.voiceChannelId}>` : (settings.voiceChannel247Id ? `<#${settings.voiceChannel247Id}>` : '*Not Connected*');
  const nowPlaying = state.currentTrack
    ? `**${state.currentTrack.title}** — *${state.currentTrack.artist}*${state.currentTrack.isLive ? ' 🔴 `LIVE`' : ''}`
    : '*Idle — Press ▶ Play or pick a 24/7 Station below*';

  const upcomingPreview = state.queue.length > 0
    ? state.queue.slice(0, 4).map((t, i) => `\`${i + 1}.\` **${t.title}** (${t.artist})`).join('\n')
    : null;

  const embed = new EmbedBuilder()
    .setTitle('🎙️ Pavo Voice Control')
    .setColor(config?.embedColor || '#4f46e5')
    .setDescription(
      `🎵 **Now Playing:** ${nowPlaying}\n\n` +
      `**DJ:** ${djDisplay}\n` +
      `**Queue:** ${queueCount} ${queueCount === 1 ? 'song' : 'songs'}\n` +
      `**Listeners:** ${listeners}\n` +
      `**Volume:** \`${state.volume}%\`  •  **Channel:** ${vcDisplay}  •  **24/7:** ${state.stay247 ? '🟢 `ON`' : '⚪ `OFF`'}` +
      (upcomingPreview ? `\n\n**Up Next:**\n${upcomingPreview}` : '')
    )
    .setThumbnail(state.currentTrack?.artwork || guild.iconURL({ dynamic: true }) || null)
    .setFooter({ text: 'Pavo Voice • 24/7 Music, Voice XP, Temp VC, DJ & Games' })
    .setTimestamp();

  // Primary Control Row matching exact user layout: ▶ Play | ⏭ Skip | 🔊 Volume | ⏹ Stop
  const row1 = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId('voice_ctl_play')
      .setLabel('Play')
      .setEmoji('▶️')
      .setStyle(ButtonStyle.Success),
    new ButtonBuilder()
      .setCustomId('voice_ctl_skip')
      .setLabel('Skip')
      .setEmoji('⏭️')
      .setStyle(ButtonStyle.Primary),
    new ButtonBuilder()
      .setCustomId('voice_ctl_volume')
      .setLabel('Volume')
      .setEmoji('🔊')
      .setStyle(ButtonStyle.Secondary),
    new ButtonBuilder()
      .setCustomId('voice_ctl_stop')
      .setLabel('Stop')
      .setEmoji('⏹️')
      .setStyle(ButtonStyle.Danger)
  );

  // Secondary Feature Row: DJ, Voice Games, AFK, Leaderboard
  const row2 = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId('voice_ctl_dj')
      .setLabel('Claim DJ')
      .setEmoji('🎧')
      .setStyle(ButtonStyle.Secondary),
    new ButtonBuilder()
      .setCustomId('voice_ctl_games')
      .setLabel('Voice Games')
      .setEmoji('🎮')
      .setStyle(ButtonStyle.Primary),
    new ButtonBuilder()
      .setCustomId('voice_ctl_afk')
      .setLabel('AFK')
      .setEmoji('💤')
      .setStyle(ButtonStyle.Secondary),
    new ButtonBuilder()
      .setCustomId('voice_ctl_lb')
      .setLabel('Leaderboard')
      .setEmoji('🏆')
      .setStyle(ButtonStyle.Secondary)
  );

  // 24/7 Instant Radio Station Selector
  const stationMenu = new StringSelectMenuBuilder()
    .setCustomId('voice_select_station')
    .setPlaceholder('📻 Quick Play 24/7 Radio Station...')
    .addOptions(
      Object.values(RADIO_STATIONS).map(st =>
        new StringSelectMenuOptionBuilder()
          .setLabel(st.title)
          .setValue(st.key)
          .setDescription(`Stream ${st.artist} live in voice`)
          .setEmoji(st.emoji)
      )
    );

  const row3 = new ActionRowBuilder().addComponents(stationMenu);

  return { embeds: [embed], components: [row1, row2, row3] };
}

async function sendOrUpdateVoiceControlPanel(client, config, explicitChannelId = null) {
  const settings = await getVoiceSettings(config);
  const guild = getActiveGuild(client, config);
  if (!guild) return null;

  const savedPanel = await db.getPanelMessage(VOICE_PANEL_DB_KEY);
  const channelId = explicitChannelId || settings.controlPanelChannelId || savedPanel?.channelId;
  if (!channelId || !/^\d+$/.test(String(channelId))) return null;

  const channel = guild.channels.cache.get(String(channelId)) ||
    await client.channels.fetch(String(channelId)).catch(() => null);
  if (!channel || !channel.isTextBased()) return null;

  const payload = buildVoiceControlPanelPayload(channel.guild || guild, config, settings);

  try {
    let existing = null;
    if (savedPanel?.messageId && savedPanel?.channelId === channel.id) {
      existing = await channel.messages.fetch(savedPanel.messageId).catch(() => null);
    }
    if (!existing) {
      const recent = await channel.messages.fetch({ limit: 30 }).catch(() => null);
      if (recent) {
        existing = recent.find(
          m => m.author?.id === client.user.id &&
            (m.components || []).some(r => JSON.stringify(r.toJSON()).includes('voice_ctl_play'))
        );
      }
    }

    if (existing) {
      await existing.edit(payload);
      await db.setPanelMessage(VOICE_PANEL_DB_KEY, channel.id, existing.id);
      return existing;
    }

    const sent = await channel.send(payload);
    await sent.pin().catch(() => {});
    await db.setPanelMessage(VOICE_PANEL_DB_KEY, channel.id, sent.id);
    if (explicitChannelId) {
      await saveVoiceSettings({ controlPanelChannelId: channel.id });
    }
    return sent;
  } catch (err) {
    console.warn('[PAVO VOICE] Could not update Voice Control Panel:', err.message);
    return null;
  }
}

function schedulePanelRefresh(guildId) {
  if (!discordClient || !baseBotConfig) return;
  if (panelUpdateTimers.has(guildId)) return;
  const timer = setTimeout(async () => {
    panelUpdateTimers.delete(guildId);
    await sendOrUpdateVoiceControlPanel(discordClient, baseBotConfig).catch(() => {});
  }, 1500);
  panelUpdateTimers.set(guildId, timer);
}

// ==========================================
// TEMPORARY VOICE & AFK & VOICE STATE LISTENER
// ==========================================
function buildTempRoomPanel(ownerId, channelName) {
  const embed = new EmbedBuilder()
    .setTitle(`🔊 Temporary Voice — ${channelName}`)
    .setColor('#4f46e5')
    .setDescription(
      `Welcome <@${ownerId}>! You are the owner of this temporary voice room.\n` +
      `Use the buttons below to lock, unlock, rename, set a user limit, or remove someone from your room.\n\n` +
      `*This channel deletes automatically when everyone leaves.*`
    )
    .setTimestamp();

  const row = new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId('voice_temp_lock').setLabel('Lock').setEmoji('🔒').setStyle(ButtonStyle.Secondary),
    new ButtonBuilder().setCustomId('voice_temp_unlock').setLabel('Unlock').setEmoji('🔓').setStyle(ButtonStyle.Success),
    new ButtonBuilder().setCustomId('voice_temp_limit').setLabel('Limit').setEmoji('👥').setStyle(ButtonStyle.Primary),
    new ButtonBuilder().setCustomId('voice_temp_rename').setLabel('Rename').setEmoji('✏️').setStyle(ButtonStyle.Secondary),
    new ButtonBuilder().setCustomId('voice_temp_kick').setLabel('Disconnect User').setEmoji('👢').setStyle(ButtonStyle.Danger)
  );

  return { content: `<@${ownerId}>`, embeds: [embed], components: [row] };
}

async function handleVoiceStateUpdate(oldState, newState, config) {
  const guild = newState.guild || oldState.guild;
  if (!guild) return;

  const member = newState.member || oldState.member;
  const settings = await getVoiceSettings(config);
  const state = getGuildState(guild.id, config);

  // Refresh panel listener count whenever someone joins/leaves/moves
  if (oldState.channelId !== newState.channelId) {
    schedulePanelRefresh(guild.id);

    // Count new voice session for non-bot user joining voice
    if (!oldState.channelId && newState.channelId && member && !member.user.bot) {
      await db.addVoiceActivity(member.id, member.user.username, 0, 5, true).catch(() => {});
    }
  }

  // If bot itself was disconnected unexpectedly while stay247 is active, rejoin 24/7 channel
  if (!isShuttingDown && member?.id === guild.client.user.id && !newState.channelId && state.stay247) {
    const target247 = state.voiceChannelId || settings.voiceChannel247Id;
    if (target247) {
      setTimeout(async () => {
        const ch = guild.channels.cache.get(target247) || await guild.channels.fetch(target247).catch(() => null);
        if (ch && ch.isVoiceBased() && state.stay247) {
          await connectToVoice(guild, ch, config, { stay247: true }).catch(() => {});
        }
      }, 3000);
    }
    return;
  }

  if (!member || member.user.bot) return;

  // AFK Mute+Deaf tracking
  const key = `${guild.id}:${member.id}`;
  const isMutedAndDeaf = Boolean(newState.channelId && newState.selfMute && newState.selfDeaf);
  const afkChanId = settings.afkChannelId || guild.afkChannelId;
  if (isMutedAndDeaf && newState.channelId !== afkChanId) {
    if (!deafMuteSince.has(key)) deafMuteSince.set(key, Date.now());
  } else {
    deafMuteSince.delete(key);
  }

  // 1. Join-to-Create Temporary Voice Channel
  if (settings.joinToCreateChannelId && newState.channelId === settings.joinToCreateChannelId) {
    try {
      const parentId = settings.tempCategoryId || newState.channel?.parentId || null;
      const roomName = `🔊 ${member.user.username}'s Room`.slice(0, 95);
      const tempChannel = await guild.channels.create({
        name: roomName,
        type: ChannelType.GuildVoice,
        parent: parentId || undefined,
        permissionOverwrites: [
          {
            id: guild.roles.everyone.id,
            allow: [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.Connect, PermissionFlagsBits.Speak]
          },
          {
            id: member.id,
            allow: [
              PermissionFlagsBits.ViewChannel,
              PermissionFlagsBits.Connect,
              PermissionFlagsBits.Speak,
              PermissionFlagsBits.MoveMembers,
              PermissionFlagsBits.MuteMembers,
              PermissionFlagsBits.ManageChannels
            ]
          }
        ]
      });

      tempRooms.set(tempChannel.id, {
        ownerId: member.id,
        guildId: guild.id,
        createdAt: Date.now()
      });

      await member.voice.setChannel(tempChannel).catch(async () => {
        tempRooms.delete(tempChannel.id);
        await tempChannel.delete().catch(() => {});
      });

      if (tempRooms.has(tempChannel.id) && tempChannel.isTextBased?.()) {
        await tempChannel.send(buildTempRoomPanel(member.id, roomName)).catch(() => {});
      }
    } catch (err) {
      console.error('[PAVO VOICE] Failed creating temporary voice room:', err.message);
    }
  }

  // 2. Cleanup empty Temporary Voice Channel
  if (oldState.channelId && tempRooms.has(oldState.channelId)) {
    const oldCh = guild.channels.cache.get(oldState.channelId);
    if (oldCh && oldCh.members.filter(m => !m.user.bot).size === 0) {
      tempRooms.delete(oldState.channelId);
      await oldCh.delete('Temporary voice room empty').catch(() => {});
    }
  }
}

// ==========================================
// VOICE XP + AUTO-AFK BACKGROUND TICKER (Every 60s)
// ==========================================
function startVoiceBackgroundLoop(client, config) {
  if (xpTickerStarted) return;
  xpTickerStarted = true;

  setInterval(async () => {
    try {
      const settings = await getVoiceSettings(config);
      const afkTimeoutMs = Math.max(3, settings.afkTimeoutMinutes || 15) * 60 * 1000;

      for (const guild of client.guilds.cache.values()) {
        const afkChanId = settings.afkChannelId || guild.afkChannelId || null;

        for (const channel of guild.channels.cache.values()) {
          if (!channel.isVoiceBased() || !channel.members) continue;
          if (afkChanId && channel.id === afkChanId) continue;

          const humanMembers = channel.members.filter(m => !m.user.bot);
          if (humanMembers.size === 0) continue;

          const groupBonus = humanMembers.size >= 2 ? 10 : 0;

          for (const member of humanMembers.values()) {
            const vs = member.voice;
            const dmKey = `${guild.id}:${member.id}`;

            // Auto-AFK move if muted + deafened beyond timeout
            if (vs?.selfMute && vs?.selfDeaf) {
              const since = deafMuteSince.get(dmKey) || Date.now();
              deafMuteSince.set(dmKey, since);
              if (afkChanId && Date.now() - since >= afkTimeoutMs) {
                const afkCh = guild.channels.cache.get(afkChanId);
                if (afkCh && afkCh.isVoiceBased()) {
                  deafMuteSince.delete(dmKey);
                  await member.voice.setChannel(afkCh, 'Pavo Voice Auto-AFK').catch(() => {});
                }
              }
              continue; // Do not award Voice XP while self-deafened
            }

            const xpGain = 15 + groupBonus;
            await db.addVoiceActivity(member.id, member.user.username, 1, xpGain, false);
            await db.addBalance(member.id, 5, 'Pavo Voice Active Reward', 'VOICE_XP').catch(() => {});
          }
        }
      }
    } catch (err) {
      console.warn('[PAVO VOICE] Background ticker error:', err.message);
    }
  }, 60 * 1000);
}

// ==========================================
// VOICE PREFIX COMMANDS (Text-in-Voice & Chat)
// ==========================================
async function handleVoiceChatCommand(message, config) {
  if (!message.guild || message.author.bot) return false;
  const content = (message.content || '').trim();
  if (!content.startsWith('!')) return false;

  const [rawCmd, ...rest] = content.slice(1).trim().split(/\s+/);
  const cmd = (rawCmd || '').toLowerCase();
  const argStr = rest.join(' ').trim();

  const supported = new Set(['join', 'leave', 'play', 'p', 'skip', 's', 'stop', 'vol', 'volume', 'queue', 'q', 'dj', 'afk', 'vxp']);
  if (!supported.has(cmd)) return false;

  const member = message.member;
  const userVc = member?.voice?.channel;

  try {
    if (cmd === 'join') {
      if (!userVc) {
        await message.reply('❌ Join a voice channel first!');
        return true;
      }
      await connectToVoice(message.guild, userVc, config, { stay247: true });
      await saveVoiceSettings({ voiceChannel247Id: userVc.id, enabled247: true });
      await message.reply(`🎙️ Joined <#${userVc.id}> (**24/7 Mode Active**)!`);
      return true;
    }

    if (cmd === 'leave') {
      if (!(await hasDjPermission(member, message.guild.id, config))) {
        await message.reply('❌ Only the current DJ or Staff can disconnect Pavo Voice.');
        return true;
      }
      await disconnectFromVoice(message.guild.id, config);
      await message.reply('👋 Disconnected from voice.');
      return true;
    }

    if (cmd === 'play' || cmd === 'p') {
      if (!userVc) {
        await message.reply('❌ Join a voice channel first to play music!');
        return true;
      }
      const query = argStr || 'lofi';
      const res = await enqueueAndPlay(message.guild, userVc, query, message.author.id, config);
      if (res.startedNow) {
        await message.reply(`▶️ **Now Playing:** **${res.track.title}** — *${res.track.artist}*`);
      } else {
        await message.reply(`➕ **Added to Queue (#${res.position}):** **${res.track.title}** — *${res.track.artist}*`);
      }
      return true;
    }

    if (cmd === 'skip' || cmd === 's') {
      if (!(await hasDjPermission(member, message.guild.id, config))) {
        await message.reply('❌ Only the DJ or Staff can skip tracks.');
        return true;
      }
      const ok = skipTrack(message.guild.id, config);
      await message.reply(ok ? '⏭️ Skipped track!' : 'ℹ️ Nothing is currently playing.');
      return true;
    }

    if (cmd === 'stop') {
      if (!(await hasDjPermission(member, message.guild.id, config))) {
        await message.reply('❌ Only the DJ or Staff can stop playback.');
        return true;
      }
      stopPlayback(message.guild.id, config);
      await message.reply('⏹️ Stopped playback and cleared the queue.');
      return true;
    }

    if (cmd === 'vol' || cmd === 'volume') {
      if (!(await hasDjPermission(member, message.guild.id, config))) {
        await message.reply('❌ Only the DJ or Staff can change volume.');
        return true;
      }
      const v = setVolume(message.guild.id, argStr || 80, config);
      await message.reply(`🔊 Volume set to **${v}%**.`);
      return true;
    }

    if (cmd === 'queue' || cmd === 'q') {
      const state = getGuildState(message.guild.id, config);
      const now = state.currentTrack ? `**${state.currentTrack.title}** (${state.currentTrack.artist})` : 'Nothing playing';
      const list = state.queue.slice(0, 8).map((t, i) => `\`${i + 1}.\` ${t.title} — *${t.artist}*`).join('\n') || '*Queue is empty*';
      await message.reply(`🎶 **Now Playing:** ${now}\n\n**Queue (${state.queue.length}):**\n${list}`);
      return true;
    }

    if (cmd === 'dj') {
      const state = getGuildState(message.guild.id, config);
      if (await hasDjPermission(member, message.guild.id, config)) {
        state.djUserId = message.author.id;
        schedulePanelRefresh(message.guild.id);
        await message.reply(`🎧 <@${message.author.id}> is now the active **DJ**!`);
      } else {
        await message.reply(`🎧 Current DJ is <@${state.djUserId}>.`);
      }
      return true;
    }

    if (cmd === 'afk') {
      const settings = await getVoiceSettings(config);
      const afkId = settings.afkChannelId || message.guild.afkChannelId;
      if (userVc && afkId) {
        const afkCh = message.guild.channels.cache.get(afkId);
        if (afkCh) {
          await member.voice.setChannel(afkCh, 'User requested !afk').catch(() => {});
          await message.reply(`💤 Moved <@${message.author.id}> to <#${afkCh.id}>.`);
          return true;
        }
      }
      await message.reply('💤 AFK status noted! Use `/voice setup` to configure a dedicated AFK voice channel.');
      return true;
    }

    if (cmd === 'vxp') {
      const stats = await db.getVoiceStats(message.author.id, message.author.username);
      await message.reply(
        `🎙️ **${message.author.username}'s Voice Stats** — Level **${stats.level}** | \`${stats.xp} XP\` | \`${stats.totalMinutes} mins\` in voice | Games Won: \`${stats.gamesWon}\``
      );
      return true;
    }
  } catch (err) {
    await message.reply(`❌ ${err.message}`).catch(() => {});
    return true;
  }

  return false;
}

// ==========================================
// STARTUP INITIALIZER (24/7 Auto-Join + Panel Sync)
// ==========================================
async function initPavoVoice(client, config) {
  discordClient = client;
  baseBotConfig = config;

  startVoiceBackgroundLoop(client, config);

  const settings = await getVoiceSettings(config);
  const guild = getActiveGuild(client, config);
  if (!guild) return;

  await guild.channels.fetch().catch(() => null);

  // Sync Voice Control Panel if configured
  await sendOrUpdateVoiceControlPanel(client, config).catch(() => {});

  // Auto-join 24/7 voice channel on startup if configured
  if (settings.enabled247 && settings.voiceChannel247Id) {
    const vc = guild.channels.cache.get(settings.voiceChannel247Id) ||
      await guild.channels.fetch(settings.voiceChannel247Id).catch(() => null);
    if (vc && vc.isVoiceBased()) {
      await connectToVoice(guild, vc, config, { stay247: true }).catch(err => {
        console.warn('[PAVO VOICE] Startup 24/7 join failed:', err.message);
      });
      console.log(`🎙️ [PAVO VOICE] Connected 24/7 to #${vc.name} (${vc.id})`);
    }
  }
}

// ==========================================
// VOICE GAMES HELPERS
// ==========================================
function createTriviaRound(guildId, voiceChannelId) {
  const item = TRIVIA_BANK[Math.floor(Math.random() * TRIVIA_BANK.length)];
  const gameId = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`;
  activeTriviaGames.set(gameId, {
    guildId,
    voiceChannelId,
    question: item.q,
    options: item.options,
    answerIndex: item.answer,
    winnerId: null,
    expiresAt: Date.now() + 60 * 1000
  });
  return { gameId, item };
}

module.exports = {
  RADIO_STATIONS,
  tempRooms,
  activeTriviaGames,
  getGuildState,
  getVoiceSettings,
  saveVoiceSettings,
  initPavoVoice,
  connectToVoice,
  disconnectFromVoice,
  enqueueAndPlay,
  skipTrack,
  stopPlayback,
  setVolume,
  hasDjPermission,
  sendOrUpdateVoiceControlPanel,
  schedulePanelRefresh,
  handleVoiceStateUpdate,
  handleVoiceChatCommand,
  createTriviaRound,
  markShuttingDown
};
