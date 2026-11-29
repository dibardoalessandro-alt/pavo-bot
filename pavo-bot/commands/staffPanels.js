const {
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
const { btnEmojiKeywords } = require('../utils/buttonEmoji');

// Temporary in-memory session store for multi-step Confirm Purchase (30 min TTL)
const pendingPurchases = new Map();

function cleanExpiredPending() {
  const cutoff = Date.now() - 30 * 60 * 1000;
  for (const [k, v] of pendingPurchases.entries()) {
    if (v.createdAt < cutoff) pendingPurchases.delete(k);
  }
}

function getPurchaseButtonEmoji() {
  return btnEmojiKeywords(
    ['pavo_purchase', 'pavo_buy', 'purchase', 'money', 'cash', 'dollar', 'coin', 'cart', 'buy', 'verify', 'check'],
    '💸'
  );
}

function buildTicketConfirmPurchaseButton() {
  return new ButtonBuilder()
    .setCustomId('ticket_confirm_purchase')
    .setLabel('Confirm Purchase')
    .setEmoji(getPurchaseButtonEmoji())
    .setStyle(ButtonStyle.Success);
}

// Staff role resolver (uses allStaffRoles so even vouch-only staff roles are recognized as staff here)
function getStaffRoleName(member, config) {
  if (!member || !member.roles || !member.roles.cache) return null;
  const rolesMap = config.allStaffRoles || config.staffRoles || {};
  for (const roleName of (config.staffHierarchy || Object.keys(rolesMap))) {
    const roleId = rolesMap[roleName];
    if (roleId && member.roles.cache.has(roleId)) {
      return roleName;
    }
  }
  if (member.permissions?.has(PermissionFlagsBits.Administrator)) {
    return 'Admin';
  }
  return null;
}

function isAnyStaff(member, config) {
  return getStaffRoleName(member, config) !== null;
}

// ==========================================
// 1. SEND / ENSURE STAFF INFO PANEL (Channel 1575291641411932300)
// ==========================================
async function sendOrUpdateStaffInfoPanel(client, config) {
  const channelId = config.staffInfoPanelChannelId || '1575291641411932300';
  const channel = await client.channels.fetch(channelId).catch(() => null);
  if (!channel || !channel.isTextBased()) {
    console.warn(`⚠️ [STAFF PANELS] Staff info channel ${channelId} not found.`);
    return;
  }

  const embed = new EmbedBuilder()
    .setTitle('📊 Pavo Staff — Check Info')
    .setDescription(
      `Welcome to the Staff Statistics Panel!\n\n` +
      `Click the **Check Info** button below to privately view your full staff statistics:\n` +
      `• 💬 **Messages Sent** across the server\n` +
      `• ✋ **Tickets Claimed** & 🔒 **Tickets Closed**\n` +
      `• 🎟️ **Total Tickets Handled**\n` +
      `• 💰 **Confirmed Sales** (Money, Guns & recent history)`
    )
    .setColor(config.embedColor || '#4f46e5')
    .setThumbnail(channel.guild?.iconURL({ dynamic: true }) || null)
    .setFooter({ text: `${config.embedFooterText || 'Pavo Tweak'} • Staff Info Panel` })
    .setTimestamp();

  const row = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId('staffpanel_check_info')
      .setLabel('Check Info')
      .setEmoji('📊')
      .setStyle(ButtonStyle.Primary)
  );

  try {
    const messages = await channel.messages.fetch({ limit: 30 });
    const existing = messages.find(
      m => m.author.id === client.user.id &&
        (m.components || []).some(r => JSON.stringify(r.toJSON()).includes('staffpanel_check_info'))
    );

    if (existing) {
      await existing.edit({ embeds: [embed], components: [row] }).catch(() => {});
      console.log(`✅ [STAFF PANELS] Updated Check Info panel in #${channel.name}`);
      return;
    }

    await channel.send({ embeds: [embed], components: [row] });
    console.log(`🆕 [STAFF PANELS] Created Check Info panel in #${channel.name}`);
  } catch (err) {
    console.error('❌ [STAFF PANELS] Failed to setup Check Info panel:', err);
  }
}

// ==========================================
// 2. SEND / ENSURE CONFIRM PURCHASE PANEL (Channel 1575292386085441556)
// ==========================================
async function sendOrUpdateConfirmPurchasePanel(client, config) {
  const channelId = config.confirmPurchasePanelChannelId || '1575292386085441556';
  const channel = await client.channels.fetch(channelId).catch(() => null);
  if (!channel || !channel.isTextBased()) {
    console.warn(`⚠️ [STAFF PANELS] Confirm Purchase channel ${channelId} not found.`);
    return;
  }

  if (channel.guild?.emojis?.fetch) {
    await channel.guild.emojis.fetch().catch(() => {});
  }

  const embed = new EmbedBuilder()
    .setTitle('💰 Pavo Staff — Confirm Purchase')
    .setDescription(
      `Use this panel (or the **Confirm Purchase** button inside any ticket) to log completed customer purchases.\n\n` +
      `**How it works:**\n` +
      `1️⃣ Enter **which product** you sold and the **customer's name**\n` +
      `2️⃣ Choose **Money** or **Guns**\n` +
      `3️⃣ Enter **how much** (and **which gun** if paid with guns)\n\n` +
      `Every confirmed sale is logged right here and saved permanently to your **Check Info** profile.`
    )
    .setColor('#22c55e')
    .setThumbnail(channel.guild?.iconURL({ dynamic: true }) || null)
    .setFooter({ text: `${config.embedFooterText || 'Pavo Tweak'} • Sales Registry` })
    .setTimestamp();

  const row = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId('staffpanel_confirm_purchase')
      .setLabel('Confirm Purchase')
      .setEmoji(getPurchaseButtonEmoji())
      .setStyle(ButtonStyle.Success)
  );

  try {
    const messages = await channel.messages.fetch({ limit: 30 });
    const existing = messages.find(
      m => m.author.id === client.user.id &&
        (m.components || []).some(r => JSON.stringify(r.toJSON()).includes('staffpanel_confirm_purchase'))
    );

    if (existing) {
      await existing.edit({ embeds: [embed], components: [row] }).catch(() => {});
      console.log(`✅ [STAFF PANELS] Updated Confirm Purchase panel in #${channel.name}`);
      return;
    }

    await channel.send({ embeds: [embed], components: [row] });
    console.log(`🆕 [STAFF PANELS] Created Confirm Purchase panel in #${channel.name}`);
  } catch (err) {
    console.error('❌ [STAFF PANELS] Failed to setup Confirm Purchase panel:', err);
  }
}

// ==========================================
// OPEN STEP 1 MODAL (From any Ticket OR Confirm Purchase Panel)
// ==========================================
async function openConfirmPurchaseStep1(interaction, config) {
  if (!isAnyStaff(interaction.member, config)) {
    return interaction.reply({
      content: '❌ Only staff members can confirm purchases.',
      ephemeral: true
    });
  }

  let prefillCustomer = '';
  let prefillProduct = '';
  try {
    const ticket = await db.getTicket(interaction.channelId);
    if (ticket) {
      if (ticket.creator_username && ticket.creator_username !== 'Unknown') {
        prefillCustomer = `${ticket.creator_username} (${ticket.creator_id})`;
      } else if (ticket.creator_id && /^\d+$/.test(String(ticket.creator_id))) {
        prefillCustomer = String(ticket.creator_id);
      }
      if (ticket.product && !ticket.product.toLowerCase().includes('support') && !ticket.product.toLowerCase().includes('application')) {
        prefillProduct = ticket.product;
      }
    } else if (interaction.channel?.topic) {
      const m = interaction.channel.topic.match(/(?:Creator|Applicant):\s*([^\n(|]+?)\s*\((\d{15,22})\)/i);
      if (m) {
        prefillCustomer = `${m[1].trim()} (${m[2]})`;
      }
    }
  } catch (_) {}

  const modal = new ModalBuilder()
    .setCustomId('staffpanel_cp_step1')
    .setTitle('Confirm Purchase — Product & Buyer');

  const productInput = new TextInputBuilder()
    .setCustomId('product_sold')
    .setLabel('Which product did you sell?')
    .setStyle(TextInputStyle.Short)
    .setPlaceholder("e.g. Pavo's Hub Key 30d, Orbs PC, Custom Bot")
    .setRequired(true)
    .setMaxLength(100);

  if (prefillProduct) {
    productInput.setValue(prefillProduct.slice(0, 100));
  }

  const customerInput = new TextInputBuilder()
    .setCustomId('customer_name')
    .setLabel('Customer Name (Required)')
    .setStyle(TextInputStyle.Short)
    .setPlaceholder('Enter buyer username or Discord ID')
    .setRequired(true)
    .setMaxLength(100);

  if (prefillCustomer) {
    customerInput.setValue(prefillCustomer.slice(0, 100));
  }

  modal.addComponents(
    new ActionRowBuilder().addComponents(productInput),
    new ActionRowBuilder().addComponents(customerInput)
  );

  return interaction.showModal(modal);
}

// ==========================================
// 3. BUTTON HANDLER (staffpanel_* & ticket_confirm_purchase)
// ==========================================
async function handleButton(interaction, config) {
  const customId = interaction.customId;
  const member = interaction.member;

  if (!isAnyStaff(member, config)) {
    return interaction.reply({
      content: '❌ Only staff members can use this action.',
      ephemeral: true
    });
  }

  // CHECK INFO BUTTON
  if (customId === 'staffpanel_check_info') {
    await interaction.deferReply({ ephemeral: true });

    const user = interaction.user;
    const roleName = getStaffRoleName(member, config) || 'Staff';

    await db.ensureStaffExists(user.id, user.username);
    const dbInfo = await db.getStaffInfo(user.id);
    const allSales = await getAllUserSales(user.id);

    let totalMoney = 0;
    let totalGunsCount = 0;
    for (const s of allSales) {
      const pm = String(s.payment_method || '');
      const upper = pm.toUpperCase();
      if (upper.startsWith('GUNS') || upper.startsWith('RPG') || upper.startsWith('ANACONDA')) {
        const m = pm.match(/(\d+(?:[.,]\d+)?)/);
        totalGunsCount += m ? parseFloat(m[1].replace(',', '.')) : 1;
      } else {
        totalMoney += Number(s.price || 0);
      }
    }

    const lastActiveText = dbInfo?.last_active_at
      ? `<t:${Math.floor(new Date(dbInfo.last_active_at).getTime() / 1000)}:R>`
      : 'N/A';

    const recentLines = allSales.slice(0, 5).map(s => {
      const ts = Math.floor(new Date(s.date).getTime() / 1000);
      return `• **${s.product}** — \`${s.payment_method}\` (<t:${ts}:R>)`;
    }).join('\n');

    const infoEmbed = new EmbedBuilder()
      .setTitle(`📊 Staff Info — ${user.username}`)
      .setColor(config.embedColor || '#4f46e5')
      .setThumbnail(user.displayAvatarURL({ dynamic: true }))
      .addFields(
        { name: '🛡️ Staff Role', value: `**${roleName}**`, inline: true },
        { name: '📅 Joined Staff', value: dbInfo?.join_date || 'N/A', inline: true },
        { name: '🕒 Last Active', value: lastActiveText, inline: true },
        { name: '💬 Messages Sent', value: `\`${dbInfo?.messages_sent || 0}\``, inline: true },
        { name: '✋ Tickets Claimed', value: `\`${dbInfo?.tickets_claimed || 0}\``, inline: true },
        { name: '🔒 Tickets Closed', value: `\`${dbInfo?.tickets_closed || 0}\``, inline: true },
        { name: '🎟️ Tickets Handled', value: `\`${dbInfo?.tickets_handled || 0}\``, inline: true },
        { name: '💰 Total Sales', value: `\`${Math.max(dbInfo?.sales_count || 0, allSales.length)}\``, inline: true },
        { name: '💵 Total Money', value: `**$${totalMoney.toFixed(2)}**`, inline: true },
        { name: '🔫 Total Guns Received', value: `\`${totalGunsCount}\``, inline: true }
      )
      .setFooter({ text: 'Pavo Staff Registry • Persistent DB' })
      .setTimestamp();

    if (recentLines) {
      infoEmbed.addFields({ name: '🧾 Recent Sales (Last 5)', value: recentLines, inline: false });
    }

    return interaction.editReply({ embeds: [infoEmbed] });
  }

  // CONFIRM PURCHASE ENTRY -> Step 1 Modal
  if (customId === 'staffpanel_confirm_purchase' || customId === 'ticket_confirm_purchase') {
    return openConfirmPurchaseStep1(interaction, config);
  }

  // STEP 2 BUTTONS -> Money or Guns
  if (customId.startsWith('staffpanel_paytype:')) {
    const [, payType, token] = customId.split(':');
    cleanExpiredPending();
    const state = pendingPurchases.get(token);
    if (!state || state.staffId !== interaction.user.id) {
      return interaction.reply({
        content: '⏳ This purchase session expired. Please click **Confirm Purchase** again.',
        ephemeral: true
      });
    }

    if (payType === 'money') {
      const modal = new ModalBuilder()
        .setCustomId(`staffpanel_cp_step2:money:${token}`)
        .setTitle('Confirm Purchase — Money');

      modal.addComponents(
        new ActionRowBuilder().addComponents(
          new TextInputBuilder()
            .setCustomId('money_amount')
            .setLabel('How much money did they pay?')
            .setStyle(TextInputStyle.Short)
            .setPlaceholder('e.g. 15 or 15.00')
            .setRequired(true)
            .setMaxLength(40)
        )
      );
      return interaction.showModal(modal);
    }

    if (payType === 'guns') {
      const modal = new ModalBuilder()
        .setCustomId(`staffpanel_cp_step2:guns:${token}`)
        .setTitle('Confirm Purchase — Guns');

      modal.addComponents(
        new ActionRowBuilder().addComponents(
          new TextInputBuilder()
            .setCustomId('gun_name')
            .setLabel('Which gun(s)?')
            .setStyle(TextInputStyle.Short)
            .setPlaceholder('e.g. RPG, Anaconda, Draco')
            .setRequired(true)
            .setMaxLength(80)
        ),
        new ActionRowBuilder().addComponents(
          new TextInputBuilder()
            .setCustomId('gun_quantity')
            .setLabel('How many guns?')
            .setStyle(TextInputStyle.Short)
            .setPlaceholder('e.g. 3')
            .setRequired(true)
            .setMaxLength(30)
        )
      );
      return interaction.showModal(modal);
    }
  }
}

// ==========================================
// 4. SELECT MENU HANDLER (legacy guard)
// ==========================================
async function handleSelectMenu(interaction, config) {
  return interaction.reply({
    content: 'ℹ️ Please click **Confirm Purchase** again to use the updated quick flow.',
    ephemeral: true
  });
}

// ==========================================
// 5. MODAL SUBMIT HANDLER
// ==========================================
async function handleModal(interaction, config) {
  const customId = interaction.customId;

  if (!isAnyStaff(interaction.member, config)) {
    return interaction.reply({ content: '❌ Only staff members can log sales.', ephemeral: true });
  }

  // STEP 1 MODAL SUBMITTED -> Show Money or Guns buttons
  if (customId === 'staffpanel_cp_step1') {
    const product = interaction.fields.getTextInputValue('product_sold').trim();
    const customerRaw = interaction.fields.getTextInputValue('customer_name').trim();

    if (!product || !customerRaw) {
      return interaction.reply({
        content: '❌ Both **Product** and **Customer Name** are required.',
        ephemeral: true
      });
    }

    cleanExpiredPending();
    const token = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
    pendingPurchases.set(token, {
      staffId: interaction.user.id,
      product,
      customerRaw,
      channelId: interaction.channelId,
      createdAt: Date.now()
    });

    const row = new ActionRowBuilder().addComponents(
      new ButtonBuilder()
        .setCustomId(`staffpanel_paytype:money:${token}`)
        .setLabel('Money')
        .setEmoji('💵')
        .setStyle(ButtonStyle.Success),
      new ButtonBuilder()
        .setCustomId(`staffpanel_paytype:guns:${token}`)
        .setLabel('Guns')
        .setEmoji('🔫')
        .setStyle(ButtonStyle.Primary)
    );

    return interaction.reply({
      content:
        `🛒 **Confirm Purchase — Select Payment Type**\n` +
        `• **Product:** ${product}\n` +
        `• **Customer:** ${customerRaw}\n\n` +
        `Did the customer pay with **Money** or **Guns**?`,
      components: [row],
      ephemeral: true
    });
  }

  // STEP 2 MODAL SUBMITTED -> Finalize & Log to Confirm Purchase channel
  if (customId.startsWith('staffpanel_cp_step2:')) {
    await interaction.deferReply({ ephemeral: true });

    try {
      const [, payType, token] = customId.split(':');
      const state = pendingPurchases.get(token);
      if (!state || state.staffId !== interaction.user.id) {
        return interaction.editReply({ content: '⏳ This purchase session expired. Please click **Confirm Purchase** again.' });
      }
      pendingPurchases.delete(token);

      let recordedPrice = 0;
      let paymentDisplay = '';

      if (payType === 'money') {
        const rawMoney = interaction.fields.getTextInputValue('money_amount').trim();
        const numMatch = rawMoney.replace(',', '.').match(/\d+(?:\.\d+)?/);
        const val = numMatch ? parseFloat(numMatch[0]) : NaN;
        if (!numMatch || isNaN(val) || val <= 0) {
          return interaction.editReply({ content: '❌ Please enter a valid money amount (e.g. `15` or `15.50`).' });
        }
        recordedPrice = val;
        paymentDisplay = `Money ($${val.toFixed(2)})`;
      } else {
        const gunName = interaction.fields.getTextInputValue('gun_name').trim();
        const rawQty = interaction.fields.getTextInputValue('gun_quantity').trim();
        const qtyMatch = rawQty.replace(',', '.').match(/\d+(?:\.\d+)?/);
        const qty = qtyMatch ? parseFloat(qtyMatch[0]) : NaN;
        if (!gunName || !qtyMatch || isNaN(qty) || qty <= 0) {
          return interaction.editReply({ content: '❌ Please enter both **which gun** and a valid **quantity** (e.g. `3`).' });
        }
        recordedPrice = 0;
        paymentDisplay = `Guns (${qty}x ${gunName})`;
      }

      // Resolve Customer Name + optional Discord ID
      let customerId = 'Unknown';
      let customerUsername = state.customerRaw;
      const idMatch = state.customerRaw.match(/(\d{15,22})/);
      if (idMatch) {
        customerId = idMatch[1];
        const fetchedUser = await interaction.client.users.fetch(customerId).catch(() => null);
        const strippedName = state.customerRaw
          .replace(/<@!?\d+>/g, '')
          .replace(/\(\d{15,22}\)/g, '')
          .replace(/\b\d{15,22}\b/g, '')
          .trim();
        customerUsername = strippedName || (fetchedUser ? fetchedUser.username : customerId);
      }

      const staffRole = getStaffRoleName(interaction.member, config) || 'Senior Supporter';
      const percentage = await db.getRoleCommissionPercentage(staffRole, config.defaultCommissionPercentages || {});
      const commission = recordedPrice > 0 ? parseFloat(((recordedPrice * percentage) / 100).toFixed(2)) : 0;

      const sale = await db.recordSale(
        customerId,
        customerUsername,
        interaction.user.id,
        interaction.user.username,
        state.product,
        recordedPrice,
        paymentDisplay,
        state.channelId,
        commission
      );

      const customerDisplay = customerId !== 'Unknown'
        ? `<@${customerId}> (**${customerUsername}**)`
        : `**${customerUsername}**`;

      const confirmChannelId = config.confirmPurchasePanelChannelId || '1575292386085441556';
      const fields = [
        { name: '🛡️ Staff', value: `<@${interaction.user.id}> (${interaction.user.username})`, inline: true },
        { name: '👤 Customer', value: customerDisplay, inline: true },
        { name: '📦 Product', value: `**${state.product}**`, inline: true },
        { name: '💳 Payment', value: `**${paymentDisplay}**`, inline: true },
        { name: '🆔 Sale ID', value: `\`#${sale.sale_id}\``, inline: true }
      ];

      if (state.channelId && state.channelId !== confirmChannelId) {
        fields.push({ name: '🎟️ Ticket', value: `<#${state.channelId}>`, inline: true });
      }

      const confirmEmbed = new EmbedBuilder()
        .setTitle('✅ Purchase Confirmed')
        .setColor('#22c55e')
        .addFields(...fields)
        .setFooter({ text: 'Pavo Sales Registry • Persistent DB' })
        .setTimestamp();

      const confirmChannel = interaction.guild?.channels.cache.get(confirmChannelId) ||
        await interaction.client.channels.fetch(confirmChannelId).catch(() => null);
      if (confirmChannel && confirmChannel.isTextBased()) {
        await confirmChannel.send({ embeds: [confirmEmbed] }).catch(() => {});
      }

      const logChannelId = config.staffLogChannelId || config.ticketLogChannelId;
      if (logChannelId && logChannelId !== confirmChannelId) {
        const logChannel = interaction.guild?.channels.cache.get(logChannelId) ||
          await interaction.client.channels.fetch(logChannelId).catch(() => null);
        if (logChannel && logChannel.isTextBased()) {
          await logChannel.send({ embeds: [confirmEmbed] }).catch(() => {});
        }
      }

      return interaction.editReply({
        content: `✅ Sale **#${sale.sale_id}** confirmed and logged in <#${confirmChannelId}>! (**${state.product}** — **${paymentDisplay}**)`,
        embeds: [confirmEmbed]
      });
    } catch (err) {
      console.error('❌ [STAFF PANELS] Error recording purchase:', err);
      return interaction.editReply({ content: `❌ Failed to save purchase: ${err.message}` });
    }
  }
}

async function getAllUserSales(staffId) {
  if (typeof db.getAllSalesByUser === 'function') {
    return db.getAllSalesByUser(staffId);
  }
  const res = await db.getSalesByUser(staffId);
  return res.recent || [];
}

module.exports = {
  sendOrUpdateStaffInfoPanel,
  sendOrUpdateConfirmPurchasePanel,
  openConfirmPurchaseStep1,
  buildTicketConfirmPurchaseButton,
  getPurchaseButtonEmoji,
  handleButton,
  handleSelectMenu,
  handleModal,
  isAnyStaff
};
