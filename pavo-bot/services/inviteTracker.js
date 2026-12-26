const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const {
  SlashCommandBuilder,
  EmbedBuilder,
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  StringSelectMenuBuilder,
  ContainerBuilder,
  TextDisplayBuilder,
  SeparatorBuilder,
  SeparatorSpacingSize,
  MessageFlags,
  ChannelType,
  PermissionFlagsBits,
} = require('discord.js');
const db = require('../database');
const { textEmoji, btnEmoji, btnEmojiKeywords } = require('../utils/buttonEmoji');

const INVITE_REWARDS_CHANNEL_ID = '1586168326776951127';
const INVITE_LOG_CHANNEL_ID = '1586168406070272151';
const REWARD_TICKET_CATEGORY_ID = '1586199178831339571';
const DB_KEY = 'pavo_invite_tracker_v1';
const FAKE_MIN_AGE_MS = 14 * 24 * 60 * 60 * 1000; // 14 days

const REWARD_TIERS = [
  { id: 'tier_3',  cost: 3,  name: '2 Random Legendary Guns', emojiKey: 'pavo_gun',      fallback: '🔫' },
  { id: 'tier_5',  cost: 5,  name: '3 Random Legendary Guns', emojiKey: 'pavo_gun',      fallback: '🔫' },
  { id: 'tier_10', cost: 10, name: '2 RPGs',                  emojiKey: 'pavo_rpg',      fallback: '🚀' },
  { id: 'tier_20', cost: 20, name: '1M Money Drop',           emojiKey: 'pavo_money',    fallback: '💵' },
  { id: 'tier_25', cost: 25, name: '1 Anaconda',              emojiKey: 'pavo_anaconda', fallback: '🔫' },
  { id: 'tier_30', cost: 30, name: 'Mystery Surprise',        emojiKey: 'pavo_surprise', fallback: '❓' },
];

const CUSTOM_REWARD_EMOJIS = [
  { name: 'pavo_gift',     file: 'pavo_gift.gif' },
  { name: 'pavo_gun',      file: 'pavo_gun.gif' },
  { name: 'pavo_money',    file: 'pavo_money.gif' },
  { name: 'pavo_surprise', file: 'pavo_surprise.gif' },
];

// Live guild invite cache: guildId -> Map(code -> { uses, inviterId })
const inviteCache = new Map();
const vanityCache = new Map();

// Serialize DB writes so rapid joins/claims never clobber each other
let writeChain = Promise.resolve();
function withLock(fn) {
  const next = writeChain.then(fn, fn);
  writeChain = next.catch(() => {});
  return next;
}

async function loadState() {
  const raw = await db.getServerConfig(DB_KEY);
  if (raw && typeof raw === 'object' && raw.users && raw.members) {
    return raw;
  }
  return { users: {}, members: {}, redemptions: [] };
}

async function saveState(state) {
  await db.setServerConfig(DB_KEY, state);
}

function getUserRecord(state, userId) {
  if (!state.users[userId]) {
    state.users[userId] = { regular: 0, fake: 0, left: 0, bonus: 0, redeemed: 0 };
  }
  return state.users[userId];
}

function calcValidInvites(rec) {
  if (!rec) return 0;
  return Math.max(0, (rec.regular || 0) - (rec.left || 0) + (rec.bonus || 0) - (rec.redeemed || 0));
}

function isStaffMember(member, config) {
  if (!member) return false;
  if (member.guild && member.id === member.guild.ownerId) return true;
  if (member.permissions && member.permissions.has(PermissionFlagsBits.Administrator)) return true;
  const staffRoles = new Set([
    'Pavo', 'Founder', 'Management', 'COO', 'Admin', 'Owner',
    ...(Array.isArray(config?.staffRoleNames) ? config.staffRoleNames : []),
  ]);
  return member.roles?.cache?.some(r => staffRoles.has(r.name)) || false;
}

function formatAge(createdTimestamp) {
  const days = Math.floor((Date.now() - createdTimestamp) / (24 * 60 * 60 * 1000));
  if (days < 1) {
    const hours = Math.max(1, Math.floor((Date.now() - createdTimestamp) / (60 * 60 * 1000)));
    return `${hours}h old`;
  }
  if (days < 30) return `${days}d old`;
  const months = Math.floor(days / 30);
  if (months < 12) return `${months}mo old`;
  const years = (days / 365).toFixed(1);
  return `${years}y old`;
}

async function ensureRewardEmojis(guild) {
  if (!guild) return;
  try {
    await guild.emojis.fetch().catch(() => {});
    const assetsDir = path.join(__dirname, '..', 'assets');
    for (const def of CUSTOM_REWARD_EMOJIS) {
      const exists = guild.emojis.cache.find(e => e.name.toLowerCase() === def.name.toLowerCase());
      if (exists) continue;
      const fp = path.join(assetsDir, def.file);
      if (!fs.existsSync(fp)) continue;
      try {
        await guild.emojis.create({ attachment: fp, name: def.name });
        console.log(`✨ Uploaded animated reward emoji :${def.name}:`);
      } catch (e) {
        console.warn(`[INVITE EMOJI] Could not upload ${def.name}: ${e.message}`);
      }
    }
  } catch (err) {
    console.warn('[INVITE EMOJI] ensureRewardEmojis error:', err.message);
  }
}

function buildInviteRewardsPayload() {
  const giftEm = textEmoji('pavo_gift', '🎁');
  const giftBtn = btnEmoji('pavo_gift', '🎁');
  const checkBtn = btnEmojiKeywords(['pavo_logo_spin', 'pavo_verify', 'pavo'], '📨');

  const tierLines = REWARD_TIERS.map(t => {
    const em = textEmoji(t.emojiKey, t.fallback);
    return `**${t.cost} Invites**  ➜  ${em} **${t.name}**`;
  }).join('\n');

  const container = new ContainerBuilder().setAccentColor(0x8B5CF6);

  container.addTextDisplayComponents(
    new TextDisplayBuilder().setContent(
      `### ${giftEm} Pavo Service — Invite Rewards\n` +
      `-# Grow the Pavo community and unlock free BlockSpin weapons & drops.`
    )
  );

  container.addSeparatorComponents(new SeparatorBuilder().setDivider(true).setSpacing(SeparatorSpacingSize.Small));

  container.addTextDisplayComponents(
    new TextDisplayBuilder().setContent(
      `**Reward Milestones**\n` +
      `${tierLines}`
    )
  );

  container.addSeparatorComponents(new SeparatorBuilder().setDivider(true).setSpacing(SeparatorSpacingSize.Small));

  container.addTextDisplayComponents(
    new TextDisplayBuilder().setContent(
      `**Fair Play Rules**\n` +
      `> • Only **real, active invites** count. Accounts newer than **14 days**, rejoin farming, and members who leave are automatically filtered out.\n` +
      `> • Claiming a reward deducts its required invite cost from your available balance.\n` +
      `> • Track live joins, leaves, and fake detections in <#${INVITE_LOG_CHANNEL_ID}>.`
    )
  );

  const redeemButton = new ButtonBuilder()
    .setCustomId('invrew_redeem')
    .setLabel('Redeem Reward')
    .setStyle(ButtonStyle.Success);
  if (giftBtn) redeemButton.setEmoji(giftBtn);

  const checkButton = new ButtonBuilder()
    .setCustomId('invrew_check')
    .setLabel('Check My Invites')
    .setStyle(ButtonStyle.Secondary);
  if (checkBtn) checkButton.setEmoji(checkBtn);

  container.addActionRowComponents(
    new ActionRowBuilder().addComponents(redeemButton, checkButton)
  );

  container.addTextDisplayComponents(
    new TextDisplayBuilder().setContent('-# Pavo Service • Verified Real-Time Invite Tracker')
  );

  return { components: [container], flags: MessageFlags.IsComponentsV2 };
}

async function initGuildInvites(guild) {
  if (!guild) return;
  try {
    const invites = await guild.invites.fetch();
    const map = new Map();
    invites.forEach(inv => {
      map.set(inv.code, { uses: inv.uses || 0, inviterId: inv.inviter?.id || null });
    });
    inviteCache.set(guild.id, map);

    if (guild.vanityURLCode) {
      const vanity = await guild.fetchVanityData().catch(() => null);
      if (vanity) vanityCache.set(guild.id, vanity.uses || 0);
    }
    console.log(`📨 Cached ${map.size} invites for guild ${guild.name}`);
  } catch (err) {
    console.warn(`[INVITE CACHE] Failed to fetch invites for ${guild.name}:`, err.message);
  }
}

async function sendInviteRewardsPanel(client, options = {}) {
  try {
    const channel = await client.channels.fetch(INVITE_REWARDS_CHANNEL_ID).catch(() => null);
    if (!channel) {
      console.warn(`[INVITE PANEL] Channel ${INVITE_REWARDS_CHANNEL_ID} not found.`);
      return;
    }

    await ensureRewardEmojis(channel.guild);
    const messages = await channel.messages.fetch({ limit: 25 });
    const existing = messages.filter(m =>
      m.author.id === client.user.id &&
      (m.components || []).some(c => JSON.stringify(c.toJSON ? c.toJSON() : c).includes('invrew_check'))
    );

    const firstExisting = existing.first();
    const existingRaw = firstExisting ? JSON.stringify((firstExisting.components || []).map(c => (c.toJSON ? c.toJSON() : c))) : '';
    const has30Tier = existingRaw.includes('30 Invites');

    if (!options.forceRefresh && existing.size > 0 && has30Tier) {
      console.log(`✅ Invite Rewards panel already exists in #${channel.name}`);
      return firstExisting;
    }

    for (const old of existing.values()) {
      await old.delete().catch(() => {});
    }

    const sent = await channel.send(buildInviteRewardsPayload());
    console.log(`🆕 Posted Invite Rewards panel in #${channel.name}`);
    return sent;
  } catch (err) {
    console.error('[INVITE PANEL] Error:', err);
  }
}

async function handleInviteCreate(invite) {
  if (!invite?.guild) return;
  if (!inviteCache.has(invite.guild.id)) inviteCache.set(invite.guild.id, new Map());
  inviteCache.get(invite.guild.id).set(invite.code, {
    uses: invite.uses || 0,
    inviterId: invite.inviter?.id || null,
  });
}

async function handleInviteDelete(invite) {
  if (!invite?.guild) return;
  const map = inviteCache.get(invite.guild.id);
  if (map) map.delete(invite.code);
}

async function handleMemberJoin(member) {
  if (!member?.guild || member.user.bot) return;
  const guild = member.guild;

  let inviterId = null;
  let usedCode = null;
  let viaVanity = false;

  try {
    const oldMap = inviteCache.get(guild.id) || new Map();
    const freshInvites = await guild.invites.fetch();
    const newMap = new Map();

    freshInvites.forEach(inv => {
      const prev = oldMap.get(inv.code);
      const prevUses = prev ? prev.uses : 0;
      const curUses = inv.uses || 0;
      if (curUses > prevUses && !usedCode) {
        usedCode = inv.code;
        inviterId = inv.inviter?.id || null;
      }
      newMap.set(inv.code, { uses: curUses, inviterId: inv.inviter?.id || null });
    });
    inviteCache.set(guild.id, newMap);

    // Check vanity URL if no regular invite incremented
    if (!usedCode && guild.vanityURLCode) {
      const vanity = await guild.fetchVanityData().catch(() => null);
      if (vanity) {
        const prevV = vanityCache.get(guild.id) || 0;
        if ((vanity.uses || 0) > prevV) {
          viaVanity = true;
          usedCode = guild.vanityURLCode;
        }
        vanityCache.set(guild.id, vanity.uses || 0);
      }
    }
  } catch (err) {
    console.warn('[INVITE JOIN] Could not diff invites:', err.message);
  }

  const accountAgeMs = Date.now() - member.user.createdTimestamp;
  const isNewAccount = accountAgeMs < FAKE_MIN_AGE_MS;

  let statusType = 'unknown'; // 'valid' | 'fake' | 'rejoin' | 'self' | 'vanity' | 'unknown'
  let inviterStats = null;

  await withLock(async () => {
    const state = await loadState();
    const existingMember = state.members[member.id];

    if (viaVanity) {
      statusType = 'vanity';
      state.members[member.id] = {
        inviterId: null,
        code: usedCode,
        isFake: false,
        left: false,
        joinedAt: Date.now(),
        rejoinCount: (existingMember?.rejoinCount || 0) + (existingMember ? 1 : 0),
      };
    } else if (!inviterId) {
      statusType = 'unknown';
    } else if (inviterId === member.id) {
      statusType = 'self';
    } else {
      const rec = getUserRecord(state, inviterId);
      const isRejoin = Boolean(existingMember);

      if (isNewAccount) {
        statusType = 'fake';
        rec.fake += 1;
        state.members[member.id] = {
          inviterId,
          code: usedCode,
          isFake: true,
          countedRegular: false,
          left: false,
          joinedAt: Date.now(),
          rejoinCount: (existingMember?.rejoinCount || 0) + (isRejoin ? 1 : 0),
        };
      } else if (isRejoin) {
        // Member previously joined the server -> flag as rejoin so leave/rejoin farming cannot inflate invites
        statusType = 'rejoin';
        rec.fake += 1;
        state.members[member.id] = {
          ...existingMember,
          left: false,
          rejoinCount: (existingMember.rejoinCount || 0) + 1,
          lastJoinedAt: Date.now(),
        };
      } else {
        statusType = 'valid';
        rec.regular += 1;
        state.members[member.id] = {
          inviterId,
          code: usedCode,
          isFake: false,
          countedRegular: true,
          left: false,
          joinedAt: Date.now(),
          rejoinCount: 0,
        };
      }
      inviterStats = { ...rec, valid: calcValidInvites(rec) };
    }

    await saveState(state);
  });

  // Post live join log to #1586168406070272151
  try {
    const logCh = await guild.client.channels.fetch(INVITE_LOG_CHANNEL_ID).catch(() => null);
    if (!logCh) return;

    const statusBadge =
      statusType === 'valid'   ? '✅ **VALID REAL INVITE**' :
      statusType === 'fake'    ? '⚠️ **FAKE / ALT (< 14 Days Old)**' :
      statusType === 'rejoin'  ? '⚠️ **REJOIN DETECTED (Not Counted)**' :
      statusType === 'vanity'  ? '🔗 **VANITY URL JOIN**' :
      '❓ **UNKNOWN INVITER**';

    const color =
      statusType === 'valid' ? 0x10B981 :
      (statusType === 'fake' || statusType === 'rejoin') ? 0xF59E0B :
      0x64748B;

    const embed = new EmbedBuilder()
      .setColor(color)
      .setAuthor({ name: `${member.user.tag} joined the server`, iconURL: member.user.displayAvatarURL({ size: 64 }) })
      .addFields(
        { name: 'Member', value: `<@${member.id}> (${formatAge(member.user.createdTimestamp)})`, inline: true },
        { name: 'Invited By', value: inviterId ? `<@${inviterId}> (\`${usedCode}\`)` : (viaVanity ? `Vanity (\`${usedCode}\`)` : 'Unknown'), inline: true },
        { name: 'Status', value: statusBadge, inline: true }
      )
      .setTimestamp();

    if (inviterId && inviterStats) {
      embed.setFooter({
        text: `Inviter Stats • Valid: ${inviterStats.valid} | Real: ${inviterStats.regular} | Left: ${inviterStats.left} | Fake: ${inviterStats.fake}`,
      });
    }

    await logCh.send({ embeds: [embed] });
  } catch (err) {
    console.warn('[INVITE LOG] Join log failed:', err.message);
  }
}

async function handleMemberLeave(member) {
  if (!member?.guild || member.user?.bot) return;

  let inviterId = null;
  let wasCounted = false;
  let inviterStats = null;

  await withLock(async () => {
    const state = await loadState();
    const mRec = state.members[member.id];
    if (!mRec || !mRec.inviterId) return;

    inviterId = mRec.inviterId;
    const rec = getUserRecord(state, inviterId);
    if (mRec.countedRegular && !mRec.left) {
      rec.left += 1;
      mRec.left = true;
      wasCounted = true;
      await saveState(state);
    }
    inviterStats = { ...rec, valid: calcValidInvites(rec) };
  });

  try {
    const logCh = await member.guild.client.channels.fetch(INVITE_LOG_CHANNEL_ID).catch(() => null);
    if (!logCh) return;

    const embed = new EmbedBuilder()
      .setColor(0xEF4444)
      .setAuthor({
        name: `${member.user?.tag || member.id} left the server`,
        iconURL: member.user?.displayAvatarURL?.({ size: 64 }),
      })
      .addFields(
        { name: 'Member', value: `<@${member.id}>`, inline: true },
        { name: 'Originally Invited By', value: inviterId ? `<@${inviterId}>` : 'Unknown', inline: true },
        { name: 'Impact', value: wasCounted ? '📉 **-1 Valid Invite (Left)**' : '➖ No change (was fake/untracked)', inline: true }
      )
      .setTimestamp();

    if (inviterId && inviterStats) {
      embed.setFooter({
        text: `Updated Inviter Stats • Valid: ${inviterStats.valid} | Real: ${inviterStats.regular} | Left: ${inviterStats.left} | Fake: ${inviterStats.fake}`,
      });
    }

    await logCh.send({ embeds: [embed] });
  } catch (err) {
    console.warn('[INVITE LOG] Leave log failed:', err.message);
  }
}

function buildUserInviteStatsEmbed(user, rec) {
  const valid = calcValidInvites(rec);
  const nextTier = REWARD_TIERS.find(t => t.cost > valid);
  const progressText = nextTier
    ? `**${valid} / ${nextTier.cost}** toward **${nextTier.name}** (${nextTier.cost - valid} more needed)`
    : `All reward tiers unlocked (**${valid}** valid invites available)!`;

  return new EmbedBuilder()
    .setColor(0x8B5CF6)
    .setAuthor({ name: `${user.username}'s Invite Breakdown`, iconURL: user.displayAvatarURL({ size: 64 }) })
    .setDescription(
      `### Available Valid Invites: **${valid}**\n` +
      `${progressText}`
    )
    .addFields(
      { name: 'Real Joins', value: `**${rec.regular || 0}**`, inline: true },
      { name: 'Left Server', value: `**${rec.left || 0}**`, inline: true },
      { name: 'Fake / Alts', value: `**${rec.fake || 0}**`, inline: true },
      { name: 'Bonus', value: `**${rec.bonus || 0}**`, inline: true },
      { name: 'Redeemed', value: `**${rec.redeemed || 0}**`, inline: true },
      { name: 'Net Valid', value: `**${valid}**`, inline: true }
    )
    .setFooter({ text: 'Formula: Real Joins − Left + Bonus − Redeemed • Accounts <14d & rejoins count as Fake' });
}

async function handleButton(interaction) {
  const cid = interaction.customId;

  if (cid === 'invrew_check') {
    const state = await loadState();
    const rec = state.users[interaction.user.id] || { regular: 0, fake: 0, left: 0, bonus: 0, redeemed: 0 };
    return interaction.reply({ embeds: [buildUserInviteStatsEmbed(interaction.user, rec)], ephemeral: true });
  }

  if (cid === 'invrew_redeem') {
    const state = await loadState();
    const rec = state.users[interaction.user.id] || { regular: 0, fake: 0, left: 0, bonus: 0, redeemed: 0 };
    const valid = calcValidInvites(rec);

    const options = REWARD_TIERS.map(t => ({
      label: `${t.name} (${t.cost} Invites)`,
      value: t.id,
      description: valid >= t.cost
        ? `Unlocked — click to claim (${valid} available)`
        : `Locked — need ${t.cost - valid} more valid invite(s)`,
      emoji: valid >= t.cost ? '✅' : '🔒',
    }));

    const row = new ActionRowBuilder().addComponents(
      new StringSelectMenuBuilder()
        .setCustomId('invrew_claim_select')
        .setPlaceholder('Choose a reward to redeem...')
        .addOptions(options)
    );

    const embed = new EmbedBuilder()
      .setColor(0x10B981)
      .setTitle('Redeem Invite Reward')
      .setDescription(
        `You currently have **${valid} valid invite${valid === 1 ? '' : 's'}**.\n` +
        `Select an unlocked reward below — its invite cost will be deducted and a claim ticket will be opened for staff delivery.`
      );

    return interaction.reply({ embeds: [embed], components: [row], ephemeral: true });
  }
}

async function handleSelectMenu(interaction, config) {
  if (interaction.customId !== 'invrew_claim_select') return;
  const tierId = interaction.values[0];
  const tier = REWARD_TIERS.find(t => t.id === tierId);
  if (!tier) {
    return interaction.reply({ content: 'Unknown reward tier.', ephemeral: true });
  }

  let claimId = null;
  let remaining = 0;
  let errorMsg = null;

  await withLock(async () => {
    const state = await loadState();
    const rec = getUserRecord(state, interaction.user.id);
    const valid = calcValidInvites(rec);
    if (valid < tier.cost) {
      errorMsg = `You need **${tier.cost}** valid invites for **${tier.name}**, but you currently have **${valid}**.`;
      return;
    }
    rec.redeemed = (rec.redeemed || 0) + tier.cost;
    remaining = calcValidInvites(rec);
    claimId = `INV-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
    state.redemptions = Array.isArray(state.redemptions) ? state.redemptions : [];
    state.redemptions.push({
      id: claimId,
      userId: interaction.user.id,
      tierId: tier.id,
      reward: tier.name,
      cost: tier.cost,
      at: Date.now(),
    });
    if (state.redemptions.length > 200) state.redemptions = state.redemptions.slice(-200);
    await saveState(state);
  });

  if (errorMsg) {
    return interaction.update({ content: errorMsg, embeds: [], components: [] });
  }

  // Open a private claim ticket in REWARD_TICKET_CATEGORY_ID
  let ticketChannel = null;
  try {
    const guild = interaction.guild;
    const safeName = interaction.user.username.toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 14) || 'user';
    const chanName = `invite-reward-${safeName}`;
    const staffRoleIds = guild.roles.cache
      .filter(r => ['Pavo', 'Founder', 'Management', 'COO', 'Admin', 'Staff', 'Support'].includes(r.name))
      .map(r => r.id);

    const overwrites = [
      { id: guild.id, deny: [PermissionFlagsBits.ViewChannel] },
      { id: interaction.user.id, allow: [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages, PermissionFlagsBits.ReadMessageHistory] },
      { id: interaction.client.user.id, allow: [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages, PermissionFlagsBits.ManageChannels] },
      ...staffRoleIds.map(id => ({
        id,
        allow: [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages, PermissionFlagsBits.ReadMessageHistory],
      })),
    ];

    ticketChannel = await guild.channels.create({
      name: chanName,
      type: ChannelType.GuildText,
      parent: REWARD_TICKET_CATEGORY_ID,
      permissionOverwrites: overwrites,
    });

    const ticketEmbed = new EmbedBuilder()
      .setColor(0x10B981)
      .setTitle(`Invite Reward Claim — ${tier.name}`)
      .setDescription(
        `<@${interaction.user.id}> redeemed **${tier.name}** for **${tier.cost} valid invites**!\n\n` +
        `Please drop your **Roblox username** below so staff can deliver your reward in BlockSpin.`
      )
      .addFields(
        { name: 'Claim ID', value: `\`${claimId}\``, inline: true },
        { name: 'Reward', value: `**${tier.name}**`, inline: true },
        { name: 'Remaining Invites', value: `**${remaining}**`, inline: true }
      )
      .setTimestamp();

    await ticketChannel.send({ content: `<@${interaction.user.id}>`, embeds: [ticketEmbed] });
  } catch (err) {
    console.warn('[INVITE CLAIM] Could not auto-create claim ticket:', err.message);
  }

  // Log claim in Invite Tracker channel
  try {
    const logCh = await interaction.client.channels.fetch(INVITE_LOG_CHANNEL_ID).catch(() => null);
    if (logCh) {
      const logEmbed = new EmbedBuilder()
        .setColor(0x8B5CF6)
        .setTitle('Invite Reward Redeemed')
        .setDescription(
          `<@${interaction.user.id}> claimed **${tier.name}** (**-${tier.cost} invites**).` +
          (ticketChannel ? `\nTicket: <#${ticketChannel.id}>` : '')
        )
        .addFields(
          { name: 'Claim ID', value: `\`${claimId}\``, inline: true },
          { name: 'Remaining Valid', value: `**${remaining}**`, inline: true }
        )
        .setTimestamp();
      await logCh.send({ embeds: [logEmbed] });
    }
  } catch { }

  return interaction.update({
    content: ticketChannel
      ? `Redeemed **${tier.name}** (\`${claimId}\`)! Your reward ticket is ready: <#${ticketChannel.id}> (Remaining valid invites: **${remaining}**).`
      : `Redeemed **${tier.name}** (\`${claimId}\`)! Open a support ticket with Claim ID \`${claimId}\` to receive your reward (Remaining valid invites: **${remaining}**).`,
    embeds: [],
    components: [],
  });
}

// Slash Command: /invites
const invitesCommand = {
  data: new SlashCommandBuilder()
    .setName('invites')
    .setDescription('Check invite stats, leaderboard, or adjust bonus invites (staff)')
    .addSubcommand(sub =>
      sub.setName('check')
        .setDescription('Check your or another member\'s real/fake/left invite stats')
        .addUserOption(opt => opt.setName('user').setDescription('Member to check').setRequired(false))
    )
    .addSubcommand(sub =>
      sub.setName('leaderboard')
        .setDescription('Show the top 10 inviters in the server')
    )
    .addSubcommand(sub =>
      sub.setName('add')
        .setDescription('Staff: Add bonus invites to a member')
        .addUserOption(opt => opt.setName('user').setDescription('Target member').setRequired(true))
        .addIntegerOption(opt => opt.setName('amount').setDescription('Invites to add').setMinValue(1).setMaxValue(500).setRequired(true))
    )
    .addSubcommand(sub =>
      sub.setName('remove')
        .setDescription('Staff: Remove invites from a member')
        .addUserOption(opt => opt.setName('user').setDescription('Target member').setRequired(true))
        .addIntegerOption(opt => opt.setName('amount').setDescription('Invites to remove').setMinValue(1).setMaxValue(500).setRequired(true))
    ),

  async execute(interaction, config) {
    const sub = interaction.options.getSubcommand();

    if (sub === 'check') {
      const target = interaction.options.getUser('user') || interaction.user;
      const state = await loadState();
      const rec = state.users[target.id] || { regular: 0, fake: 0, left: 0, bonus: 0, redeemed: 0 };
      return interaction.reply({ embeds: [buildUserInviteStatsEmbed(target, rec)], ephemeral: true });
    }

    if (sub === 'leaderboard') {
      const state = await loadState();
      const entries = Object.entries(state.users)
        .map(([uid, rec]) => ({ uid, valid: calcValidInvites(rec), regular: rec.regular || 0, left: rec.left || 0, fake: rec.fake || 0 }))
        .filter(e => e.valid > 0)
        .sort((a, b) => b.valid - a.valid)
        .slice(0, 10);

      const desc = entries.length
        ? entries.map((e, i) => `**#${i + 1}** <@${e.uid}> — **${e.valid}** valid *(Real: ${e.regular} · Left: ${e.left} · Fake: ${e.fake})*`).join('\n')
        : 'No valid invites tracked yet.';

      const embed = new EmbedBuilder()
        .setColor(0x8B5CF6)
        .setTitle('Pavo Service — Invite Leaderboard')
        .setDescription(desc)
        .setTimestamp();
      return interaction.reply({ embeds: [embed] });
    }

    if (!isStaffMember(interaction.member, config)) {
      return interaction.reply({ content: 'Only staff can adjust bonus invites.', ephemeral: true });
    }

    const target = interaction.options.getUser('user', true);
    const amount = interaction.options.getInteger('amount', true);
    let updatedValid = 0;

    await withLock(async () => {
      const state = await loadState();
      const rec = getUserRecord(state, target.id);
      if (sub === 'add') rec.bonus = (rec.bonus || 0) + amount;
      else rec.bonus = (rec.bonus || 0) - amount;
      updatedValid = calcValidInvites(rec);
      await saveState(state);
    });

    return interaction.reply({
      content: `${sub === 'add' ? 'Added' : 'Removed'} **${amount}** bonus invites ${sub === 'add' ? 'to' : 'from'} <@${target.id}>. New valid invites: **${updatedValid}**.`,
      ephemeral: true,
    });
  },
};

module.exports = {
  INVITE_REWARDS_CHANNEL_ID,
  INVITE_LOG_CHANNEL_ID,
  initGuildInvites,
  sendInviteRewardsPanel,
  handleInviteCreate,
  handleInviteDelete,
  handleMemberJoin,
  handleMemberLeave,
  handleButton,
  handleSelectMenu,
  invitesCommand,
};
