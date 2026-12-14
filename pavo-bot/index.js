const { Client, GatewayIntentBits, REST, Routes, EmbedBuilder } = require('discord.js');
const fs = require('fs');
const path = require('path');
const http = require('http');
require('dotenv').config();

const db = require('./database');
const config = require('./config.json');

// Import Commands
const ticketCmd = require('./commands/ticket');
const staffCmd = require('./commands/staff');
const salesCmd = require('./commands/sales');
const paymentCmd = require('./commands/payment');
const earningsCmd = require('./commands/earnings');
const giveawayCmd = require('./commands/giveaway');
const oauthCmd = require('./commands/oauth');
const licenseCmd = require('./commands/license');
const legitCheckCmd = require('./commands/legitCheck');
const applicationsCmd = require('./commands/applications');
const staffPanels = require('./commands/staffPanels');
const pavoBoosterCmd = require('./commands/pavoBooster');
const boosterApi = require('./services/boosterApi');
const OAuthServer = require('./oauthServer');

// New System Commands
const keyCmd = require('./commands/key');
const economyCmd = require('./commands/economy');
const gamblingCmd = require('./commands/gambling');
const moderationCmd = require('./commands/moderation');
const profileCmd = require('./commands/profile');
const setupCmd = require('./commands/setup');
const rulesCmd = require('./commands/rules');
const luarmorPanel = require('./commands/luarmorPanel');
const voiceCmd = require('./commands/voice');
const pavoVoice = require('./services/pavoVoice');
const { handleGameInteraction, handleGuessModalSubmit } = require('./services/gameInteractions');

// Clean and validate DISCORD_TOKEN from environment
const rawToken = process.env.DISCORD_TOKEN || '';
const botToken = rawToken.trim().replace(/^["']|["']$/g, '');

if (!botToken || botToken === 'YOUR_BOT_TOKEN_HERE') {
  console.error("======================================================================");
  console.error("❌ CRITICAL ERROR: DISCORD_TOKEN is missing or empty!");
  console.error("Please configure the DISCORD_TOKEN environment variable in Render Dashboard / .env");
  console.error("======================================================================");
  process.exit(1);
}

// Initialize Client with necessary intents
const client = new Client({
  intents: [
    GatewayIntentBits.Guilds,
    GatewayIntentBits.GuildMembers,      // Required to fetch members for staff directory & welcome
    GatewayIntentBits.GuildEmojisAndStickers, // Detect newly uploaded animated emojis for ticket buttons
    GatewayIntentBits.GuildVoiceStates,  // Required for Pavo Voice 24/7, Temp VC, Voice XP & Listeners
    GatewayIntentBits.GuildMessages,     // Required to fetch ticket messages
    GatewayIntentBits.MessageContent     // Required to read message content for transcripts & voice commands
  ]
});

// Map Commands
const commandsMap = new Map();
const commandsJSON = [];

function registerCommand(cmd) {
  if (!cmd) return;
  if (cmd.data) {
    commandsMap.set(cmd.data.name, cmd);
    commandsJSON.push(cmd.data.toJSON());
  } else if (cmd.commands && Array.isArray(cmd.commands)) {
    for (const sub of cmd.commands) {
      commandsMap.set(sub.data.name, sub);
      commandsJSON.push(sub.data.toJSON());
    }
  }
}

// Register all command modules
registerCommand(ticketCmd);
registerCommand(ticketCmd.vouchCommand);
registerCommand(staffCmd);
registerCommand(salesCmd);
registerCommand(paymentCmd);
registerCommand(giveawayCmd);
registerCommand(oauthCmd);
registerCommand(licenseCmd);
registerCommand(legitCheckCmd);
registerCommand(applicationsCmd);
registerCommand(keyCmd);
registerCommand(economyCmd);
registerCommand(gamblingCmd);
registerCommand(moderationCmd);
registerCommand(profileCmd);
registerCommand(setupCmd);
registerCommand(rulesCmd);
registerCommand(luarmorPanel);
registerCommand(voiceCmd);

if (pavoBoosterCmd.commands) {
  for (const cmd of pavoBoosterCmd.commands) {
    registerCommand(cmd);
  }
}

if (earningsCmd.commands) {
  for (const cmd of earningsCmd.commands) {
    registerCommand(cmd);
  }
}

let backgroundTasksStarted = false;
const botStatus = {
  loginState: 'starting',
  loginError: null,
  lastError: null,
  readyAt: null
};

// Bot Ready event
client.once('ready', async () => {
  botStatus.loginState = 'ready';
  botStatus.loginError = null;
  botStatus.readyAt = new Date().toISOString();
  require('./utils/buttonEmoji').setClient(client);
  console.log("=========================================");
  console.log(`🤖 Pavo Bot logged in as: ${client.user.tag}`);
  console.log("=========================================");

  // Initialize Database & Cloud Snapshot Sync
  try {
    const storageInfo = await db.initDatabase();
    await db.initCloudSync(client, config);
    const staffList = await db.getAllStaffStats();
    const activeGiveaways = await db.getActiveGiveaways();
    const legitData = await db.getLegitCheckData();
    console.log(
      `📊 [RECOVERY] Mode=${storageInfo.mode.toUpperCase()}+CLOUD | Staff=${staffList.length} | ` +
      `ActiveGiveaways=${activeGiveaways.length} | LegitVotes=${Object.keys(legitData.votes || {}).length}`
    );
  } catch (dbErr) {
    console.error("CRITICAL: Failed to initialize persistent database:", dbErr);
    process.exit(1);
  }

  // Register commands
  const rest = new REST({ version: '10' }).setToken(botToken);
  try {
    // Register commands in EVERY guild the bot is in (plus the configured guild), so new commands like /vouch always appear
    const guildIds = new Set(client.guilds.cache.map(g => g.id));
    if (config.guildId && config.guildId.match(/^\d+$/)) guildIds.add(config.guildId);

    if (guildIds.size > 0) {
      for (const gid of guildIds) {
        try {
          console.log(`🔄 Refreshing commands for guild: ${gid}...`);
          await rest.put(
            Routes.applicationGuildCommands(client.user.id, gid),
            { body: commandsJSON }
          );
          console.log(`✅ Commands refreshed successfully for guild ${gid} (${commandsJSON.length} commands, /vouch included: ${commandsJSON.some(c => c.name === 'vouch')}).`);
        } catch (guildErr) {
          console.error(`❌ Failed to register commands for guild ${gid}:`, guildErr.message);
        }
      }

      // Remove old GLOBAL copies of the commands, so every command shows up only once (guild copies remain)
      try {
        await rest.put(Routes.applicationCommands(client.user.id), { body: [] });
        console.log('🧹 Removed duplicate global slash commands (only one copy of each command remains).');
      } catch (globalErr) {
        console.error('❌ Failed to clear global slash commands:', globalErr.message);
      }
    } else {
      console.log('🔄 Guild ID not configured. Refreshing commands globally (may take up to an hour)...');
      await rest.put(
        Routes.applicationCommands(client.user.id),
        { body: commandsJSON }
      );
      console.log('✅ Commands refreshed globally.');
    }
  } catch (error) {
    console.error('❌ Failed to register slash commands:', error);
  }

  // Warm guild emoji cache first so custom server emojis resolve on all ticket & purchase buttons
  try {
    const mainGuild = client.guilds.cache.get('1532173407158800464') || client.guilds.cache.get(config.guildId) || client.guilds.cache.first();
    if (mainGuild?.emojis?.fetch) {
      await mainGuild.emojis.fetch().catch(() => {});
    }
  } catch (_) {}

  // Send support ticket panel if configured & backfill Vouch + Confirm Purchase buttons on existing open tickets
  try {
    await ticketCmd.sendTicketPanel(client, config);
    await ticketCmd.ensureVouchButtonInExistingTickets(client, config);
  } catch (panelErr) {
    console.error('❌ Failed to initialize support ticket panel:', panelErr);
  }

  // Send or update applications panel if configured
  try {
    await applicationsCmd.sendOrUpdateApplicationPanel(client, config);
  } catch (appPanelErr) {
    console.error('❌ Failed to initialize applications panel:', appPanelErr);
  }

  // Send or update Staff Info & Confirm Purchase panels
  try {
    await staffPanels.sendOrUpdateStaffInfoPanel(client, config);
    await staffPanels.sendOrUpdateConfirmPurchasePanel(client, config);
  } catch (staffPanelErr) {
    console.error('❌ Failed to initialize staff panels:', staffPanelErr);
  }

  // Send or update Luarmor Control Panel & HWID Reset Keys Panel (channel 1576729204727226671)
  try {
    await luarmorPanel.sendOrUpdateHwidResetPanel(client, config);
    await luarmorPanel.sendOrUpdateControlPanel(client, config);
  } catch (luErr) {
    console.error('❌ Failed to initialize Luarmor panels:', luErr);
  }

  // Initialize Pavo Voice (24/7 connection, Voice XP ticker, Temp VC & Voice Control Panel)
  try {
    await pavoVoice.initPavoVoice(client, config);
  } catch (voiceErr) {
    console.error('❌ Failed to initialize Pavo Voice:', voiceErr);
  }

  // Open Render HTTP health port ONLY AFTER 24/7 voice handoff has joined, so rolling deploys never drop the voice streak!
  ensureHttpStarted();

  // Send or update Pavo Hub legit check panel if configured
  try {
    await legitCheckCmd.sendOrUpdateLegitCheck(client, config);
  } catch (legitErr) {
    console.error('❌ Failed to initialize legit check panel:', legitErr);
  }

  // Initialize active giveaway timers and auto-ending
  try {
    await giveawayCmd.initGiveawayScheduler(client, config);
  } catch (giveawayErr) {
    console.error('❌ Failed to initialize giveaway scheduler:', giveawayErr);
  }

  // Ensure 'Pavo Booster' role exists in guild & start booster reconciliation
  try {
    const guild = client.guilds.cache.get(config.guildId) || client.guilds.cache.first();
    if (guild) {
      await pavoBoosterCmd.getOrCreateBoosterRole(guild);
      console.log(`💎 [BOOSTER] Verified 'Pavo Booster' role in guild: ${guild.name}`);
      await pavoBoosterCmd.setupPavoCommandChannel(client, config);
      await pavoBoosterCmd.sendOrUpdatePromoEmbed(client, config);
    }

    // Periodic booster reconciliation every 5 minutes (guarded against duplicate scheduling)
    if (!backgroundTasksStarted) {
      backgroundTasksStarted = true;
      setInterval(async () => {
        try {
          const targetGuild = client.guilds.cache.get(config.guildId) || client.guilds.cache.first();
          if (!targetGuild) return;

          const boosterRole = targetGuild.roles.cache.find(r => r.name === 'Pavo Booster');
          if (!boosterRole) return;

          // Check if any active sessions belong to users who left the server
          const sessionsRes = await boosterApi.listSessions('active', 50).catch(() => null);
          const sessions = sessionsRes?.data || [];

          for (const s of sessions) {
            const m = await targetGuild.members.fetch(s.discord_user_id).catch(() => null);
            if (!m) {
              console.log(`[AUTO-REVOKE] Member ${s.discord_user_id} left guild. Revoking sessions...`);
              await boosterApi.revokeUser({
                discordUserId: s.discord_user_id,
                revokedBy: 'Periodic Guild Sync',
                reason: 'Member is no longer in Discord server'
              }).catch(() => { });
            }
          }
        } catch (scanErr) {
          console.error('[BOOSTER SCAN ERROR]', scanErr.message);
        }
      }, 5 * 60 * 1000);
    }
  } catch (boosterInitErr) {
    console.error('❌ Failed to initialize booster role/scheduler:', boosterInitErr);
  }
});

// Auto-refresh ticket panel + ticket buttons when server emojis change (e.g. new animated emojis uploaded)
let emojiRefreshTimer = null;
function scheduleEmojiRefresh() {
  if (emojiRefreshTimer) clearTimeout(emojiRefreshTimer);
  emojiRefreshTimer = setTimeout(async () => {
    emojiRefreshTimer = null;
    try {
      console.log('✨ [EMOJIS] Server emojis changed. Refreshing ticket panel and ticket buttons...');
      await ticketCmd.sendTicketPanel(client, config);
      await ticketCmd.ensureVouchButtonInExistingTickets(client, config);
      await applicationsCmd.sendOrUpdateApplicationPanel(client, config);
    } catch (err) {
      console.error('[EMOJIS] Refresh failed:', err.message);
    }
  }, 30 * 1000);
}
client.on('emojiCreate', scheduleEmojiRefresh);
client.on('emojiUpdate', scheduleEmojiRefresh);
client.on('emojiDelete', scheduleEmojiRefresh);

// Dedicated PavoTweak Command Channel Auto-Cleanup Listener + Staff Message Tracker
client.on('messageCreate', async message => {
  try {
    if (!message.guild || message.author.bot) return;

    // Count persistent messages sent by any staff member
    if (message.member && staffPanels.isAnyStaff(message.member, baseConfig)) {
      await db.recordStaffMessage(message.author.id, message.author.username);
    }

    const cmdChannelId = config.pavoCommandChannelId;
    if (cmdChannelId && message.channel.id === cmdChannelId) {
      // Delete any non-slash chat messages / spam
      await message.delete().catch(() => { });

      // Send self-destructing warning
      const warnMsg = await message.channel.send({
        content: `⚠️ <@${message.author.id}>, this channel is reserved **exclusively for slash commands** (e.g. \`/pavo-access\`, \`/pavo-status\`). Normal chat is disabled here.`
      }).catch(() => null);

      if (warnMsg) {
        setTimeout(() => {
          warnMsg.delete().catch(() => { });
        }, 4000);
      }
      return;
    }

    // Handle Pavo Voice prefix commands (!join, !leave, !play, !skip, !stop, !vol, !queue, !dj, !afk, !vxp)
    await pavoVoice.handleVoiceChatCommand(message, baseConfig);
  } catch (cleanErr) {
    console.error('[AUTO-CLEANUP ERROR]', cleanErr.message);
  }
});

// Pavo Voice State Listener (24/7 reconnect, Join-to-Create Temp VC, AFK tracking, Listener count sync)
client.on('voiceStateUpdate', async (oldState, newState) => {
  try {
    await pavoVoice.handleVoiceStateUpdate(oldState, newState, baseConfig);
  } catch (err) {
    console.error('[VOICE_STATE_UPDATE ERROR]', err.message);
  }
});

// Real-time Event: Member updates (e.g. stopped boosting)
client.on('guildMemberUpdate', async (oldMember, newMember) => {
  try {
    // Check if user stopped boosting
    const wasBoosting = !!oldMember.premiumSince;
    const isBoosting = !!newMember.premiumSince;

    if (wasBoosting && !isBoosting) {
      console.log(`⚡ [EVENT] ${newMember.user.tag} (${newMember.id}) stopped boosting the server!`);
      const boosterRole = newMember.guild.roles.cache.find(r => r.name === 'Pavo Booster');
      if (boosterRole && newMember.roles.cache.has(boosterRole.id)) {
        await newMember.roles.remove(boosterRole, 'Stopped boosting server');
      }

      await boosterApi.revokeUser({
        discordUserId: newMember.id,
        revokedBy: 'Discord Event Listener',
        reason: 'Event trigger: member stopped boosting server'
      }).catch(() => { });
    }
  } catch (err) {
    console.error('[GUILD_MEMBER_UPDATE ERROR]', err);
  }
});

// Real-time Event: Member left the server
client.on('guildMemberRemove', async member => {
  try {
    console.log(`⚡ [EVENT] Member left server: ${member.user.tag} (${member.id})`);
    await boosterApi.revokeUser({
      discordUserId: member.id,
      revokedBy: 'Server Leave Event',
      reason: 'Member left Discord server'
    }).catch(() => { });
  } catch (err) {
    console.error('[GUILD_MEMBER_REMOVE ERROR]', err);
  }
});

// Real-time Event: Member joined the server (Welcome system)
client.on('guildMemberAdd', async member => {
  try {
    const welcomeChannelId = config.welcomeChannelId;
    if (!welcomeChannelId) return;

    const channel = member.guild.channels.cache.get(welcomeChannelId) || await member.guild.channels.fetch(welcomeChannelId).catch(() => null);
    if (!channel || !channel.isTextBased()) return;

    const rulesChannelId = config.rulesChannelId;
    const rulesMention = rulesChannelId ? `<#${rulesChannelId}>` : '#📜│regole-rules';

    const embed = new EmbedBuilder()
      .setTitle('👋 WELCOME TO THE BLOCKSPIN COMMUNITY 🎮')
      .setDescription(
        `Benvenuto <@${member.id}> nel server ufficiale!\n\n` +
        `📜 **Prima di partecipare, leggi e accetta le regole in** ${rulesMention}.\n` +
        `💬 Fai un salto in <#${config.communityChannelId || 'chat-generale'}> per presentarti alla community!`
      )
      .setThumbnail(member.user.displayAvatarURL({ dynamic: true, size: 256 }))
      .setColor(0x00FF88)
      .setFooter({ text: `Membro #${member.guild.memberCount}` })
      .setTimestamp();

    await channel.send({ content: `👋 Benvenuto <@${member.id}>!`, embeds: [embed] });
  } catch (err) {
    console.error('[WELCOME SYSTEM ERROR]', err);
  }
});

// Interaction Event Listener
// Members whose only staff role is a "vouch-only" role (config.vouchOnlyRoleIds) are treated as
// non-staff everywhere, so they can run /vouch but no other staff command or button.
const baseConfig = config;
function getEffectiveConfig(cfg, member) {
  const vouchOnly = Array.isArray(cfg.vouchOnlyRoleIds) ? cfg.vouchOnlyRoleIds : [];
  if (!member || !member.roles || !member.roles.cache || vouchOnly.length === 0) return cfg;
  if (!vouchOnly.some(id => member.roles.cache.has(id))) return cfg;

  const allStaff = cfg.staffRoles || {};
  const hasOtherStaff = Object.values(allStaff).some(id => !vouchOnly.includes(id) && member.roles.cache.has(id));
  if (hasOtherStaff) return cfg;

  const staffRoles = {};
  for (const [name, id] of Object.entries(allStaff)) {
    if (!vouchOnly.includes(id)) staffRoles[name] = id;
  }
  const removed = new Set(Object.keys(allStaff).filter(n => !(n in staffRoles)));
  return {
    ...cfg,
    allStaffRoles: allStaff,
    staffRoles,
    staffHierarchy: (cfg.staffHierarchy || []).filter(n => !removed.has(n)),
    managementRoles: (cfg.managementRoles || []).filter(n => !removed.has(n))
  };
}

client.on('interactionCreate', async interaction => {
  const config = getEffectiveConfig(baseConfig, interaction.member);

  // 1. Chat input (slash commands)
  if (interaction.isChatInputCommand()) {
    const command = commandsMap.get(interaction.commandName);
    if (!command) return;

    try {
      await command.execute(interaction, config);
    } catch (err) {
      console.error(`Error executing command ${interaction.commandName}:`, err);
      const errMsg = { content: `❌ An error occurred while executing this command: ${err.message}`, ephemeral: true };

      if (interaction.deferred || interaction.replied) {
        await interaction.followUp(errMsg).catch(() => { });
      } else {
        await interaction.reply(errMsg).catch(() => { });
      }
    }
  }

  // 2. Buttons
  else if (interaction.isButton()) {
    const customId = interaction.customId;

    // Rule Acceptance Button
    if (customId === 'btn_accept_rules') {
      try {
        const memberRole = interaction.guild.roles.cache.find(r => r.name === '👤 Member' || r.id === config.memberRoleId);
        if (memberRole) {
          const member = await interaction.guild.members.fetch(interaction.user.id);
          if (member.roles.cache.has(memberRole.id)) {
            return interaction.reply({ content: 'ℹ️ Hai già accettato il regolamento in precedenza!', ephemeral: true });
          }
          await member.roles.add(memberRole);
        }

        await db.recordRuleAcceptance(interaction.user.id, interaction.user.tag);
        await db.addXp(interaction.user.id, 25);

        return interaction.reply({
          content: '✅ **Regole accettate con successo!** Ti è stato assegnato il ruolo **Member** e ora hai pieno accesso a tutti i canali della community.',
          ephemeral: true
        });
      } catch (err) {
        console.error('Error accepting rules:', err);
        return interaction.reply({ content: '❌ Si è verificato un errore nell\'assegnazione del ruolo. Contatta un amministratore.', ephemeral: true });
      }
    }

    // Game Interactions (Guess, Dice, Blackjack)
    else if (customId.startsWith('guess_') || customId.startsWith('dice_') || customId.startsWith('bj_')) {
      try {
        await handleGameInteraction(interaction, config);
      } catch (err) {
        console.error('Error in game interaction:', err);
        const errMsg = { content: `❌ Errore durante l'azione di gioco: ${err.message}`, ephemeral: true };
        if (interaction.replied || interaction.deferred) await interaction.followUp(errMsg).catch(() => { });
        else await interaction.reply(errMsg).catch(() => { });
      }
    }

    // Ticket Buttons
    else if (customId.startsWith('ticket_')) {
      try {
        await ticketCmd.handleButton(interaction, config);
      } catch (err) {
        console.error(`Error handling ticket button interaction:`, err);
        const errMsg = { content: `❌ Error handling action: ${err.message}`, ephemeral: true };
        if (interaction.replied || interaction.deferred) {
          await interaction.followUp(errMsg).catch(() => { });
        } else {
          await interaction.reply(errMsg).catch(() => { });
        }
      }
    } else if (customId.startsWith('giveaway_')) {
      try {
        await giveawayCmd.handleButton(interaction, config);
      } catch (err) {
        console.error(`Error handling giveaway button interaction:`, err);
        const errMsg = { content: `❌ Error entering giveaway: ${err.message}`, ephemeral: true };
        if (interaction.replied || interaction.deferred) {
          await interaction.followUp(errMsg).catch(() => { });
        } else {
          await interaction.reply(errMsg).catch(() => { });
        }
      }
    } else if (customId.startsWith('legit_vote_')) {
      try {
        await legitCheckCmd.handleButton(interaction, config);
      } catch (err) {
        console.error(`Error handling legit check vote interaction:`, err);
        const errMsg = { content: `❌ Error handling vote: ${err.message}`, ephemeral: true };
        if (interaction.replied || interaction.deferred) {
          await interaction.followUp(errMsg).catch(() => { });
        } else {
          await interaction.reply(errMsg).catch(() => { });
        }
      }
    } else if (customId.startsWith('app_')) {
      try {
        await applicationsCmd.handleButton(interaction, config);
      } catch (err) {
        console.error(`Error handling application button interaction:`, err);
        const errMsg = { content: `❌ Error handling application action: ${err.message}`, ephemeral: true };
        if (interaction.replied || interaction.deferred) {
          await interaction.followUp(errMsg).catch(() => { });
        } else {
          await interaction.reply(errMsg).catch(() => { });
        }
      }
    } else if (customId.startsWith('staffpanel_')) {
      try {
        await staffPanels.handleButton(interaction, config);
      } catch (err) {
        console.error(`Error handling staff panel button interaction:`, err);
        const errMsg = { content: `❌ Error handling action: ${err.message}`, ephemeral: true };
        if (interaction.replied || interaction.deferred) {
          await interaction.followUp(errMsg).catch(() => { });
        } else {
          await interaction.reply(errMsg).catch(() => { });
        }
      }
    } else if (customId.startsWith('luarmor_')) {
      try {
        await luarmorPanel.handleButton(interaction, config);
      } catch (err) {
        console.error(`Error handling Luarmor button interaction:`, err);
        const errMsg = { content: `❌ Error handling Luarmor action: ${err.message}`, ephemeral: true };
        if (interaction.replied || interaction.deferred) {
          await interaction.followUp(errMsg).catch(() => { });
        } else {
          await interaction.reply(errMsg).catch(() => { });
        }
      }
    } else if (customId.startsWith('voice_')) {
      try {
        await voiceCmd.handleButton(interaction, config);
      } catch (err) {
        console.error(`Error handling Pavo Voice button interaction:`, err);
        const errMsg = { content: `❌ Error handling voice action: ${err.message}`, ephemeral: true };
        if (interaction.replied || interaction.deferred) {
          await interaction.followUp(errMsg).catch(() => { });
        } else {
          await interaction.reply(errMsg).catch(() => { });
        }
      }
    }
  }

  // 3. Modals
  else if (interaction.isModalSubmit()) {
    const customId = interaction.customId;

    if (customId.startsWith('guess_modal_')) {
      try {
        await handleGuessModalSubmit(interaction);
      } catch (err) {
        console.error('Error submitting guess modal:', err);
        const errMsg = { content: `❌ Error submitting guess: ${err.message}`, ephemeral: true };
        if (interaction.replied || interaction.deferred) await interaction.followUp(errMsg).catch(() => { });
        else await interaction.reply(errMsg).catch(() => { });
      }
    }
    else if (customId.startsWith('app_modal:')) {
      try {
        await applicationsCmd.handleModal(interaction, config);
      } catch (err) {
        console.error('Error submitting application modal:', err);
        const errMsg = { content: `❌ Error submitting application: ${err.message}`, ephemeral: true };
        if (interaction.replied || interaction.deferred) await interaction.followUp(errMsg).catch(() => { });
        else await interaction.reply(errMsg).catch(() => { });
      }
    }
    else if (customId.startsWith('staffpanel_')) {
      try {
        await staffPanels.handleModal(interaction, config);
      } catch (err) {
        console.error('Error submitting staff purchase modal:', err);
        const errMsg = { content: `❌ Error recording purchase: ${err.message}`, ephemeral: true };
        if (interaction.replied || interaction.deferred) await interaction.followUp(errMsg).catch(() => { });
        else await interaction.reply(errMsg).catch(() => { });
      }
    }
    else if (customId.startsWith('luarmor_modal_')) {
      try {
        await luarmorPanel.handleModal(interaction, config);
      } catch (err) {
        console.error('Error submitting Luarmor modal:', err);
        const errMsg = { content: `❌ Error processing Luarmor request: ${err.message}`, ephemeral: true };
        if (interaction.replied || interaction.deferred) await interaction.followUp(errMsg).catch(() => { });
        else await interaction.reply(errMsg).catch(() => { });
      }
    }
    else if (customId.startsWith('voice_modal_')) {
      try {
        await voiceCmd.handleModal(interaction, config);
      } catch (err) {
        console.error('Error submitting Pavo Voice modal:', err);
        const errMsg = { content: `❌ Error processing voice request: ${err.message}`, ephemeral: true };
        if (interaction.replied || interaction.deferred) await interaction.followUp(errMsg).catch(() => { });
        else await interaction.reply(errMsg).catch(() => { });
      }
    }
    else if (
      customId === 'ticket_purchase_modal' ||
      customId.startsWith('tweak_specs_modal') ||
      customId === 'ticket_add_user_modal' ||
      customId === 'ticket_remove_user_modal'
    ) {
      try {
        await ticketCmd.handleModal(interaction, config);
      } catch (err) {
        console.error(`Error handling modal submit:`, err);
        const errMsg = { content: `❌ Error logging action: ${err.message}`, ephemeral: true };
        if (interaction.replied || interaction.deferred) {
          await interaction.followUp(errMsg).catch(() => { });
        } else {
          await interaction.reply(errMsg).catch(() => { });
        }
      }
    }
  }

  // 4. String Select Menus
  else if (interaction.isStringSelectMenu()) {
    if (interaction.customId === 'ticket_select_product') {
      try {
        await ticketCmd.handleSelectProduct(interaction, config);
      } catch (err) {
        console.error(`Error handling string select interaction:`, err);
        const errMsg = { content: `❌ Error handling selection: ${err.message}`, ephemeral: true };
        if (interaction.replied || interaction.deferred) {
          await interaction.followUp(errMsg).catch(() => { });
        } else {
          await interaction.reply(errMsg).catch(() => { });
        }
      }
    } else if (interaction.customId.startsWith('staffpanel_select_')) {
      try {
        await staffPanels.handleSelectMenu(interaction, config);
      } catch (err) {
        console.error(`Error handling staff panel select interaction:`, err);
        const errMsg = { content: `❌ Error handling selection: ${err.message}`, ephemeral: true };
        if (interaction.replied || interaction.deferred) {
          await interaction.followUp(errMsg).catch(() => { });
        } else {
          await interaction.reply(errMsg).catch(() => { });
        }
      }
    } else if (interaction.customId.startsWith('voice_select_')) {
      try {
        await voiceCmd.handleSelectMenu(interaction, config);
      } catch (err) {
        console.error(`Error handling Pavo Voice select interaction:`, err);
        const errMsg = { content: `❌ Error handling station selection: ${err.message}`, ephemeral: true };
        if (interaction.replied || interaction.deferred) {
          await interaction.followUp(errMsg).catch(() => { });
        } else {
          await interaction.reply(errMsg).catch(() => { });
        }
      }
    }
  }

  // 5. User Select Menus
  else if (interaction.isUserSelectMenu()) {
    if (interaction.customId.startsWith('giveaway_')) {
      try {
        await giveawayCmd.handleUserSelect(interaction, config);
      } catch (err) {
        console.error(`Error handling giveaway user select interaction:`, err);
        const errMsg = { content: `❌ Error updating giveaway winner: ${err.message}`, ephemeral: true };
        if (interaction.replied || interaction.deferred) {
          await interaction.followUp(errMsg).catch(() => { });
        } else {
          await interaction.reply(errMsg).catch(() => { });
        }
      }
    }
  }
});

// ============================================
// Production Error Handling & Resilience
// ============================================

// Discord.js client-level errors (network drops, API errors, etc.)
// These do NOT crash the bot — discord.js reconnects automatically.
client.on('error', error => {
  botStatus.lastError = `client_error: ${error.message}`;
  console.error('[CLIENT ERROR] Discord client encountered an error:', error.message);
});

client.on('shardError', error => {
  botStatus.lastError = `shard_error: ${error.message}`;
  console.error('[SHARD ERROR] Discord gateway shard error:', error.message);
});

client.on('shardDisconnect', (event, id) => {
  botStatus.lastError = `shard_disconnect(${id}): code=${event?.code} reason=${event?.reason || 'none'}`;
  console.warn(`[SHARD DISCONNECT] Shard ${id} disconnected (code=${event?.code}):`, event?.reason || '');
});

client.on('warn', warning => {
  console.warn('[CLIENT WARN]', warning);
});

client.on('disconnect', () => {
  console.warn('[CLIENT] Bot disconnected from Discord gateway. Reconnecting...');
});

client.on('reconnecting', () => {
  console.log('[CLIENT] Reconnecting to Discord gateway...');
});

// Process-level error handling (prevents crash on unhandled errors)
process.on('unhandledRejection', (reason, promise) => {
  console.error('[UNHANDLED REJECTION] Promise:', promise, 'Reason:', reason);
});

process.on('uncaughtException', error => {
  console.error('[UNCAUGHT EXCEPTION]', error);
  // Don't exit — let the bot try to keep running unless it's truly fatal
});

// Graceful shutdown for cloud environments (Render sends SIGTERM on redeploy)
// NOTE: We intentionally do NOT call client.destroy() on SIGTERM so the old container never sends
// OP 4 (channel_id: null) after the new container has already taken over the 24/7 voice session!
async function gracefulShutdown(signal) {
  console.log(`[SHUTDOWN] Received ${signal} signal. Preserving 24/7 voice handoff and flushing database...`);
  try {
    pavoVoice.markShuttingDown();
    await db.flushDatabase();
  } catch (e) {
    console.error('[SHUTDOWN] Error flushing database:', e.message);
  }
  if (signal !== 'SIGTERM') {
    client.destroy();
  }
  process.exit(0);
}

process.on('SIGTERM', () => gracefulShutdown('SIGTERM'));
process.on('SIGINT', () => gracefulShutdown('SIGINT'));

// ============================================
// OAuth2 Verification & HTTP Health Check Server
// ============================================
const PORT = process.env.PORT || 10000;
const oauthServer = new OAuthServer(client, config);
oauthServer.setGiveawayHandler(giveawayCmd);
oauthServer.setBotStatus(botStatus);
let httpServerStarted = false;
function ensureHttpStarted() {
  if (httpServerStarted) return;
  httpServerStarted = true;
  oauthServer.start(PORT);
}
// Safety fallback: open HTTP port after 15s even if Discord Gateway is slow, so Render deploy never times out
setTimeout(ensureHttpStarted, 15000);

// ============================================
// Auto Keep-Alive / Anti-Sleep Ping
// Prevents Render free instances from going to sleep
// ============================================
const https = require('https');

function keepAlivePing() {
  const targetUrls = [...new Set([
    process.env.RENDER_EXTERNAL_URL,
    process.env.PUBLIC_URL,
    config.publicUrl,
    'https://pavo-bot-xaz2.onrender.com',
    process.env.LICENSE_API_URL || 'https://pavo-tweak-suite.onrender.com'
  ].filter(u => u && !String(u).includes('pavo-bot-1.onrender.com')))];

  targetUrls.forEach(baseUrl => {
    try {
      const fullUrl = `${baseUrl.replace(/\/$/, '')}/health`;
      const clientModule = fullUrl.startsWith('https') ? https : http;
      clientModule.get(fullUrl, (res) => {
        res.resume(); // Discard response data
      }).on('error', (err) => {
        // Silent catch for network blips
      });
    } catch (_) { }
  });
}

// Ping every 9 minutes (Render free tier spins down after 15 minutes of inactivity)
setInterval(keepAlivePing, 9 * 60 * 1000);
setTimeout(keepAlivePing, 45 * 1000);

// ============================================
// Start Client
// ============================================
console.log('[STARTUP] Pavo Bot is starting...');
console.log(`[STARTUP] Node.js ${process.version} | discord.js v${require('discord.js').version}`);
console.log(`[STARTUP] Environment: ${process.env.NODE_ENV || 'development'}`);

botStatus.loginState = 'logging_in';
client.login(botToken).catch(err => {
  botStatus.loginState = 'failed';
  botStatus.loginError = err.message;
  ensureHttpStarted();
  console.error("CRITICAL: Failed to login to Discord client:", err.message);
  console.error("Please ensure the DISCORD_TOKEN environment variable contains a valid Bot Token!");
  console.warn("[OAUTH & HEALTH] Keeping HTTP web server online without Discord client.");
});
