const { EmbedBuilder, AuditLogEvent, PermissionFlagsBits, ChannelType } = require('discord.js');

const TARGET_GUILD_ID = '1532173407158800464';
const SECURITY_LOG_CHANNEL_ID = '1532468934861918419';

const DANGEROUS_PERMS = [
  ['Administrator', PermissionFlagsBits.Administrator],
  ['BanMembers', PermissionFlagsBits.BanMembers],
  ['KickMembers', PermissionFlagsBits.KickMembers],
  ['ManageChannels', PermissionFlagsBits.ManageChannels],
  ['ManageGuild', PermissionFlagsBits.ManageGuild],
  ['ManageRoles', PermissionFlagsBits.ManageRoles],
  ['ManageWebhooks', PermissionFlagsBits.ManageWebhooks],
];

const sleep = ms => new Promise(r => setTimeout(r, ms));

function isTargetGuild(guild) {
  return Boolean(guild && guild.id === TARGET_GUILD_ID);
}

async function getLogChannel(guild) {
  if (!guild) return null;
  try {
    const ch = guild.channels.cache.get(SECURITY_LOG_CHANNEL_ID) ||
      await guild.channels.fetch(SECURITY_LOG_CHANNEL_ID).catch(() => null);
    if (ch && ch.isTextBased()) return ch;
  } catch (_) {}
  return null;
}

async function sendSecurityLog(guild, embed) {
  const ch = await getLogChannel(guild);
  if (!ch) return;
  await ch.send({ embeds: [embed] }).catch(err => {
    console.error('[SECURITY LOG] Failed to send embed:', err.message);
  });
}

async function findAuditEntry(guild, type, targetId = null, maxAgeMs = 15000) {
  try {
    await sleep(700);
    const logs = await guild.fetchAuditLogs({ type, limit: 6 });
    const now = Date.now();
    for (const entry of logs.entries.values()) {
      if (now - entry.createdTimestamp > maxAgeMs) continue;
      if (targetId && entry.target?.id !== targetId) continue;
      return entry;
    }
  } catch (err) {
    console.warn(`[SECURITY] fetchAuditLogs(${type}) failed:`, err.message);
  }
  return null;
}

function channelTypeName(type) {
  switch (type) {
    case ChannelType.GuildText: return 'Text';
    case ChannelType.GuildVoice: return 'Voice';
    case ChannelType.GuildCategory: return 'Category';
    case ChannelType.GuildAnnouncement: return 'Announcement';
    case ChannelType.GuildForum: return 'Forum';
    case ChannelType.GuildStageVoice: return 'Stage';
    default: return String(type);
  }
}

function formatUser(user) {
  if (!user) return '`Unknown`';
  return `<@${user.id}> (\`${user.tag || user.username}\` | \`${user.id}\`)`;
}

function getDangerousPermNames(bitfield) {
  if (!bitfield) return [];
  return DANGEROUS_PERMS.filter(([, bit]) => bitfield.has(bit)).map(([name]) => name);
}

function initSecurityMonitor(client) {
  // 1. CHANNEL DELETED -> INSTANT ANTI-NUKE BAN + CRITICAL LOG
  client.on('channelDelete', async channel => {
    try {
      const guild = channel.guild;
      if (!isTargetGuild(guild)) return;

      const entry = await findAuditEntry(guild, AuditLogEvent.ChannelDelete, channel.id, 18000);
      const executor = entry?.executor || null;

      // Ignore routine ticket closes executed by Pavo Bot itself
      const isTicketLike = /^(ticket|apply|buy|closed|vouch)-/i.test(channel.name || '');
      if (executor && executor.id === client.user.id && isTicketLike) {
        return;
      }

      let actionStatus = 'ℹ️ No executor found in Audit Logs.';
      let color = 0xEF4444;

      if (executor) {
        if (executor.id === guild.ownerId) {
          actionStatus = '👑 **Exempt**: Server Owner (no ban applied).';
          color = 0xF59E0B;
        } else if (executor.id === client.user.id) {
          actionStatus = '🤖 **Exempt**: Pavo Bot (no ban applied).';
          color = 0x3B82F6;
        } else {
          // INSTANT ANTI-NUKE BAN!
          try {
            await guild.members.ban(executor.id, {
              reason: `[ANTI-NUKE] Deleted channel #${channel.name} (${channel.id})`
            });
            actionStatus = `🔨 **INSTANTLY BANNED** from the server for deleting a channel!`;
            color = 0xDC2626;
            console.log(`🚨 [ANTI-NUKE] BANNED ${executor.tag} (${executor.id}) for deleting #${channel.name}`);
          } catch (banErr) {
            actionStatus = `⚠️ **AUTO-BAN FAILED**: \`${banErr.message}\` *(Ensure Pavo Bot role is above this user's highest role!)*`;
            color = 0xDC2626;
            console.error(`🚨 [ANTI-NUKE] Failed to ban ${executor.id}:`, banErr.message);
          }
        }
      }

      const embed = new EmbedBuilder()
        .setTitle('🚨 CRITICAL: Channel Deleted (Anti-Nuke)')
        .setColor(color)
        .addFields(
          { name: 'Channel', value: `\`#${channel.name}\` (\`${channel.id}\`) • Type: **${channelTypeName(channel.type)}**`, inline: false },
          { name: 'Deleted By', value: formatUser(executor), inline: false },
          { name: 'Anti-Nuke Action', value: actionStatus, inline: false }
        )
        .setFooter({ text: 'Pavo Security • Anti-Nuke Protection' })
        .setTimestamp();

      await sendSecurityLog(guild, embed);
    } catch (err) {
      console.error('[SECURITY channelDelete ERROR]', err);
    }
  });

  // 2. MEMBER BANNED
  client.on('guildBanAdd', async ban => {
    try {
      const guild = ban.guild;
      if (!isTargetGuild(guild)) return;

      const entry = await findAuditEntry(guild, AuditLogEvent.MemberBanAdd, ban.user.id);
      const executor = entry?.executor || null;
      const reason = entry?.reason || ban.reason || 'No reason provided';

      const embed = new EmbedBuilder()
        .setTitle('🔨 Member Banned')
        .setColor(0xEF4444)
        .setThumbnail(ban.user.displayAvatarURL({ size: 128 }))
        .addFields(
          { name: 'Banned User', value: formatUser(ban.user), inline: false },
          { name: 'Banned By', value: formatUser(executor), inline: false },
          { name: 'Reason', value: `\`\`\`${String(reason).slice(0, 500)}\`\`\``, inline: false }
        )
        .setFooter({ text: 'Pavo Security • Moderation Log' })
        .setTimestamp();

      await sendSecurityLog(guild, embed);
    } catch (err) {
      console.error('[SECURITY guildBanAdd ERROR]', err);
    }
  });

  // 3. MEMBER UNBANNED
  client.on('guildBanRemove', async ban => {
    try {
      const guild = ban.guild;
      if (!isTargetGuild(guild)) return;

      const entry = await findAuditEntry(guild, AuditLogEvent.MemberBanRemove, ban.user.id);
      const executor = entry?.executor || null;

      const embed = new EmbedBuilder()
        .setTitle('🔓 Member Unbanned')
        .setColor(0x22C55E)
        .addFields(
          { name: 'Unbanned User', value: formatUser(ban.user), inline: false },
          { name: 'Unbanned By', value: formatUser(executor), inline: false }
        )
        .setFooter({ text: 'Pavo Security • Moderation Log' })
        .setTimestamp();

      await sendSecurityLog(guild, embed);
    } catch (err) {
      console.error('[SECURITY guildBanRemove ERROR]', err);
    }
  });

  // 4. MEMBER KICKED (detected via AuditLog MemberKick on guildMemberRemove)
  client.on('guildMemberRemove', async member => {
    try {
      const guild = member.guild;
      if (!isTargetGuild(guild)) return;

      const entry = await findAuditEntry(guild, AuditLogEvent.MemberKick, member.id, 12000);
      if (!entry) return; // Normal leave, not a kick

      const embed = new EmbedBuilder()
        .setTitle('👢 Member Kicked')
        .setColor(0xF97316)
        .setThumbnail(member.user.displayAvatarURL({ size: 128 }))
        .addFields(
          { name: 'Kicked User', value: formatUser(member.user), inline: false },
          { name: 'Kicked By', value: formatUser(entry.executor), inline: false },
          { name: 'Reason', value: `\`\`\`${String(entry.reason || 'No reason provided').slice(0, 500)}\`\`\``, inline: false }
        )
        .setFooter({ text: 'Pavo Security • Moderation Log' })
        .setTimestamp();

      await sendSecurityLog(guild, embed);
    } catch (err) {
      console.error('[SECURITY kick ERROR]', err);
    }
  });

  // 5. ROLE DELETED
  client.on('roleDelete', async role => {
    try {
      const guild = role.guild;
      if (!isTargetGuild(guild)) return;

      const entry = await findAuditEntry(guild, AuditLogEvent.RoleDelete, role.id);
      const danger = getDangerousPermNames(role.permissions);

      const embed = new EmbedBuilder()
        .setTitle('🚨 Critical: Role Deleted')
        .setColor(0xEF4444)
        .addFields(
          { name: 'Role', value: `\`@${role.name}\` (\`${role.id}\`)`, inline: false },
          { name: 'Deleted By', value: formatUser(entry?.executor), inline: false },
          { name: 'Had Critical Perms', value: danger.length ? `\`${danger.join(', ')}\`` : '`None`', inline: false }
        )
        .setFooter({ text: 'Pavo Security • Role Audit' })
        .setTimestamp();

      await sendSecurityLog(guild, embed);
    } catch (err) {
      console.error('[SECURITY roleDelete ERROR]', err);
    }
  });

  // 6. DANGEROUS ROLE PERMISSIONS MODIFIED
  client.on('roleUpdate', async (oldRole, newRole) => {
    try {
      const guild = newRole.guild;
      if (!isTargetGuild(guild)) return;

      const oldDanger = new Set(getDangerousPermNames(oldRole.permissions));
      const newDanger = new Set(getDangerousPermNames(newRole.permissions));
      const added = [...newDanger].filter(p => !oldDanger.has(p));
      const removed = [...oldDanger].filter(p => !newDanger.has(p));
      if (added.length === 0 && removed.length === 0) return;

      const entry = await findAuditEntry(guild, AuditLogEvent.RoleUpdate, newRole.id);

      const embed = new EmbedBuilder()
        .setTitle('⚠️ Critical: Role Permissions Changed')
        .setColor(0xF59E0B)
        .addFields(
          { name: 'Role', value: `<@&${newRole.id}> (\`${newRole.name}\`)`, inline: false },
          { name: 'Modified By', value: formatUser(entry?.executor), inline: false },
          { name: 'Added Dangerous Perms', value: added.length ? `\`+ ${added.join(', ')}\`` : '`None`', inline: true },
          { name: 'Removed Perms', value: removed.length ? `\`- ${removed.join(', ')}\`` : '`None`', inline: true }
        )
        .setFooter({ text: 'Pavo Security • Permission Audit' })
        .setTimestamp();

      await sendSecurityLog(guild, embed);
    } catch (err) {
      console.error('[SECURITY roleUpdate ERROR]', err);
    }
  });

  // 7. MEMBER TIMEOUT OR DANGEROUS ROLE GRANTED/REMOVED
  client.on('guildMemberUpdate', async (oldMember, newMember) => {
    try {
      const guild = newMember.guild;
      if (!isTargetGuild(guild)) return;

      // 7a. Timeout added / removed
      const oldTo = oldMember.communicationDisabledUntilTimestamp || 0;
      const newTo = newMember.communicationDisabledUntilTimestamp || 0;
      if (oldTo !== newTo) {
        const entry = await findAuditEntry(guild, AuditLogEvent.MemberUpdate, newMember.id);
        const isMuted = newTo > Date.now();
        const embed = new EmbedBuilder()
          .setTitle(isMuted ? '🔇 Member Timed Out' : '🔊 Member Timeout Removed')
          .setColor(isMuted ? 0xF59E0B : 0x22C55E)
          .addFields(
            { name: 'Member', value: formatUser(newMember.user), inline: false },
            { name: 'Moderator', value: formatUser(entry?.executor), inline: false },
            ...(isMuted ? [{ name: 'Until', value: `<t:${Math.floor(newTo / 1000)}:R>`, inline: true }] : []),
            { name: 'Reason', value: `\`${entry?.reason || 'No reason provided'}\``, inline: true }
          )
          .setFooter({ text: 'Pavo Security • Moderation Log' })
          .setTimestamp();
        await sendSecurityLog(guild, embed);
      }

      // 7b. Dangerous role added/removed
      const addedRoles = newMember.roles.cache.filter(r => !oldMember.roles.cache.has(r.id) && getDangerousPermNames(r.permissions).length > 0);
      const removedRoles = oldMember.roles.cache.filter(r => !newMember.roles.cache.has(r.id) && getDangerousPermNames(r.permissions).length > 0);

      if (addedRoles.size > 0 || removedRoles.size > 0) {
        const entry = await findAuditEntry(guild, AuditLogEvent.MemberRoleUpdate, newMember.id);
        const embed = new EmbedBuilder()
          .setTitle('🛡️ Critical Role Update on Member')
          .setColor(addedRoles.size > 0 ? 0xEF4444 : 0xF59E0B)
          .addFields(
            { name: 'Member', value: formatUser(newMember.user), inline: false },
            { name: 'Changed By', value: formatUser(entry?.executor), inline: false },
            ...(addedRoles.size > 0 ? [{ name: 'Added Critical Roles', value: addedRoles.map(r => `<@&${r.id}>`).join(', '), inline: false }] : []),
            ...(removedRoles.size > 0 ? [{ name: 'Removed Critical Roles', value: removedRoles.map(r => `<@&${r.id}>`).join(', '), inline: false }] : [])
          )
          .setFooter({ text: 'Pavo Security • Role Escalation Audit' })
          .setTimestamp();
        await sendSecurityLog(guild, embed);
      }
    } catch (err) {
      console.error('[SECURITY guildMemberUpdate ERROR]', err);
    }
  });

  // 8. CHANNEL CREATED (non-ticket)
  client.on('channelCreate', async channel => {
    try {
      const guild = channel.guild;
      if (!isTargetGuild(guild)) return;

      const entry = await findAuditEntry(guild, AuditLogEvent.ChannelCreate, channel.id);
      const executor = entry?.executor || null;
      const isTicketLike = /^(ticket|apply|buy|vouch)-/i.test(channel.name || '');
      if (executor && executor.id === client.user.id && isTicketLike) return;

      const embed = new EmbedBuilder()
        .setTitle('📁 Channel Created')
        .setColor(0x3B82F6)
        .addFields(
          { name: 'Channel', value: `<#${channel.id}> (\`#${channel.name}\` | \`${channel.id}\`) • **${channelTypeName(channel.type)}**`, inline: false },
          { name: 'Created By', value: formatUser(executor), inline: false }
        )
        .setFooter({ text: 'Pavo Security • Channel Audit' })
        .setTimestamp();

      await sendSecurityLog(guild, embed);
    } catch (err) {
      console.error('[SECURITY channelCreate ERROR]', err);
    }
  });

  // 9. BOT ADDED TO SERVER
  client.on('guildMemberAdd', async member => {
    try {
      if (!member.user?.bot) return;
      const guild = member.guild;
      if (!isTargetGuild(guild)) return;

      const entry = await findAuditEntry(guild, AuditLogEvent.BotAdd, member.id);
      const embed = new EmbedBuilder()
        .setTitle('🤖 Critical: Bot Added to Server')
        .setColor(0xEF4444)
        .addFields(
          { name: 'Bot', value: formatUser(member.user), inline: false },
          { name: 'Invited By', value: formatUser(entry?.executor), inline: false }
        )
        .setFooter({ text: 'Pavo Security • Bot Audit' })
        .setTimestamp();

      await sendSecurityLog(guild, embed);
    } catch (err) {
      console.error('[SECURITY botAdd ERROR]', err);
    }
  });

  // 10. WEBHOOKS MODIFIED
  client.on('webhooksUpdate', async channel => {
    try {
      const guild = channel.guild;
      if (!isTargetGuild(guild)) return;

      const created = await findAuditEntry(guild, AuditLogEvent.WebhookCreate, null, 10000);
      const deleted = !created ? await findAuditEntry(guild, AuditLogEvent.WebhookDelete, null, 10000) : null;
      const entry = created || deleted;
      if (!entry) return;

      const embed = new EmbedBuilder()
        .setTitle(created ? '🪝 Webhook Created' : '🪝 Webhook Deleted')
        .setColor(0xF59E0B)
        .addFields(
          { name: 'Channel', value: `<#${channel.id}> (\`#${channel.name}\`)`, inline: false },
          { name: 'By', value: formatUser(entry.executor), inline: false }
        )
        .setFooter({ text: 'Pavo Security • Webhook Audit' })
        .setTimestamp();

      await sendSecurityLog(guild, embed);
    } catch (err) {
      console.error('[SECURITY webhooksUpdate ERROR]', err);
    }
  });

  console.log(`🛡️ [SECURITY MONITOR] Active on guild ${TARGET_GUILD_ID} -> log channel ${SECURITY_LOG_CHANNEL_ID} (Instant Ban on channelDelete enabled).`);
}

module.exports = { initSecurityMonitor, SECURITY_LOG_CHANNEL_ID };
