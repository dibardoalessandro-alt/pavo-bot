const {
  SlashCommandBuilder,
  EmbedBuilder,
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  ModalBuilder,
  TextInputBuilder,
  TextInputStyle,
  PermissionFlagsBits
} = require('discord.js');
const db = require('../database');

const PRODUCT_NAME = 'PavoTweak';
const REDEEM_CHANNEL_ID = '1584200383046230027';
const CUSTOMER_ROLE_ID = '1532476206975553608';

function buildRedeemPanelPayload() {
  const embed = new EmbedBuilder()
    .setTitle('Pavo Tweak — License Activation')
    .setColor(0x8B5CF6)
    .setDescription(
      'Riscatta qui la tua **License Key** di **Pavo Tweak** per attivare l\'accesso e ricevere automaticamente il ruolo cliente.\n\n' +
      '• Clicca **Redeem Key** e incolla la tua chiave `PAVO-XXXX-XXXX-XXXX`\n' +
      '• Riceverai automaticamente il ruolo <@&' + CUSTOMER_ROLE_ID + '>\n' +
      '• Dopo il riscatto potrai accedere a **Pavo Tweak** in 1 clic con **Login with Discord**'
    )
    .setFooter({ text: 'Pavo Tweak Official Key System' });

  const row = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId('tweakkey_redeem_btn')
      .setLabel('Redeem Key')
      .setEmoji('🔑')
      .setStyle(ButtonStyle.Primary),
    new ButtonBuilder()
      .setCustomId('tweakkey_status_btn')
      .setLabel('My License')
      .setEmoji('🛡️')
      .setStyle(ButtonStyle.Secondary)
  );

  return { embeds: [embed], components: [row] };
}

async function sendOrUpdateRedeemPanel(client) {
  try {
    const channel = await client.channels.fetch(REDEEM_CHANNEL_ID).catch(() => null);
    if (!channel || !channel.isTextBased()) return;

    const recent = await channel.messages.fetch({ limit: 15 }).catch(() => null);
    const existing = recent?.find(m =>
      m.author.id === client.user.id &&
      m.components?.some(r => r.components?.some(c => c.customId === 'tweakkey_redeem_btn'))
    );

    const payload = buildRedeemPanelPayload();
    if (existing) {
      await existing.edit(payload).catch(() => { });
    } else {
      await channel.send(payload);
    }
    console.log(`[TWEAKKEY] Redeem panel pronto nel canale ${REDEEM_CHANNEL_ID}`);
  } catch (err) {
    console.error('[TWEAKKEY] Errore invio panel:', err.message);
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

  if (interaction.customId === 'tweakkey_status_btn') {
    await interaction.deferReply({ flags: 64 });
    const rec = await db.getDiscordTweakLicense(interaction.user.id);
    if (!rec) {
      return interaction.editReply({
        content: '❌ Non hai ancora riscattato nessuna key di **Pavo Tweak**. Clicca **Redeem Key** per attivare la tua licenza!'
      });
    }
    const exp = rec.expiresAt ? `<t:${Math.floor(new Date(rec.expiresAt).getTime() / 1000)}:F>` : 'Lifetime';
    const embed = new EmbedBuilder()
      .setTitle('La tua Licenza Pavo Tweak')
      .setColor(rec.status === 'REVOKED' ? 0xEF4444 : 0x4ADE80)
      .addFields(
        { name: 'Key', value: `\`${rec.key}\``, inline: false },
        { name: 'Stato', value: rec.status, inline: true },
        { name: 'Scadenza', value: exp, inline: true },
        { name: 'HWID', value: rec.hwid ? `\`${rec.hwid}\`` : 'Non ancora legato (si lega al 1° login)', inline: false }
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
    return interaction.editReply({ content: `❌ ${res.message}` });
  }

  let roleMsg = '';
  try {
    const member = interaction.member || await interaction.guild?.members.fetch(interaction.user.id).catch(() => null);
    if (member && member.roles) {
      await member.roles.add(CUSTOMER_ROLE_ID, 'Pavo Tweak Key Redeemed');
      roleMsg = `\n✅ Ruolo <@&${CUSTOMER_ROLE_ID}> assegnato automaticamente!`;
    }
  } catch (err) {
    console.error('[TWEAKKEY] Errore assegnazione ruolo:', err.message);
    roleMsg = `\n⚠️ Key riscattata ma non ho i permessi per assegnare il ruolo <@&${CUSTOMER_ROLE_ID}> (sposta il ruolo del bot più in alto).`;
  }

  const exp = res.license.expiresAt
    ? `<t:${Math.floor(new Date(res.license.expiresAt).getTime() / 1000)}:F>`
    : 'Lifetime';

  const embed = new EmbedBuilder()
    .setTitle('Licenza Pavo Tweak Attivata!')
    .setColor(0x4ADE80)
    .setDescription(
      `La tua key \`${res.license.key}\` è stata riscattata con successo!${roleMsg}\n\n` +
      `Ora apri **Pavo Tweak** e clicca **Continue with Discord** (oppure registrati con la key) per accedere.`
    )
    .addFields({ name: 'Scadenza', value: exp, inline: true })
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
    .setDescription('Pavo Tweak Key System (crea, panel, lista, reset HWID, ban, elimina)')
    .setDefaultMemberPermissions(PermissionFlagsBits.Administrator)
    .addSubcommand(sub =>
      sub.setName('create')
        .setDescription('Genera una o più key per Pavo Tweak')
        .addStringOption(opt =>
          opt.setName('duration')
            .setDescription('Durata della licenza')
            .setRequired(true)
            .addChoices(
              { name: 'Lifetime (Permanente)', value: 'lifetime' },
              { name: '30 Giorni', value: '30d' },
              { name: '7 Giorni', value: '7d' },
              { name: '1 Giorno (Trial)', value: '1d' }
            )
        )
        .addIntegerOption(opt =>
          opt.setName('quantity').setDescription('Quante key generare (1-25)').setRequired(false).setMinValue(1).setMaxValue(25)
        )
        .addUserOption(opt =>
          opt.setName('user').setDescription('Utente Discord a cui inviare la key in DM (opzionale)').setRequired(false)
        )
        .addStringOption(opt =>
          opt.setName('notes').setDescription('Note cliente').setRequired(false)
        )
    )
    .addSubcommand(sub =>
      sub.setName('panel')
        .setDescription('Invia o aggiorna il panel Redeem Key nel canale dedicato')
    )
    .addSubcommand(sub =>
      sub.setName('list')
        .setDescription('Mostra tutte le key di Pavo Tweak')
        .addStringOption(opt =>
          opt.setName('status')
            .setDescription('Filtra per stato')
            .setRequired(false)
            .addChoices(
              { name: 'Tutte', value: 'ALL' },
              { name: 'Attive', value: 'ACTIVE' },
              { name: 'Bannate / Revocate', value: 'REVOKED' },
              { name: 'Scadute', value: 'EXPIRED' }
            )
        )
    )
    .addSubcommand(sub =>
      sub.setName('info')
        .setDescription('Controlla stato, Discord e HWID di una key')
        .addStringOption(opt => opt.setName('key').setDescription('Key').setRequired(true))
    )
    .addSubcommand(sub =>
      sub.setName('resethwid')
        .setDescription('Resetta l\'HWID legato a una key (cambio PC)')
        .addStringOption(opt => opt.setName('key').setDescription('Key').setRequired(true))
    )
    .addSubcommand(sub =>
      sub.setName('ban')
        .setDescription('Banna/revoca istantaneamente una key di Pavo Tweak')
        .addStringOption(opt => opt.setName('key').setDescription('Key').setRequired(true))
        .addStringOption(opt => opt.setName('reason').setDescription('Motivo').setRequired(false))
    )
    .addSubcommand(sub =>
      sub.setName('unban')
        .setDescription('Riattiva una key bannata')
        .addStringOption(opt => opt.setName('key').setDescription('Key').setRequired(true))
    )
    .addSubcommand(sub =>
      sub.setName('delete')
        .setDescription('Elimina definitivamente una key dal database')
        .addStringOption(opt => opt.setName('key').setDescription('Key').setRequired(true))
    ),

  async execute(interaction) {
    await interaction.deferReply({ flags: 64 });
    const sub = interaction.options.getSubcommand();

    if (sub === 'panel') {
      await sendOrUpdateRedeemPanel(interaction.client);
      return interaction.editReply({ content: `✅ Panel Redeem Key inviato/aggiornato in <#${REDEEM_CHANNEL_ID}>!` });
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
            .setDescription(`Here is your **Pavo Tweak** license key:\n\`\`\`\n${created[0].key}\n\`\`\`\nRedeem it in <#${REDEEM_CHANNEL_ID}> to get your customer role and unlock **Login with Discord**, or register directly in Pavo Tweak.`)
            .addFields({ name: 'Duration', value: duration.toUpperCase(), inline: true })
            .setTimestamp();
          await targetUser.send({ embeds: [dmEmbed] });
          dmStatus = `\nDM inviato a <@${targetUser.id}>.`;
        } catch {
          dmStatus = `\nImpossibile inviare DM a <@${targetUser.id}>.`;
        }
      }

      const embed = new EmbedBuilder()
        .setTitle(`Pavo Tweak — ${created.length} Key Generata/e`)
        .setColor(0x4ADE80)
        .setDescription(`\`\`\`\n${created.map(k => k.key).join('\n')}\n\`\`\`${dmStatus}`)
        .addFields(
          { name: 'Durata', value: duration.toUpperCase(), inline: true },
          { name: 'Redeem Panel', value: `<#${REDEEM_CHANNEL_ID}>`, inline: true }
        )
        .setTimestamp();

      return interaction.editReply({ embeds: [embed] });
    }

    if (sub === 'list') {
      const status = interaction.options.getString('status') || 'ALL';
      const all = await db.getAllKeys({ product: PRODUCT_NAME, status: status === 'ALL' ? undefined : status });
      if (all.length === 0) return interaction.editReply({ content: 'Nessuna key Pavo Tweak trovata.' });

      const lines = all.slice(0, 20).map(k => {
        const st = k.status === 'REVOKED' ? '🔴 BANNED' : k.status === 'EXPIRED' ? '🟠 EXPIRED' : (k.hwid ? '🟢 BOUND' : k.discordId ? '🟣 REDEEMED' : '⚪ UNUSED');
        const exp = k.expiresAt ? `<t:${Math.floor(new Date(k.expiresAt).getTime() / 1000)}:R>` : 'Lifetime';
        return `\`${k.key}\` · ${st} · ${exp}`;
      });

      const embed = new EmbedBuilder()
        .setTitle(`Pavo Tweak Keys (${all.length})`)
        .setColor(0x8B5CF6)
        .setDescription(lines.join('\n'))
        .setFooter({ text: all.length > 20 ? `Mostrate le ultime 20 di ${all.length}` : `Totale: ${all.length}` });
      return interaction.editReply({ embeds: [embed] });
    }

    if (sub === 'info') {
      const key = interaction.options.getString('key');
      const rec = await db.getKey(key);
      if (!rec) return interaction.editReply({ content: `Key \`${key}\` non trovata.` });

      const embed = new EmbedBuilder()
        .setTitle(`Info Key: ${rec.key}`)
        .setColor(rec.status === 'REVOKED' ? 0xEF4444 : 0x8B5CF6)
        .addFields(
          { name: 'Stato', value: rec.status, inline: true },
          { name: 'Durata', value: (rec.duration || 'lifetime').toUpperCase(), inline: true },
          { name: 'Account / Discord', value: rec.discordId ? `<@${rec.discordId}>` : (rec.boundUsername || '—'), inline: true },
          { name: 'HWID Legato', value: rec.hwid ? `\`${rec.hwid}\`` : 'Non ancora legato', inline: false },
          { name: 'Scadenza', value: rec.expiresAt ? `<t:${Math.floor(new Date(rec.expiresAt).getTime() / 1000)}:F>` : 'Lifetime', inline: true },
          { name: 'Note', value: rec.notes || '—', inline: false }
        );
      return interaction.editReply({ embeds: [embed] });
    }

    if (sub === 'resethwid') {
      const res = await db.resetKeyHwid(interaction.options.getString('key'));
      return interaction.editReply({ content: res.success ? `✅ HWID resettato per \`${res.license.key}\`.` : 'Key non trovata.' });
    }

    if (sub === 'ban') {
      const reason = interaction.options.getString('reason') || 'Banned by Admin';
      const res = await db.revokeKey(interaction.options.getString('key'), interaction.user.tag, reason);
      return interaction.editReply({ content: res.success ? `🚫 Key \`${res.license.key}\` bannata (${reason}).` : 'Key non trovata.' });
    }

    if (sub === 'unban') {
      const res = await db.unrevokeKey(interaction.options.getString('key'));
      return interaction.editReply({ content: res.success ? `✅ Key \`${res.license.key}\` riattivata.` : 'Key non trovata.' });
    }

    if (sub === 'delete') {
      const key = interaction.options.getString('key');
      const ok = await db.deleteKey(key);
      return interaction.editReply({ content: ok ? `🗑️ Key \`${key.toUpperCase()}\` eliminata.` : 'Key non trovata.' });
    }
  }
};
