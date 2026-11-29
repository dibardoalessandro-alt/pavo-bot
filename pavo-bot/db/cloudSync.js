const zlib = require('zlib');
const https = require('https');
const http = require('http');
const { AttachmentBuilder, EmbedBuilder, ChannelType, PermissionFlagsBits } = require('discord.js');

const SNAPSHOT_MARKER = '🗄️ **[PAVO-PERSISTENT-DB-SNAPSHOT]**';
const ATTACHMENT_NAME = 'pavo_db_snapshot.json.gz';
const AUTO_BACKUP_CHANNEL_NAME = 'pavo-db-backup';

let discordClient = null;
let botConfig = null;
let getSnapshotFn = null;
let cachedSnapshotMsg = null;
let cachedBackupChannel = null;
let syncTimer = null;
let syncInFlight = null;
let pendingSync = false;

function downloadBuffer(url) {
  return new Promise((resolve, reject) => {
    const lib = url.startsWith('https') ? https : http;
    lib.get(url, res => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
        return resolve(downloadBuffer(res.headers.location));
      }
      if (res.statusCode !== 200) {
        return reject(new Error(`HTTP ${res.statusCode} downloading snapshot`));
      }
      const chunks = [];
      res.on('data', c => chunks.push(c));
      res.on('end', () => resolve(Buffer.concat(chunks)));
      res.on('error', reject);
    }).on('error', reject);
  });
}

function getActiveGuild(client, config) {
  return (
    client.guilds.cache.get('1532173407158800464') ||
    (config?.guildId ? client.guilds.cache.get(config.guildId) : null) ||
    client.guilds.cache.first() ||
    null
  );
}

async function resolveBackupChannel(client, config) {
  if (cachedBackupChannel) {
    const stillValid = client.channels.cache.get(cachedBackupChannel.id) ||
      await client.channels.fetch(cachedBackupChannel.id).catch(() => null);
    if (stillValid && stillValid.isTextBased()) {
      cachedBackupChannel = stillValid;
      return stillValid;
    }
    cachedBackupChannel = null;
  }

  const guild = getActiveGuild(client, config);
  if (guild) {
    await guild.channels.fetch().catch(() => null);
  }

  // 1. Prefer an existing dedicated #pavo-db-backup channel in the active guild first
  if (guild) {
    const existingDedicated = guild.channels.cache.find(
      ch => ch.type === ChannelType.GuildText && ch.name.toLowerCase() === AUTO_BACKUP_CHANNEL_NAME
    );
    if (existingDedicated) {
      cachedBackupChannel = existingDedicated;
      return existingDedicated;
    }
  }

  // 2. Check configured log/backup channel IDs
  const candidates = [
    process.env.DB_BACKUP_CHANNEL_ID,
    config?.dbBackupChannelId,
    config?.botLogChannelId,
    config?.staffLogChannelId,
    config?.ticketLogChannelId,
    config?.transcriptChannelId
  ].filter(id => id && /^\d+$/.test(String(id)));

  for (const id of candidates) {
    const ch = client.channels.cache.get(id) || await client.channels.fetch(id).catch(() => null);
    if (ch && ch.isTextBased()) {
      cachedBackupChannel = ch;
      return ch;
    }
  }

  // 3. Auto-create a private hidden #pavo-db-backup channel in the active guild so cloud snapshots NEVER fail
  if (guild) {
    try {
      const overwrites = [
        {
          id: guild.roles.everyone.id,
          deny: [PermissionFlagsBits.ViewChannel]
        },
        {
          id: client.user.id,
          allow: [
            PermissionFlagsBits.ViewChannel,
            PermissionFlagsBits.SendMessages,
            PermissionFlagsBits.AttachFiles,
            PermissionFlagsBits.EmbedLinks,
            PermissionFlagsBits.ReadMessageHistory,
            PermissionFlagsBits.ManageMessages
          ]
        }
      ];

      const staffIds = Object.values(config?.staffRoles || {}).filter(id => id && /^\d+$/.test(String(id)) && guild.roles.cache.has(String(id)));
      for (const rid of staffIds.slice(0, 5)) {
        overwrites.push({
          id: String(rid),
          allow: [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.ReadMessageHistory]
        });
      }

      const created = await guild.channels.create({
        name: AUTO_BACKUP_CHANNEL_NAME,
        type: ChannelType.GuildText,
        topic: 'Automatic Pavo Bot Persistent Database Cloud Snapshot — DO NOT DELETE',
        permissionOverwrites: overwrites
      });
      console.log(`☁️ [CLOUD-SYNC] Created private backup channel #${created.name} (${created.id}) in ${guild.name}.`);
      cachedBackupChannel = created;
      return created;
    } catch (err) {
      console.warn('⚠️ [CLOUD-SYNC] Could not auto-create #pavo-db-backup, checking fallback channels:', err.message);
      const fallback = guild.channels.cache.find(
        ch => ch.type === ChannelType.GuildText &&
          /backup|bot-log|staff-log|logs/i.test(ch.name) &&
          ch.permissionsFor(client.user)?.has([PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages, PermissionFlagsBits.AttachFiles])
      );
      if (fallback) {
        cachedBackupChannel = fallback;
        return fallback;
      }
    }
  }

  return null;
}

async function findSnapshotMessage(channel, botUserId) {
  if (cachedSnapshotMsg && cachedSnapshotMsg.channelId === channel.id) return cachedSnapshotMsg;

  // 1. Check pinned messages first
  const pinned = await channel.messages.fetchPinned().catch(() => null);
  if (pinned) {
    const match = pinned.find(m => m.author?.id === botUserId && m.content?.includes(SNAPSHOT_MARKER));
    if (match) {
      cachedSnapshotMsg = match;
      return match;
    }
  }

  // 2. Check recent messages
  const recent = await channel.messages.fetch({ limit: 50 }).catch(() => null);
  if (recent) {
    const match = recent.find(m => m.author?.id === botUserId && m.content?.includes(SNAPSHOT_MARKER));
    if (match) {
      cachedSnapshotMsg = match;
      return match;
    }
  }

  return null;
}

async function restoreFromCloud(client, config, applySnapshotFn, exportSnapshotFn) {
  discordClient = client;
  botConfig = config;
  getSnapshotFn = exportSnapshotFn;

  // Search BOTH dedicated backup channel and any configured log channels for an existing snapshot first
  const guild = getActiveGuild(client, config);
  if (guild) await guild.channels.fetch().catch(() => null);

  const searchChannels = [];
  if (guild) {
    const dedicated = guild.channels.cache.find(
      ch => ch.type === ChannelType.GuildText && ch.name.toLowerCase() === AUTO_BACKUP_CHANNEL_NAME
    );
    if (dedicated) searchChannels.push(dedicated);
  }
  const extraIds = [
    process.env.DB_BACKUP_CHANNEL_ID,
    config?.dbBackupChannelId,
    config?.botLogChannelId,
    config?.staffLogChannelId,
    config?.ticketLogChannelId,
    config?.transcriptChannelId,
    config?.confirmPurchasePanelChannelId
  ].filter(id => id && /^\d+$/.test(String(id)));

  for (const id of extraIds) {
    const ch = client.channels.cache.get(id) || await client.channels.fetch(id).catch(() => null);
    if (ch && ch.isTextBased() && !searchChannels.some(x => x.id === ch.id)) {
      searchChannels.push(ch);
    }
  }

  for (const ch of searchChannels) {
    try {
      const msg = await findSnapshotMessage(ch, client.user.id);
      if (!msg) continue;
      const attachment = msg.attachments.find(a => a.name === ATTACHMENT_NAME) || msg.attachments.first();
      if (!attachment || !attachment.url) continue;

      const rawBuf = await downloadBuffer(attachment.url);
      const jsonStr = zlib.gunzipSync(rawBuf).toString('utf8');
      const parsed = JSON.parse(jsonStr);

      await applySnapshotFn(parsed);
      cachedBackupChannel = ch;
      cachedSnapshotMsg = msg;
      console.log(`☁️ [CLOUD-SYNC] Successfully restored persistent snapshot from #${ch.name} (msg ${msg.id}).`);
      return true;
    } catch (err) {
      console.warn(`⚠️ [CLOUD-SYNC] Snapshot check failed in #${ch.name}:`, err.message);
    }
  }

  const targetChannel = await resolveBackupChannel(client, config);
  if (!targetChannel) {
    console.warn('⚠️ [CLOUD-SYNC] No backup log channel found for snapshot recovery.');
    return false;
  }

  console.log(`☁️ [CLOUD-SYNC] Creating initial persistent snapshot in #${targetChannel.name}...`);
  await flushCloudSync();
  return false;
}

async function performSyncNow() {
  if (!discordClient || !botConfig || !getSnapshotFn) return;
  const channel = await resolveBackupChannel(discordClient, botConfig);
  if (!channel) return;

  try {
    const snapshot = getSnapshotFn();
    const payloadJson = JSON.stringify({
      version: 3,
      exportedAt: new Date().toISOString(),
      data: snapshot
    });
    const compressed = zlib.gzipSync(Buffer.from(payloadJson, 'utf8'));
    const attachment = new AttachmentBuilder(compressed, { name: ATTACHMENT_NAME });

    const staffCount = Object.keys(snapshot.staff || {}).length;
    const ticketCount = Object.keys(snapshot.tickets || {}).length;
    const gwCount = Object.keys(snapshot.giveaways || {}).length;
    const voteCount = Object.keys(snapshot.legit_check_poll?.votes || {}).length;
    const saleCount = (snapshot.sales || []).length;
    const voiceCount = Object.keys(snapshot.voice_stats || {}).length;

    const embed = new EmbedBuilder()
      .setTitle('🗄️ Pavo Bot — Persistent Database Cloud Snapshot')
      .setColor('#22c55e')
      .setDescription(
        'Automatic compressed database snapshot used to restore all records across Render deployments & restarts.\n' +
        '**Do not delete this message.**'
      )
      .addFields(
        { name: '🛡️ Staff', value: `\`${staffCount}\``, inline: true },
        { name: '🎟️ Tickets', value: `\`${ticketCount}\``, inline: true },
        { name: '🎉 Giveaways', value: `\`${gwCount}\``, inline: true },
        { name: '✅ Legit Votes', value: `\`${voteCount}\``, inline: true },
        { name: '💰 Sales', value: `\`${saleCount}\``, inline: true },
        { name: '🎙️ Voice XP Users', value: `\`${voiceCount}\``, inline: true },
        { name: '🕒 Updated', value: `<t:${Math.floor(Date.now() / 1000)}:R>`, inline: true }
      )
      .setTimestamp();

    let existing = await findSnapshotMessage(channel, discordClient.user.id);
    if (existing) {
      try {
        cachedSnapshotMsg = await existing.edit({
          content: SNAPSHOT_MARKER,
          embeds: [embed],
          files: [attachment]
        });
        return;
      } catch (_) {
        cachedSnapshotMsg = null;
      }
    }

    const sent = await channel.send({
      content: SNAPSHOT_MARKER,
      embeds: [embed],
      files: [attachment]
    });
    await sent.pin().catch(() => {});
    cachedSnapshotMsg = sent;
  } catch (err) {
    console.error('⚠️ [CLOUD-SYNC] Error syncing snapshot:', err.message);
  }
}

function scheduleCloudSync() {
  if (!discordClient) return;
  if (syncTimer) clearTimeout(syncTimer);
  syncTimer = setTimeout(() => {
    syncTimer = null;
    flushCloudSync();
  }, 2000);
}

async function flushCloudSync() {
  if (syncTimer) {
    clearTimeout(syncTimer);
    syncTimer = null;
  }
  if (syncInFlight) {
    pendingSync = true;
    await syncInFlight;
    return;
  }
  syncInFlight = (async () => {
    do {
      pendingSync = false;
      await performSyncNow();
    } while (pendingSync);
  })();
  try {
    await syncInFlight;
  } finally {
    syncInFlight = null;
  }
}

module.exports = {
  restoreFromCloud,
  scheduleCloudSync,
  flushCloudSync
};
