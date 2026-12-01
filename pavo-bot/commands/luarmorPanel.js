const {
  SlashCommandBuilder,
  EmbedBuilder,
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  ModalBuilder,
  TextInputBuilder,
  TextInputStyle,
  ChannelType,
  PermissionFlagsBits,
  ContainerBuilder,
  SectionBuilder,
  TextDisplayBuilder,
  ThumbnailBuilder,
  SeparatorBuilder,
  SeparatorSpacingSize,
  MessageFlags
} = require('discord.js');
const db = require('../database');
const luarmorApi = require('../services/luarmorApi');
const staffPanels = require('./staffPanels');

const LUARMOR_SETTINGS_KEY = 'luarmor_settings';
const CONTROL_PANEL_DB_KEY = 'luarmor_control_panel';
const HWID_PANEL_DB_KEY = 'luarmor_hwid_reset_panel';
const DEFAULT_HWID_RESET_CHANNEL_ID = '1576729204727226671';
const DEFAULT_REDEEM_LOG_CHANNEL_ID = '1560754413981671567';
const DEFAULT_BUYER_ROLE_ID = '1532476206975553608';

async function getLuarmorSettings(config) {
  const saved = (await db.getServerConfig(LUARMOR_SETTINGS_KEY, {})) || {};
  return {
    projectId: saved.projectId || '',
    projectName: saved.projectName || config?.luarmor?.projectName || 'Pavo HUB',
    controlPanelChannelId: saved.controlPanelChannelId || config?.luarmor?.controlPanelChannelId || '',
    hwidResetChannelId: saved.hwidResetChannelId || config?.luarmor?.hwidResetChannelId || DEFAULT_HWID_RESET_CHANNEL_ID,
    redeemLogChannelId: saved.redeemLogChannelId || config?.luarmor?.redeemLogChannelId || DEFAULT_REDEEM_LOG_CHANNEL_ID,
    buyerRoleId: saved.buyerRoleId || config?.luarmor?.buyerRoleId || DEFAULT_BUYER_ROLE_ID,
    thumbnailUrl: saved.thumbnailUrl || config?.luarmor?.thumbnailUrl || '',
    scriptId: saved.scriptId || config?.luarmor?.scriptId || '',
    scriptLoader: saved.scriptLoader || config?.luarmor?.scriptLoader || ''
  };
}

async function saveLuarmorSettings(patch) {
  const cur = (await db.getServerConfig(LUARMOR_SETTINGS_KEY, {})) || {};
  const next = { ...cur, ...patch };
  await db.setServerConfig(LUARMOR_SETTINGS_KEY, next);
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

function resolveDisplayProjectName(rawName) {
  if (!rawName || rawName.toLowerCase() === 'pavo hub') return 'Pavo HUB';
  return rawName;
}

function resolveThumbnailUrl(guild, settings) {
  if (settings?.thumbnailUrl && /^https?:\/\//i.test(settings.thumbnailUrl)) {
    return settings.thumbnailUrl;
  }
  return guild?.iconURL({ extension: 'png', size: 256 }) || guild?.iconURL({ size: 256 }) || null;
}

// Resolve buyer role in the guild (configured ID or DEFAULT_BUYER_ROLE_ID first)
async function resolveBuyerRole(guild, settings) {
  if (!guild) return null;
  await guild.roles.fetch().catch(() => null);
  const preferredIds = [settings?.buyerRoleId, DEFAULT_BUYER_ROLE_ID].filter(Boolean);
  for (const rid of preferredIds) {
    if (guild.roles.cache.has(String(rid))) {
      return guild.roles.cache.get(String(rid));
    }
  }
  const candidates = ['pavo hub', 'buyer', 'buyers', 'customer', 'customers', 'script buyer', 'whitelisted'];
  for (const kw of candidates) {
    const exact = guild.roles.cache.find(r => r.name.toLowerCase() === kw);
    if (exact) return exact;
  }
  for (const kw of candidates) {
    const partial = guild.roles.cache.find(r => r.name.toLowerCase().includes(kw) && !r.managed);
    if (partial) return partial;
  }
  return null;
}

function formatKeyDuration(keyData) {
  if (!keyData) return 'Unknown';
  const exp = Number(keyData.auth_expire || 0);
  const keyDays = Number(keyData.key_days || 0);
  const createdAt = Number(keyData.created_at || 0);
  const nowSec = Math.floor(Date.now() / 1000);

  if (exp > 0) {
    const remainingDays = Math.max(0, Math.ceil((exp - nowSec) / 86400));
    const totalDays = keyDays > 0
      ? keyDays
      : (createdAt > 0 && exp > createdAt ? Math.max(1, Math.round((exp - createdAt) / 86400)) : null);
    const daysLabel = totalDays ? `${totalDays} days (${remainingDays}d left)` : `${remainingDays} day(s) left`;
    return `${daysLabel} • Expires <t:${exp}:F> (<t:${exp}:R>)`;
  }

  if (keyDays > 0) {
    return `${keyDays} day(s) *(starts on first script execution)*`;
  }

  return '♾️ Lifetime (Never Expires)';
}

// ==========================================
// 1. CUSTOM PAVO HUB CONTROL PANEL (Components V2 Card Style)
// ==========================================
function buildControlPanelPayload(guild, config, settings) {
  const projName = resolveDisplayProjectName(settings.projectName);
  const thumbUrl = resolveThumbnailUrl(guild, settings);

  const container = new ContainerBuilder();

  const headerText = new TextDisplayBuilder().setContent(
    `## ${projName} Control Panel\n` +
    `Control your license and script access for the **${projName}** project.\n\n` +
    `Purchased a key? Use the buttons below to activate your key, copy the script, or claim your role.`
  );

  if (thumbUrl) {
    const section = new SectionBuilder()
      .addTextDisplayComponents(headerText)
      .setThumbnailAccessory(
        new ThumbnailBuilder()
          .setURL(thumbUrl)
          .setDescription(`${projName} Logo`)
      );
    container.addSectionComponents(section);
  } else {
    container.addTextDisplayComponents(headerText);
  }

  container.addSeparatorComponents(
    new SeparatorBuilder().setDivider(true).setSpacing(SeparatorSpacingSize.Small)
  );

  container.addTextDisplayComponents(
    new TextDisplayBuilder().setContent(`-# ${projName} • Powered by Luarmor`)
  );

  const row = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId('luarmor_btn_redeem')
      .setLabel('Redeem Key')
      .setStyle(ButtonStyle.Success),
    new ButtonBuilder()
      .setCustomId('luarmor_btn_script')
      .setLabel('Get Script')
      .setStyle(ButtonStyle.Primary),
    new ButtonBuilder()
      .setCustomId('luarmor_btn_role')
      .setLabel('Get Role')
      .setStyle(ButtonStyle.Secondary),
    new ButtonBuilder()
      .setCustomId('luarmor_btn_resethwid')
      .setLabel('Reset HWID')
      .setStyle(ButtonStyle.Secondary),
    new ButtonBuilder()
      .setCustomId('luarmor_btn_stats')
      .setLabel('Get Stats')
      .setStyle(ButtonStyle.Secondary)
  );

  container.addActionRowComponents(row);

  return {
    components: [container],
    flags: MessageFlags.IsComponentsV2
  };
}

function messageHasCustomId(msg, customIdSubstr) {
  try {
    return JSON.stringify((msg.components || []).map(c => (c.toJSON ? c.toJSON() : c))).includes(customIdSubstr);
  } catch (_) {
    return false;
  }
}

async function sendOrUpdateControlPanel(client, config, explicitChannelId = null) {
  const settings = await getLuarmorSettings(config);
  const guild = getActiveGuild(client, config);
  if (!guild) return null;
  await guild.channels.fetch().catch(() => null);

  let targetChannel = null;
  const savedPanel = await db.getPanelMessage(CONTROL_PANEL_DB_KEY);
  const candidateId = explicitChannelId || settings.controlPanelChannelId || savedPanel?.channelId;

  if (candidateId && /^\d+$/.test(String(candidateId))) {
    targetChannel = guild.channels.cache.get(String(candidateId)) ||
      await client.channels.fetch(String(candidateId)).catch(() => null);
  }

  // Auto-discover channel if an existing Luarmor panel or script/panel channel exists in the server
  if (!targetChannel) {
    const likelyChannels = guild.channels.cache.filter(
      ch => ch.type === ChannelType.GuildText &&
        /panel|script|luarmor|buyer|loader|redeem|hub/i.test(ch.name) &&
        ch.id !== DEFAULT_HWID_RESET_CHANNEL_ID
    );
    for (const ch of likelyChannels.values()) {
      const msgs = await ch.messages.fetch({ limit: 20 }).catch(() => null);
      if (!msgs) continue;
      const hasLuarmorPanel = msgs.some(m =>
        m.embeds?.some(e => /control panel/i.test(e.title || '') && /pavo hub/i.test(`${e.title || ''} ${e.description || ''}`)) ||
        messageHasCustomId(m, 'luarmor_btn_script')
      );
      if (hasLuarmorPanel) {
        targetChannel = ch;
        await saveLuarmorSettings({ controlPanelChannelId: ch.id });
        break;
      }
    }
  }

  if (!targetChannel || !targetChannel.isTextBased()) {
    return null;
  }

  const payload = buildControlPanelPayload(targetChannel.guild || guild, config, settings);

  try {
    const recent = await targetChannel.messages.fetch({ limit: 30 }).catch(() => null);
    let existingV2 = null;
    if (recent) {
      const ours = recent.filter(m => m.author?.id === client.user.id && messageHasCustomId(m, 'luarmor_btn_script'));
      for (const m of ours.values()) {
        if (m.flags?.has(MessageFlags.IsComponentsV2) && !existingV2) {
          existingV2 = m;
        } else {
          await m.delete().catch(() => {});
        }
      }
    }

    if (existingV2) {
      await existingV2.edit(payload);
      await db.setPanelMessage(CONTROL_PANEL_DB_KEY, targetChannel.id, existingV2.id);
      console.log(`✅ [LUARMOR] Updated V2 Pavo HUB Control Panel in #${targetChannel.name}`);
      return existingV2;
    }

    const sent = await targetChannel.send(payload);
    await db.setPanelMessage(CONTROL_PANEL_DB_KEY, targetChannel.id, sent.id);
    if (explicitChannelId) {
      await saveLuarmorSettings({ controlPanelChannelId: targetChannel.id });
    }
    console.log(`🆕 [LUARMOR] Posted V2 Pavo HUB Control Panel in #${targetChannel.name}`);
    return sent;
  } catch (err) {
    console.error('[LUARMOR] Failed to send/update Control Panel:', err.message);
    return null;
  }
}

// ==========================================
// 2. CHANNEL 1576729204727226671 — HWID RESET KEYS PANEL (Components V2 Card Style)
// ==========================================
function buildHwidResetPanelPayload(guild, settings) {
  const projName = resolveDisplayProjectName(settings.projectName);
  const thumbUrl = resolveThumbnailUrl(guild, settings);

  const container = new ContainerBuilder();

  const headerText = new TextDisplayBuilder().setContent(
    `## ${projName} HWID Control Panel\n` +
    `Manage and reset hardware bindings for **${projName}** keys.\n\n` +
    `Authorized here? Use the buttons below to force-reset a key HWID, reset by Discord user, or inspect key status.`
  );

  if (thumbUrl) {
    const section = new SectionBuilder()
      .addTextDisplayComponents(headerText)
      .setThumbnailAccessory(
        new ThumbnailBuilder()
          .setURL(thumbUrl)
          .setDescription(`${projName} Logo`)
      );
    container.addSectionComponents(section);
  } else {
    container.addTextDisplayComponents(headerText);
  }

  container.addSeparatorComponents(
    new SeparatorBuilder().setDivider(true).setSpacing(SeparatorSpacingSize.Small)
  );

  container.addTextDisplayComponents(
    new TextDisplayBuilder().setContent(`-# ${projName} • Powered by Luarmor`)
  );

  const row = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId('luarmor_staff_reset_key')
      .setLabel('Reset HWID (Key)')
      .setStyle(ButtonStyle.Success),
    new ButtonBuilder()
      .setCustomId('luarmor_staff_reset_user')
      .setLabel('Reset HWID (User)')
      .setStyle(ButtonStyle.Primary),
    new ButtonBuilder()
      .setCustomId('luarmor_staff_lookup')
      .setLabel('Check Key / User')
      .setStyle(ButtonStyle.Secondary)
  );

  container.addActionRowComponents(row);

  return {
    components: [container],
    flags: MessageFlags.IsComponentsV2
  };
}

async function sendOrUpdateHwidResetPanel(client, config, explicitChannelId = null) {
  const settings = await getLuarmorSettings(config);
  const channelId = explicitChannelId || settings.hwidResetChannelId || DEFAULT_HWID_RESET_CHANNEL_ID;

  const channel = client.channels.cache.get(channelId) || await client.channels.fetch(channelId).catch(() => null);
  if (!channel || !channel.isTextBased()) {
    console.warn(`⚠️ [LUARMOR] HWID Reset channel ${channelId} not found.`);
    return null;
  }

  const payload = buildHwidResetPanelPayload(channel.guild, settings);

  try {
    let existingV2 = null;
    const pinned = await channel.messages.fetchPinned().catch(() => null);
    if (pinned) {
      for (const m of pinned.values()) {
        if (m.author?.id === client.user.id && messageHasCustomId(m, 'luarmor_staff_reset_key')) {
          if (m.flags?.has(MessageFlags.IsComponentsV2) && !existingV2) {
            existingV2 = m;
          } else {
            await m.delete().catch(() => {});
          }
        }
      }
    }

    const recent = await channel.messages.fetch({ limit: 35 }).catch(() => null);
    if (recent) {
      for (const m of recent.values()) {
        if (m.author?.id === client.user.id && messageHasCustomId(m, 'luarmor_staff_reset_key')) {
          if (m.flags?.has(MessageFlags.IsComponentsV2) && (!existingV2 || existingV2.id === m.id)) {
            existingV2 = m;
          } else {
            await m.delete().catch(() => {});
          }
        }
      }
    }

    if (existingV2) {
      await existingV2.edit(payload);
      await db.setPanelMessage(HWID_PANEL_DB_KEY, channel.id, existingV2.id);
      console.log(`✅ [LUARMOR] Updated V2 HWID Reset Keys panel in #${channel.name}`);
      return existingV2;
    }

    const sent = await channel.send(payload);
    await sent.pin().catch(() => {});
    await db.setPanelMessage(HWID_PANEL_DB_KEY, channel.id, sent.id);
    if (explicitChannelId) {
      await saveLuarmorSettings({ hwidResetChannelId: channel.id });
    }
    console.log(`🆕 [LUARMOR] Sent & pinned V2 HWID Reset Keys panel in #${channel.name}`);
    return sent;
  } catch (err) {
    console.error('[LUARMOR] Failed to send/update HWID Reset Keys panel:', err.message);
    return null;
  }
}

async function logHwidResetToChannel(client, config, details) {
  const settings = await getLuarmorSettings(config);
  const channelId = settings.hwidResetChannelId || DEFAULT_HWID_RESET_CHANNEL_ID;
  const channel = client.channels.cache.get(channelId) || await client.channels.fetch(channelId).catch(() => null);
  if (!channel || !channel.isTextBased()) return;

  const {
    userKey,
    linkedDiscordId,
    oldHwid,
    totalExecutions,
    actorUser,
    sourceLabel,
    reason,
    note
  } = details;

  const linkedText = linkedDiscordId
    ? `<@${linkedDiscordId}> (\`${linkedDiscordId}\`)`
    : '*Not linked*';

  const logEmbed = new EmbedBuilder()
    .setTitle('🔄 Luarmor HWID Key Reset — Log')
    .setColor('#22c55e')
    .addFields(
      { name: '🔑 Reset Key', value: `\`${userKey}\``, inline: false },
      { name: '👤 Key Owner', value: linkedText, inline: true },
      { name: '🛡️ Reset By', value: `<@${actorUser.id}> (${actorUser.tag || actorUser.username})`, inline: true },
      { name: '📍 Action Type', value: sourceLabel || 'Staff HWID Reset', inline: true },
      { name: '💻 Previous HWID', value: oldHwid ? `\`${String(oldHwid).slice(0, 48)}\`` : '*Already clear / None*', inline: true },
      { name: '📊 Total Executions', value: `\`${totalExecutions ?? 0}\``, inline: true },
      { name: '📝 Reason / Note', value: reason || note || 'Standard HWID reset', inline: true }
    )
    .setFooter({ text: 'Pavo HUB • Luarmor Audit Log' })
    .setTimestamp();

  await channel.send({ embeds: [logEmbed] }).catch(err => {
    console.warn('[LUARMOR] Failed to post HWID reset log:', err.message);
  });
}

async function logKeyRedeemToChannel(client, config, details) {
  const settings = await getLuarmorSettings(config);
  const channelId = settings.redeemLogChannelId || DEFAULT_REDEEM_LOG_CHANNEL_ID;
  const channel = client.channels.cache.get(channelId) || await client.channels.fetch(channelId).catch(() => null);
  if (!channel || !channel.isTextBased()) {
    console.warn(`⚠️ [LUARMOR] Redeem log channel ${channelId} not found.`);
    return;
  }

  const {
    user,
    keyData,
    userKey,
    roleAssigned,
    roleStatusText,
    projName,
    projectId
  } = details;

  const durationText = formatKeyDuration(keyData);
  const noteText = keyData?.note && String(keyData.note).trim()
    ? String(keyData.note).slice(0, 512)
    : '*None*';
  const createdText = keyData?.created_at && Number(keyData.created_at) > 0
    ? `<t:${Number(keyData.created_at)}:F> (<t:${Number(keyData.created_at)}:R>)`
    : '*N/A*';
  const hwidText = keyData?.identifier
    ? `🔒 Bound (\`${String(keyData.identifier).slice(0, 24)}\`)`
    : '🔓 Unbound (Ready)';

  const logEmbed = new EmbedBuilder()
    .setTitle(`🔑 ${projName} — Key Redeemed`)
    .setColor('#22c55e')
    .setThumbnail(user.displayAvatarURL({ dynamic: true }) || null)
    .addFields(
      { name: '👤 Redeemed By', value: `<@${user.id}> (${user.tag || user.username})\n\`${user.id}\``, inline: true },
      { name: '🎭 Buyer Role', value: roleAssigned ? `<@&${roleAssigned.id}> (${roleStatusText})` : roleStatusText || '*None*', inline: true },
      { name: '📦 Project', value: `**${projName}**\n\`${projectId || 'N/A'}\``, inline: true },
      { name: '🔑 Key', value: `\`${userKey}\``, inline: false },
      { name: '⏳ Duration / Days', value: durationText, inline: false },
      { name: '📝 Note', value: noteText, inline: false },
      { name: '💻 HWID', value: hwidText, inline: true },
      { name: '⚡ Executions', value: `\`${keyData?.total_executions ?? 0}\``, inline: true },
      { name: '📅 Key Created', value: createdText, inline: true }
    )
    .setFooter({ text: `${projName} • Custom Key Redemption Log` })
    .setTimestamp();

  await channel.send({ embeds: [logEmbed] }).catch(err => {
    console.warn('[LUARMOR] Failed to post key redeem log:', err.message);
  });
}

function canUseHwidResetChannel(interaction, config, resetChannelId) {
  const member = interaction.member;
  if (!member) return false;
  if (member.permissions?.has(PermissionFlagsBits.Administrator)) return true;
  if (staffPanels.isAnyStaff(member, config)) return true;

  if (interaction.channel && interaction.channel.id === resetChannelId) {
    const perms = interaction.channel.permissionsFor(member);
    if (perms && perms.has(PermissionFlagsBits.ViewChannel)) {
      return true;
    }
  }
  return false;
}

// ==========================================
// 3. BUTTON HANDLERS
// ==========================================
async function handleButton(interaction, config) {
  const customId = interaction.customId;
  const settings = await getLuarmorSettings(config);
  const projName = resolveDisplayProjectName(settings.projectName);

  // --- BUYER CONTROL PANEL BUTTONS ---
  if (customId === 'luarmor_btn_redeem') {
    const modal = new ModalBuilder()
      .setCustomId('luarmor_modal_redeem')
      .setTitle(`Redeem ${projName} Key`);

    modal.addComponents(
      new ActionRowBuilder().addComponents(
        new TextInputBuilder()
          .setCustomId('user_key')
          .setLabel('Enter your license key')
          .setStyle(TextInputStyle.Short)
          .setPlaceholder('Paste your Luarmor key here...')
          .setRequired(true)
          .setMaxLength(80)
      )
    );
    return interaction.showModal(modal);
  }

  if (customId === 'luarmor_btn_script') {
    await interaction.deferReply({ flags: 64 });
    try {
      const luUser = await luarmorApi.getUserByDiscord(interaction.user.id, config, settings);
      if (!luUser || !luUser.user_key) {
        return interaction.editReply({
          content: '❌ No redeemed key is linked to your Discord account. Please click **Redeem Key** first.'
        });
      }
      if (luUser.is_banned) {
        return interaction.editReply({
          content: '🚫 Your license key is currently blacklisted.'
        });
      }

      const pureScript = await luarmorApi.buildPureBuyerScript(luUser.user_key, config, settings);
      return interaction.editReply({
        content: `\`\`\`lua\n${pureScript}\n\`\`\``
      });
    } catch (err) {
      return interaction.editReply({ content: `❌ ${err.message}` });
    }
  }

  if (customId === 'luarmor_btn_role') {
    await interaction.deferReply({ flags: 64 });
    try {
      const luUser = await luarmorApi.getUserByDiscord(interaction.user.id, config, settings);
      if (!luUser || !luUser.user_key) {
        return interaction.editReply({
          content: '❌ You do not have a redeemed key linked to your account. Click **Redeem Key** first.'
        });
      }
      if (luUser.is_banned) {
        return interaction.editReply({ content: '🚫 Your key is blacklisted and cannot claim the buyer role.' });
      }

      const role = await resolveBuyerRole(interaction.guild, settings);
      if (!role) {
        return interaction.editReply({
          content: '⚠️ Your key is verified (`Active`), however no Buyer role is configured yet. Please let staff know (`/luarmor-panel send`).'
        });
      }

      const member = await interaction.guild.members.fetch(interaction.user.id);
      if (member.roles.cache.has(role.id)) {
        return interaction.editReply({ content: `ℹ️ You already have the <@&${role.id}> role!` });
      }

      await member.roles.add(role, 'Verified Luarmor Buyer');
      return interaction.editReply({ content: `✅ Successfully assigned the <@&${role.id}> buyer role!` });
    } catch (err) {
      return interaction.editReply({ content: `❌ Could not assign buyer role: ${err.message}` });
    }
  }

  if (customId === 'luarmor_btn_resethwid') {
    await interaction.deferReply({ flags: 64 });
    try {
      const luUser = await luarmorApi.getUserByDiscord(interaction.user.id, config, settings);
      if (!luUser || !luUser.user_key) {
        return interaction.editReply({
          content: '❌ You do not have a key linked to your Discord account. Click **Redeem Key** first.'
        });
      }

      const res = await luarmorApi.resetHwid(luUser.user_key, false, config, settings);
      if (!res.success) {
        return interaction.editReply({
          content: `❌ HWID Reset failed: ${res.message || 'Cooldown active or HWID already reset.'}`
        });
      }

      await logHwidResetToChannel(interaction.client, config, {
        userKey: luUser.user_key,
        linkedDiscordId: interaction.user.id,
        oldHwid: luUser.identifier || null,
        totalExecutions: luUser.total_executions || 0,
        actorUser: interaction.user,
        sourceLabel: 'Buyer Control Panel (Self-Reset)',
        note: luUser.note || ''
      });

      return interaction.editReply({
        content: '✅ Your HWID has been successfully reset! You can now execute the script on your device.'
      });
    } catch (err) {
      return interaction.editReply({ content: `❌ ${err.message}` });
    }
  }

  if (customId === 'luarmor_btn_stats') {
    await interaction.deferReply({ flags: 64 });
    try {
      const luUser = await luarmorApi.getUserByDiscord(interaction.user.id, config, settings);
      if (!luUser || !luUser.user_key) {
        return interaction.editReply({
          content: '❌ No redeemed key found for your Discord account. Click **Redeem Key** first.'
        });
      }

      const expireText = formatKeyDuration(luUser);

      const embed = new EmbedBuilder()
        .setTitle(`📊 ${projName} — Buyer Statistics`)
        .setColor('#4f46e5')
        .addFields(
          { name: '🔑 Your Key', value: `||\`${luUser.user_key}\`||`, inline: false },
          { name: '🛡️ Status', value: luUser.is_banned ? '🔴 Blacklisted' : '🟢 Active', inline: true },
          { name: '💻 HWID Status', value: luUser.identifier ? '🔒 Bound' : '🔓 Unbound (Ready)', inline: true },
          { name: '⚡ Total Executions', value: `\`${luUser.total_executions ?? 0}\``, inline: true },
          { name: '⏳ Duration / Expiration', value: expireText, inline: false }
        )
        .setFooter({ text: `${projName} • Powered by Luarmor` })
        .setTimestamp();

      if (luUser.note) {
        embed.addFields({ name: '📝 Note', value: String(luUser.note).slice(0, 256), inline: false });
      }

      return interaction.editReply({ embeds: [embed] });
    } catch (err) {
      return interaction.editReply({ content: `❌ ${err.message}` });
    }
  }

  // --- CHANNEL 1576729204727226671 STAFF HWID RESET BUTTONS ---
  const resetChannelId = settings.hwidResetChannelId || DEFAULT_HWID_RESET_CHANNEL_ID;
  if (customId.startsWith('luarmor_staff_')) {
    if (!canUseHwidResetChannel(interaction, config, resetChannelId)) {
      return interaction.reply({
        content: '❌ You do not have permission to reset Luarmor HWID keys.',
        flags: 64
      });
    }

    if (customId === 'luarmor_staff_reset_key') {
      const modal = new ModalBuilder()
        .setCustomId('luarmor_modal_staff_reset_key')
        .setTitle('Force Reset HWID — By Key');

      modal.addComponents(
        new ActionRowBuilder().addComponents(
          new TextInputBuilder()
            .setCustomId('target_key')
            .setLabel('Luarmor License Key')
            .setStyle(TextInputStyle.Short)
            .setPlaceholder('Enter the exact Luarmor key to reset...')
            .setRequired(true)
            .setMaxLength(80)
        ),
        new ActionRowBuilder().addComponents(
          new TextInputBuilder()
            .setCustomId('reset_reason')
            .setLabel('Reason (Optional)')
            .setStyle(TextInputStyle.Short)
            .setPlaceholder('e.g. New PC / Executor switch')
            .setRequired(false)
            .setMaxLength(120)
        )
      );
      return interaction.showModal(modal);
    }

    if (customId === 'luarmor_staff_reset_user') {
      const modal = new ModalBuilder()
        .setCustomId('luarmor_modal_staff_reset_user')
        .setTitle('Force Reset HWID — By Discord User');

      modal.addComponents(
        new ActionRowBuilder().addComponents(
          new TextInputBuilder()
            .setCustomId('target_discord')
            .setLabel('Customer Discord ID or Mention')
            .setStyle(TextInputStyle.Short)
            .setPlaceholder('e.g. 123456789012345678')
            .setRequired(true)
            .setMaxLength(60)
        ),
        new ActionRowBuilder().addComponents(
          new TextInputBuilder()
            .setCustomId('reset_reason')
            .setLabel('Reason (Optional)')
            .setStyle(TextInputStyle.Short)
            .setPlaceholder('e.g. Support ticket HWID reset')
            .setRequired(false)
            .setMaxLength(120)
        )
      );
      return interaction.showModal(modal);
    }

    if (customId === 'luarmor_staff_lookup') {
      const modal = new ModalBuilder()
        .setCustomId('luarmor_modal_staff_lookup')
        .setTitle('Check Luarmor Key or User');

      modal.addComponents(
        new ActionRowBuilder().addComponents(
          new TextInputBuilder()
            .setCustomId('query_input')
            .setLabel('Enter License Key OR Discord User ID')
            .setStyle(TextInputStyle.Short)
            .setPlaceholder('Paste key or Discord ID...')
            .setRequired(true)
            .setMaxLength(80)
        )
      );
      return interaction.showModal(modal);
    }
  }
}

// ==========================================
// 4. MODAL HANDLERS
// ==========================================
async function handleModal(interaction, config) {
  const customId = interaction.customId;
  const settings = await getLuarmorSettings(config);
  const projName = resolveDisplayProjectName(settings.projectName);
  const resetChannelId = settings.hwidResetChannelId || DEFAULT_HWID_RESET_CHANNEL_ID;

  // Buyer Redeem Key Modal
  if (customId === 'luarmor_modal_redeem') {
    await interaction.deferReply({ flags: 64 });
    try {
      const keyInput = interaction.fields.getTextInputValue('user_key').trim();
      const keyData = await luarmorApi.getUserByKey(keyInput, config, settings);
      if (!keyData) {
        return interaction.editReply({ content: '❌ Invalid license key. Please check your key and try again.' });
      }
      if (keyData.is_banned) {
        return interaction.editReply({ content: '🚫 This license key has been blacklisted.' });
      }
      if (keyData.discord_id && String(keyData.discord_id) !== interaction.user.id) {
        return interaction.editReply({ content: '⚠️ This license key is already redeemed by another Discord account.' });
      }

      const wasNewlyLinked = !keyData.discord_id;
      if (wasNewlyLinked) {
        const linkRes = await luarmorApi.linkDiscord(keyInput, interaction.user.id, false, config, settings);
        if (!linkRes.success) {
          return interaction.editReply({ content: `❌ Could not redeem key: ${linkRes.message || 'Unknown error'}` });
        }
      }

      // Refresh key record from Luarmor so auth_expire / key_days / note are up to date
      const freshKeyData = await luarmorApi.getUserByKey(keyInput, config, settings).catch(() => null) || keyData;
      const ctx = await luarmorApi.resolveProjectContext(config, settings).catch(() => null);

      let buyerRole = null;
      let roleMsg = '';
      let roleStatusText = 'Not configured';
      if (interaction.guild) {
        buyerRole = await resolveBuyerRole(interaction.guild, settings);
        if (buyerRole) {
          const member = await interaction.guild.members.fetch(interaction.user.id).catch(() => null);
          if (member) {
            if (member.roles.cache.has(buyerRole.id)) {
              roleStatusText = 'Already had role';
              roleMsg = `\n👤 Buyer role verified: <@&${buyerRole.id}>`;
            } else {
              try {
                await member.roles.add(buyerRole, 'Redeemed Luarmor Key');
                roleStatusText = 'Assigned';
                roleMsg = `\n👤 Assigned buyer role: <@&${buyerRole.id}>`;
              } catch (roleErr) {
                roleStatusText = `Failed (${roleErr.message})`;
                roleMsg = `\n⚠️ Could not assign <@&${buyerRole.id}> (${roleErr.message}). Check bot role hierarchy!`;
              }
            }
          }
        }
      }

      if (wasNewlyLinked) {
        await logKeyRedeemToChannel(interaction.client, config, {
          user: interaction.user,
          keyData: freshKeyData,
          userKey: freshKeyData.user_key || keyInput,
          roleAssigned: buyerRole,
          roleStatusText,
          projName,
          projectId: ctx?.projectId || settings.projectId
        });

        return interaction.editReply({
          content: `✅ **Key redeemed successfully!** Your Discord account is now linked to **${projName}**.${roleMsg}\nClick **Get Script** to copy your loader.`
        });
      }

      return interaction.editReply({
        content: `ℹ️ **This key is already linked to your Discord account!**${roleMsg}\nClick **Get Script** to copy your loader.`
      });
    } catch (err) {
      return interaction.editReply({ content: `❌ ${err.message}` });
    }
  }

  // Staff Force Reset by Key
  if (customId === 'luarmor_modal_staff_reset_key') {
    if (!canUseHwidResetChannel(interaction, config, resetChannelId)) {
      return interaction.reply({ content: '❌ Permission denied.', flags: 64 });
    }
    await interaction.deferReply({ flags: 64 });

    try {
      const targetKey = interaction.fields.getTextInputValue('target_key').trim();
      const reason = (interaction.fields.getTextInputValue('reset_reason') || '').trim();

      const beforeInfo = await luarmorApi.getUserByKey(targetKey, config, settings).catch(() => null);
      const res = await luarmorApi.resetHwid(targetKey, true, config, settings);
      if (!res.success) {
        return interaction.editReply({ content: `❌ Luarmor rejected HWID reset: **${res.message || 'Invalid key'}**` });
      }

      await logHwidResetToChannel(interaction.client, config, {
        userKey: beforeInfo?.user_key || targetKey,
        linkedDiscordId: beforeInfo?.discord_id || null,
        oldHwid: beforeInfo?.identifier || null,
        totalExecutions: beforeInfo?.total_executions ?? 0,
        actorUser: interaction.user,
        sourceLabel: 'Authorized Force Reset (By Key)',
        reason: reason || beforeInfo?.note || 'Manual HWID Reset'
      });

      return interaction.editReply({
        content: `✅ **HWID Reset Successful!**\n• **Key:** \`${targetKey}\`\n• **Owner:** ${beforeInfo?.discord_id ? `<@${beforeInfo.discord_id}>` : 'Unlinked'}\nLogged in <#${resetChannelId}>.`
      });
    } catch (err) {
      return interaction.editReply({ content: `❌ ${err.message}` });
    }
  }

  // Staff Force Reset by Discord User
  if (customId === 'luarmor_modal_staff_reset_user') {
    if (!canUseHwidResetChannel(interaction, config, resetChannelId)) {
      return interaction.reply({ content: '❌ Permission denied.', flags: 64 });
    }
    await interaction.deferReply({ flags: 64 });

    try {
      const rawDiscord = interaction.fields.getTextInputValue('target_discord').replace(/[<@!>]/g, '').trim();
      const reason = (interaction.fields.getTextInputValue('reset_reason') || '').trim();

      if (!/^\d{15,22}$/.test(rawDiscord)) {
        return interaction.editReply({ content: '❌ Please enter a valid Discord User ID (e.g. `123456789012345678`).' });
      }

      const beforeInfo = await luarmorApi.getUserByDiscord(rawDiscord, config, settings);
      if (!beforeInfo || !beforeInfo.user_key) {
        return interaction.editReply({ content: `❌ No Luarmor key is linked to <@${rawDiscord}> (\`${rawDiscord}\`).` });
      }

      const res = await luarmorApi.resetHwid(beforeInfo.user_key, true, config, settings);
      if (!res.success) {
        return interaction.editReply({ content: `❌ Luarmor rejected HWID reset: **${res.message || 'Unknown error'}**` });
      }

      await logHwidResetToChannel(interaction.client, config, {
        userKey: beforeInfo.user_key,
        linkedDiscordId: rawDiscord,
        oldHwid: beforeInfo.identifier || null,
        totalExecutions: beforeInfo.total_executions ?? 0,
        actorUser: interaction.user,
        sourceLabel: 'Authorized Force Reset (By Discord User)',
        reason: reason || beforeInfo.note || 'Manual HWID Reset'
      });

      return interaction.editReply({
        content: `✅ **HWID Reset Successful!**\n• **User:** <@${rawDiscord}>\n• **Key:** \`${beforeInfo.user_key}\`\nLogged in <#${resetChannelId}>.`
      });
    } catch (err) {
      return interaction.editReply({ content: `❌ ${err.message}` });
    }
  }

  // Staff Key / User Lookup
  if (customId === 'luarmor_modal_staff_lookup') {
    if (!canUseHwidResetChannel(interaction, config, resetChannelId)) {
      return interaction.reply({ content: '❌ Permission denied.', flags: 64 });
    }
    await interaction.deferReply({ flags: 64 });

    try {
      const rawQuery = interaction.fields.getTextInputValue('query_input').replace(/[<@!>]/g, '').trim();
      const isDiscordId = /^\d{15,22}$/.test(rawQuery);
      const info = isDiscordId
        ? await luarmorApi.getUserByDiscord(rawQuery, config, settings)
        : await luarmorApi.getUserByKey(rawQuery, config, settings);

      if (!info) {
        return interaction.editReply({ content: `❌ No Luarmor record found for \`${rawQuery}\`.` });
      }

      const expText = info.auth_expire && Number(info.auth_expire) > 0
        ? `<t:${Number(info.auth_expire)}:F> (<t:${Number(info.auth_expire)}:R>)`
        : '♾️ Lifetime';

      const embed = new EmbedBuilder()
        .setTitle('🔍 Luarmor Key Inspection')
        .setColor(info.is_banned ? '#ef4444' : '#3b82f6')
        .addFields(
          { name: '🔑 Key', value: `\`${info.user_key}\``, inline: false },
          { name: '👤 Discord User', value: info.discord_id ? `<@${info.discord_id}> (\`${info.discord_id}\`)` : '*Unlinked*', inline: true },
          { name: '🛡️ Status', value: info.is_banned ? '🔴 Blacklisted' : '🟢 Active', inline: true },
          { name: '⚡ Executions', value: `\`${info.total_executions ?? 0}\``, inline: true },
          { name: '💻 Bound HWID', value: info.identifier ? `\`${info.identifier}\`` : '*Unbound (Clear)*', inline: false },
          { name: '⏳ Expires', value: expText, inline: true },
          { name: '📝 Note', value: info.note ? String(info.note).slice(0, 256) : '*None*', inline: true }
        )
        .setTimestamp();

      return interaction.editReply({ embeds: [embed] });
    } catch (err) {
      return interaction.editReply({ content: `❌ ${err.message}` });
    }
  }
}

// ==========================================
// 5. ADMIN SLASH COMMAND (/luarmor-panel)
// ==========================================
const data = new SlashCommandBuilder()
  .setName('luarmor-panel')
  .setDescription('Manage the Pavo HUB Luarmor Control Panel & HWID Reset Panel')
  .setDefaultMemberPermissions(PermissionFlagsBits.Administrator)
  .addSubcommand(sub =>
    sub
      .setName('send')
      .setDescription('Post or move the custom Pavo HUB Control Panel in a channel')
      .addChannelOption(opt =>
        opt
          .setName('channel')
          .setDescription('Target text channel (defaults to current channel)')
          .addChannelTypes(ChannelType.GuildText)
          .setRequired(false)
      )
      .addRoleOption(opt =>
        opt
          .setName('buyer_role')
          .setDescription('Buyer role granted when clicking Get Role / Redeem Key')
          .setRequired(false)
      )
      .addStringOption(opt =>
        opt
          .setName('thumbnail_url')
          .setDescription('Optional custom right-side mascot/logo image URL (defaults to server icon)')
          .setRequired(false)
      )
  )
  .addSubcommand(sub =>
    sub
      .setName('set-script')
      .setDescription('Set the exact script loader or Luarmor script_id returned by Get Script')
      .addStringOption(opt =>
        opt
          .setName('loader')
          .setDescription('Full loadstring(...) or 32-char Luarmor script_id')
          .setRequired(true)
      )
  )
  .addSubcommand(sub =>
    sub
      .setName('reset-panel')
      .setDescription('Post or refresh the Staff HWID Control Panel (default: 1576729204727226671)')
      .addChannelOption(opt =>
        opt
          .setName('channel')
          .setDescription('Target channel (defaults to 1576729204727226671)')
          .addChannelTypes(ChannelType.GuildText)
          .setRequired(false)
      )
  )
  .addSubcommand(sub =>
    sub
      .setName('set-project')
      .setDescription('Override the Luarmor Project ID manually (otherwise auto-detected from API key)')
      .addStringOption(opt =>
        opt
          .setName('project_id')
          .setDescription('32-char Luarmor Project ID')
          .setRequired(true)
      )
  )
  .addSubcommand(sub =>
    sub
      .setName('set-role')
      .setDescription('Set the Buyer role given when redeeming a key (default: 1532476206975553608)')
      .addRoleOption(opt =>
        opt
          .setName('buyer_role')
          .setDescription('Role to assign to verified buyers')
          .setRequired(true)
      )
  )
  .addSubcommand(sub =>
    sub
      .setName('set-redeem-log')
      .setDescription('Set the channel where key redemptions are logged (default: 1560754413981671567)')
      .addChannelOption(opt =>
        opt
          .setName('channel')
          .setDescription('Log channel for redeemed keys')
          .addChannelTypes(ChannelType.GuildText)
          .setRequired(true)
      )
  )
  .addSubcommand(sub =>
    sub
      .setName('check-status')
      .setDescription('Verify Luarmor API connection, auto-detected Project ID, Script ID & server IP')
  );

async function execute(interaction, config) {
  await interaction.deferReply({ flags: 64 });
  const sub = interaction.options.getSubcommand();

  if (sub === 'send') {
    const channel = interaction.options.getChannel('channel') || interaction.channel;
    const role = interaction.options.getRole('buyer_role');
    const thumb = interaction.options.getString('thumbnail_url');

    const patch = { controlPanelChannelId: channel.id };
    if (role) patch.buyerRoleId = role.id;
    if (thumb) patch.thumbnailUrl = thumb.trim();
    await saveLuarmorSettings(patch);

    const msg = await sendOrUpdateControlPanel(interaction.client, config, channel.id);
    if (!msg) {
      return interaction.editReply({ content: `❌ Failed to post the control panel in <#${channel.id}>.` });
    }
    return interaction.editReply({
      content: `✅ **Pavo HUB Control Panel** posted in <#${channel.id}>!${role ? ` Buyer role set to <@&${role.id}>.` : ''}`
    });
  }

  if (sub === 'set-script') {
    const loader = interaction.options.getString('loader').trim();
    if (/^[a-f0-9]{24,40}$/i.test(loader)) {
      await saveLuarmorSettings({ scriptId: loader, scriptLoader: '' });
      return interaction.editReply({
        content: `✅ Luarmor \`script_id\` saved: \`${loader}\`.\n**Get Script** will now output only the pure Lua loader.`
      });
    }
    await saveLuarmorSettings({ scriptLoader: loader });
    return interaction.editReply({
      content: `✅ Custom Lua loader saved! **Get Script** will output **only** the script with zero extra text.`
    });
  }

  if (sub === 'reset-panel') {
    const channel = interaction.options.getChannel('channel');
    const targetId = channel ? channel.id : DEFAULT_HWID_RESET_CHANNEL_ID;
    const msg = await sendOrUpdateHwidResetPanel(interaction.client, config, targetId);
    if (!msg) {
      return interaction.editReply({ content: `❌ Could not post HWID Control Panel in <#${targetId}>.` });
    }
    return interaction.editReply({ content: `✅ **Pavo HUB HWID Control Panel** posted & pinned in <#${targetId}>!` });
  }

  if (sub === 'set-project') {
    const pid = interaction.options.getString('project_id').trim();
    await saveLuarmorSettings({ projectId: pid });
    const ctx = await luarmorApi.resolveProjectContext(config, { projectId: pid }, true);
    return interaction.editReply({
      content: `✅ Saved Luarmor Project ID: \`${ctx.projectId}\` (**${ctx.projectName}**).`
    });
  }

  if (sub === 'set-role') {
    const role = interaction.options.getRole('buyer_role');
    await saveLuarmorSettings({ buyerRoleId: role.id });
    return interaction.editReply({
      content: `✅ Buyer role updated to <@&${role.id}> (\`${role.id}\`).`
    });
  }

  if (sub === 'set-redeem-log') {
    const channel = interaction.options.getChannel('channel');
    await saveLuarmorSettings({ redeemLogChannelId: channel.id });
    return interaction.editReply({
      content: `✅ Key redemption log channel updated to <#${channel.id}>.`
    });
  }

  if (sub === 'check-status') {
    const ip = await luarmorApi.getOutboundIp();
    const settings = await getLuarmorSettings(config);
    try {
      const ctx = await luarmorApi.resolveProjectContext(config, settings, true);
      const projList = (ctx.allProjects || [])
        .map(p => `• **${p.name}** — Project ID: \`${p.id}\` | Scripts: ${(p.scripts || []).map(s => `\`${s.script_id}\` (${s.script_name})`).join(', ') || 'None'}`)
        .join('\n') || 'None found on this API key';

      return interaction.editReply({
        content:
          `🟢 **Luarmor API Connected & Auto-Configured!**\n` +
          `• **Server Outbound IP:** \`${ip}\`\n` +
          `• **Active Project:** **${ctx.projectName}** (\`${ctx.projectId}\`)\n` +
          `• **Active Script ID:** \`${ctx.scriptId || 'None'}\`\n\n` +
          `**Projects on this API Key:**\n${projList}`
      });
    } catch (err) {
      return interaction.editReply({
        content:
          `⚠️ **Luarmor API Check:** ${err.message}\n` +
          `• **Bot Outbound IP to Whitelist on Luarmor Dashboard:** \`${ip}\``
      });
    }
  }
}

module.exports = {
  data,
  execute,
  buildControlPanelPayload,
  buildHwidResetPanelPayload,
  sendOrUpdateControlPanel,
  sendOrUpdateHwidResetPanel,
  handleButton,
  handleModal
};
