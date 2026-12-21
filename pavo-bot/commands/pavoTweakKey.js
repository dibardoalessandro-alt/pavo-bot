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

const PRODUCT_NAME = 'PavoTweak';
const REDEEM_CHANNEL_ID = '1584200383046230027';
const ADMIN_PANEL_CHANNEL_ID = '1584203925555515542';
const REDEEM_LOG_CHANNEL_ID = '1584209649803071528';
const BUY_PANEL_CHANNEL_ID = '1584208255339724951';
const BUY_TICKET_CATEGORY_ID = '1584209726525280286';
const CUSTOMER_ROLE_ID = '1532476206975553608';

function isAdmin(interaction) {
  return Boolean(interaction.member?.permissions?.has(PermissionFlagsBits.Administrator));
}

function parseDaysInput(raw) {
  const s = String(raw || '').trim().toLowerCase();
  if (!s || s === '0' || s === 'lifetime' || s === 'perm' || s === 'permanent') {
    return { duration: 'lifetime', durationDays: null, label: 'Lifetime' };
  }
  const n = parseInt(s.replace(/[^0-9]/g, ''), 10);
  if (!Number.isFinite(n) || n <= 0) {
    return { duration: 'lifetime', durationDays: null, label: 'Lifetime' };
  }
  return { duration: `${n}d`, durationDays: n, label: `${n} day(s)` };
}

function buildRedeemPanelPayload(guild) {
  const thumbUrl = guild?.iconURL({ extension: 'png', size: 256 }) || guild?.iconURL({ size: 256 }) || null;
  const container = new ContainerBuilder();

  const headerText = new TextDisplayBuilder().setContent(
    `## Pavo Tweak Control Panel\n` +
    `Control your license and PC access for the **Pavo Tweak** optimizer.\n\n` +
    `Purchased a key? Use the buttons below to redeem your key, claim your role, or view your license status.`
  );

  if (thumbUrl) {
    container.addSectionComponents(
      new SectionBuilder()
        .addTextDisplayComponents(headerText)
        .setThumbnailAccessory(new ThumbnailBuilder().setURL(thumbUrl).setDescription('Pavo Tweak Logo'))
    );
  } else {
    container.addTextDisplayComponents(headerText);
  }

  container.addSeparatorComponents(new SeparatorBuilder().setDivider(true).setSpacing(SeparatorSpacingSize.Small));
  container.addTextDisplayComponents(new TextDisplayBuilder().setContent(`-# Pavo Tweak • Official Key System`));

  container.addActionRowComponents(
    new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId('tweakkey_redeem_btn').setLabel('Redeem Key').setStyle(ButtonStyle.Success),
      new ButtonBuilder().setCustomId('tweakkey_role_btn').setLabel('Get Role').setStyle(ButtonStyle.Secondary),
      new ButtonBuilder().setCustomId('tweakkey_status_btn').setLabel('My License').setStyle(ButtonStyle.Secondary)
    )
  );

  return { components: [container], flags: MessageFlags.IsComponentsV2 };
}

function buildAdminPanelPayload(guild) {
  const thumbUrl = guild?.iconURL({ extension: 'png', size: 256 }) || guild?.iconURL({ size: 256 }) || null;
  const container = new ContainerBuilder();

  const headerText = new TextDisplayBuilder().setContent(
    `## Pavo Tweak Admin Panel\n` +
    `Full license & security management for **Pavo Tweak** (Administrators Only).\n\n` +
    `Create single or mass keys with custom days *(timer starts only after redeem)*, ban/unban keys, blacklist users/HWIDs, extend duration, or reset HWIDs.`
  );

  if (thumbUrl) {
    container.addSectionComponents(
      new SectionBuilder()
        .addTextDisplayComponents(headerText)
        .setThumbnailAccessory(new ThumbnailBuilder().setURL(thumbUrl).setDescription('Pavo Tweak Admin'))
    );
  } else {
    container.addTextDisplayComponents(headerText);
  }

  container.addSeparatorComponents(new SeparatorBuilder().setDivider(true).setSpacing(SeparatorSpacingSize.Small));
  container.addTextDisplayComponents(new TextDisplayBuilder().setContent(`-# Pavo Tweak • Admin Security Control • Timer Starts On Redeem`));

  container.addActionRowComponents(
    new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId('tweakkey_admin_create').setLabel('Create Key').setStyle(ButtonStyle.Success),
      new ButtonBuilder().setCustomId('tweakkey_admin_massgen').setLabel('Mass Generate').setStyle(ButtonStyle.Primary),
      new ButtonBuilder().setCustomId('tweakkey_admin_info').setLabel('Key Info').setStyle(ButtonStyle.Secondary),
      new ButtonBuilder().setCustomId('tweakkey_admin_list').setLabel('List Keys').setStyle(ButtonStyle.Secondary)
    )
  );

  container.addActionRowComponents(
    new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId('tweakkey_admin_ban').setLabel('Ban Key').setStyle(ButtonStyle.Danger),
      new ButtonBuilder().setCustomId('tweakkey_admin_unban').setLabel('Unban Key').setStyle(ButtonStyle.Secondary),
      new ButtonBuilder().setCustomId('tweakkey_admin_blacklist').setLabel('Blacklist User/HWID').setStyle(ButtonStyle.Danger),
      new ButtonBuilder().setCustomId('tweakkey_admin_unblacklist').setLabel('Unblacklist').setStyle(ButtonStyle.Secondary)
    )
  );

  container.addActionRowComponents(
    new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId('tweakkey_admin_resethwid').setLabel('Reset HWID').setStyle(ButtonStyle.Secondary),
      new ButtonBuilder().setCustomId('tweakkey_admin_extend').setLabel('Extend Days').setStyle(ButtonStyle.Secondary),
      new ButtonBuilder().setCustomId('tweakkey_admin_compensate').setLabel('Compensate All').setStyle(ButtonStyle.Primary),
      new ButtonBuilder().setCustomId('tweakkey_admin_freeze').setLabel('Freeze / Unfreeze').setStyle(ButtonStyle.Secondary)
    )
  );

  container.addActionRowComponents(
    new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId('tweakkey_admin_lookup').setLabel('User Lookup').setStyle(ButtonStyle.Secondary),
      new ButtonBuilder().setCustomId('tweakkey_admin_resetpass').setLabel('Reset Password').setStyle(ButtonStyle.Secondary),
      new ButtonBuilder().setCustomId('tweakkey_admin_transfer').setLabel('Transfer Key').setStyle(ButtonStyle.Secondary),
      new ButtonBuilder().setCustomId('tweakkey_admin_stats').setLabel('Stats & Analytics').setStyle(ButtonStyle.Secondary)
    )
  );

  container.addActionRowComponents(
    new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId('tweakkey_admin_purge').setLabel('Purge Unused').setStyle(ButtonStyle.Danger),
      new ButtonBuilder().setCustomId('tweakkey_admin_delete').setLabel('Delete Key').setStyle(ButtonStyle.Danger),
      new ButtonBuilder().setCustomId('tweakkey_admin_viewbl').setLabel('View Blacklist').setStyle(ButtonStyle.Secondary),
      new ButtonBuilder().setCustomId('tweakkey_admin_maint').setLabel('Maintenance Lock').setStyle(ButtonStyle.Danger)
    )
  );

  return { components: [container], flags: MessageFlags.IsComponentsV2 };
}

async function replaceChannelPanel(client, channelId, payloadBuilder, label, forceRefresh = false) {
  try {
    const channel = await client.channels.fetch(channelId).catch(() => null);
    if (!channel || !channel.isTextBased()) return;

    const recent = await channel.messages.fetch({ limit: 20 }).catch(() => null);
    const botMsgs = recent?.filter(m => m.author.id === client.user.id);
    if (botMsgs && botMsgs.size > 0) {
      if (!forceRefresh) {
        console.log(`✅ [TWEAKKEY] ${label} already exists in ${channelId} — skipping repost.`);
        return;
      }
      for (const m of botMsgs.values()) {
        await m.delete().catch(() => { });
      }
    }

    await channel.send(payloadBuilder(channel.guild));
    console.log(`[TWEAKKEY] ${label} sent in channel ${channelId}`);
  } catch (err) {
    console.error(`[TWEAKKEY] Failed to send ${label}:`, err.message);
  }
}

async function sendOrUpdateRedeemPanel(client, forceRefresh = false) {
  await replaceChannelPanel(client, REDEEM_CHANNEL_ID, buildRedeemPanelPayload, 'Customer Redeem Panel', forceRefresh);
}

async function sendOrUpdateAdminPanel(client, forceRefresh = false) {
  await replaceChannelPanel(client, ADMIN_PANEL_CHANNEL_ID, buildAdminPanelPayload, 'Admin Control Panel', forceRefresh);
}

function buildBuyPanelPayload(guild) {
  const thumbUrl = guild?.iconURL({ extension: 'png', size: 256 }) || guild?.iconURL({ size: 256 }) || null;
  const container = new ContainerBuilder();

  const headerText = new TextDisplayBuilder().setContent(
    `## Buy Pavo Tweak\n` +
    `Ready to boost your FPS, lower input lag and optimize your PC?\n` +
    `Click **Buy** below to open a private purchase ticket.`
  );

  if (thumbUrl) {
    container.addSectionComponents(
      new SectionBuilder()
        .addTextDisplayComponents(headerText)
        .setThumbnailAccessory(new ThumbnailBuilder().setURL(thumbUrl).setDescription('Pavo Tweak'))
    );
  } else {
    container.addTextDisplayComponents(headerText);
  }

  container.addSeparatorComponents(new SeparatorBuilder().setDivider(true).setSpacing(SeparatorSpacingSize.Small));
  container.addActionRowComponents(
    new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId('tweakkey_buy_btn').setLabel('Buy').setStyle(ButtonStyle.Success)
    )
  );

  return { components: [container], flags: MessageFlags.IsComponentsV2 };
}

async function sendOrUpdateBuyPanel(client, forceRefresh = false) {
  await replaceChannelPanel(client, BUY_PANEL_CHANNEL_ID, buildBuyPanelPayload, 'Buy Pavo Tweak Panel', forceRefresh);
}

async function sendRedeemLog(client, info) {
  try {
    if (!client) return;
    const channel = await client.channels.fetch(REDEEM_LOG_CHANNEL_ID).catch(() => null);
    if (!channel || !channel.isTextBased()) return;

    const pc = info.pcInfo || {};
    const exp = info.expiresAt && info.expiresAt !== 'LIFETIME'
      ? `<t:${Math.floor(new Date(info.expiresAt).getTime() / 1000)}:F>`
      : 'Lifetime';

    const embed = new EmbedBuilder()
      .setTitle(info.title || 'Pavo Tweak — Key Redeemed / Activated')
      .setColor(0x8B5CF6)
      .addFields(
        { name: 'User / Account', value: info.discordId ? `<@${info.discordId}> (${info.username || 'Discord'})` : (info.username || 'Unknown'), inline: true },
        { name: 'License Key', value: `\`${info.key || 'N/A'}\``, inline: true },
        { name: 'Expires', value: exp, inline: true },
        { name: 'HWID', value: `\`${info.hwid || 'Pending 1st PC login'}\``, inline: false },
        { name: 'PC Name / Windows User', value: pc.pcName ? `${pc.pcName} (${pc.windowsUser || '-'})` : 'Pending PC login', inline: true },
        { name: 'OS', value: pc.osName || '—', inline: true },
        { name: 'CPU', value: pc.cpu || '—', inline: false },
        { name: 'GPU', value: pc.gpu || '—', inline: true },
        { name: 'RAM', value: pc.ram || '—', inline: true }
      )
      .setFooter({ text: `Source: ${info.source || 'Pavo Tweak'}` })
      .setTimestamp();

    await channel.send({ embeds: [embed] });
  } catch (err) {
    console.error('[TWEAKKEY] Failed to send redeem log:', err.message);
  }
}

async function removeCustomerRoleIfPresent(guild, discordId, reason) {
  if (!guild || !discordId) return;
  try {
    const member = await guild.members.fetch(discordId).catch(() => null);
    if (member && member.roles.cache.has(CUSTOMER_ROLE_ID)) {
      await member.roles.remove(CUSTOMER_ROLE_ID, reason);
    }
  } catch { }
}

async function handleButton(interaction, config) {
  const id = interaction.customId;

  // --- Buy Panel Button -> Opens private ticket in category 1584209726525280286 ---
  if (id === 'tweakkey_buy_btn') {
    await interaction.deferReply({ flags: 64 });
    const guild = interaction.guild;
    const user = interaction.user;
    if (!guild) return interaction.editReply({ content: 'This button can only be used inside the server.' });

    const safeName = user.username.toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 14) || 'user';
    const existing = guild.channels.cache.find(c =>
      c.parentId === BUY_TICKET_CATEGORY_ID &&
      c.type === ChannelType.GuildText &&
      c.topic && c.topic.includes(`(${user.id})`)
    );
    if (existing) {
      return interaction.editReply({ content: `You already have an open purchase ticket: <#${existing.id}>` });
    }

    const staffRoleIds = Object.values(config?.staffRoles || {}).filter(rid => /^\d+$/.test(String(rid)));
    const permOverwrites = [
      { id: guild.id, deny: [PermissionFlagsBits.ViewChannel] },
      { id: user.id, allow: [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages, PermissionFlagsBits.AttachFiles, PermissionFlagsBits.ReadMessageHistory] },
      { id: interaction.client.user.id, allow: [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages, PermissionFlagsBits.ManageChannels, PermissionFlagsBits.ReadMessageHistory] }
    ];
    for (const rid of staffRoleIds) {
      if (guild.roles.cache.has(rid)) {
        permOverwrites.push({
          id: rid,
          allow: [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages, PermissionFlagsBits.AttachFiles, PermissionFlagsBits.ReadMessageHistory]
        });
      }
    }

    const channel = await guild.channels.create({
      name: `buy-tweak-${safeName}`,
      type: ChannelType.GuildText,
      parent: BUY_TICKET_CATEGORY_ID,
      topic: `Support Ticket | Creator: ${user.username} (${user.id}) | Product: Pavo Tweak`,
      permissionOverwrites: permOverwrites
    });

    // Ping all staff roles EXCEPT Pavo (1532384602205851749)
    const staffMentions = Object.entries(config?.staffRoles || {})
      .filter(([roleName, rid]) => roleName.toLowerCase() !== 'pavo' && String(rid) !== '1532384602205851749' && /^\d+$/.test(String(rid)))
      .map(([, rid]) => `<@&${rid}>`)
      .join(' ');

    const welcomeEmbed = new EmbedBuilder()
      .setTitle('Pavo Tweak — Purchase Ticket')
      .setColor(0x8B5CF6)
      .setDescription(
        `Welcome <@${user.id}>!\n\n` +
        `Our team will assist you with purchasing **Pavo Tweak** shortly.\n` +
        `Please let us know which plan you want (**Lifetime / 30 Days / 7 Days**) and your preferred payment method.`
      )
      .setFooter({ text: 'Pavo Tweak Official Store' })
      .setTimestamp();

    const row = new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId('ticket_claim').setLabel('Claim').setEmoji('📥').setStyle(ButtonStyle.Primary),
      new ButtonBuilder().setCustomId('ticket_close').setLabel('Close').setEmoji('🔒').setStyle(ButtonStyle.Danger)
    );

    const welcomeMsg = await channel.send({
      content: `@everyone | <@${user.id}>`,
      allowedMentions: { parse: ['everyone', 'users'] },
      embeds: [welcomeEmbed],
      components: [row]
    });

    await db.createTicket(channel.id, user.id, user.username, welcomeMsg.id, {
      kind: 'purchase',
      product: 'Pavo Tweak'
    });

    return interaction.editReply({ content: `Your purchase ticket has been created: <#${channel.id}>` });
  }

  // --- Customer Panel Buttons ---
  if (id === 'tweakkey_redeem_btn') {
    const modal = new ModalBuilder().setCustomId('tweakkey_redeem_modal').setTitle('Redeem Pavo Tweak Key');
    modal.addComponents(new ActionRowBuilder().addComponents(
      new TextInputBuilder().setCustomId('tweakkey_input').setLabel('License Key').setPlaceholder('PAVO-XXXX-XXXX-XXXX').setStyle(TextInputStyle.Short).setRequired(true)
    ));
    return interaction.showModal(modal);
  }

  if (id === 'tweakkey_role_btn') {
    await interaction.deferReply({ flags: 64 });
    const rec = await db.getDiscordTweakLicense(interaction.user.id);
    if (!rec || rec.status === 'REVOKED' || rec.status === 'EXPIRED') {
      return interaction.editReply({ content: 'No active **Pavo Tweak** license found for your account. Redeem a valid key first.' });
    }
    try {
      const member = interaction.member || await interaction.guild?.members.fetch(interaction.user.id).catch(() => null);
      if (member?.roles) {
        await member.roles.add(CUSTOMER_ROLE_ID, 'Pavo Tweak Role Claim');
        return interaction.editReply({ content: `Your customer role <@&${CUSTOMER_ROLE_ID}> has been assigned!` });
      }
    } catch (err) {
      console.error('[TWEAKKEY] Role claim failed:', err.message);
    }
    return interaction.editReply({ content: `Unable to assign <@&${CUSTOMER_ROLE_ID}>. Ensure the bot role is higher.` });
  }

  if (id === 'tweakkey_status_btn') {
    await interaction.deferReply({ flags: 64 });
    const bl = await db.isTweakBlacklisted(interaction.user.id, null);
    const rec = await db.getDiscordTweakLicense(interaction.user.id);
    if (!rec && !bl) return interaction.editReply({ content: 'You have not redeemed any **Pavo Tweak** key yet.' });

    const isBanned = Boolean(bl) || rec?.status === 'REVOKED';
    const isFrozen = !isBanned && Boolean(rec?.frozen);
    const isExpired = !isBanned && rec?.status === 'EXPIRED';

    let banner = '';
    let statusLabel = '🟢 ACTIVE';
    let color = 0x4ADE80;

    if (bl) {
      banner = `🚫 **Your account has been blacklisted from Pavo Tweak.**\nReason: *${bl.reason || 'Blacklisted by Admin'}*`;
      statusLabel = '🚫 BLACKLISTED';
      color = 0xEF4444;
    } else if (rec.status === 'REVOKED') {
      banner = `🚫 **Your license key has been banned.**\nReason: *${rec.revocationReason || 'Banned by Admin'}*`;
      statusLabel = '🔴 BANNED';
      color = 0xEF4444;
    } else if (isFrozen) {
      banner = `❄️ **Your license key is currently frozen/paused.** Your remaining time is safely paused.`;
      statusLabel = '❄️ FROZEN';
      color = 0x38BDF8;
    } else if (isExpired) {
      banner = `⏳ **Your license key has expired.** Purchase a new key to continue using Pavo Tweak.`;
      statusLabel = '🟠 EXPIRED';
      color = 0xF59E0B;
    }

    const exp = rec?.expiresAt
      ? `<t:${Math.floor(new Date(rec.expiresAt).getTime() / 1000)}:F>`
      : (rec?.durationDays ? `${rec.durationDays} day(s) *(starts on redeem)*` : 'Lifetime');

    const embed = new EmbedBuilder()
      .setTitle(isBanned ? 'Pavo Tweak License — Banned' : 'Your Pavo Tweak License')
      .setColor(color);
    if (banner) embed.setDescription(banner);
    if (rec) {
      embed.addFields(
        { name: 'License Key', value: `\`${rec.key}\``, inline: false },
        { name: 'Status', value: statusLabel, inline: true },
        { name: 'Expires', value: exp, inline: true },
        { name: 'HWID Binding', value: rec.hwid ? `\`${rec.hwid}\`` : 'Unbound (binds on first login)', inline: false }
      );
    }
    return interaction.editReply({ embeds: [embed] });
  }

  // --- Admin Panel Buttons (Administrator Only) ---
  if (id.startsWith('tweakkey_admin_')) {
    if (!isAdmin(interaction)) {
      return interaction.reply({ content: 'Access denied. Administrators only.', flags: 64 });
    }

    if (id === 'tweakkey_admin_create') {
      const modal = new ModalBuilder().setCustomId('tweakkey_admin_create_modal').setTitle('Create Pavo Tweak Key');
      modal.addComponents(
        new ActionRowBuilder().addComponents(
          new TextInputBuilder().setCustomId('days').setLabel('Duration in Days (0 = Lifetime)').setPlaceholder('0, 1, 7, 30, 90...').setValue('30').setStyle(TextInputStyle.Short).setRequired(true)
        ),
        new ActionRowBuilder().addComponents(
          new TextInputBuilder().setCustomId('user_id').setLabel('Discord User ID to DM (Optional)').setPlaceholder('Leave empty or paste Discord User ID').setStyle(TextInputStyle.Short).setRequired(false)
        ),
        new ActionRowBuilder().addComponents(
          new TextInputBuilder().setCustomId('notes').setLabel('Notes (Optional)').setPlaceholder('Order # / VIP / Giveaway').setStyle(TextInputStyle.Short).setRequired(false)
        )
      );
      return interaction.showModal(modal);
    }

    if (id === 'tweakkey_admin_massgen') {
      const modal = new ModalBuilder().setCustomId('tweakkey_admin_massgen_modal').setTitle('Mass Generate Keys');
      modal.addComponents(
        new ActionRowBuilder().addComponents(
          new TextInputBuilder().setCustomId('qty').setLabel('Quantity (1 - 50)').setPlaceholder('10').setValue('5').setStyle(TextInputStyle.Short).setRequired(true)
        ),
        new ActionRowBuilder().addComponents(
          new TextInputBuilder().setCustomId('days').setLabel('Duration in Days (0 = Lifetime)').setPlaceholder('0, 7, 30, 90...').setValue('30').setStyle(TextInputStyle.Short).setRequired(true)
        ),
        new ActionRowBuilder().addComponents(
          new TextInputBuilder().setCustomId('user_id').setLabel('Send all keys to Discord User ID (Optional)').setPlaceholder('Leave empty or paste Discord User ID').setStyle(TextInputStyle.Short).setRequired(false)
        ),
        new ActionRowBuilder().addComponents(
          new TextInputBuilder().setCustomId('notes').setLabel('Batch Notes (Optional)').setPlaceholder('Reseller batch / Promo').setStyle(TextInputStyle.Short).setRequired(false)
        )
      );
      return interaction.showModal(modal);
    }

    if (id === 'tweakkey_admin_info') {
      const modal = new ModalBuilder().setCustomId('tweakkey_admin_info_modal').setTitle('Inspect License Key');
      modal.addComponents(new ActionRowBuilder().addComponents(
        new TextInputBuilder().setCustomId('key').setLabel('License Key').setPlaceholder('PAVO-XXXX-XXXX-XXXX').setStyle(TextInputStyle.Short).setRequired(true)
      ));
      return interaction.showModal(modal);
    }

    if (id === 'tweakkey_admin_list') {
      await interaction.deferReply({ flags: 64 });
      const all = await db.getAllKeys({ product: PRODUCT_NAME });
      if (all.length === 0) return interaction.editReply({ content: 'No Pavo Tweak keys in database yet.' });

      const active = all.filter(k => k.status === 'ACTIVE').length;
      const banned = all.filter(k => k.status === 'REVOKED').length;
      const expired = all.filter(k => k.status === 'EXPIRED').length;

      const lines = all.map(k => {
        const st = k.status === 'REVOKED' ? 'BANNED' : k.status === 'EXPIRED' ? 'EXPIRED' : (k.hwid ? 'BOUND' : k.discordId ? 'REDEEMED' : 'UNUSED');
        const exp = k.expiresAt ? new Date(k.expiresAt).toISOString().slice(0, 10) : (k.durationDays ? `${k.durationDays}d (on redeem)` : 'LIFETIME');
        const who = k.discordTag || k.boundUsername || '-';
        return `${k.key} | ${st} | ${exp} | User: ${who} | HWID: ${k.hwid || '-'}`;
      });

      const preview = all.slice(0, 20).map(k => {
        const st = k.status === 'REVOKED' ? '🔴 BANNED' : k.status === 'EXPIRED' ? '🟠 EXPIRED' : (k.hwid ? '🟢 BOUND' : k.discordId ? '🟣 REDEEMED' : '⚪ UNUSED');
        const exp = k.expiresAt ? `<t:${Math.floor(new Date(k.expiresAt).getTime() / 1000)}:R>` : (k.durationDays ? `${k.durationDays}d (on redeem)` : 'Lifetime');
        return `\`${k.key}\` · ${st} · ${exp}`;
      }).join('\n');

      const dmEmbed = new EmbedBuilder()
        .setTitle(`Pavo Tweak Keys List — ${all.length} Total`)
        .setColor(0x8B5CF6)
        .setDescription(preview)
        .addFields(
          { name: 'Active', value: String(active), inline: true },
          { name: 'Banned', value: String(banned), inline: true },
          { name: 'Expired', value: String(expired), inline: true }
        )
        .setTimestamp();

      const dmPayload = { embeds: [dmEmbed] };
      if (all.length > 0) {
        dmPayload.files = [{
          attachment: Buffer.from(lines.join('\n'), 'utf8'),
          name: `pavo_tweak_keys_${new Date().toISOString().slice(0, 10)}.txt`
        }];
      }

      try {
        await interaction.user.send(dmPayload);
        return interaction.editReply({ content: `✅ Full list of **${all.length}** keys has been sent to your **DMs** (with complete \`.txt\` export)!` });
      } catch {
        return interaction.editReply({ content: `⚠️ Could not DM you (DMs closed). Showing latest keys here:`, embeds: [dmEmbed] });
      }
    }

    if (id === 'tweakkey_admin_ban') {
      const modal = new ModalBuilder().setCustomId('tweakkey_admin_ban_modal').setTitle('Ban / Revoke License Key');
      modal.addComponents(
        new ActionRowBuilder().addComponents(
          new TextInputBuilder().setCustomId('key').setLabel('License Key').setPlaceholder('PAVO-XXXX-XXXX-XXXX').setStyle(TextInputStyle.Short).setRequired(true)
        ),
        new ActionRowBuilder().addComponents(
          new TextInputBuilder().setCustomId('reason').setLabel('Reason').setPlaceholder('Chargeback / Leaking / Abuse').setValue('Banned by Admin').setStyle(TextInputStyle.Short).setRequired(false)
        )
      );
      return interaction.showModal(modal);
    }

    if (id === 'tweakkey_admin_unban') {
      const modal = new ModalBuilder().setCustomId('tweakkey_admin_unban_modal').setTitle('Unban License Key');
      modal.addComponents(new ActionRowBuilder().addComponents(
        new TextInputBuilder().setCustomId('key').setLabel('License Key').setPlaceholder('PAVO-XXXX-XXXX-XXXX').setStyle(TextInputStyle.Short).setRequired(true)
      ));
      return interaction.showModal(modal);
    }

    if (id === 'tweakkey_admin_blacklist') {
      const modal = new ModalBuilder().setCustomId('tweakkey_admin_blacklist_modal').setTitle('Blacklist User or HWID');
      modal.addComponents(
        new ActionRowBuilder().addComponents(
          new TextInputBuilder().setCustomId('target').setLabel('Discord User ID or HWID (PAVO-...)').setPlaceholder('123456789012345678 or PAVO-XXXX-...').setStyle(TextInputStyle.Short).setRequired(true)
        ),
        new ActionRowBuilder().addComponents(
          new TextInputBuilder().setCustomId('reason').setLabel('Reason').setPlaceholder('Cracking attempt / Chargeback').setValue('Blacklisted by Admin').setStyle(TextInputStyle.Short).setRequired(false)
        )
      );
      return interaction.showModal(modal);
    }

    if (id === 'tweakkey_admin_unblacklist') {
      const modal = new ModalBuilder().setCustomId('tweakkey_admin_unblacklist_modal').setTitle('Remove from Blacklist');
      modal.addComponents(new ActionRowBuilder().addComponents(
        new TextInputBuilder().setCustomId('target').setLabel('Discord User ID or HWID').setPlaceholder('123456789012345678 or PAVO-XXXX-...').setStyle(TextInputStyle.Short).setRequired(true)
      ));
      return interaction.showModal(modal);
    }

    if (id === 'tweakkey_admin_resethwid') {
      const modal = new ModalBuilder().setCustomId('tweakkey_admin_resethwid_modal').setTitle('Reset Key HWID');
      modal.addComponents(new ActionRowBuilder().addComponents(
        new TextInputBuilder().setCustomId('key').setLabel('License Key').setPlaceholder('PAVO-XXXX-XXXX-XXXX').setStyle(TextInputStyle.Short).setRequired(true)
      ));
      return interaction.showModal(modal);
    }

    if (id === 'tweakkey_admin_extend') {
      const modal = new ModalBuilder().setCustomId('tweakkey_admin_extend_modal').setTitle('Extend Key Duration');
      modal.addComponents(
        new ActionRowBuilder().addComponents(
          new TextInputBuilder().setCustomId('key').setLabel('License Key').setPlaceholder('PAVO-XXXX-XXXX-XXXX').setStyle(TextInputStyle.Short).setRequired(true)
        ),
        new ActionRowBuilder().addComponents(
          new TextInputBuilder().setCustomId('days').setLabel('Extra Days to Add').setPlaceholder('30').setStyle(TextInputStyle.Short).setRequired(true)
        )
      );
      return interaction.showModal(modal);
    }

    if (id === 'tweakkey_admin_delete') {
      const modal = new ModalBuilder().setCustomId('tweakkey_admin_delete_modal').setTitle('Delete License Key');
      modal.addComponents(new ActionRowBuilder().addComponents(
        new TextInputBuilder().setCustomId('key').setLabel('License Key to Delete').setPlaceholder('PAVO-XXXX-XXXX-XXXX').setStyle(TextInputStyle.Short).setRequired(true)
      ));
      return interaction.showModal(modal);
    }

    if (id === 'tweakkey_admin_viewbl') {
      await interaction.deferReply({ flags: 64 });
      const bl = await db.getTweakBlacklist();
      const entries = Object.values(bl);
      if (entries.length === 0) return interaction.editReply({ content: 'The blacklist is currently empty.' });
      const lines = entries.slice(0, 25).map(e =>
        e.type === 'USER' ? `👤 <@${e.value}> (\`${e.value}\`) — *${e.reason}*` : `💻 \`${e.value}\` — *${e.reason}*`
      );
      const embed = new EmbedBuilder()
        .setTitle(`Pavo Tweak Blacklist (${entries.length})`)
        .setColor(0xEF4444)
        .setDescription(lines.join('\n'));
      return interaction.editReply({ embeds: [embed] });
    }

    if (id === 'tweakkey_admin_compensate') {
      const modal = new ModalBuilder().setCustomId('tweakkey_admin_compensate_modal').setTitle('Compensate All Active Keys');
      modal.addComponents(new ActionRowBuilder().addComponents(
        new TextInputBuilder().setCustomId('days').setLabel('Extra Days to Add to ALL Active Keys').setPlaceholder('e.g. 3').setStyle(TextInputStyle.Short).setRequired(true)
      ));
      return interaction.showModal(modal);
    }

    if (id === 'tweakkey_admin_freeze') {
      const modal = new ModalBuilder().setCustomId('tweakkey_admin_freeze_modal').setTitle('Freeze / Unfreeze Key');
      modal.addComponents(new ActionRowBuilder().addComponents(
        new TextInputBuilder().setCustomId('key').setLabel('License Key (pauses timer & access)').setPlaceholder('PAVO-XXXX-XXXX-XXXX').setStyle(TextInputStyle.Short).setRequired(true)
      ));
      return interaction.showModal(modal);
    }

    if (id === 'tweakkey_admin_lookup') {
      const modal = new ModalBuilder().setCustomId('tweakkey_admin_lookup_modal').setTitle('User / HWID Lookup');
      modal.addComponents(new ActionRowBuilder().addComponents(
        new TextInputBuilder().setCustomId('query').setLabel('Discord ID, Username, or HWID').setPlaceholder('123456789012345678 / username / PAVO-...').setStyle(TextInputStyle.Short).setRequired(true)
      ));
      return interaction.showModal(modal);
    }

    if (id === 'tweakkey_admin_resetpass') {
      const modal = new ModalBuilder().setCustomId('tweakkey_admin_resetpass_modal').setTitle('Reset User Account Password');
      modal.addComponents(
        new ActionRowBuilder().addComponents(
          new TextInputBuilder().setCustomId('username').setLabel('Account Username').setPlaceholder('customer123').setStyle(TextInputStyle.Short).setRequired(true)
        ),
        new ActionRowBuilder().addComponents(
          new TextInputBuilder().setCustomId('password').setLabel('New Password (min 6 chars)').setPlaceholder('NewPass123!').setStyle(TextInputStyle.Short).setRequired(true)
        )
      );
      return interaction.showModal(modal);
    }

    if (id === 'tweakkey_admin_transfer') {
      const modal = new ModalBuilder().setCustomId('tweakkey_admin_transfer_modal').setTitle('Transfer Key to Another User');
      modal.addComponents(
        new ActionRowBuilder().addComponents(
          new TextInputBuilder().setCustomId('key').setLabel('License Key').setPlaceholder('PAVO-XXXX-XXXX-XXXX').setStyle(TextInputStyle.Short).setRequired(true)
        ),
        new ActionRowBuilder().addComponents(
          new TextInputBuilder().setCustomId('new_user_id').setLabel('New Discord User ID (resets HWID)').setPlaceholder('123456789012345678').setStyle(TextInputStyle.Short).setRequired(true)
        )
      );
      return interaction.showModal(modal);
    }

    if (id === 'tweakkey_admin_stats') {
      await interaction.deferReply({ flags: 64 });
      const s = await db.getTweakAnalytics();
      const embed = new EmbedBuilder()
        .setTitle('Pavo Tweak — Live System Analytics')
        .setColor(0x8B5CF6)
        .addFields(
          { name: 'Total Keys', value: String(s.total), inline: true },
          { name: 'Active', value: String(s.active), inline: true },
          { name: 'Bound PCs', value: String(s.bound), inline: true },
          { name: 'Unused', value: String(s.unused), inline: true },
          { name: 'Frozen', value: String(s.frozen), inline: true },
          { name: 'Expired / Banned', value: `${s.expired} / ${s.banned}`, inline: true },
          { name: 'Registered Accounts', value: String(s.accounts), inline: true },
          { name: 'Blacklisted', value: String(s.blacklisted), inline: true },
          { name: 'Maintenance Lock', value: s.maintenance ? '🔴 ON' : '🟢 OFF', inline: true }
        )
        .setTimestamp();
      return interaction.editReply({ embeds: [embed] });
    }

    if (id === 'tweakkey_admin_purge') {
      const modal = new ModalBuilder().setCustomId('tweakkey_admin_purge_modal').setTitle('Purge Unused / Expired Keys');
      modal.addComponents(new ActionRowBuilder().addComponents(
        new TextInputBuilder().setCustomId('mode').setLabel('Type: unused, expired, or both').setPlaceholder('expired').setValue('expired').setStyle(TextInputStyle.Short).setRequired(true)
      ));
      return interaction.showModal(modal);
    }

    if (id === 'tweakkey_admin_maint') {
      const modal = new ModalBuilder().setCustomId('tweakkey_admin_maint_modal').setTitle('Toggle Global Maintenance Lock');
      modal.addComponents(new ActionRowBuilder().addComponents(
        new TextInputBuilder().setCustomId('reason').setLabel('Maintenance Message (toggles ON/OFF)').setPlaceholder('Pavo Tweak is updating, back in 10 minutes!').setStyle(TextInputStyle.Short).setRequired(false)
      ));
      return interaction.showModal(modal);
    }
  }
}

async function handleModal(interaction) {
  const id = interaction.customId;

  // Customer Redeem Modal
  if (id === 'tweakkey_redeem_modal') {
    await interaction.deferReply({ flags: 64 });
    const key = interaction.fields.getTextInputValue('tweakkey_input').trim().toUpperCase();
    const res = await db.redeemTweakKeyForDiscord(key, interaction.user.id, interaction.user.tag);
    if (!res.success) return interaction.editReply({ content: res.message });

    let roleMsg = '';
    try {
      const member = interaction.member || await interaction.guild?.members.fetch(interaction.user.id).catch(() => null);
      if (member?.roles) {
        await member.roles.add(CUSTOMER_ROLE_ID, 'Pavo Tweak Key Redeemed');
        roleMsg = `\nRole <@&${CUSTOMER_ROLE_ID}> has been assigned automatically.`;
      }
    } catch (err) {
      roleMsg = `\nKey redeemed, but I lack permissions to assign <@&${CUSTOMER_ROLE_ID}>.`;
    }

    const exp = res.license.expiresAt ? `<t:${Math.floor(new Date(res.license.expiresAt).getTime() / 1000)}:F>` : 'Lifetime';
    await sendRedeemLog(interaction.client, {
      title: 'Key Redeemed on Discord',
      discordId: interaction.user.id,
      username: interaction.user.tag,
      key: res.license.key,
      expiresAt: res.license.expiresAt || 'LIFETIME',
      hwid: res.license.hwid || '',
      source: 'Discord Redeem Panel'
    });

    const embed = new EmbedBuilder()
      .setTitle('Pavo Tweak License Activated')
      .setColor(0x4ADE80)
      .setDescription(
        `Your key \`${res.license.key}\` has been redeemed successfully!${roleMsg}\n\n` +
        `Open **Pavo Tweak** and click **Continue with Discord** (or register with your key) to unlock access.`
      )
      .addFields({ name: 'Expires', value: exp, inline: true })
      .setTimestamp();
    return interaction.editReply({ embeds: [embed] });
  }

  // Admin Modals
  if (!id.startsWith('tweakkey_admin_')) return;
  if (!isAdmin(interaction)) {
    return interaction.reply({ content: 'Access denied. Administrators only.', flags: 64 });
  }
  await interaction.deferReply({ flags: 64 });

  if (id === 'tweakkey_admin_create_modal' || id === 'tweakkey_admin_massgen_modal') {
    const qty = id === 'tweakkey_admin_massgen_modal'
      ? Math.max(1, Math.min(50, parseInt(interaction.fields.getTextInputValue('qty'), 10) || 1))
      : 1;
    const dur = parseDaysInput(interaction.fields.getTextInputValue('days'));
    const rawUserId = (interaction.fields.getTextInputValue('user_id') || '').trim().replace(/[<@!>]/g, '');
    const notes = (interaction.fields.getTextInputValue('notes') || '').trim();

    const created = [];
    for (let i = 0; i < qty; i++) {
      const rec = await db.createKey({
        product: PRODUCT_NAME,
        duration: dur.duration,
        durationDays: dur.durationDays,
        startOnRedeem: true,
        createdBy: interaction.user.id,
        creatorTag: interaction.user.tag,
        notes
      });
      created.push(rec);
    }

    let dmNote = '';
    if (rawUserId && /^\d{17,20}$/.test(rawUserId)) {
      try {
        const user = await interaction.client.users.fetch(rawUserId);
        const dmEmbed = new EmbedBuilder()
          .setTitle(`Pavo Tweak — ${created.length} License Key(s)`)
          .setColor(0x8B5CF6)
          .setDescription(`\`\`\`\n${created.map(k => k.key).join('\n')}\n\`\`\`\nRedeem in <#${REDEEM_CHANNEL_ID}>. Timer (**${dur.label}**) starts only when redeemed.`)
          .setTimestamp();
        await user.send({ embeds: [dmEmbed] });
        dmNote = `\nDM delivered to <@${rawUserId}>.`;
      } catch {
        dmNote = `\nCould not DM <@${rawUserId}> (DMs closed or invalid ID).`;
      }
    }

    const keysText = created.map(k => k.key).join('\n');
    const embed = new EmbedBuilder()
      .setTitle(`Generated ${created.length} Pavo Tweak Key(s)`)
      .setColor(0x4ADE80)
      .setDescription(`\`\`\`\n${keysText.slice(0, 3800)}\n\`\`\`${dmNote}`)
      .addFields(
        { name: 'Duration', value: dur.label, inline: true },
        { name: 'Timer Policy', value: 'Starts on Redeem', inline: true }
      )
      .setTimestamp();
    return interaction.editReply({ embeds: [embed] });
  }

  if (id === 'tweakkey_admin_info_modal') {
    const key = interaction.fields.getTextInputValue('key').trim().toUpperCase();
    const rec = await db.getKey(key);
    if (!rec) return interaction.editReply({ content: `Key \`${key}\` not found.` });
    const exp = rec.expiresAt
      ? `<t:${Math.floor(new Date(rec.expiresAt).getTime() / 1000)}:F>`
      : (rec.durationDays ? `${rec.durationDays} day(s) *(starts on redeem)*` : 'Lifetime');
    const embed = new EmbedBuilder()
      .setTitle(`Key Info: ${rec.key}`)
      .setColor(rec.status === 'REVOKED' ? 0xEF4444 : 0x8B5CF6)
      .addFields(
        { name: 'Status', value: rec.status, inline: true },
        { name: 'Expires', value: exp, inline: true },
        { name: 'Discord / Account', value: rec.discordId ? `<@${rec.discordId}>` : (rec.boundUsername || 'Unclaimed'), inline: true },
        { name: 'Bound HWID', value: rec.hwid ? `\`${rec.hwid}\`` : 'Unbound', inline: false },
        { name: 'Notes', value: rec.notes || '—', inline: false }
      );
    return interaction.editReply({ embeds: [embed] });
  }

  if (id === 'tweakkey_admin_ban_modal') {
    const key = interaction.fields.getTextInputValue('key').trim().toUpperCase();
    const reason = (interaction.fields.getTextInputValue('reason') || 'Banned by Admin').trim();
    const res = await db.revokeKey(key, interaction.user.tag, reason);
    if (!res.success) return interaction.editReply({ content: `Key \`${key}\` not found.` });
    if (res.license.discordId) {
      await removeCustomerRoleIfPresent(interaction.guild, res.license.discordId, `Pavo Tweak key banned: ${reason}`);
    }
    return interaction.editReply({ content: `Key \`${res.license.key}\` has been **banned** (${reason}).` });
  }

  if (id === 'tweakkey_admin_unban_modal') {
    const key = interaction.fields.getTextInputValue('key').trim().toUpperCase();
    const res = await db.unrevokeKey(key);
    return interaction.editReply({ content: res.success ? `Key \`${res.license.key}\` has been **unbanned**.` : `Key \`${key}\` not found.` });
  }

  if (id === 'tweakkey_admin_blacklist_modal') {
    const target = interaction.fields.getTextInputValue('target').trim();
    const reason = (interaction.fields.getTextInputValue('reason') || 'Blacklisted by Admin').trim();
    const res = await db.blacklistTweakTarget(target, interaction.user.tag, reason);
    if (!res.success) return interaction.editReply({ content: res.message });
    if (res.entry.type === 'USER') {
      await removeCustomerRoleIfPresent(interaction.guild, res.entry.value, `Blacklisted: ${reason}`);
    }
    return interaction.editReply({
      content: `Blacklisted **${res.entry.type}** \`${res.entry.value}\` (${reason}). Automatically revoked **${res.revokedCount}** key(s).`
    });
  }

  if (id === 'tweakkey_admin_unblacklist_modal') {
    const target = interaction.fields.getTextInputValue('target').trim();
    const res = await db.unblacklistTweakTarget(target);
    if (!res.success) return interaction.editReply({ content: `\`${target}\` was not in the blacklist.` });

    if (!res.isHwid && res.restoredCount > 0 && interaction.guild) {
      try {
        const member = await interaction.guild.members.fetch(res.targetId).catch(() => null);
        if (member?.roles) await member.roles.add(CUSTOMER_ROLE_ID, 'Unblacklisted by Admin');
      } catch { }
    }
    return interaction.editReply({
      content: `✅ Removed \`${target}\` from the blacklist and restored **${res.restoredCount}** active key(s).`
    });
  }

  if (id === 'tweakkey_admin_resethwid_modal') {
    const key = interaction.fields.getTextInputValue('key').trim().toUpperCase();
    const res = await db.resetKeyHwid(key);
    return interaction.editReply({ content: res.success ? `HWID reset for \`${res.license.key}\`.` : `Key \`${key}\` not found.` });
  }

  if (id === 'tweakkey_admin_extend_modal') {
    const key = interaction.fields.getTextInputValue('key').trim().toUpperCase();
    const days = parseInt(interaction.fields.getTextInputValue('days'), 10);
    const res = await db.extendTweakKeyDays(key, days);
    return interaction.editReply({ content: res.success ? `Extended \`${res.license.key}\` by **+${days} day(s)**.` : res.message });
  }

  if (id === 'tweakkey_admin_delete_modal') {
    const key = interaction.fields.getTextInputValue('key').trim().toUpperCase();
    const ok = await db.deleteKey(key);
    return interaction.editReply({ content: ok ? `Key \`${key}\` permanently deleted.` : `Key \`${key}\` not found.` });
  }

  if (id === 'tweakkey_admin_compensate_modal') {
    const days = parseInt(interaction.fields.getTextInputValue('days'), 10);
    const res = await db.compensateAllTweakKeys(days);
    return interaction.editReply({ content: res.success ? `✅ Added **+${days} day(s)** to **${res.updated}** active timed key(s)!` : res.message });
  }

  if (id === 'tweakkey_admin_freeze_modal') {
    const key = interaction.fields.getTextInputValue('key').trim().toUpperCase();
    const res = await db.toggleFreezeTweakKey(key);
    if (!res.success) return interaction.editReply({ content: res.message });
    return interaction.editReply({ content: res.frozen ? `❄️ Key \`${res.license.key}\` is now **FROZEN** (timer & access paused).` : `🔥 Key \`${res.license.key}\` has been **UNFROZEN** (timer resumed).` });
  }

  if (id === 'tweakkey_admin_lookup_modal') {
    const q = interaction.fields.getTextInputValue('query').trim();
    const res = await db.lookupTweakUser(q);
    if (res.keys.length === 0 && !res.blacklisted) {
      return interaction.editReply({ content: `No Pavo Tweak records found for \`${q}\`.` });
    }
    const lines = res.keys.map(k =>
      `\`${k.key}\` · **${k.frozen ? 'FROZEN' : k.status}** · HWID: \`${k.hwid || 'Unbound'}\` · Exp: ${k.expiresAt ? `<t:${Math.floor(new Date(k.expiresAt).getTime() / 1000)}:R>` : 'Lifetime'}`
    );
    const embed = new EmbedBuilder()
      .setTitle(`Lookup Results: ${q}`)
      .setColor(res.blacklisted ? 0xEF4444 : 0x8B5CF6)
      .setDescription((res.blacklisted ? `🚫 **BLACKLISTED**: ${res.blacklisted.reason}\n\n` : '') + (lines.join('\n') || 'No keys linked.'));
    return interaction.editReply({ embeds: [embed] });
  }

  if (id === 'tweakkey_admin_resetpass_modal') {
    const username = interaction.fields.getTextInputValue('username').trim();
    const password = interaction.fields.getTextInputValue('password');
    const res = await db.resetTweakAccountPassword(username, password);
    return interaction.editReply({ content: res.success ? `✅ Password updated for account **${res.username}**.` : res.message });
  }

  if (id === 'tweakkey_admin_transfer_modal') {
    const key = interaction.fields.getTextInputValue('key').trim().toUpperCase();
    const newId = interaction.fields.getTextInputValue('new_user_id').trim();
    const res = await db.transferTweakKey(key, newId);
    if (!res.success) return interaction.editReply({ content: res.message });

    if (interaction.guild) {
      if (res.oldDiscordId) await removeCustomerRoleIfPresent(interaction.guild, res.oldDiscordId, 'Key transferred');
      try {
        const newMember = await interaction.guild.members.fetch(res.newDiscordId).catch(() => null);
        if (newMember?.roles) await newMember.roles.add(CUSTOMER_ROLE_ID, 'Key transferred');
      } catch { }
    }
    return interaction.editReply({ content: `✅ Key \`${res.license.key}\` transferred to <@${res.newDiscordId}> (HWID reset & role updated).` });
  }

  if (id === 'tweakkey_admin_purge_modal') {
    const mode = interaction.fields.getTextInputValue('mode').trim().toLowerCase();
    if (!['unused', 'expired', 'both'].includes(mode)) {
      return interaction.editReply({ content: 'Invalid mode. Type `unused`, `expired`, or `both`.' });
    }
    const res = await db.purgeTweakKeys(mode);
    return interaction.editReply({ content: `🗑️ Purged **${res.removed}** ${mode} key(s) from the database.` });
  }

  if (id === 'tweakkey_admin_maint_modal') {
    const reason = (interaction.fields.getTextInputValue('reason') || '').trim();
    const state = await db.toggleTweakMaintenance(reason);
    return interaction.editReply({
      content: state.enabled
        ? `🔴 **Maintenance Lock ENABLED** — All Pavo Tweak logins are now blocked (*${state.reason}*).`
        : `🟢 **Maintenance Lock DISABLED** — Pavo Tweak logins are back online!`
    });
  }
}

module.exports = {
  REDEEM_CHANNEL_ID,
  ADMIN_PANEL_CHANNEL_ID,
  REDEEM_LOG_CHANNEL_ID,
  BUY_PANEL_CHANNEL_ID,
  BUY_TICKET_CATEGORY_ID,
  CUSTOMER_ROLE_ID,
  sendOrUpdateRedeemPanel,
  sendOrUpdateAdminPanel,
  sendOrUpdateBuyPanel,
  sendRedeemLog,
  handleButton,
  handleModal,
  data: new SlashCommandBuilder()
    .setName('tweakkey')
    .setDescription('Pavo Tweak Key System (create, panels, list, blacklist, reset HWID, ban)')
    .setDefaultMemberPermissions(PermissionFlagsBits.Administrator)
    .addSubcommand(sub =>
      sub.setName('create')
        .setDescription('Generate one or more Pavo Tweak keys (timer starts on redeem)')
        .addIntegerOption(opt => opt.setName('days').setDescription('Duration in days (0 = Lifetime)').setRequired(true).setMinValue(0).setMaxValue(3650))
        .addIntegerOption(opt => opt.setName('quantity').setDescription('Number of keys (1-50)').setRequired(false).setMinValue(1).setMaxValue(50))
        .addUserOption(opt => opt.setName('user').setDescription('Discord user to DM keys to').setRequired(false))
        .addStringOption(opt => opt.setName('notes').setDescription('Optional notes').setRequired(false))
    )
    .addSubcommand(sub => sub.setName('panel').setDescription('Refresh both Customer Redeem Panel and Admin Panel'))
    .addSubcommand(sub =>
      sub.setName('blacklist')
        .setDescription('Blacklist a Discord user or HWID')
        .addStringOption(opt => opt.setName('target').setDescription('Discord User ID or HWID').setRequired(true))
        .addStringOption(opt => opt.setName('reason').setDescription('Reason').setRequired(false))
    )
    .addSubcommand(sub =>
      sub.setName('ban')
        .setDescription('Ban a license key')
        .addStringOption(opt => opt.setName('key').setDescription('License key').setRequired(true))
        .addStringOption(opt => opt.setName('reason').setDescription('Reason').setRequired(false))
    )
    .addSubcommand(sub =>
      sub.setName('resethwid')
        .setDescription('Reset bound HWID for a key')
        .addStringOption(opt => opt.setName('key').setDescription('License key').setRequired(true))
    )
    .addSubcommand(sub =>
      sub.setName('pushupdate')
        .setDescription('Publish a new Pavo Tweak auto-update for all users')
        .addStringOption(opt => opt.setName('version').setDescription('New version (e.g. 1.0.1 or 1.1.0)').setRequired(true))
        .addStringOption(opt => opt.setName('url').setDescription('Direct download URL to PavoTweak.exe (e.g. GitHub Release)').setRequired(true))
        .addStringOption(opt => opt.setName('changelog').setDescription('What changed in this update').setRequired(false))
        .addBooleanOption(opt => opt.setName('mandatory').setDescription('Force immediate update on launch?').setRequired(false))
        .addStringOption(opt => opt.setName('sha256').setDescription('Optional SHA-256 hash of PavoTweak.exe').setRequired(false))
    ),

  async execute(interaction) {
    await interaction.deferReply({ flags: 64 });
    const sub = interaction.options.getSubcommand();

    if (sub === 'panel') {
      await sendOrUpdateRedeemPanel(interaction.client, true);
      await sendOrUpdateAdminPanel(interaction.client, true);
      await sendOrUpdateBuyPanel(interaction.client, true);
      return interaction.editReply({ content: `Panels refreshed in <#${REDEEM_CHANNEL_ID}> and <#${ADMIN_PANEL_CHANNEL_ID}>.` });
    }

    if (sub === 'create') {
      const days = interaction.options.getInteger('days');
      const qty = interaction.options.getInteger('quantity') || 1;
      const targetUser = interaction.options.getUser('user');
      const notes = interaction.options.getString('notes') || (targetUser ? `Customer: ${targetUser.tag}` : '');
      const dur = parseDaysInput(String(days));

      const created = [];
      for (let i = 0; i < qty; i++) {
        const rec = await db.createKey({
          product: PRODUCT_NAME,
          duration: dur.duration,
          durationDays: dur.durationDays,
          startOnRedeem: true,
          createdBy: interaction.user.id,
          creatorTag: interaction.user.tag,
          notes
        });
        created.push(rec);
      }

      if (targetUser) {
        try {
          const dmEmbed = new EmbedBuilder()
            .setTitle(`Pavo Tweak — ${created.length} License Key(s)`)
            .setColor(0x8B5CF6)
            .setDescription(`\`\`\`\n${created.map(k => k.key).join('\n')}\n\`\`\`\nRedeem in <#${REDEEM_CHANNEL_ID}>. Timer (**${dur.label}**) starts only when redeemed.`);
          await targetUser.send({ embeds: [dmEmbed] });
        } catch { }
      }

      const embed = new EmbedBuilder()
        .setTitle(`Generated ${created.length} Pavo Tweak Key(s)`)
        .setColor(0x4ADE80)
        .setDescription(`\`\`\`\n${created.map(k => k.key).join('\n').slice(0, 3800)}\n\`\`\``)
        .addFields(
          { name: 'Duration', value: dur.label, inline: true },
          { name: 'Timer Policy', value: 'Starts on Redeem', inline: true }
        );
      return interaction.editReply({ embeds: [embed] });
    }

    if (sub === 'blacklist') {
      const target = interaction.options.getString('target');
      const reason = interaction.options.getString('reason') || 'Blacklisted by Admin';
      const res = await db.blacklistTweakTarget(target, interaction.user.tag, reason);
      if (res.success && res.entry.type === 'USER') {
        await removeCustomerRoleIfPresent(interaction.guild, res.entry.value, `Blacklisted: ${reason}`);
      }
      return interaction.editReply({ content: res.success ? `Blacklisted ${res.entry.type} \`${res.entry.value}\` (${res.revokedCount} key(s) revoked).` : res.message });
    }

    if (sub === 'ban') {
      const key = interaction.options.getString('key');
      const reason = interaction.options.getString('reason') || 'Banned by Admin';
      const res = await db.revokeKey(key, interaction.user.tag, reason);
      if (res.success && res.license.discordId) {
        await removeCustomerRoleIfPresent(interaction.guild, res.license.discordId, reason);
      }
      return interaction.editReply({ content: res.success ? `Key \`${res.license.key}\` banned.` : 'Key not found.' });
    }

    if (sub === 'resethwid') {
      const res = await db.resetKeyHwid(interaction.options.getString('key'));
      return interaction.editReply({ content: res.success ? `HWID reset for \`${res.license.key}\`.` : 'Key not found.' });
    }

    if (sub === 'pushupdate') {
      const version = interaction.options.getString('version').trim().replace(/^v/i, '');
      const downloadUrl = interaction.options.getString('url').trim();
      const changelog = (interaction.options.getString('changelog') || 'Performance improvements & bug fixes.').trim();
      const mandatory = Boolean(interaction.options.getBoolean('mandatory'));
      const sha256 = (interaction.options.getString('sha256') || '').trim().toLowerCase();

      const rel = {
        version,
        downloadUrl,
        changelog,
        mandatory,
        sha256,
        publishedAt: new Date().toISOString(),
        publishedBy: interaction.user.tag
      };
      await db.setServerConfig('tweak_release', rel);

      const embed = new EmbedBuilder()
        .setTitle(`Pavo Tweak v${version} Published!`)
        .setColor(0x4ADE80)
        .setDescription(`All users will automatically update to **v${version}** the next time they open Pavo Tweak.`)
        .addFields(
          { name: 'Download URL', value: downloadUrl, inline: false },
          { name: 'Changelog', value: changelog, inline: false },
          { name: 'Mandatory', value: mandatory ? 'Yes (Forced)' : 'Optional prompt', inline: true }
        )
        .setTimestamp();
      return interaction.editReply({ embeds: [embed] });
    }
  }
};
