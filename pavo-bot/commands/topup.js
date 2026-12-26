const { SlashCommandBuilder, EmbedBuilder } = require('discord.js');
const weaponWallet = require('../services/weaponWallet');
const { textEmoji } = require('../utils/buttonEmoji');

function isAuthorizedForTopup(interaction, config) {
  const guild = interaction.guild;
  const userId = interaction.user.id;
  if (guild && String(guild.ownerId) === String(userId)) return true;

  const envIds = String(process.env.STORE_OWNER_DISCORD_IDS || '')
    .split(',')
    .map(s => s.trim())
    .filter(Boolean);
  if (envIds.includes(String(userId))) return true;

  const member = interaction.member;
  if (!member || !member.roles) return false;
  const allowedRoles = ['Pavo', 'Founder', 'Management', 'COO'];
  for (const roleName of allowedRoles) {
    const roleId = config.staffRoles?.[roleName];
    if (roleId && member.roles.cache.has(roleId)) return true;
  }
  return false;
}

module.exports = {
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
    const anaEm = textEmoji('pavo_anaconda', '🔫');
    const rpgEm = textEmoji('pavo_rpg', '🚀');
    const mp5Em = textEmoji('pavo_mp5', '🔫');
    const remiEm = textEmoji('pavo_remi', '🔫');

    if (sub === 'balance') {
      const target = interaction.options.getUser('user') || interaction.user;
      if (target.id !== interaction.user.id && !isAuthorizedForTopup(interaction, config)) {
        return interaction.reply({ content: '❌ Only authorized staff can view another user\'s balance.', ephemeral: true });
      }
      const bal = await weaponWallet.getBalance(target.id);
      const emb = new EmbedBuilder()
        .setTitle('🎰 Pavo Service — Website Weapon Balance')
        .setColor(config.embedColor || '#7c3aed')
        .addFields(
          { name: '👤 User', value: `<@${target.id}> (${target.username})`, inline: false },
          { name: `${anaEm} Anacondas`, value: `**${bal.anaconda}**`, inline: true },
          { name: `${rpgEm} RPGs`, value: `**${bal.rpg}**`, inline: true },
          { name: `${mp5Em} MP5s`, value: `**${bal.mp5}**`, inline: true },
          { name: `${remiEm} Remingtons`, value: `**${bal.remi}**`, inline: true }
        )
        .setFooter({ text: 'Pavo Service • pavoservice.xyz' })
        .setTimestamp();
      return interaction.reply({ embeds: [emb], ephemeral: target.id === interaction.user.id });
    }

    if (!isAuthorizedForTopup(interaction, config)) {
      return interaction.reply({ content: '❌ Permission denied. Only Owner / Management can top up or remove weapon balances.', ephemeral: true });
    }

    const target = interaction.options.getUser('user', true);
    const weapon = interaction.options.getString('weapon', true);
    const amount = interaction.options.getInteger('amount', true);
    const delta = sub === 'add' ? amount : -amount;

    try {
      const updated = await weaponWallet.adjustBalance(target.id, weapon, delta);
      const labelMap = {
        anaconda: `${anaEm} Anaconda`,
        rpg: `${rpgEm} RPG`,
        mp5: `${mp5Em} MP5`,
        remi: `${remiEm} Remington`
      };
      const wLabel = labelMap[weapon] || weapon;
      const actionTitle = sub === 'add' ? '✅ Website Top-Up Credited' : '📤 Website Balance Deducted';
      const actionColor = sub === 'add' ? '#10b981' : '#f59e0b';

      const emb = new EmbedBuilder()
        .setTitle(actionTitle)
        .setDescription(
          sub === 'add'
            ? `<@${target.id}> has received **+${amount}x ${wLabel}** on **pavoservice.xyz**!\nLog in with Discord on **https://pavoservice.xyz/** to play **Pavo Tower** & **Pavo Cross**.`
            : `Removed **-${amount}x ${wLabel}** from <@${target.id}>'s website balance.`
        )
        .setColor(actionColor)
        .addFields(
          { name: `${anaEm} Anacondas`, value: `**${updated.anaconda}**`, inline: true },
          { name: `${rpgEm} RPGs`, value: `**${updated.rpg}**`, inline: true },
          { name: `${mp5Em} MP5s`, value: `**${updated.mp5}**`, inline: true },
          { name: `${remiEm} Remingtons`, value: `**${updated.remi}**`, inline: true },
          { name: '👮 Staff', value: `<@${interaction.user.id}>`, inline: true }
        )
        .setFooter({ text: 'Pavo Service • Website Weapon Wallet' })
        .setTimestamp();

      return interaction.reply({ embeds: [emb] });
    } catch (err) {
      return interaction.reply({ content: `❌ ${err.message}`, ephemeral: true });
    }
  }
};
