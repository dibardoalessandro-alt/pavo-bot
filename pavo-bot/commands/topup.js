const crypto = require('crypto');
const {
  SlashCommandBuilder,
  EmbedBuilder,
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  UserSelectMenuBuilder,
  StringSelectMenuBuilder,
  ModalBuilder,
  TextInputBuilder,
  TextInputStyle,
} = require('discord.js');
const weaponWallet = require('../services/weaponWallet');
const { textEmoji } = require('../utils/buttonEmoji');

const DEFAULT_BALANCE_MANAGER_ROLES = ['1587282761683837028'];
const PANEL_TTL_MS = 5 * 60 * 1000;
const pendingPanels = new Map(); // panelId -> { staffId, action: 'add'|'remove', targetId, weapon, createdAt }

function prunePanels() {
  const now = Date.now();
  for (const [id, p] of pendingPanels.entries()) {
    if (now - p.createdAt > PANEL_TTL_MS) pendingPanels.delete(id);
  }
}

function isAuthorizedForTopup(source, config) {
  const guild = source?.guild;
  const user = source?.user || source?.author;
  const userId = user?.id;
  if (!userId) return false;
  if (guild && String(guild.ownerId) === String(userId)) return true;

  const envIds = String(process.env.STORE_OWNER_DISCORD_IDS || '')
    .split(',')
    .map(s => s.trim())
    .filter(Boolean);
  if (envIds.includes(String(userId))) return true;

  const member = source?.member;
  if (!member || !member.roles || !member.roles.cache) return false;

  const customRoleIds = Array.isArray(config?.balanceManagerRoleIds)
    ? config.balanceManagerRoleIds
    : [];
  for (const roleId of [...DEFAULT_BALANCE_MANAGER_ROLES, ...customRoleIds]) {
    if (roleId && member.roles.cache.has(String(roleId))) return true;
  }

  const allowedRoles = ['Pavo', 'Founder', 'Management', 'COO'];
  for (const roleName of allowedRoles) {
    const roleId = config?.staffRoles?.[roleName] || config?.allStaffRoles?.[roleName];
    if (roleId && member.roles.cache.has(roleId)) return true;
  }
  return false;
}

function getWeaponEmojis() {
  return {
    anaconda: textEmoji('pavo_anaconda', '🔫'),
    rpg: textEmoji('pavo_rpg', '🚀'),
    mp5: textEmoji('pavo_mp5', '🔫'),
    remi: textEmoji('pavo_remi', '🔫'),
  };
}

function formatWeaponLabel(weapon) {
  const em = getWeaponEmojis();
  const map = {
    anaconda: `${em.anaconda} Anaconda`,
    rpg: `${em.rpg} RPG`,
    mp5: `${em.mp5} MP5`,
    remi: `${em.remi} Remington`,
  };
  return map[weapon] || weapon;
}

function buildBalanceEmbed(target, bal, config) {
  const em = getWeaponEmojis();
  return new EmbedBuilder()
    .setTitle('🎰 Pavo Service — Website Weapon Balance')
    .setColor(config?.embedColor || '#7c3aed')
    .addFields(
      { name: '👤 User', value: `<@${target.id}> (${target.username || target.tag || target.id})`, inline: false },
      { name: `${em.anaconda} Anacondas`, value: `**${bal.anaconda}**`, inline: true },
      { name: `${em.rpg} RPGs`, value: `**${bal.rpg}**`, inline: true },
      { name: `${em.mp5} MP5s`, value: `**${bal.mp5}**`, inline: true },
      { name: `${em.remi} Remingtons`, value: `**${bal.remi}**`, inline: true }
    )
    .setFooter({ text: 'Pavo Service • pavoservice.xyz' })
    .setTimestamp();
}

function buildMutationEmbed(action, target, weapon, amount, updated, staffUserId) {
  const em = getWeaponEmojis();
  const wLabel = formatWeaponLabel(weapon);
  const isAdd = action === 'add';
  return new EmbedBuilder()
    .setTitle(isAdd ? '✅ Website Top-Up Credited' : '📤 Website Balance Deducted')
    .setDescription(
      isAdd
        ? `<@${target.id}> has received **+${amount}x ${wLabel}** on **pavoservice.xyz**!\nLog in with Discord on **https://pavoservice.xyz/** to play **Pavo Tower** & **Pavo Cross**.`
        : `Removed **-${amount}x ${wLabel}** from <@${target.id}>'s website balance.`
    )
    .setColor(isAdd ? '#10b981' : '#f59e0b')
    .addFields(
      { name: `${em.anaconda} Anacondas`, value: `**${updated.anaconda}**`, inline: true },
      { name: `${em.rpg} RPGs`, value: `**${updated.rpg}**`, inline: true },
      { name: `${em.mp5} MP5s`, value: `**${updated.mp5}**`, inline: true },
      { name: `${em.remi} Remingtons`, value: `**${updated.remi}**`, inline: true },
      { name: '👮 Staff', value: `<@${staffUserId}>`, inline: true }
    )
    .setFooter({ text: 'Pavo Service • Website Weapon Wallet' })
    .setTimestamp();
}

function buildInteractivePanelPayload(panelId, panel) {
  const isAdd = panel.action === 'add';
  const cmdName = isAdd ? ',addbalance' : ',removebalance';

  const embed = new EmbedBuilder()
    .setTitle(isAdd ? '➕ Add Website Balance' : '➖ Remove Website Balance')
    .setColor(isAdd ? '#10b981' : '#ef4444')
    .setDescription(
      `Select a user and weapon below, then click **Enter Amount**.\n` +
      `Quick shortcut: \`${cmdName} @user <anaconda|rpg|mp5|remi> <amount>\``
    )
    .addFields(
      { name: '👤 Target User', value: panel.targetId ? `<@${panel.targetId}>` : '*Not selected*', inline: true },
      { name: '🔫 Weapon', value: panel.weapon ? formatWeaponLabel(panel.weapon) : '*Not selected*', inline: true },
      { name: '👮 Staff', value: `<@${panel.staffId}>`, inline: true }
    )
    .setFooter({ text: 'Pavo Service • Website Weapon Wallet • Expires in 5 minutes' });

  const userRow = new ActionRowBuilder().addComponents(
    new UserSelectMenuBuilder()
      .setCustomId(`topup_sel_user:${panelId}`)
      .setPlaceholder('Select Discord user...')
      .setMinValues(1)
      .setMaxValues(1)
  );

  const weaponRow = new ActionRowBuilder().addComponents(
    new StringSelectMenuBuilder()
      .setCustomId(`topup_sel_weapon:${panelId}`)
      .setPlaceholder('Select weapon...')
      .addOptions([
        { label: 'Anaconda', value: 'anaconda', default: panel.weapon === 'anaconda' },
        { label: 'RPG', value: 'rpg', default: panel.weapon === 'rpg' },
        { label: 'MP5', value: 'mp5', default: panel.weapon === 'mp5' },
        { label: 'Remington (Remi)', value: 'remi', default: panel.weapon === 'remi' },
      ])
  );

  const btnRow = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId(`topup_amount:${panelId}`)
      .setLabel(isAdd ? 'Enter Amount & Add' : 'Enter Amount & Remove')
      .setStyle(isAdd ? ButtonStyle.Success : ButtonStyle.Danger)
      .setDisabled(!panel.targetId || !panel.weapon),
    new ButtonBuilder()
      .setCustomId(`topup_check:${panelId}`)
      .setLabel('Check Balance')
      .setStyle(ButtonStyle.Primary)
      .setDisabled(!panel.targetId),
    new ButtonBuilder()
      .setCustomId(`topup_cancel:${panelId}`)
      .setLabel('Cancel')
      .setStyle(ButtonStyle.Secondary)
  );

  return { embeds: [embed], components: [userRow, weaponRow, btnRow] };
}

async function resolveTargetUser(message, tokens) {
  let targetUser = null;
  const remaining = [];

  for (const tok of tokens) {
    if (!targetUser) {
      const mentionMatch = tok.match(/^<@!?(\d{15,22})>$/);
      if (mentionMatch) {
        targetUser = await message.client.users.fetch(mentionMatch[1]).catch(() => null);
        continue;
      }
      if (/^\d{15,22}$/.test(tok)) {
        targetUser = await message.client.users.fetch(tok).catch(() => null);
        if (targetUser) continue;
      }
    }
    remaining.push(tok);
  }

  if (!targetUser && message.reference?.messageId) {
    const refMsg = await message.channel.messages.fetch(message.reference.messageId).catch(() => null);
    if (refMsg && refMsg.author && !refMsg.author.bot) {
      targetUser = refMsg.author;
    }
  }

  return { targetUser, remaining };
}

module.exports = {
  isAuthorizedForTopup,

  data: new SlashCommandBuilder()
    .setName('topup')
    .setDescription('Manage website weapon balances (Anaconda, RPG, MP5, Remington) for Pavo Gambling')
    .addSubcommand(sub =>
      sub.setName('add')
        .setDescription('Add weapons to a user website balance after collecting in-game')
        .addUserOption(opt => opt.setName('user').setDescription('Discord user to credit').setRequired(true))
        .addStringOption(opt =>
          opt.setName('weapon')
            .setDescription('Weapon type')
            .setRequired(true)
            .addChoices(
              { name: 'Anaconda', value: 'anaconda' },
              { name: 'RPG', value: 'rpg' },
              { name: 'MP5', value: 'mp5' },
              { name: 'Remington (Remi)', value: 'remi' }
            )
        )
        .addIntegerOption(opt =>
          opt.setName('amount')
            .setDescription('Quantity to add')
            .setRequired(true)
            .setMinValue(1)
            .setMaxValue(10000)
        )
    )
    .addSubcommand(sub =>
      sub.setName('remove')
        .setDescription('Remove weapons from a user website balance (e.g. after withdrawal)')
        .addUserOption(opt => opt.setName('user').setDescription('Discord user to deduct from').setRequired(true))
        .addStringOption(opt =>
          opt.setName('weapon')
            .setDescription('Weapon type')
            .setRequired(true)
            .addChoices(
              { name: 'Anaconda', value: 'anaconda' },
              { name: 'RPG', value: 'rpg' },
              { name: 'MP5', value: 'mp5' },
              { name: 'Remington (Remi)', value: 'remi' }
            )
        )
        .addIntegerOption(opt =>
          opt.setName('amount')
            .setDescription('Quantity to remove')
            .setRequired(true)
            .setMinValue(1)
            .setMaxValue(10000)
        )
    )
    .addSubcommand(sub =>
      sub.setName('balance')
        .setDescription('Check a user website weapon balance')
        .addUserOption(opt => opt.setName('user').setDescription('Discord user (defaults to yourself)').setRequired(false))
    ),

  async execute(interaction, config) {
    const sub = interaction.options.getSubcommand();

    if (sub === 'balance') {
      const target = interaction.options.getUser('user') || interaction.user;
      if (target.id !== interaction.user.id && !isAuthorizedForTopup(interaction, config)) {
        return interaction.reply({ content: '❌ Only authorized staff can view another user\'s balance.', ephemeral: true });
      }
      const bal = await weaponWallet.getBalance(target.id);
      const emb = buildBalanceEmbed(target, bal, config);
      return interaction.reply({ embeds: [emb], ephemeral: target.id === interaction.user.id });
    }

    if (!isAuthorizedForTopup(interaction, config)) {
      return interaction.reply({ content: '❌ Permission denied. Only authorized balance staff / Management can top up or remove weapon balances.', ephemeral: true });
    }

    const target = interaction.options.getUser('user', true);
    const weapon = interaction.options.getString('weapon', true);
    const amount = interaction.options.getInteger('amount', true);
    const delta = sub === 'add' ? amount : -amount;

    try {
      const updated = await weaponWallet.adjustBalance(target.id, weapon, delta);
      const emb = buildMutationEmbed(sub, target, weapon, amount, updated, interaction.user.id);
      return interaction.reply({ embeds: [emb] });
    } catch (err) {
      return interaction.reply({ content: `❌ ${err.message}`, ephemeral: true });
    }
  },

  async handleChatMessage(message, config) {
    if (!message.guild || message.author.bot) return false;
    const raw = (message.content || '').trim();
    if (!raw.startsWith(',')) return false;

    const parts = raw.split(/\s+/);
    const cmd = parts[0].toLowerCase();
    const args = parts.slice(1);

    const isBalanceCmd = cmd === ',balance' || cmd === ',bal';
    const isAddCmd = cmd === ',addbalance' || cmd === ',addbal';
    const isRemoveCmd = cmd === ',removebalance' || cmd === ',removebal' || cmd === ',rembalance' || cmd === ',rembal';

    if (!isBalanceCmd && !isAddCmd && !isRemoveCmd) return false;

    // 1. ,balance [@user | userId]
    if (isBalanceCmd) {
      const { targetUser } = await resolveTargetUser(message, args);
      const target = targetUser || message.author;
      if (target.id !== message.author.id && !isAuthorizedForTopup(message, config)) {
        await message.reply('❌ Only authorized staff can view another user\'s balance.');
        return true;
      }
      const bal = await weaponWallet.getBalance(target.id);
      const emb = buildBalanceEmbed(target, bal, config);
      await message.reply({ embeds: [emb] });
      return true;
    }

    // 2. ,addbalance / ,removebalance
    if (!isAuthorizedForTopup(message, config)) {
      await message.reply('❌ Permission denied. You do not have permission to manage website balances.');
      return true;
    }

    const action = isAddCmd ? 'add' : 'remove';
    const { targetUser, remaining } = await resolveTargetUser(message, args);

    let weapon = null;
    let amount = null;
    for (const tok of remaining) {
      if (!weapon) {
        const w = weaponWallet.normalizeWeapon(tok);
        if (w) {
          weapon = w;
          continue;
        }
      }
      if (amount === null && /^\d{1,5}$/.test(tok)) {
        const n = parseInt(tok, 10);
        if (Number.isInteger(n) && n >= 1 && n <= 10000) {
          amount = n;
          continue;
        }
      }
    }

    // Instant execution when user + weapon + amount are all provided in chat
    if (targetUser && weapon && amount) {
      try {
        const delta = action === 'add' ? amount : -amount;
        const updated = await weaponWallet.adjustBalance(targetUser.id, weapon, delta);
        const emb = buildMutationEmbed(action, targetUser, weapon, amount, updated, message.author.id);
        await message.reply({ embeds: [emb] });
      } catch (err) {
        await message.reply(`❌ ${err.message}`);
      }
      return true;
    }

    // Interactive setup panel when invoked as ",addbalance" or ",removebalance" (or with partial args)
    prunePanels();
    const panelId = crypto.randomBytes(4).toString('hex');
    const panel = {
      staffId: message.author.id,
      action,
      targetId: targetUser ? targetUser.id : null,
      weapon: weapon || null,
      createdAt: Date.now(),
    };
    pendingPanels.set(panelId, panel);

    await message.reply(buildInteractivePanelPayload(panelId, panel));
    return true;
  },

  async handleUserSelect(interaction, config) {
    prunePanels();
    const [action, panelId] = interaction.customId.split(':');
    if (action !== 'topup_sel_user') return;

    const panel = pendingPanels.get(panelId);
    if (!panel) {
      return interaction.reply({ content: 'This balance menu expired. Type `,addbalance` or `,removebalance` again.', ephemeral: true });
    }
    if (interaction.user.id !== panel.staffId || !isAuthorizedForTopup(interaction, config)) {
      return interaction.reply({ content: '❌ Only the authorized staff member who opened this menu can use it.', ephemeral: true });
    }

    panel.targetId = interaction.values[0];
    return interaction.update(buildInteractivePanelPayload(panelId, panel));
  },

  async handleStringSelect(interaction, config) {
    prunePanels();
    const [action, panelId] = interaction.customId.split(':');
    if (action !== 'topup_sel_weapon') return;

    const panel = pendingPanels.get(panelId);
    if (!panel) {
      return interaction.reply({ content: 'This balance menu expired. Type `,addbalance` or `,removebalance` again.', ephemeral: true });
    }
    if (interaction.user.id !== panel.staffId || !isAuthorizedForTopup(interaction, config)) {
      return interaction.reply({ content: '❌ Only the authorized staff member who opened this menu can use it.', ephemeral: true });
    }

    panel.weapon = weaponWallet.normalizeWeapon(interaction.values[0]);
    return interaction.update(buildInteractivePanelPayload(panelId, panel));
  },

  async handleButton(interaction, config) {
    prunePanels();
    const [action, panelId] = interaction.customId.split(':');

    const panel = pendingPanels.get(panelId);
    if (!panel) {
      return interaction.reply({ content: 'This balance menu expired. Type `,addbalance` or `,removebalance` again.', ephemeral: true });
    }
    if (interaction.user.id !== panel.staffId || !isAuthorizedForTopup(interaction, config)) {
      return interaction.reply({ content: '❌ Only the authorized staff member who opened this menu can use it.', ephemeral: true });
    }

    if (action === 'topup_cancel') {
      pendingPanels.delete(panelId);
      return interaction.update({ content: 'Balance action cancelled.', embeds: [], components: [] });
    }

    if (action === 'topup_check') {
      if (!panel.targetId) {
        return interaction.reply({ content: 'Select a user first.', ephemeral: true });
      }
      const target = await interaction.client.users.fetch(panel.targetId).catch(() => ({ id: panel.targetId, username: panel.targetId }));
      const bal = await weaponWallet.getBalance(panel.targetId);
      return interaction.reply({ embeds: [buildBalanceEmbed(target, bal, config)], ephemeral: true });
    }

    if (action === 'topup_amount') {
      if (!panel.targetId || !panel.weapon) {
        return interaction.reply({ content: 'Select both a user and a weapon first.', ephemeral: true });
      }
      const isAdd = panel.action === 'add';
      const modal = new ModalBuilder()
        .setCustomId(`topup_modal:${panelId}`)
        .setTitle(isAdd ? `Add ${weaponWallet.weaponDisplayName(panel.weapon)}` : `Remove ${weaponWallet.weaponDisplayName(panel.weapon)}`);

      const qtyInput = new TextInputBuilder()
        .setCustomId('topup_qty')
        .setLabel('Quantity (1 - 10000)')
        .setPlaceholder('e.g. 5')
        .setStyle(TextInputStyle.Short)
        .setMinLength(1)
        .setMaxLength(5)
        .setRequired(true);

      modal.addComponents(new ActionRowBuilder().addComponents(qtyInput));
      return interaction.showModal(modal);
    }
  },

  async handleModal(interaction, config) {
    prunePanels();
    const [action, panelId] = interaction.customId.split(':');
    if (action !== 'topup_modal') return;

    const panel = pendingPanels.get(panelId);
    if (!panel) {
      return interaction.reply({ content: 'This balance menu expired. Type `,addbalance` or `,removebalance` again.', ephemeral: true });
    }
    if (interaction.user.id !== panel.staffId || !isAuthorizedForTopup(interaction, config)) {
      return interaction.reply({ content: '❌ Permission denied.', ephemeral: true });
    }

    const rawQty = (interaction.fields.getTextInputValue('topup_qty') || '').trim();
    const amount = parseInt(rawQty, 10);
    if (!/^\d{1,5}$/.test(rawQty) || !Number.isInteger(amount) || amount < 1 || amount > 10000) {
      return interaction.reply({ content: '❌ Enter a valid whole number between **1** and **10000**.', ephemeral: true });
    }

    try {
      const delta = panel.action === 'add' ? amount : -amount;
      const updated = await weaponWallet.adjustBalance(panel.targetId, panel.weapon, delta);
      const target = await interaction.client.users.fetch(panel.targetId).catch(() => ({ id: panel.targetId, username: panel.targetId }));
      const emb = buildMutationEmbed(panel.action, target, panel.weapon, amount, updated, interaction.user.id);
      pendingPanels.delete(panelId);
      return interaction.update({ content: '', embeds: [emb], components: [] });
    } catch (err) {
      return interaction.reply({ content: `❌ ${err.message}`, ephemeral: true });
    }
  },
};
