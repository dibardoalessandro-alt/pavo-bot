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
  PermissionFlagsBits
} = require('discord.js');
const db = require('../database');
const luarmorApi = require('../services/luarmorApi');
const staffPanels = require('./staffPanels');

const LUARMOR_SETTINGS_KEY = 'luarmor_settings';
const CONTROL_PANEL_DB_KEY = 'luarmor_control_panel';
const HWID_PANEL_DB_KEY = 'luarmor_hwid_reset_panel';
const DEFAULT_HWID_RESET_CHANNEL_ID = '1576729204727226671';

async function getLuarmorSettings(config) {
  const saved = (await db.getServerConfig(LUARMOR_SETTINGS_KEY, {})) || {};
  return {
    projectName: saved.projectName || config?.luarmor?.projectName || 'pavo HUB',
    controlPanelChannelId: saved.controlPanelChannelId || config?.luarmor?.controlPanelChannelId || '',
    hwidResetChannelId: saved.hwidResetChannelId || config?.luarmor?.hwidResetChannelId || DEFAULT_HWID_RESET_CHANNEL_ID,
    buyerRoleId: saved.buyerRoleId || config?.luarmor?.buyerRoleId || '',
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

// Resolve buyer role in the guild (configured ID or matching role name)
async function resolveBuyerRole(guild, settings) {
  if (!guild) return null;
  await guild.roles.fetch().catch(() => null);
  if (settings.buyerRoleId && guild.roles.cache.has(settings.buyerRoleId)) {
    return guild.roles.cache.get(settings.buyerRoleId);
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

// ==========================================
// 1. CUSTOM PAVO HUB CONTROL PANEL (Buyer Facing)
// ==========================================
function buildControlPanelPayload(guild, config, settings) {
  const projName = settings.projectName || 'pavo HUB';
  const embed = new EmbedBuilder()
    .setTitle(`${projName} Control Panel`)
    .setColor('#f59e0b')
    .setDescription(
      `This control panel is for the project: **${projName}**\n` +
      `If you're a buyer, click on the buttons below to redeem your key, get the script or get your role`
    )
    .setThumbnail(guild?.iconURL({ dynamic: true }) || null)
    .setFooter({
      text: `${projName} • Official Control Panel`,
      iconURL: guild?.iconURL() || undefined
    })
    .setTimestamp();

  const row = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId('luarmor_btn_redeem')
      .setLabel('Redeem Key')
      .setEmoji('🔑')
      .setStyle(ButtonStyle.Success),
    new ButtonBuilder()
      .setCustomId('luarmor_btn_script')
      .setLabel('Get Script')
      .setEmoji('📜')
      .setStyle(ButtonStyle.Primary),
    new ButtonBuilder()
      .setCustomId('luarmor_btn_role')
      .setLabel('Get Role')
      .setEmoji('👤')
      .setStyle(ButtonStyle.Primary),
    new ButtonBuilder()
      .setCustomId('luarmor_btn_resethwid')
      .setLabel('Reset HWID')
      .setEmoji('⚙️')
      .setStyle(ButtonStyle.Secondary),
    new ButtonBuilder()
      .setCustomId('luarmor_btn_stats')
      .setLabel('Get Stats')
      .setEmoji('📊')
      .setStyle(ButtonStyle.Secondary)
  );

  return { embeds: [embed], components: [row] };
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
        m.embeds?.some(e => /control panel/i.test(e.title || '') && /pavo hub/i.test(`${e.title || ''} ${e.description || ''}`))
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
    let existingOurPanel = null;
    if (recent) {
      existingOurPanel = recent.find(
        m => m.author?.id === client.user.id &&
          (m.components || []).some(r => JSON.stringify(r.toJSON()).includes('luarmor_btn_script'))
      );
    }

    if (existingOurPanel) {
      await existingOurPanel.edit(payload);
      await db.setPanelMessage(CONTROL_PANEL_DB_KEY, targetChannel.id, existingOurPanel.id);
      console.log(`✅ [LUARMOR] Updated custom pavo HUB Control Panel in #${targetChannel.name}`);
      return existingOurPanel;
    }

    const sent = await targetChannel.send(payload);
    await db.setPanelMessage(CONTROL_PANEL_DB_KEY, targetChannel.id, sent.id);
    if (explicitChannelId) {
      await saveLuarmorSettings({ controlPanelChannelId: targetChannel.id });
    }
    console.log(`🆕 [LUARMOR] Posted custom pavo HUB Control Panel in #${targetChannel.name}`);
    return sent;
  } catch (err) {
    console.error('[LUARMOR] Failed to send/update Control Panel:', err.message);
    return null;
  }
}

// ==========================================
// 2. CHANNEL 1576729204727226671 — HWID RESET KEYS PANEL + LOGS
// ==========================================
function buildHwidResetPanelPayload(guild, settings) {
  const projName = settings.projectName || 'pavo HUB';
  const embed = new EmbedBuilder()
    .setTitle(`🔄 ${projName} — Reset HWID Keys`)
    .setColor('#3b82f6')
    .setDescription(
      `Authorized members in this channel can force-reset **${projName}** Luarmor HWID bindings at any time.\n\n` +
      `• **Reset by Key** — Reset HWID using a Luarmor license key\n` +
      `• **Reset by Discord User** — Reset HWID using a customer's Discord ID or mention\n` +
      `• **Lookup Key / User** — Check key status, bound HWID, linked Discord user & executions\n\n` +
      `*Every HWID reset is logged automatically in this channel with full key and user details.*`
    )
    .setThumbnail(guild?.iconURL({ dynamic: true }) || null)
    .setFooter({ text: `${projName} • Luarmor HWID Management & Logs` })
    .setTimestamp();

  const row = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId('luarmor_staff_reset_key')
      .setLabel('Reset HWID (By Key)')
      .setEmoji('🔑')
      .setStyle(ButtonStyle.Primary),
    new ButtonBuilder()
      .setCustomId('luarmor_staff_reset_user')
      .setLabel('Reset HWID (By User)')
      .setEmoji('👤')
      .setStyle(ButtonStyle.Success),
    new ButtonBuilder()
      .setCustomId('luarmor_staff_lookup')
      .setLabel('Check Key / User')
      .setEmoji('🔍')
      .setStyle(ButtonStyle.Secondary)
  );

  return { embeds: [embed], components: [row] };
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
    let existing = null;
    const pinned = await channel.messages.fetchPinned().catch(() => null);
    if (pinned) {
      existing = pinned.find(
        m => m.author?.id === client.user.id &&
          (m.components || []).some(r => JSON.stringify(r.toJSON()).includes('luarmor_staff_reset_key'))
      );
    }

    if (!existing) {
      const recent = await channel.messages.fetch({ limit: 35 }).catch(() => null);
      if (recent) {
        existing = recent.find(
          m => m.author?.id === client.user.id &&
            (m.components || []).some(r => JSON.stringify(r.toJSON()).includes('luarmor_staff_reset_key'))
        );
      }
    }

    if (existing) {
      await existing.edit(payload);
      await db.setPanelMessage(HWID_PANEL_DB_KEY, channel.id, existing.id);
      console.log(`✅ [LUARMOR] Updated HWID Reset Keys panel in #${channel.name}`);
      return existing;
    }

    const sent = await channel.send(payload);
    await sent.pin().catch(() => {});
    await db.setPanelMessage(HWID_PANEL_DB_KEY, channel.id, sent.id);
    if (explicitChannelId) {
      await saveLuarmorSettings({ hwidResetChannelId: channel.id });
    }
    console.log(`🆕 [LUARMOR] Sent & pinned HWID Reset Keys panel in #${channel.name}`);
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
    .setFooter({ text: 'pavo HUB • Luarmor Audit Log' })
    .setTimestamp();

  await channel.send({ embeds: [logEmbed] }).catch(err => {
    console.warn('[LUARMOR] Failed to post HWID reset log:', err.message);
  });
}

function canUseHwidResetChannel(interaction, config, resetChannelId) {
  const member = interaction.member;
  if (!member) return false;
  if (member.permissions?.has(PermissionFlagsBits.Administrator)) return true;
  if (staffPanels.isAnyStaff(member, config)) return true;

  // Anyone who has permission to access the dedicated HWID reset channel is allowed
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

  // --- BUYER CONTROL PANEL BUTTONS ---
  if (customId === 'luarmor_btn_redeem') {
    const modal = new ModalBuilder()
      .setCustomId('luarmor_modal_redeem')
      .setTitle('Redeem pavo HUB Key');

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
      const luUser = await luarmorApi.getUserByDiscord(interaction.user.id, config);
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
      // Output ONLY the script with zero extra text or embeds, as requested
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
      const luUser = await luarmorApi.getUserByDiscord(interaction.user.id, config);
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
      const luUser = await luarmorApi.getUserByDiscord(interaction.user.id, config);
      if (!luUser || !luUser.user_key) {
        return interaction.editReply({
          content: '❌ You do not have a key linked to your Discord account. Click **Redeem Key** first.'
        });
      }

      const res = await luarmorApi.resetHwid(luUser.user_key, false, config);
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
      const luUser = await luarmorApi.getUserByDiscord(interaction.user.id, config);
      if (!luUser || !luUser.user_key) {
        return interaction.editReply({
          content: '❌ No redeemed key found for your Discord account. Click **Redeem Key** first.'
        });
      }

      const expireText = luUser.auth_expire && Number(luUser.auth_expire) > 0
        ? `<t:${Number(luUser.auth_expire)}:F> (<t:${Number(luUser.auth_expire)}:R>)`
        : '♾️ Lifetime (Never Expires)';

      const embed = new EmbedBuilder()
        .setTitle(`📊 ${settings.projectName} — Buyer Statistics`)
        .setColor('#f59e0b')
        .addFields(
          { name: '🔑 Your Key', value: `||\`${luUser.user_key}\`||`, inline: false },
          { name: '🛡️ Status', value: luUser.is_banned ? '🔴 Blacklisted' : '🟢 Active', inline: true },
          { name: '💻 HWID Status', value: luUser.identifier ? '🔒 Bound' : '🔓 Unbound (Ready)', inline: true },
          { name: '⚡ Total Executions', value: `\`${luUser.total_executions ?? 0}\``, inline: true },
          { name: '⏳ Expiration', value: expireText, inline: false }
        )
        .setFooter({ text: `${settings.projectName} • Luarmor Live Stats` })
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
  const resetChannelId = settings.hwidResetChannelId || DEFAULT_HWID_RESET_CHANNEL_ID;

  // Buyer Redeem Key Modal
  if (customId === 'luarmor_modal_redeem') {
    await interaction.deferReply({ flags: 64 });
    try {
      const keyInput = interaction.fields.getTextInputValue('user_key').trim();
      const keyData = await luarmorApi.getUserByKey(keyInput, config);
      if (!keyData) {
        return interaction.editReply({ content: '❌ Invalid license key. Please check your key and try again.' });
      }
      if (keyData.is_banned) {
        return interaction.editReply({ content: '🚫 This license key has been blacklisted.' });
      }
      if (keyData.discord_id && String(keyData.discord_id) !== interaction.user.id) {
        return interaction.editReply({ content: '⚠️ This license key is already redeemed by another Discord account.' });
      }

      if (!keyData.discord_id) {
        const linkRes = await luarmorApi.linkDiscord(keyInput, interaction.user.id, false, config);
        if (!linkRes.success) {
          return interaction.editReply({ content: `❌ Could not redeem key: ${linkRes.message || 'Unknown error'}` });
        }
      }

      let roleMsg = '';
      if (interaction.guild) {
        const buyerRole = await resolveBuyerRole(interaction.guild, settings);
        if (buyerRole) {
          const member = await interaction.guild.members.fetch(interaction.user.id).catch(() => null);
          if (member && !member.roles.cache.has(buyerRole.id)) {
            await member.roles.add(buyerRole, 'Redeemed Luarmor Key').catch(() => {});
            roleMsg = `\n👤 Assigned buyer role: <@&${buyerRole.id}>`;
          }
        }
      }

      return interaction.editReply({
        content: `✅ **Key redeemed successfully!** Your Discord account is now linked to **${settings.projectName}**.${roleMsg}\nClick **Get Script** to copy your loader.`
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

      const beforeInfo = await luarmorApi.getUserByKey(targetKey, config).catch(() => null);
      const res = await luarmorApi.resetHwid(targetKey, true, config);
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

      const beforeInfo = await luarmorApi.getUserByDiscord(rawDiscord, config);
      if (!beforeInfo || !beforeInfo.user_key) {
        return interaction.editReply({ content: `❌ No Luarmor key is linked to <@${rawDiscord}> (\`${rawDiscord}\`).` });
      }

      const res = await luarmorApi.resetHwid(beforeInfo.user_key, true, config);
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
        ? await luarmorApi.getUserByDiscord(rawQuery, config)
        : await luarmorApi.getUserByKey(rawQuery, config);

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
  .setDescription('Manage the pavo HUB Luarmor Control Panel & HWID Reset Panel')
  .setDefaultMemberPermissions(PermissionFlagsBits.Administrator)
  .addSubcommand(sub =>
    sub
      .setName('send')
      .setDescription('Post or move the custom pavo HUB Control Panel in a channel')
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
      .setDescription('Post or refresh the Staff HWID Reset Keys panel (default: 1576729204727226671)')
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
      .setName('check-status')
      .setDescription('Verify Luarmor API connection, outbound server IP & detected script_id')
  );

async function execute(interaction, config) {
  await interaction.deferReply({ flags: 64 });
  const sub = interaction.options.getSubcommand();

  if (sub === 'send') {
    const channel = interaction.options.getChannel('channel') || interaction.channel;
    const role = interaction.options.getRole('buyer_role');

    const patch = { controlPanelChannelId: channel.id };
    if (role) patch.buyerRoleId = role.id;
    await saveLuarmorSettings(patch);

    const msg = await sendOrUpdateControlPanel(interaction.client, config, channel.id);
    if (!msg) {
      return interaction.editReply({ content: `❌ Failed to post the control panel in <#${channel.id}>.` });
    }
    return interaction.editReply({
      content: `✅ **pavo HUB Control Panel** posted in <#${channel.id}>!${role ? ` Buyer role set to <@&${role.id}>.` : ''}`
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
      return interaction.editReply({ content: `❌ Could not post HWID Reset panel in <#${targetId}>.` });
    }
    return interaction.editReply({ content: `✅ **Reset HWID Keys** panel posted & pinned in <#${targetId}>!` });
  }

  if (sub === 'check-status') {
    const ip = await luarmorApi.getOutboundIp();
    const settings = await getLuarmorSettings(config);
    try {
      const details = await luarmorApi.getKeyDetails(config, true);
      const scriptId = await luarmorApi.resolveProjectScriptId(config, settings);
      return interaction.editReply({
        content:
          `🟢 **Luarmor API Connected!**\n` +
          `• **Server Outbound IP:** \`${ip}\`\n` +
          `• **Project ID:** \`${luarmorApi.getCredentials(config).projectId}\`\n` +
          `• **Detected Script ID:** \`${scriptId || 'None'}\`\n` +
          `• **Account Plan:** \`${details?.plan || 'Active'}\``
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
  sendOrUpdateControlPanel,
  sendOrUpdateHwidResetPanel,
  handleButton,
  handleModal
};
