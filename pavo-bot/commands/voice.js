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
const pavoVoice = require('../services/pavoVoice');
const staffPanels = require('./staffPanels');

function isVoiceModerator(member, config) {
  if (!member) return false;
  if (member.permissions?.has(PermissionFlagsBits.Administrator)) return true;
  if (member.permissions?.has(PermissionFlagsBits.MuteMembers) || member.permissions?.has(PermissionFlagsBits.MoveMembers)) return true;
  return staffPanels.isAnyStaff(member, config);
}

// ==========================================
// LEADERBOARD EMBED BUILDER
// ==========================================
async function buildVoiceLeaderboardEmbed(guild, sortBy = 'xp') {
  const top = await db.getVoiceLeaderboard(sortBy, 10);
  const medals = ['🥇', '🥈', '🥉'];

  const desc = top.length === 0
    ? '*No Voice XP recorded yet — hop into a voice channel to start earning Voice XP & Pavo Coins!*'
    : top.map((u, idx) => {
        const badge = medals[idx] || `\`#${idx + 1}\``;
        const hrs = ((u.totalMinutes || 0) / 60).toFixed(1);
        return `${badge} <@${u.userId}> — **Lvl ${u.level || 1}** • \`${u.xp || 0} XP\` • \`${hrs}h\` in VC • 🎮 \`${u.gamesWon || 0}\` wins`;
      }).join('\n');

  return new EmbedBuilder()
    .setTitle('🏆 Pavo Voice Leaderboard')
    .setColor('#f59e0b')
    .setDescription(desc)
    .setThumbnail(guild?.iconURL({ dynamic: true }) || null)
    .setFooter({ text: 'Pavo Voice • +15-25 Voice XP & +5 Coins every active minute in VC' })
    .setTimestamp();
}

// ==========================================
// VOICE GAMES RUNNER
// ==========================================
async function launchVoiceGame(interaction, mode, config) {
  const guild = interaction.guild;
  const state = pavoVoice.getGuildState(guild.id, config);
  const vc = interaction.member?.voice?.channel ||
    (state.voiceChannelId ? guild.channels.cache.get(state.voiceChannelId) : null);

  if (!vc || !vc.isVoiceBased()) {
    return interaction.reply({
      content: '❌ Join an active voice channel first to start a **Voice Game**!',
      flags: 64
    });
  }

  const listeners = [...vc.members.filter(m => !m.user.bot).values()];
  if (listeners.length === 0) {
    return interaction.reply({
      content: '❌ There are no active listeners in the voice channel right now.',
      flags: 64
    });
  }

  if (mode === 'trivia') {
    const { gameId, item } = pavoVoice.createTriviaRound(guild.id, vc.id);
    const embed = new EmbedBuilder()
      .setTitle(`🧠 Pavo Voice Trivia — #${vc.name}`)
      .setColor('#3b82f6')
      .setDescription(
        `**Question:**\n### ${item.q}\n\n` +
        `*First listener inside <#${vc.id}> to click the correct button wins **+100 Voice XP** & **+150 Pavo Coins**!*`
      )
      .setFooter({ text: 'Voice Games • 60s to answer' })
      .setTimestamp();

    const row = new ActionRowBuilder().addComponents(
      item.options.map((opt, idx) =>
        new ButtonBuilder()
          .setCustomId(`voice_trivia_ans:${gameId}:${idx}`)
          .setLabel(opt)
          .setStyle(ButtonStyle.Primary)
      )
    );

    return interaction.reply({ embeds: [embed], components: [row] });
  }

  if (mode === 'roulette') {
    const winner = listeners[Math.floor(Math.random() * listeners.length)];
    for (const m of listeners) {
      await db.recordVoiceGameResult(m.id, m.user.username, m.id === winner.id, m.id === winner.id ? 120 : 20);
    }
    await db.addBalance(winner.id, 200, 'Pavo Voice Roulette Winner', 'VOICE_GAME').catch(() => {});

    const embed = new EmbedBuilder()
      .setTitle(`🎯 Pavo Voice Roulette — #${vc.name}`)
      .setColor('#22c55e')
      .setDescription(
        `The chamber spun across **${listeners.length}** voice listener(s) in <#${vc.id}>...\n\n` +
        `🏆 **Survivor & Winner:** <@${winner.id}>\n` +
        `🎁 **Reward:** \`+120 Voice XP\` & \`+200 Pavo Coins\`!`
      )
      .setTimestamp();

    return interaction.reply({ embeds: [embed] });
  }

  if (mode === 'dice') {
    const rolls = listeners.map(m => ({
      member: m,
      roll: Math.floor(Math.random() * 100) + 1
    })).sort((a, b) => b.roll - a.roll);

    const top = rolls[0];
    for (const r of rolls) {
      const won = r.member.id === top.member.id;
      await db.recordVoiceGameResult(r.member.id, r.member.user.username, won, won ? 80 : 15);
    }
    await db.addBalance(top.member.id, 100, 'Pavo Voice Dice Winner', 'VOICE_GAME').catch(() => {});

    const lines = rolls.slice(0, 10).map((r, i) =>
      `${i === 0 ? '👑' : '🎲'} <@${r.member.id}> rolled **${r.roll}**`
    ).join('\n');

    const embed = new EmbedBuilder()
      .setTitle(`🎲 Voice Channel Dice Showdown — #${vc.name}`)
      .setColor('#8b5cf6')
      .setDescription(`${lines}\n\n🏆 <@${top.member.id}> wins **+80 Voice XP** & **+100 Pavo Coins**!`)
      .setTimestamp();

    return interaction.reply({ embeds: [embed] });
  }
}

// ==========================================
// 1. /join COMMAND
// ==========================================
const joinCommand = {
  data: new SlashCommandBuilder()
    .setName('join')
    .setDescription('Connect Pavo Voice to your voice channel (supports 24/7 online mode)')
    .addChannelOption(opt =>
      opt
        .setName('channel')
        .setDescription('Voice channel to join (defaults to your current voice channel)')
        .addChannelTypes(ChannelType.GuildVoice, ChannelType.GuildStageVoice)
        .setRequired(false)
    )
    .addBooleanOption(opt =>
      opt
        .setName('online_247')
        .setDescription('Keep Pavo Voice connected 24/7 in this channel (default: true)')
        .setRequired(false)
    ),

  async execute(interaction, config) {
    const targetVc = interaction.options.getChannel('channel') || interaction.member?.voice?.channel;
    const stay247 = interaction.options.getBoolean('online_247') ?? true;

    if (!targetVc || !targetVc.isVoiceBased()) {
      return interaction.reply({
        content: '❌ Please join a voice channel first or select one in `/join`.',
        flags: 64
      });
    }

    await interaction.deferReply();
    try {
      const state = await pavoVoice.connectToVoice(interaction.guild, targetVc, config, { stay247 });
      if (!state.djUserId) state.djUserId = interaction.user.id;
      if (stay247) {
        await pavoVoice.saveVoiceSettings({ voiceChannel247Id: targetVc.id, enabled247: true });
      }
      pavoVoice.schedulePanelRefresh(interaction.guild.id);

      return interaction.editReply({
        content: `🎙️ **Pavo Voice** connected to <#${targetVc.id}>! ${stay247 ? '🟢 **24/7 Online Mode Enabled**.' : ''}`
      });
    } catch (err) {
      return interaction.editReply({ content: `❌ Failed to join voice channel: ${err.message}` });
    }
  }
};

// ==========================================
// 2. /leave COMMAND
// ==========================================
const leaveCommand = {
  data: new SlashCommandBuilder()
    .setName('leave')
    .setDescription('Disconnect Pavo Voice from the current voice channel'),

  async execute(interaction, config) {
    if (!(await pavoVoice.hasDjPermission(interaction.member, interaction.guild.id, config))) {
      return interaction.reply({
        content: '❌ Only the active DJ or a Staff member can disconnect Pavo Voice.',
        flags: 64
      });
    }

    await pavoVoice.disconnectFromVoice(interaction.guild.id, config);
    await pavoVoice.saveVoiceSettings({ enabled247: false });
    return interaction.reply({ content: '👋 **Pavo Voice** disconnected and disabled 24/7 lock.' });
  }
};

// ==========================================
// 3. /voice MASTER COMMAND SUITE
// ==========================================
const voiceCommand = {
  data: new SlashCommandBuilder()
    .setName('voice')
    .setDescription('Pavo Voice — 24/7 Music, Voice Control Panel, Temp VC, Voice XP, DJ, AFK, Games & Moderation')
    .addSubcommand(sub =>
      sub
        .setName('setup')
        .setDescription('Auto-create Pavo Voice category, Control Panel, 24/7 VC, Join-to-Create Temp VC, AFK & DJ role')
    )
    .addSubcommand(sub =>
      sub
        .setName('panel')
        .setDescription('Post or refresh the 🎙️ Pavo Voice Control Panel in a text channel')
        .addChannelOption(opt =>
          opt
            .setName('channel')
            .setDescription('Target text channel (defaults to current channel)')
            .addChannelTypes(ChannelType.GuildText)
            .setRequired(false)
        )
    )
    .addSubcommand(sub =>
      sub
        .setName('play')
        .setDescription('Play a song, 24/7 radio preset (lofi, phonk, hiphop, gaming), or stream URL')
        .addStringOption(opt =>
          opt
            .setName('query')
            .setDescription('Song name, station (lofi/phonk/hiphop/gaming/synthwave/chill), or direct URL')
            .setRequired(true)
        )
    )
    .addSubcommand(sub =>
      sub.setName('skip').setDescription('Skip the currently playing song')
    )
    .addSubcommand(sub =>
      sub.setName('stop').setDescription('Stop playback and clear the queue')
    )
    .addSubcommand(sub =>
      sub
        .setName('volume')
        .setDescription('Adjust Pavo Voice playback volume (1-200%)')
        .addIntegerOption(opt =>
          opt.setName('percent').setDescription('Volume percentage (1-200)').setMinValue(1).setMaxValue(200).setRequired(true)
        )
    )
    .addSubcommand(sub =>
      sub.setName('queue').setDescription('View the current music queue and DJ')
    )
    .addSubcommand(sub =>
      sub
        .setName('stats')
        .setDescription('Check Voice XP, Level, Voice Hours & Voice Games won')
        .addUserOption(opt => opt.setName('user').setDescription('Member to inspect').setRequired(false))
    )
    .addSubcommand(sub =>
      sub
        .setName('leaderboard')
        .setDescription('Show the server Voice XP & Voice Activity Leaderboard')
        .addStringOption(opt =>
          opt
            .setName('sort')
            .setDescription('Leaderboard ranking metric')
            .addChoices(
              { name: 'Voice XP (Default)', value: 'xp' },
              { name: 'Time in Voice', value: 'minutes' },
              { name: 'Voice Games Won', value: 'games' }
            )
            .setRequired(false)
        )
    )
    .addSubcommand(sub =>
      sub
        .setName('game')
        .setDescription('Start an interactive Voice Game with everyone in your voice channel')
        .addStringOption(opt =>
          opt
            .setName('mode')
            .setDescription('Choose a Voice Game')
            .addChoices(
              { name: '🧠 VC Trivia (+100 XP)', value: 'trivia' },
              { name: '🎯 VC Roulette (+120 XP)', value: 'roulette' },
              { name: '🎲 VC Dice Showdown (+80 XP)', value: 'dice' }
            )
            .setRequired(true)
        )
    )
    .addSubcommand(sub =>
      sub
        .setName('dj')
        .setDescription('Assign a new session DJ or set the server DJ role')
        .addUserOption(opt => opt.setName('user').setDescription('Transfer active DJ to this user').setRequired(false))
        .addRoleOption(opt => opt.setName('dj_role').setDescription('Configure the server DJ role (Admin)').setRequired(false))
    )
    .addSubcommand(sub =>
      sub.setName('afk').setDescription('Move yourself to the AFK voice channel')
    )
    .addSubcommand(sub =>
      sub
        .setName('mod')
        .setDescription('Staff Voice Moderation (mute, unmute, deafen, undeafen, disconnect, move)')
        .addStringOption(opt =>
          opt
            .setName('action')
            .setDescription('Moderation action')
            .addChoices(
              { name: 'Server Mute', value: 'mute' },
              { name: 'Server Unmute', value: 'unmute' },
              { name: 'Server Deafen', value: 'deafen' },
              { name: 'Server Undeafen', value: 'undeafen' },
              { name: 'Disconnect from VC', value: 'disconnect' },
              { name: 'Move to Voice Channel', value: 'move' }
            )
            .setRequired(true)
        )
        .addUserOption(opt => opt.setName('user').setDescription('Target member in voice').setRequired(true))
        .addChannelOption(opt =>
          opt
            .setName('target_channel')
            .setDescription('Destination voice channel (for Move action)')
            .addChannelTypes(ChannelType.GuildVoice, ChannelType.GuildStageVoice)
            .setRequired(false)
        )
        .addStringOption(opt => opt.setName('reason').setDescription('Moderation reason').setRequired(false))
    ),

  async execute(interaction, config) {
    const sub = interaction.options.getSubcommand();
    const guild = interaction.guild;

    // 1. /voice setup (Admin / Staff)
    if (sub === 'setup') {
      if (!interaction.member.permissions?.has(PermissionFlagsBits.Administrator) && !staffPanels.isAnyStaff(interaction.member, config)) {
        return interaction.reply({ content: '❌ Only Administrators or Staff can run `/voice setup`.', flags: 64 });
      }
      await interaction.deferReply({ flags: 64 });

      try {
        await guild.channels.fetch().catch(() => null);
        await guild.roles.fetch().catch(() => null);

        let djRole = guild.roles.cache.find(r => r.name.toLowerCase() === 'pavo dj' || r.name.toLowerCase() === 'dj');
        if (!djRole) {
          djRole = await guild.roles.create({
            name: 'Pavo DJ',
            color: '#6366f1',
            reason: 'Pavo Voice Setup — DJ Role'
          }).catch(() => null);
        }

        let category = guild.channels.cache.find(
          c => c.type === ChannelType.GuildCategory && c.name.toLowerCase().includes('pavo voice')
        );
        if (!category) {
          category = await guild.channels.create({
            name: '🎙️ PAVO VOICE',
            type: ChannelType.GuildCategory
          });
        }

        let controlCh = guild.channels.cache.find(
          c => c.parentId === category.id && c.type === ChannelType.GuildText && c.name.includes('voice-control')
        );
        if (!controlCh) {
          controlCh = await guild.channels.create({
            name: '🎙️│voice-control',
            type: ChannelType.GuildText,
            parent: category.id,
            topic: '🎙️ Pavo Voice Control Panel — Play music, switch 24/7 stations, launch Voice Games & view Leaderboard!'
          });
        }

        let lounge247 = guild.channels.cache.find(
          c => c.parentId === category.id && c.type === ChannelType.GuildVoice && c.name.includes('24/7')
        );
        if (!lounge247) {
          lounge247 = await guild.channels.create({
            name: '🔊 Pavo 24/7 Lounge',
            type: ChannelType.GuildVoice,
            parent: category.id
          });
        }

        let joinToCreate = guild.channels.cache.find(
          c => c.parentId === category.id && c.type === ChannelType.GuildVoice && c.name.toLowerCase().includes('join to create')
        );
        if (!joinToCreate) {
          joinToCreate = await guild.channels.create({
            name: '➕ Join to Create',
            type: ChannelType.GuildVoice,
            parent: category.id
          });
        }

        let afkVc = guild.channels.cache.find(
          c => c.parentId === category.id && c.type === ChannelType.GuildVoice && c.name.toLowerCase().includes('afk')
        );
        if (!afkVc) {
          afkVc = await guild.channels.create({
            name: '💤 AFK Lounge',
            type: ChannelType.GuildVoice,
            parent: category.id,
            permissionOverwrites: [
              {
                id: guild.roles.everyone.id,
                allow: [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.Connect],
                deny: [PermissionFlagsBits.Speak]
              }
            ]
          });
        }

        await pavoVoice.saveVoiceSettings({
          enabled247: true,
          voiceChannel247Id: lounge247.id,
          controlPanelChannelId: controlCh.id,
          joinToCreateChannelId: joinToCreate.id,
          tempCategoryId: category.id,
          afkChannelId: afkVc.id,
          djRoleId: djRole ? djRole.id : ''
        });

        await pavoVoice.connectToVoice(guild, lounge247, config, { stay247: true });
        await pavoVoice.sendOrUpdateVoiceControlPanel(interaction.client, config, controlCh.id);

        return interaction.editReply({
          content:
            `✅ **Pavo Voice System Ready!**\n` +
            `• **Control Panel:** <#${controlCh.id}>\n` +
            `• **24/7 Voice Channel:** <#${lounge247.id}> *(Connected 24/7)*\n` +
            `• **Temporary Voice Generator:** <#${joinToCreate.id}>\n` +
            `• **AFK Channel:** <#${afkVc.id}>\n` +
            `• **DJ Role:** ${djRole ? `<@&${djRole.id}>` : 'Default'}`
        });
      } catch (err) {
        return interaction.editReply({ content: `❌ Setup failed: ${err.message}` });
      }
    }

    // 2. /voice panel
    if (sub === 'panel') {
      if (!interaction.member.permissions?.has(PermissionFlagsBits.Administrator) && !staffPanels.isAnyStaff(interaction.member, config)) {
        return interaction.reply({ content: '❌ Only Staff can post the Voice Control Panel.', flags: 64 });
      }
      await interaction.deferReply({ flags: 64 });
      const ch = interaction.options.getChannel('channel') || interaction.channel;
      await pavoVoice.saveVoiceSettings({ controlPanelChannelId: ch.id });
      const msg = await pavoVoice.sendOrUpdateVoiceControlPanel(interaction.client, config, ch.id);
      if (!msg) return interaction.editReply({ content: `❌ Could not post panel in <#${ch.id}>.` });
      return interaction.editReply({ content: `✅ **🎙️ Pavo Voice Control** posted in <#${ch.id}>!` });
    }

    // 3. /voice play
    if (sub === 'play') {
      const vc = interaction.member?.voice?.channel;
      if (!vc) {
        return interaction.reply({ content: '❌ Join a voice channel first to play music!', flags: 64 });
      }
      await interaction.deferReply({ flags: 64 });
      try {
        const query = interaction.options.getString('query');
        const res = await pavoVoice.enqueueAndPlay(guild, vc, query, interaction.user.id, config);
        return interaction.editReply({
          content: res.startedNow
            ? `▶️ **Now Playing:** **${res.track.title}** — *${res.track.artist}* in <#${vc.id}>!`
            : `➕ **Queued (#${res.position}):** **${res.track.title}** — *${res.track.artist}*`
        });
      } catch (err) {
        return interaction.editReply({ content: `❌ ${err.message}` });
      }
    }

    // 4. /voice skip
    if (sub === 'skip') {
      if (!(await pavoVoice.hasDjPermission(interaction.member, guild.id, config))) {
        return interaction.reply({ content: '❌ Only the DJ or Staff can skip songs.', flags: 64 });
      }
      const ok = pavoVoice.skipTrack(guild.id, config);
      return interaction.reply({ content: ok ? '⏭️ Skipped to the next track!' : 'ℹ️ Nothing is playing right now.', flags: 64 });
    }

    // 5. /voice stop
    if (sub === 'stop') {
      if (!(await pavoVoice.hasDjPermission(interaction.member, guild.id, config))) {
        return interaction.reply({ content: '❌ Only the DJ or Staff can stop playback.', flags: 64 });
      }
      pavoVoice.stopPlayback(guild.id, config);
      return interaction.reply({ content: '⏹️ Playback stopped and queue cleared.', flags: 64 });
    }

    // 6. /voice volume
    if (sub === 'volume') {
      if (!(await pavoVoice.hasDjPermission(interaction.member, guild.id, config))) {
        return interaction.reply({ content: '❌ Only the DJ or Staff can change volume.', flags: 64 });
      }
      const pct = interaction.options.getInteger('percent');
      const v = pavoVoice.setVolume(guild.id, pct, config);
      return interaction.reply({ content: `🔊 Volume set to **${v}%**.`, flags: 64 });
    }

    // 7. /voice queue
    if (sub === 'queue') {
      const state = pavoVoice.getGuildState(guild.id, config);
      const now = state.currentTrack
        ? `**${state.currentTrack.title}** — *${state.currentTrack.artist}*`
        : '*Nothing playing*';
      const list = state.queue.slice(0, 10).map((t, i) => `\`${i + 1}.\` **${t.title}** — *${t.artist}* (<@${t.requestedBy}>)`).join('\n') || '*Queue is empty*';

      const embed = new EmbedBuilder()
        .setTitle('🎶 Pavo Voice Queue')
        .setColor('#4f46e5')
        .setDescription(`**Now Playing:** ${now}\n**DJ:** ${state.djUserId ? `<@${state.djUserId}>` : 'Auto DJ'}\n\n**Upcoming (${state.queue.length}):**\n${list}`)
        .setTimestamp();
      return interaction.reply({ embeds: [embed], flags: 64 });
    }

    // 8. /voice stats
    if (sub === 'stats') {
      const target = interaction.options.getUser('user') || interaction.user;
      const stats = await db.getVoiceStats(target.id, target.username);
      const hours = ((stats.totalMinutes || 0) / 60).toFixed(1);

      const embed = new EmbedBuilder()
        .setTitle(`🎙️ Voice Profile — ${target.username}`)
        .setColor('#4f46e5')
        .setThumbnail(target.displayAvatarURL({ dynamic: true }))
        .addFields(
          { name: '⭐ Voice Level', value: `**Level ${stats.level || 1}**`, inline: true },
          { name: '✨ Voice XP', value: `\`${stats.xp || 0} XP\``, inline: true },
          { name: '⏱️ Voice Time', value: `\`${hours} hrs\` (${stats.totalMinutes || 0}m)`, inline: true },
          { name: '🔊 Sessions Joined', value: `\`${stats.sessions || 0}\``, inline: true },
          { name: '🎮 Games Won', value: `\`${stats.gamesWon || 0} / ${stats.gamesPlayed || 0}\``, inline: true }
        )
        .setFooter({ text: 'Pavo Voice XP System • Persistent DB' })
        .setTimestamp();
      return interaction.reply({ embeds: [embed] });
    }

    // 9. /voice leaderboard
    if (sub === 'leaderboard') {
      const sort = interaction.options.getString('sort') || 'xp';
      const embed = await buildVoiceLeaderboardEmbed(guild, sort);
      return interaction.reply({ embeds: [embed] });
    }

    // 10. /voice game
    if (sub === 'game') {
      const mode = interaction.options.getString('mode');
      return launchVoiceGame(interaction, mode, config);
    }

    // 11. /voice dj
    if (sub === 'dj') {
      const targetUser = interaction.options.getUser('user');
      const djRole = interaction.options.getRole('dj_role');

      if (djRole) {
        if (!interaction.member.permissions?.has(PermissionFlagsBits.Administrator) && !staffPanels.isAnyStaff(interaction.member, config)) {
          return interaction.reply({ content: '❌ Only Staff/Admins can change the server DJ role.', flags: 64 });
        }
        await pavoVoice.saveVoiceSettings({ djRoleId: djRole.id });
        return interaction.reply({ content: `✅ Server DJ role updated to <@&${djRole.id}>.`, flags: 64 });
      }

      if (!(await pavoVoice.hasDjPermission(interaction.member, guild.id, config))) {
        return interaction.reply({ content: '❌ Only the current DJ or Staff can reassign DJ.', flags: 64 });
      }

      const state = pavoVoice.getGuildState(guild.id, config);
      state.djUserId = targetUser ? targetUser.id : interaction.user.id;
      pavoVoice.schedulePanelRefresh(guild.id);
      return interaction.reply({ content: `🎧 Active session **DJ** is now <@${state.djUserId}>!` });
    }

    // 12. /voice afk
    if (sub === 'afk') {
      const settings = await pavoVoice.getVoiceSettings(config);
      const afkId = settings.afkChannelId || guild.afkChannelId;
      if (!interaction.member?.voice?.channel) {
        return interaction.reply({ content: 'ℹ️ You are not currently in a voice channel.', flags: 64 });
      }
      if (!afkId) {
        return interaction.reply({ content: '⚠️ No AFK voice channel configured yet. Ask an admin to run `/voice setup`.', flags: 64 });
      }
      const afkCh = guild.channels.cache.get(afkId);
      if (!afkCh) {
        return interaction.reply({ content: '⚠️ Configured AFK channel no longer exists.', flags: 64 });
      }
      await interaction.member.voice.setChannel(afkCh, 'User toggled /voice afk');
      return interaction.reply({ content: `💤 Moved you to <#${afkCh.id}>. Unmute & rejoin any VC whenever you're back!`, flags: 64 });
    }

    // 13. /voice mod (Voice Moderation)
    if (sub === 'mod') {
      if (!isVoiceModerator(interaction.member, config)) {
        return interaction.reply({ content: '❌ Only Staff / Voice Moderators can use `/voice mod`.', flags: 64 });
      }

      const action = interaction.options.getString('action');
      const targetUser = interaction.options.getUser('user');
      const destChannel = interaction.options.getChannel('target_channel');
      const reason = interaction.options.getString('reason') || `Voice moderation by ${interaction.user.tag}`;

      const targetMember = await guild.members.fetch(targetUser.id).catch(() => null);
      if (!targetMember || !targetMember.voice?.channel) {
        return interaction.reply({ content: `❌ <@${targetUser.id}> is not currently connected to a voice channel.`, flags: 64 });
      }

      try {
        if (action === 'mute') {
          await targetMember.voice.setMute(true, reason);
          return interaction.reply({ content: `🔇 Server-muted <@${targetUser.id}> in voice. *(Reason: ${reason})*` });
        }
        if (action === 'unmute') {
          await targetMember.voice.setMute(false, reason);
          return interaction.reply({ content: `🔊 Unmuted <@${targetUser.id}> in voice.` });
        }
        if (action === 'deafen') {
          await targetMember.voice.setDeaf(true, reason);
          return interaction.reply({ content: `🙉 Server-deafened <@${targetUser.id}> in voice. *(Reason: ${reason})*` });
        }
        if (action === 'undeafen') {
          await targetMember.voice.setDeaf(false, reason);
          return interaction.reply({ content: `🎧 Undeafened <@${targetUser.id}> in voice.` });
        }
        if (action === 'disconnect') {
          await targetMember.voice.disconnect(reason);
          return interaction.reply({ content: `👢 Disconnected <@${targetUser.id}> from voice. *(Reason: ${reason})*` });
        }
        if (action === 'move') {
          if (!destChannel || !destChannel.isVoiceBased()) {
            return interaction.reply({ content: '❌ Please specify `target_channel` when using the `move` action.', flags: 64 });
          }
          await targetMember.voice.setChannel(destChannel, reason);
          return interaction.reply({ content: `➡️ Moved <@${targetUser.id}> to <#${destChannel.id}>.` });
        }
      } catch (err) {
        return interaction.reply({ content: `❌ Moderation action failed: ${err.message}`, flags: 64 });
      }
    }
  }
};

// ==========================================
// 4. INTERACTION HANDLERS (Control Panel, Games, Temp Rooms)
// ==========================================
async function handleButton(interaction, config) {
  const customId = interaction.customId;
  const guild = interaction.guild;
  const member = interaction.member;

  // --- CONTROL PANEL BUTTONS ---
  if (customId === 'voice_ctl_play') {
    const modal = new ModalBuilder()
      .setCustomId('voice_modal_play')
      .setTitle('Pavo Voice — Play Music');

    modal.addComponents(
      new ActionRowBuilder().addComponents(
        new TextInputBuilder()
          .setCustomId('song_query')
          .setLabel('Song Name, Station Preset, or Stream URL')
          .setStyle(TextInputStyle.Short)
          .setPlaceholder('e.g. Travis Scott, lofi, phonk, hiphop, or https://...')
          .setRequired(true)
          .setMaxLength(200)
      )
    );
    return interaction.showModal(modal);
  }

  if (customId === 'voice_ctl_skip') {
    if (!(await pavoVoice.hasDjPermission(member, guild.id, config))) {
      return interaction.reply({ content: '❌ Only the active DJ or Staff can skip songs.', flags: 64 });
    }
    const ok = pavoVoice.skipTrack(guild.id, config);
    return interaction.reply({ content: ok ? '⏭️ Skipped track!' : 'ℹ️ Nothing is currently playing.', flags: 64 });
  }

  if (customId === 'voice_ctl_volume') {
    if (!(await pavoVoice.hasDjPermission(member, guild.id, config))) {
      return interaction.reply({ content: '❌ Only the active DJ or Staff can adjust volume.', flags: 64 });
    }
    const modal = new ModalBuilder()
      .setCustomId('voice_modal_volume')
      .setTitle('Pavo Voice — Set Volume');

    modal.addComponents(
      new ActionRowBuilder().addComponents(
        new TextInputBuilder()
          .setCustomId('volume_val')
          .setLabel('Volume Percentage (1 - 200)')
          .setStyle(TextInputStyle.Short)
          .setPlaceholder('e.g. 80 or 100')
          .setRequired(true)
          .setMaxLength(5)
      )
    );
    return interaction.showModal(modal);
  }

  if (customId === 'voice_ctl_stop') {
    if (!(await pavoVoice.hasDjPermission(member, guild.id, config))) {
      return interaction.reply({ content: '❌ Only the active DJ or Staff can stop playback.', flags: 64 });
    }
    pavoVoice.stopPlayback(guild.id, config);
    return interaction.reply({ content: '⏹️ Stopped playback and cleared the queue.', flags: 64 });
  }

  if (customId === 'voice_ctl_dj') {
    const state = pavoVoice.getGuildState(guild.id, config);
    const vc = member?.voice?.channel;
    if (!vc) {
      return interaction.reply({ content: '❌ Join the voice channel first to claim DJ!', flags: 64 });
    }
    if (!(await pavoVoice.hasDjPermission(member, guild.id, config))) {
      return interaction.reply({
        content: `ℹ️ <@${state.djUserId}> is currently active in the voice channel as DJ.`,
        flags: 64
      });
    }
    state.djUserId = interaction.user.id;
    pavoVoice.schedulePanelRefresh(guild.id);
    return interaction.reply({ content: `🎧 You (<@${interaction.user.id}>) are now the active **DJ**!`, flags: 64 });
  }

  if (customId === 'voice_ctl_games') {
    const row = new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId('voice_game_start:trivia').setLabel('VC Trivia').setEmoji('🧠').setStyle(ButtonStyle.Primary),
      new ButtonBuilder().setCustomId('voice_game_start:roulette').setLabel('VC Roulette').setEmoji('🎯').setStyle(ButtonStyle.Success),
      new ButtonBuilder().setCustomId('voice_game_start:dice').setLabel('VC Dice Showdown').setEmoji('🎲').setStyle(ButtonStyle.Secondary)
    );
    return interaction.reply({
      content: '🎮 **Pavo Voice Games** — Pick a game to play live with everyone in your voice channel:',
      components: [row],
      flags: 64
    });
  }

  if (customId.startsWith('voice_game_start:')) {
    const mode = customId.split(':')[1];
    return launchVoiceGame(interaction, mode, config);
  }

  if (customId.startsWith('voice_trivia_ans:')) {
    const [, gameId, idxStr] = customId.split(':');
    const game = pavoVoice.activeTriviaGames.get(gameId);
    if (!game || Date.now() > game.expiresAt) {
      return interaction.reply({ content: '⌛ This trivia round has ended.', flags: 64 });
    }
    if (game.winnerId) {
      return interaction.reply({ content: `ℹ️ <@${game.winnerId}> already won this round!`, flags: 64 });
    }
    if (member?.voice?.channelId !== game.voiceChannelId) {
      return interaction.reply({ content: `❌ Join <#${game.voiceChannelId}> to participate in Voice Trivia!`, flags: 64 });
    }

    const chosen = parseInt(idxStr, 10);
    if (chosen !== game.answerIndex) {
      await db.recordVoiceGameResult(interaction.user.id, interaction.user.username, false, 10);
      return interaction.reply({ content: '❌ Wrong answer! (+10 participation Voice XP)', flags: 64 });
    }

    game.winnerId = interaction.user.id;
    pavoVoice.activeTriviaGames.delete(gameId);
    await db.recordVoiceGameResult(interaction.user.id, interaction.user.username, true, 100);
    await db.addBalance(interaction.user.id, 150, 'Voice Trivia Winner', 'VOICE_GAME').catch(() => {});

    const disabledRow = new ActionRowBuilder().addComponents(
      game.options.map((opt, idx) =>
        new ButtonBuilder()
          .setCustomId(`voice_trivia_done:${idx}`)
          .setLabel(opt)
          .setStyle(idx === game.answerIndex ? ButtonStyle.Success : ButtonStyle.Secondary)
          .setDisabled(true)
      )
    );

    await interaction.update({
      content: `🏆 <@${interaction.user.id}> answered correctly (**${game.options[game.answerIndex]}**) and won **+100 Voice XP** & **+150 Pavo Coins**!`,
      components: [disabledRow]
    });
    return;
  }

  if (customId === 'voice_ctl_afk') {
    const settings = await pavoVoice.getVoiceSettings(config);
    const afkId = settings.afkChannelId || guild.afkChannelId;
    if (!member?.voice?.channel) {
      return interaction.reply({ content: 'ℹ️ Join a voice channel first to move to AFK.', flags: 64 });
    }
    if (!afkId || !guild.channels.cache.has(afkId)) {
      return interaction.reply({ content: '⚠️ No AFK voice channel is configured yet (`/voice setup`).', flags: 64 });
    }
    await member.voice.setChannel(afkId, 'Pavo Voice AFK Button').catch(() => {});
    return interaction.reply({ content: `💤 Moved you to <#${afkId}>!`, flags: 64 });
  }

  if (customId === 'voice_ctl_lb') {
    const embed = await buildVoiceLeaderboardEmbed(guild, 'xp');
    return interaction.reply({ embeds: [embed], flags: 64 });
  }

  // --- TEMPORARY VOICE ROOM OWNER CONTROLS ---
  if (customId.startsWith('voice_temp_')) {
    const room = pavoVoice.tempRooms.get(interaction.channelId);
    if (!room) {
      return interaction.reply({ content: 'ℹ️ This channel is not an active temporary voice room.', flags: 64 });
    }
    if (room.ownerId !== interaction.user.id && !isVoiceModerator(member, config)) {
      return interaction.reply({ content: '❌ Only the temporary room owner can use these controls.', flags: 64 });
    }

    if (customId === 'voice_temp_lock') {
      await interaction.channel.permissionOverwrites.edit(guild.roles.everyone.id, { Connect: false });
      return interaction.reply({ content: '🔒 Temporary room **locked**.', flags: 64 });
    }
    if (customId === 'voice_temp_unlock') {
      await interaction.channel.permissionOverwrites.edit(guild.roles.everyone.id, { Connect: true });
      return interaction.reply({ content: '🔓 Temporary room **unlocked**.', flags: 64 });
    }
    if (customId === 'voice_temp_limit') {
      const modal = new ModalBuilder().setCustomId('voice_modal_temp_limit').setTitle('Set Room User Limit');
      modal.addComponents(
        new ActionRowBuilder().addComponents(
          new TextInputBuilder()
            .setCustomId('limit_val')
            .setLabel('Max Users (0 = Unlimited, 1 - 99)')
            .setStyle(TextInputStyle.Short)
            .setPlaceholder('e.g. 5')
            .setRequired(true)
        )
      );
      return interaction.showModal(modal);
    }
    if (customId === 'voice_temp_rename') {
      const modal = new ModalBuilder().setCustomId('voice_modal_temp_rename').setTitle('Rename Temporary Room');
      modal.addComponents(
        new ActionRowBuilder().addComponents(
          new TextInputBuilder()
            .setCustomId('room_name')
            .setLabel('New Room Name')
            .setStyle(TextInputStyle.Short)
            .setPlaceholder('e.g. Gaming Squad')
            .setRequired(true)
            .setMaxLength(50)
        )
      );
      return interaction.showModal(modal);
    }
    if (customId === 'voice_temp_kick') {
      const modal = new ModalBuilder().setCustomId('voice_modal_temp_kick').setTitle('Disconnect User from Room');
      modal.addComponents(
        new ActionRowBuilder().addComponents(
          new TextInputBuilder()
            .setCustomId('kick_user')
            .setLabel('User ID or Mention')
            .setStyle(TextInputStyle.Short)
            .setPlaceholder('e.g. 123456789012345678')
            .setRequired(true)
        )
      );
      return interaction.showModal(modal);
    }
  }
}

async function handleSelectMenu(interaction, config) {
  if (interaction.customId === 'voice_select_station') {
    const stationKey = interaction.values[0];
    const settings = await pavoVoice.getVoiceSettings(config);
    const state = pavoVoice.getGuildState(interaction.guild.id, config);

    const targetVc = interaction.member?.voice?.channel ||
      (state.voiceChannelId ? interaction.guild.channels.cache.get(state.voiceChannelId) : null) ||
      (settings.voiceChannel247Id ? interaction.guild.channels.cache.get(settings.voiceChannel247Id) : null);

    if (!targetVc || !targetVc.isVoiceBased()) {
      return interaction.reply({
        content: '❌ Join a voice channel first (or run `/voice setup`) to play a 24/7 station!',
        flags: 64
      });
    }

    await interaction.deferReply({ flags: 64 });
    try {
      const res = await pavoVoice.enqueueAndPlay(interaction.guild, targetVc, stationKey, interaction.user.id, config);
      return interaction.editReply({
        content: res.startedNow
          ? `📻 **Now Streaming:** **${res.track.title}** in <#${targetVc.id}>!`
          : `➕ **Added Station to Queue (#${res.position}):** **${res.track.title}**`
      });
    } catch (err) {
      return interaction.editReply({ content: `❌ ${err.message}` });
    }
  }
}

async function handleModal(interaction, config) {
  const customId = interaction.customId;
  const guild = interaction.guild;

  if (customId === 'voice_modal_play') {
    const settings = await pavoVoice.getVoiceSettings(config);
    const state = pavoVoice.getGuildState(guild.id, config);
    const targetVc = interaction.member?.voice?.channel ||
      (state.voiceChannelId ? guild.channels.cache.get(state.voiceChannelId) : null) ||
      (settings.voiceChannel247Id ? guild.channels.cache.get(settings.voiceChannel247Id) : null);

    if (!targetVc || !targetVc.isVoiceBased()) {
      return interaction.reply({
        content: '❌ Please join a voice channel first before pressing **Play**!',
        flags: 64
      });
    }

    await interaction.deferReply({ flags: 64 });
    try {
      const query = interaction.fields.getTextInputValue('song_query').trim();
      const res = await pavoVoice.enqueueAndPlay(guild, targetVc, query, interaction.user.id, config);
      return interaction.editReply({
        content: res.startedNow
          ? `▶️ **Now Playing:** **${res.track.title}** — *${res.track.artist}* in <#${targetVc.id}>!`
          : `➕ **Added to Queue (#${res.position}):** **${res.track.title}** — *${res.track.artist}*`
      });
    } catch (err) {
      return interaction.editReply({ content: `❌ ${err.message}` });
    }
  }

  if (customId === 'voice_modal_volume') {
    const raw = interaction.fields.getTextInputValue('volume_val').trim();
    const num = parseInt(raw, 10);
    if (isNaN(num) || num < 1 || num > 200) {
      return interaction.reply({ content: '❌ Please enter a volume between `1` and `200`.', flags: 64 });
    }
    const v = pavoVoice.setVolume(guild.id, num, config);
    return interaction.reply({ content: `🔊 Volume updated to **${v}%**.`, flags: 64 });
  }

  if (customId === 'voice_modal_temp_limit') {
    const lim = Math.max(0, Math.min(99, parseInt(interaction.fields.getTextInputValue('limit_val'), 10) || 0));
    await interaction.channel.setUserLimit(lim).catch(() => {});
    return interaction.reply({ content: `👥 Room user limit set to **${lim === 0 ? 'Unlimited' : lim}**.`, flags: 64 });
  }

  if (customId === 'voice_modal_temp_rename') {
    const name = interaction.fields.getTextInputValue('room_name').trim().slice(0, 50);
    await interaction.channel.setName(`🔊 ${name}`).catch(() => {});
    return interaction.reply({ content: `✏️ Room renamed to **🔊 ${name}**!`, flags: 64 });
  }

  if (customId === 'voice_modal_temp_kick') {
    const uid = interaction.fields.getTextInputValue('kick_user').replace(/[<@!>]/g, '').trim();
    const m = await guild.members.fetch(uid).catch(() => null);
    if (!m || m.voice?.channelId !== interaction.channelId) {
      return interaction.reply({ content: '❌ That user is not in your temporary room.', flags: 64 });
    }
    await m.voice.disconnect('Removed by temporary room owner');
    return interaction.reply({ content: `👢 Disconnected <@${m.id}> from your room.`, flags: 64 });
  }
}

module.exports = {
  commands: [joinCommand, leaveCommand, voiceCommand],
  handleButton,
  handleSelectMenu,
  handleModal
};
