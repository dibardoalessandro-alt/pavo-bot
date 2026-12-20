const {
  SlashCommandBuilder,
  EmbedBuilder,
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  ModalBuilder,
  TextInputBuilder,
  TextInputStyle,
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
const CUSTOMER_ROLE_ID = '1532476206975553608';

function buildRedeemPanelPayload(guild) {
  const thumbUrl = guild?.iconURL({ extension: 'png', size: 256 }) || guild?.iconURL({ size: 256 }) || null;
  const container = new ContainerBuilder();

  const headerText = new TextDisplayBuilder().setContent(
    `## Pavo Tweak Control Panel\n` +
    `Control your license and PC access for the **Pavo Tweak** optimizer.\n\n` +
    `Purchased a key? Use the buttons below to redeem your key, claim your role, or view your license status.`
  );

  if (thumbUrl) {
    const section = new SectionBuilder()
      .addTextDisplayComponents(headerText)
      .setThumbnailAccessory(
        new ThumbnailBuilder()
          .setURL(thumbUrl)
          .setDescription('Pavo Tweak Logo')
      );
    container.addSectionComponents(section);
  } else {
    container.addTextDisplayComponents(headerText);
  }

  container.addSeparatorComponents(
    new SeparatorBuilder().setDivider(true).setSpacing(SeparatorSpacingSize.Small)
  );

  container.addTextDisplayComponents(
    new TextDisplayBuilder().setContent(`-# Pavo Tweak • Official Key System`)
  );

  const row = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId('tweakkey_redeem_btn')
      .setLabel('Redeem Key')
      .setStyle(ButtonStyle.Success),
    new ButtonBuilder()
      .setCustomId('tweakkey_role_btn')
      .setLabel('Get Role')
      .setStyle(ButtonStyle.Secondary),
    new ButtonBuilder()
      .setCustomId('tweakkey_status_btn')
      .setLabel('My License')
      .setStyle(ButtonStyle.Secondary)
  );

  container.addActionRowComponents(row);

  return {
    components: [container],
    flags: MessageFlags.IsComponentsV2
  };
}

async function sendOrUpdateRedeemPanel(client) {
  try {
    const channel = await client.channels.fetch(REDEEM_CHANNEL_ID).catch(() => null);
    if (!channel || !channel.isTextBased()) return;

    const recent = await channel.messages.fetch({ limit: 15 }).catch(() => null);
    const botMsgs = recent?.filter(m => m.author.id === client.user.id);
    if (botMsgs && botMsgs.size > 0) {
      for (const m of botMsgs.values()) {
        await m.delete().catch(() => { });
      }
    }

    const payload = buildRedeemPanelPayload(channel.guild);
    await channel.send(payload);
    console.log(`[TWEAKKEY] Components v2 Control Panel sent in channel ${REDEEM_CHANNEL_ID}`);
  } catch (err) {
    console.error('[TWEAKKEY] Failed to send panel:', err.message);
  }
}

async function handleButton(interaction) {
  if (interaction.customId === 'tweakkey_redeem_btn') {
    const modal = new ModalBuilder()
      .setCustomId('tweakkey_redeem_modal')
      .setTitle('Redeem Pavo Tweak Key');

    const keyInput = new TextInputBuilder()
      .setCustomId('tweakkey_input')
      .setLabel('License Key')
      .setPlaceholder('PAVO-XXXX-XXXX-XXXX')
      .setStyle(TextInputStyle.Short)
      .setRequired(true);

    modal.addComponents(new ActionRowBuilder().addComponents(keyInput));
    return interaction.showModal(modal);
  }

  if (interaction.customId === 'tweakkey_role_btn') {
    await interaction.deferReply({ flags: 64 });
    const rec = await db.getDiscordTweakLicense(interaction.user.id);
    if (!rec || rec.status === 'REVOKED' || rec.status === 'EXPIRED') {
      return interaction.editReply({
        content: 'No active **Pavo Tweak** license found for your account. Redeem a valid key first.'
      });
    }

    try {
      const member = interaction.member || await interaction.guild?.members.fetch(interaction.user.id).catch(() => null);
      if (member && member.roles) {
        await member.roles.add(CUSTOMER_ROLE_ID, 'Pavo Tweak Role Claim');
        return interaction.editReply({
          content: `Your customer role <@&${CUSTOMER_ROLE_ID}> has been assigned!`
        });
      }
    } catch (err) {
      console.error('[TWEAKKEY] Role assignment failed:', err.message);
    }
    return interaction.editReply({
      content: `Unable to assign role <@&${CUSTOMER_ROLE_ID}>. Please make sure the bot role is above it.`
    });
  }

  if (interaction.customId === 'tweakkey_status_btn') {
    await interaction.deferReply({ flags: 64 });
    const rec = await db.getDiscordTweakLicense(interaction.user.id);
    if (!rec) {
      return interaction.editReply({
        content: 'You have not redeemed any **Pavo Tweak** key yet. Click **Redeem Key** to activate your license.'
      });
    }
    const exp = rec.expiresAt ? `<t:${Math.floor(new Date(rec.expiresAt).getTime() / 1000)}:F>` : 'Lifetime';
    const embed = new EmbedBuilder()
      .setTitle('Your Pavo Tweak License')
      .setColor(rec.status === 'REVOKED' ? 0xEF4444 : 0x4ADE80)
      .addFields(
        { name: 'License Key', value: `\`${rec.key}\``, inline: false },
        { name: 'Status', value: rec.status, inline: true },
        { name: 'Expires', value: exp, inline: true },
        { name: 'HWID Binding', value: rec.hwid ? `\`${rec.hwid}\`` : 'Unbound (binds automatically on first login)', inline: false }
      );
    return interaction.editReply({ embeds: [embed] });
  }
}

async function handleModal(interaction) {
  if (interaction.customId !== 'tweakkey_redeem_modal') return;
  await interaction.deferReply({ flags: 64 });

  const key = interaction.fields.getTextInputValue('tweakkey_input').trim().toUpperCase();
  const res = await db.redeemTweakKeyForDiscord(key, interaction.user.id, interaction.user.tag);
  if (!res.success) {
    return interaction.editReply({ content: res.message });
  }

  let roleMsg = '';
  try {
    const member = interaction.member || await interaction.guild?.members.fetch(interaction.user.id).catch(() => null);
    if (member && member.roles) {
      await member.roles.add(CUSTOMER_ROLE_ID, 'Pavo Tweak Key Redeemed');
      roleMsg = `\nRole <@&${CUSTOMER_ROLE_ID}> has been assigned automatically.`;
    }
  } catch (err) {
    console.error('[TWEAKKEY] Role assign error:', err.message);
    roleMsg = `\nKey redeemed, but I lack permissions to assign <@&${CUSTOMER_ROLE_ID}>.`;
  }

  const exp = res.license.expiresAt
    ? `<t:${Math.floor(new Date(res.license.expiresAt).getTime() / 1000)}:F>`
    : 'Lifetime';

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

module.exports = {
  REDEEM_CHANNEL_ID,
  CUSTOMER_ROLE_ID,
  sendOrUpdateRedeemPanel,
  handleButton,
  handleModal,
  data: new SlashCommandBuilder()
    .setName('tweakkey')
    .setDescription('Pavo Tweak Key System (create, panel, list, reset HWID, ban, delete)')
    .setDefaultMemberPermissions(PermissionFlagsBits.Administrator)
    .addSubcommand(sub =>
      sub.setName('create')
        .setDescription('Generate one or more Pavo Tweak license keys')
        .addStringOption(opt =>
          opt.setName('duration')
            .setDescription('License duration')
            .setRequired(true)
            .addChoices(
              { name: 'Lifetime (Permanent)', value: 'lifetime' },
              { name: '30 Days', value: '30d' },
              { name: '7 Days', value: '7d' },
              { name: '1 Day (Trial)', value: '1d' }
            )
        )
        .addIntegerOption(opt =>
          opt.setName('quantity').setDescription('Number of keys to generate (1-25)').setRequired(false).setMinValue(1).setMaxValue(25)
        )
        .addUserOption(opt =>
          opt.setName('user').setDescription('Discord user to DM the key to (optional)').setRequired(false)
        )
        .addStringOption(opt =>
          opt.setName('notes').setDescription('Optional customer notes').setRequired(false)
        )
    )
    .addSubcommand(sub =>
      sub.setName('panel')
        .setDescription('Send or refresh the Pavo Tweak Control Panel in the redeem channel')
    )
    .addSubcommand(sub =>
      sub.setName('list')
        .setDescription('List all Pavo Tweak license keys')
        .addStringOption(opt =>
          opt.setName('status')
            .setDescription('Filter by status')
            .setRequired(false)
            .addChoices(
              { name: 'All', value: 'ALL' },
              { name: 'Active', value: 'ACTIVE' },
              { name: 'Banned / Revoked', value: 'REVOKED' },
              { name: 'Expired', value: 'EXPIRED' }
            )
        )
    )
    .addSubcommand(sub =>
      sub.setName('info')
        .setDescription('Inspect status, Discord user and HWID of a key')
        .addStringOption(opt => opt.setName('key').setDescription('License key').setRequired(true))
    )
    .addSubcommand(sub =>
      sub.setName('resethwid')
        .setDescription('Reset the bound HWID for a key')
        .addStringOption(opt => opt.setName('key').setDescription('License key').setRequired(true))
    )
    .addSubcommand(sub =>
      sub.setName('ban')
        .setDescription('Instantly ban/revoke a Pavo Tweak key')
        .addStringOption(opt => opt.setName('key').setDescription('License key').setRequired(true))
        .addStringOption(opt => opt.setName('reason').setDescription('Reason').setRequired(false))
    )
    .addSubcommand(sub =>
      sub.setName('unban')
        .setDescription('Unban a revoked key')
        .addStringOption(opt => opt.setName('key').setDescription('License key').setRequired(true))
    )
    .addSubcommand(sub =>
      sub.setName('delete')
        .setDescription('Permanently delete a key from the database')
        .addStringOption(opt => opt.setName('key').setDescription('License key').setRequired(true))
    ),

  async execute(interaction) {
    await interaction.deferReply({ flags: 64 });
    const sub = interaction.options.getSubcommand();

    if (sub === 'panel') {
      await sendOrUpdateRedeemPanel(interaction.client);
      return interaction.editReply({ content: `Control Panel refreshed in <#${REDEEM_CHANNEL_ID}>.` });
    }

    if (sub === 'create') {
      const duration = interaction.options.getString('duration');
      const quantity = interaction.options.getInteger('quantity') || 1;
      const targetUser = interaction.options.getUser('user');
      const notes = interaction.options.getString('notes') || (targetUser ? `Customer: ${targetUser.tag}` : '');
      const durationDays = duration === '1d' ? 1 : duration === '7d' ? 7 : duration === '30d' ? 30 : null;

      const created = [];
      for (let i = 0; i < quantity; i++) {
        const rec = await db.createKey({
          product: PRODUCT_NAME,
          duration,
          durationDays,
          createdBy: interaction.user.id,
          creatorTag: interaction.user.tag,
          notes
        });
        created.push(rec);
      }

      let dmStatus = '';
      if (targetUser && created.length === 1) {
        try {
          const dmEmbed = new EmbedBuilder()
            .setTitle('Pavo Tweak — Your License Key')
            .setColor(0x8B5CF6)
            .setDescription(`Here is your **Pavo Tweak** license key:\n\`\`\`\n${created[0].key}\n\`\`\`\nRedeem it in <#${REDEEM_CHANNEL_ID}> to claim your role and unlock **Continue with Discord**, or register directly in Pavo Tweak.`)
            .addFields({ name: 'Duration', value: duration.toUpperCase(), inline: true })
            .setTimestamp();
          await targetUser.send({ embeds: [dmEmbed] });
          dmStatus = `\nDM sent to <@${targetUser.id}>.`;
        } catch {
          dmStatus = `\nCould not DM <@${targetUser.id}> (DMs closed).`;
        }
      }

      const embed = new EmbedBuilder()
        .setTitle(`Pavo Tweak — ${created.length} Key(s) Generated`)
        .setColor(0x4ADE80)
        .setDescription(`\`\`\`\n${created.map(k => k.key).join('\n')}\n\`\`\`${dmStatus}`)
        .addFields(
          { name: 'Duration', value: duration.toUpperCase(), inline: true },
          { name: 'Redeem Panel', value: `<#${REDEEM_CHANNEL_ID}>`, inline: true }
        )
        .setTimestamp();

      return interaction.editReply({ embeds: [embed] });
    }

    if (sub === 'list') {
      const status = interaction.options.getString('status') || 'ALL';
      const all = await db.getAllKeys({ product: PRODUCT_NAME, status: status === 'ALL' ? undefined : status });
      if (all.length === 0) return interaction.editReply({ content: 'No Pavo Tweak keys found.' });

      const lines = all.slice(0, 20).map(k => {
        const st = k.status === 'REVOKED' ? '🔴 BANNED' : k.status === 'EXPIRED' ? '🟠 EXPIRED' : (k.hwid ? '🟢 BOUND' : k.discordId ? '🟣 REDEEMED' : '⚪ UNUSED');
        const exp = k.expiresAt ? `<t:${Math.floor(new Date(k.expiresAt).getTime() / 1000)}:R>` : 'Lifetime';
        return `\`${k.key}\` · ${st} · ${exp}`;
      });

      const embed = new EmbedBuilder()
        .setTitle(`Pavo Tweak Keys (${all.length})`)
        .setColor(0x8B5CF6)
        .setDescription(lines.join('\n'))
        .setFooter({ text: all.length > 20 ? `Showing latest 20 of ${all.length}` : `Total: ${all.length}` });
      return interaction.editReply({ embeds: [embed] });
    }

    if (sub === 'info') {
      const key = interaction.options.getString('key');
      const rec = await db.getKey(key);
      if (!rec) return interaction.editReply({ content: `Key \`${key}\` not found.` });

      const embed = new EmbedBuilder()
        .setTitle(`Key Info: ${rec.key}`)
        .setColor(rec.status === 'REVOKED' ? 0xEF4444 : 0x8B5CF6)
        .addFields(
          { name: 'Status', value: rec.status, inline: true },
          { name: 'Duration', value: (rec.duration || 'lifetime').toUpperCase(), inline: true },
          { name: 'Account / Discord', value: rec.discordId ? `<@${rec.discordId}>` : (rec.boundUsername || '—'), inline: true },
          { name: 'Bound HWID', value: rec.hwid ? `\`${rec.hwid}\`` : 'Unbound', inline: false },
          { name: 'Expires', value: rec.expiresAt ? `<t:${Math.floor(new Date(rec.expiresAt).getTime() / 1000)}:F>` : 'Lifetime', inline: true },
          { name: 'Notes', value: rec.notes || '—', inline: false }
        );
      return interaction.editReply({ embeds: [embed] });
    }

    if (sub === 'resethwid') {
      const res = await db.resetKeyHwid(interaction.options.getString('key'));
      return interaction.editReply({ content: res.success ? `HWID reset for \`${res.license.key}\`.` : 'Key not found.' });
    }

    if (sub === 'ban') {
      const reason = interaction.options.getString('reason') || 'Banned by Admin';
      const res = await db.revokeKey(interaction.options.getString('key'), interaction.user.tag, reason);
      return interaction.editReply({ content: res.success ? `Key \`${res.license.key}\` banned (${reason}).` : 'Key not found.' });
    }

    if (sub === 'unban') {
      const res = await db.unrevokeKey(interaction.options.getString('key'));
      return interaction.editReply({ content: res.success ? `Key \`${res.license.key}\` unbanned.` : 'Key not found.' });
    }

    if (sub === 'delete') {
      const key = interaction.options.getString('key');
      const ok = await db.deleteKey(key);
      return interaction.editReply({ content: ok ? `Key \`${key.toUpperCase()}\` deleted.` : 'Key not found.' });
    }
  }
};
