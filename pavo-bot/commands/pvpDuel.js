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

const GAMBLING_CHANNEL_ID = '1586215621589475418';
const MAX_DOUBLES = 2;
const SETUP_TTL_MS = 5 * 60 * 1000;
const MATCH_TTL_MS = 20 * 60 * 1000;
const REMINDER_EVERY_N_MESSAGES = 15;

// In-memory state (auto-pruned by TTL)
const pendingSetups = new Map(); // setupId -> { challengerId, opponentId, rounds, createdAt }
const activeMatches = new Map(); // matchId -> match state
let gamblingMsgCounter = 0;
let lastReminderMsgId = null;

function pruneExpired() {
  const now = Date.now();
  for (const [id, s] of pendingSetups.entries()) {
    if (now - s.createdAt > SETUP_TTL_MS) pendingSetups.delete(id);
  }
  for (const [id, m] of activeMatches.entries()) {
    if (now - m.updatedAt > MATCH_TTL_MS) activeMatches.delete(id);
  }
}

function makeId(prefix) {
  return `${prefix}_${crypto.randomBytes(4).toString('hex')}`;
}

function roundsToWin(totalRounds) {
  if (totalRounds === 3) return 2;
  if (totalRounds === 5) return 3;
  return 1;
}

function buildSetupPayload(setupId, setup) {
  const roundsLabel =
    setup.rounds === 1 ? '1 Round (Sudden Death)' :
    setup.rounds === 3 ? '3 Rounds (Best of 3)' :
    '5 Rounds (Best of 5)';

  const embed = new EmbedBuilder()
    .setColor(0x8B5CF6)
    .setTitle('Pavo PvP Duel — Setup')
    .setDescription(
      'Select your opponent and the number of rounds below.\n' +
      'Only you can see this setup menu. Once you send the challenge, it will be posted in the channel for your opponent to accept.'
    )
    .addFields(
      { name: 'Opponent', value: setup.opponentId ? `<@${setup.opponentId}>` : '*Not selected yet*', inline: true },
      { name: 'Rounds', value: roundsLabel, inline: true },
      { name: 'Range', value: '1 – 50 (Higher / Lower)', inline: true }
    )
    .setFooter({ text: 'Winner gets up to 2x Double-or-Nothing options (up to 4x stakes)' });

  const userRow = new ActionRowBuilder().addComponents(
    new UserSelectMenuBuilder()
      .setCustomId(`pvpduel_sel_user:${setupId}`)
      .setPlaceholder('Choose your opponent...')
      .setMinValues(1)
      .setMaxValues(1)
  );

  const roundsRow = new ActionRowBuilder().addComponents(
    new StringSelectMenuBuilder()
      .setCustomId(`pvpduel_sel_rounds:${setupId}`)
      .setPlaceholder('Select number of rounds')
      .addOptions([
        { label: '1 Round (First to 1)', value: '1', default: setup.rounds === 1 },
        { label: '3 Rounds (Best of 3)', value: '3', default: setup.rounds === 3 },
        { label: '5 Rounds (Best of 5)', value: '5', default: setup.rounds === 5 },
      ])
  );

  const actionRow = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId(`pvpduel_send:${setupId}`)
      .setLabel('Send Challenge')
      .setStyle(ButtonStyle.Success)
      .setDisabled(!setup.opponentId),
    new ButtonBuilder()
      .setCustomId(`pvpduel_cancel_setup:${setupId}`)
      .setLabel('Cancel')
      .setStyle(ButtonStyle.Secondary)
  );

  return { embeds: [embed], components: [userRow, roundsRow, actionRow] };
}

function buildChallengePayload(match) {
  const roundsText =
    match.totalRounds === 1 ? '1 Round' :
    `Best of ${match.totalRounds} (First to ${match.targetWins})`;

  const embed = new EmbedBuilder()
    .setColor(0xF59E0B)
    .setTitle('Pavo PvP Number Duel — Challenge')
    .setDescription(
      `<@${match.challengerId}> has challenged <@${match.opponentId}> to a **1–50 Number Duel**!\n\n` +
      `Only <@${match.opponentId}> can accept or decline this match.`
    )
    .addFields(
      { name: 'Challenger', value: `<@${match.challengerId}>`, inline: true },
      { name: 'Opponent', value: `<@${match.opponentId}>`, inline: true },
      { name: 'Format', value: roundsText, inline: true }
    )
    .setFooter({ text: 'Take turns guessing a secret number between 1 and 50 • Winner can Double up to 2x' });

  const row = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId(`pvpduel_accept:${match.id}`)
      .setLabel('Accept Challenge')
      .setStyle(ButtonStyle.Success),
    new ButtonBuilder()
      .setCustomId(`pvpduel_decline:${match.id}`)
      .setLabel('Decline')
      .setStyle(ButtonStyle.Danger)
  );

  return { content: `<@${match.opponentId}>`, embeds: [embed], components: [row] };
}

function buildGamePayload(match) {
  const isDoubleRound = match.doublesUsed > 0;
  const headerTitle = isDoubleRound
    ? `Pavo PvP Duel — DOUBLE ROUND (${match.multiplier}x STAKES)`
    : `Pavo PvP Duel — Round ${match.roundNumber}${match.totalRounds > 1 ? ` (First to ${match.targetWins})` : ''}`;

  const lastHint = match.lastGuessText || 'No guesses yet — make the opening move!';

  const embed = new EmbedBuilder()
    .setColor(isDoubleRound ? 0xEF4444 : 0x10B981)
    .setTitle(headerTitle)
    .setDescription(
      `**Your turn <@${match.currentTurnId}>!**\n` +
      `Pick a number from **${match.displayMin}** to **${match.displayMax}**.\n\n` +
      `> ${lastHint}`
    )
    .addFields(
      { name: 'Players & Score', value: `<@${match.challengerId}> **${match.scores[match.challengerId]}** — **${match.scores[match.opponentId]}** <@${match.opponentId}>`, inline: true },
      { name: 'Current Range', value: `**${match.displayMin} – ${match.displayMax}**`, inline: true },
      { name: 'Stakes', value: `**${match.multiplier}x**`, inline: true }
    )
    .setFooter({ text: 'Click "Pick a Number" or type the number directly in chat' });

  const row = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId(`pvpduel_pick_btn:${match.id}`)
      .setLabel(`Pick a Number (${match.displayMin}–${match.displayMax})`)
      .setStyle(ButtonStyle.Primary)
  );

  return { content: `<@${match.currentTurnId}> — your turn! Pick a number from **${match.displayMin}** to **${match.displayMax}**.`, embeds: [embed], components: [row] };
}

function buildResultPayload(match, finalLocked) {
  const canDouble = !finalLocked && match.doublesUsed < MAX_DOUBLES;
  const nextMult = match.multiplier * 2;
  const doublesLeft = MAX_DOUBLES - match.doublesUsed;

  const embed = new EmbedBuilder()
    .setColor(finalLocked ? 0x10B981 : 0xF59E0B)
    .setTitle(finalLocked ? `Match Complete — ${match.multiplier}x Stakes` : `Winner Decided! (${match.multiplier}x Stakes)`)
    .setDescription(
      `<@${match.winnerId}> found the secret number **${match.secret}** and won the match!\n\n` +
      `<@${match.loserId}> owes **${match.multiplier}x** the agreed stake.` +
      (canDouble
        ? `\n\n**<@${match.winnerId}>**, you can push your luck and **Double to ${nextMult}x** (${doublesLeft} double${doublesLeft === 1 ? '' : 's'} remaining) or **Finish & Collect** now.`
        : '\n\nMatch finalized.')
    )
    .addFields(
      { name: 'Winner', value: `<@${match.winnerId}>`, inline: true },
      { name: 'Loser', value: `<@${match.loserId}>`, inline: true },
      { name: 'Final Multiplier', value: `**${match.multiplier}x**`, inline: true }
    )
    .setFooter({ text: `Final Score: ${match.scores[match.challengerId]} – ${match.scores[match.opponentId]}` });

  const components = [];
  if (canDouble) {
    components.push(
      new ActionRowBuilder().addComponents(
        new ButtonBuilder()
          .setCustomId(`pvpduel_double:${match.id}`)
          .setLabel(`Double Stakes (${nextMult}x)`)
          .setStyle(ButtonStyle.Danger),
        new ButtonBuilder()
          .setCustomId(`pvpduel_finish:${match.id}`)
          .setLabel(`Finish & Collect (${match.multiplier}x)`)
          .setStyle(ButtonStyle.Success)
      )
    );
  }

  return {
    content: canDouble ? `<@${match.winnerId}> — Double to **${nextMult}x** or Collect **${match.multiplier}x**?` : `<@${match.winnerId}> wins (**${match.multiplier}x** stakes)!`,
    embeds: [embed],
    components,
  };
}

function startNewRound(match, firstTurnId) {
  match.secret = crypto.randomInt(1, 51); // 1..50 inclusive
  match.displayMin = 1;
  match.displayMax = 50;
  match.minValid = 1;
  match.maxValid = 50;
  match.currentTurnId = firstTurnId;
  match.lastGuessText = match.doublesUsed > 0
    ? `DOUBLE STAKES ACTIVATED (**${match.multiplier}x**)! New secret number rolled between 1 and 50.`
    : `Round ${match.roundNumber} started — secret number rolled between 1 and 50.`;
  match.status = 'playing';
  match.updatedAt = Date.now();
}

async function processGuess(match, guess, channel, interactionToUpdate) {
  if (match.status !== 'playing') return;
  const guesserId = match.currentTurnId;
  const otherId = guesserId === match.challengerId ? match.opponentId : match.challengerId;

  if (guess === match.secret) {
    match.scores[guesserId] = (match.scores[guesserId] || 0) + 1;
    match.updatedAt = Date.now();

    const wonDoubleRound = match.doublesUsed > 0;
    const reachedTarget = wonDoubleRound || match.scores[guesserId] >= match.targetWins;

    if (reachedTarget) {
      match.status = 'post_match';
      match.winnerId = guesserId;
      match.loserId = otherId;
      const finalLocked = match.doublesUsed >= MAX_DOUBLES;
      if (finalLocked) match.status = 'finished';

      const payload = buildResultPayload(match, finalLocked);
      if (interactionToUpdate) {
        await interactionToUpdate.update(payload);
      } else if (match.messageId && channel) {
        const msg = await channel.messages.fetch(match.messageId).catch(() => null);
        if (msg) await msg.edit(payload).catch(() => {});
        else await channel.send(payload).catch(() => {});
      }
      if (finalLocked) activeMatches.delete(match.id);
      return;
    }

    // Won this round, start next round in Best-of-N
    const prevSecret = match.secret;
    match.roundNumber += 1;
    startNewRound(match, otherId);
    match.lastGuessText = `<@${guesserId}> guessed **${prevSecret}** and won Round ${match.roundNumber - 1}! New number rolled for Round ${match.roundNumber}.`;

    const payload = buildGamePayload(match);
    if (interactionToUpdate) {
      await interactionToUpdate.update(payload);
    } else if (match.messageId && channel) {
      const msg = await channel.messages.fetch(match.messageId).catch(() => null);
      if (msg) await msg.edit(payload).catch(() => {});
    }
    return;
  }

  // Wrong guess -> narrow range & swap turn
  if (guess < match.secret) {
    match.displayMin = guess;
    match.minValid = Math.min(50, guess + 1);
    match.lastGuessText = `<@${guesserId}> picked **${guess}** — the secret number is **HIGHER** than ${guess}!`;
  } else {
    match.displayMax = guess;
    match.maxValid = Math.max(1, guess - 1);
    match.lastGuessText = `<@${guesserId}> picked **${guess}** — the secret number is **LOWER** than ${guess}!`;
  }

  match.currentTurnId = otherId;
  match.updatedAt = Date.now();

  const payload = buildGamePayload(match);
  if (interactionToUpdate) {
    await interactionToUpdate.update(payload);
  } else if (match.messageId && channel) {
    const msg = await channel.messages.fetch(match.messageId).catch(() => null);
    if (msg) await msg.edit(payload).catch(() => {});
  }
}

module.exports = {
  GAMBLING_CHANNEL_ID,

  data: new SlashCommandBuilder()
    .setName('gambling')
    .setDescription('Challenge another member to a 1–50 PvP Number Duel (Gambling channel only)'),

  async execute(interaction) {
    pruneExpired();
    if (interaction.channelId !== GAMBLING_CHANNEL_ID) {
      return interaction.reply({
        content: `This command only works in <#${GAMBLING_CHANNEL_ID}>.`,
        ephemeral: true,
      });
    }
    const setupId = makeId('s');
    const setup = {
      challengerId: interaction.user.id,
      opponentId: null,
      rounds: 1,
      createdAt: Date.now(),
    };
    pendingSetups.set(setupId, setup);
    return interaction.reply({ ...buildSetupPayload(setupId, setup), ephemeral: true });
  },

  async handleChatMessage(message) {
    if (!message.guild || message.author.bot) return false;
    if (message.channelId !== GAMBLING_CHANNEL_ID) return false;

    pruneExpired();
    const content = (message.content || '').trim();

    // Auto-guide reminder every 15 messages in Gambling General
    gamblingMsgCounter += 1;
    if (gamblingMsgCounter >= REMINDER_EVERY_N_MESSAGES) {
      gamblingMsgCounter = 0;
      if (lastReminderMsgId) {
        const prev = await message.channel.messages.fetch(lastReminderMsgId).catch(() => null);
        if (prev) await prev.delete().catch(() => {});
        lastReminderMsgId = null;
      }
      const guideEmbed = new EmbedBuilder()
        .setColor(0x8B5CF6)
        .setTitle('How to Play — Pavo PvP Duel')
        .setDescription(
          'Want to duel someone right here? Type **`,gambling`** (or **`/gambling`**) in this channel!\n\n' +
          '• **Private Setup** — Pick your opponent & rounds (`1`, `Best of 3`, or `Best of 5`) privately.\n' +
          '• **1–50 Higher / Lower** — Take turns guessing the secret number until someone hits it.\n' +
          '• **Double or Nothing** — The winner can push stakes up to **2x** or **4x**!'
        )
        .setFooter({ text: 'Pavo Service • Also play Pavo Tower at pavoservice.xyz' });
      const sentGuide = await message.channel.send({ embeds: [guideEmbed] }).catch(() => null);
      if (sentGuide) lastReminderMsgId = sentGuide.id;
    }

    // 1. Trigger `,gambling`
    if (content.toLowerCase() === ',gambling') {
      const setupId = makeId('s');
      const setup = {
        challengerId: message.author.id,
        opponentId: null,
        rounds: 1,
        createdAt: Date.now(),
      };
      pendingSetups.set(setupId, setup);

      const promptRow = new ActionRowBuilder().addComponents(
        new ButtonBuilder()
          .setCustomId(`pvpduel_open_setup:${setupId}`)
          .setLabel('Open Private Duel Setup')
          .setStyle(ButtonStyle.Primary)
      );

      const promptMsg = await message.reply({
        content: `<@${message.author.id}> click below to choose your opponent & rounds privately (only you will see the setup):`,
        components: [promptRow],
      });

      // Auto-clean the temporary trigger button after 45s
      setTimeout(() => {
        promptMsg.delete().catch(() => {});
      }, 45000);
      return true;
    }

    // 2. Direct number guess in chat by the active turn player
    if (/^\d{1,2}$/.test(content)) {
      const guess = parseInt(content, 10);
      for (const match of activeMatches.values()) {
        if (
          match.channelId === message.channelId &&
          match.status === 'playing' &&
          match.currentTurnId === message.author.id
        ) {
          if (guess < match.minValid || guess > match.maxValid) {
            const warn = await message.reply(
              `<@${message.author.id}> pick a valid number strictly inside **${match.displayMin} – ${match.displayMax}** (valid: ${match.minValid}–${match.maxValid}).`
            ).catch(() => null);
            setTimeout(() => {
              message.delete().catch(() => {});
              if (warn) warn.delete().catch(() => {});
            }, 3500);
            return true;
          }
          await message.delete().catch(() => {});
          await processGuess(match, guess, message.channel, null);
          return true;
        }
      }
    }

    return false;
  },

  async handleButton(interaction) {
    pruneExpired();
    const [action, id] = interaction.customId.split(':');

    if (action === 'pvpduel_open_setup') {
      const setup = pendingSetups.get(id);
      if (!setup) {
        return interaction.reply({ content: 'This setup expired. Type `,gambling` again.', ephemeral: true });
      }
      if (interaction.user.id !== setup.challengerId) {
        return interaction.reply({ content: 'Only the person who typed `,gambling` can open this setup.', ephemeral: true });
      }
      await interaction.message.delete().catch(() => {});
      return interaction.reply({ ...buildSetupPayload(id, setup), ephemeral: true });
    }

    if (action === 'pvpduel_cancel_setup') {
      const setup = pendingSetups.get(id);
      if (setup && interaction.user.id !== setup.challengerId) {
        return interaction.reply({ content: 'Not your setup.', ephemeral: true });
      }
      pendingSetups.delete(id);
      return interaction.update({ content: 'Duel setup cancelled.', embeds: [], components: [] });
    }

    if (action === 'pvpduel_send') {
      const setup = pendingSetups.get(id);
      if (!setup || interaction.user.id !== setup.challengerId) {
        return interaction.reply({ content: 'Setup expired. Type `,gambling` again.', ephemeral: true });
      }
      if (!setup.opponentId) {
        return interaction.reply({ content: 'Please select an opponent first.', ephemeral: true });
      }
      if (setup.opponentId === setup.challengerId) {
        return interaction.reply({ content: 'You cannot challenge yourself.', ephemeral: true });
      }
      const targetUser = await interaction.client.users.fetch(setup.opponentId).catch(() => null);
      if (!targetUser || targetUser.bot) {
        return interaction.reply({ content: 'You cannot challenge a bot.', ephemeral: true });
      }

      pendingSetups.delete(id);

      const matchId = makeId('m');
      const match = {
        id: matchId,
        channelId: interaction.channelId,
        messageId: null,
        challengerId: setup.challengerId,
        opponentId: setup.opponentId,
        totalRounds: setup.rounds,
        targetWins: roundsToWin(setup.rounds),
        roundNumber: 1,
        scores: {
          [setup.challengerId]: 0,
          [setup.opponentId]: 0,
        },
        multiplier: 1,
        doublesUsed: 0,
        status: 'pending',
        secret: null,
        displayMin: 1,
        displayMax: 50,
        minValid: 1,
        maxValid: 50,
        currentTurnId: setup.challengerId,
        lastGuessText: '',
        winnerId: null,
        loserId: null,
        updatedAt: Date.now(),
      };
      activeMatches.set(matchId, match);

      const sent = await interaction.channel.send(buildChallengePayload(match));
      match.messageId = sent.id;

      return interaction.update({
        content: `Challenge sent to <@${match.opponentId}> in <#${GAMBLING_CHANNEL_ID}>!`,
        embeds: [],
        components: [],
      });
    }

    if (action === 'pvpduel_accept') {
      const match = activeMatches.get(id);
      if (!match || match.status !== 'pending') {
        return interaction.reply({ content: 'This challenge is no longer active.', ephemeral: true });
      }
      if (interaction.user.id !== match.opponentId) {
        return interaction.reply({ content: `Only <@${match.opponentId}> can accept this challenge.`, ephemeral: true });
      }

      const starter = crypto.randomInt(0, 2) === 0 ? match.challengerId : match.opponentId;
      startNewRound(match, starter);
      return interaction.update(buildGamePayload(match));
    }

    if (action === 'pvpduel_decline') {
      const match = activeMatches.get(id);
      if (!match || match.status !== 'pending') {
        return interaction.reply({ content: 'This challenge is no longer active.', ephemeral: true });
      }
      if (interaction.user.id !== match.opponentId && interaction.user.id !== match.challengerId) {
        return interaction.reply({ content: `Only <@${match.opponentId}> can decline this challenge.`, ephemeral: true });
      }
      activeMatches.delete(id);
      const embed = new EmbedBuilder()
        .setColor(0x64748B)
        .setTitle('Challenge Declined')
        .setDescription(`<@${interaction.user.id}> cancelled the duel between <@${match.challengerId}> and <@${match.opponentId}>.`);
      return interaction.update({ content: '', embeds: [embed], components: [] });
    }

    if (action === 'pvpduel_pick_btn') {
      const match = activeMatches.get(id);
      if (!match || match.status !== 'playing') {
        return interaction.reply({ content: 'This duel is no longer active.', ephemeral: true });
      }
      if (interaction.user.id !== match.currentTurnId) {
        return interaction.reply({ content: `Wait your turn! It is <@${match.currentTurnId}>'s turn.`, ephemeral: true });
      }

      const modal = new ModalBuilder()
        .setCustomId(`pvpduel_pick_modal:${match.id}`)
        .setTitle(`Pick a Number (${match.displayMin}–${match.displayMax})`);

      const input = new TextInputBuilder()
        .setCustomId('guess_number')
        .setLabel(`Enter a number between ${match.minValid} and ${match.maxValid}`)
        .setPlaceholder(`e.g. ${Math.floor((match.minValid + match.maxValid) / 2)}`)
        .setStyle(TextInputStyle.Short)
        .setMinLength(1)
        .setMaxLength(2)
        .setRequired(true);

      modal.addComponents(new ActionRowBuilder().addComponents(input));
      return interaction.showModal(modal);
    }

    if (action === 'pvpduel_double') {
      const match = activeMatches.get(id);
      if (!match || match.status !== 'post_match') {
        return interaction.reply({ content: 'This match is already closed.', ephemeral: true });
      }
      if (interaction.user.id !== match.winnerId) {
        return interaction.reply({ content: `Only the winner (<@${match.winnerId}>) can choose to Double!`, ephemeral: true });
      }
      if (match.doublesUsed >= MAX_DOUBLES) {
        return interaction.reply({ content: 'Maximum of 2 doubles already reached.', ephemeral: true });
      }

      match.doublesUsed += 1;
      match.multiplier *= 2;
      match.roundNumber += 1;
      startNewRound(match, match.loserId);
      return interaction.update(buildGamePayload(match));
    }

    if (action === 'pvpduel_finish') {
      const match = activeMatches.get(id);
      if (!match || match.status !== 'post_match') {
        return interaction.reply({ content: 'This match is already closed.', ephemeral: true });
      }
      if (interaction.user.id !== match.winnerId) {
        return interaction.reply({ content: `Only the winner (<@${match.winnerId}>) can finalize this match.`, ephemeral: true });
      }

      match.status = 'finished';
      activeMatches.delete(id);
      return interaction.update(buildResultPayload(match, true));
    }
  },

  async handleUserSelect(interaction) {
    pruneExpired();
    const [action, id] = interaction.customId.split(':');
    if (action !== 'pvpduel_sel_user') return;

    const setup = pendingSetups.get(id);
    if (!setup || interaction.user.id !== setup.challengerId) {
      return interaction.reply({ content: 'Setup expired. Type `,gambling` again.', ephemeral: true });
    }
    const chosen = interaction.values[0];
    if (chosen === setup.challengerId) {
      return interaction.reply({ content: 'You cannot challenge yourself — pick someone else.', ephemeral: true });
    }
    setup.opponentId = chosen;
    return interaction.update(buildSetupPayload(id, setup));
  },

  async handleStringSelect(interaction) {
    pruneExpired();
    const [action, id] = interaction.customId.split(':');
    if (action !== 'pvpduel_sel_rounds') return;

    const setup = pendingSetups.get(id);
    if (!setup || interaction.user.id !== setup.challengerId) {
      return interaction.reply({ content: 'Setup expired. Type `,gambling` again.', ephemeral: true });
    }
    const r = parseInt(interaction.values[0], 10);
    setup.rounds = [1, 3, 5].includes(r) ? r : 1;
    return interaction.update(buildSetupPayload(id, setup));
  },

  async handleModal(interaction) {
    pruneExpired();
    const [action, id] = interaction.customId.split(':');
    if (action !== 'pvpduel_pick_modal') return;

    const match = activeMatches.get(id);
    if (!match || match.status !== 'playing') {
      return interaction.reply({ content: 'This duel is no longer active.', ephemeral: true });
    }
    if (interaction.user.id !== match.currentTurnId) {
      return interaction.reply({ content: `It is <@${match.currentTurnId}>'s turn.`, ephemeral: true });
    }

    const raw = (interaction.fields.getTextInputValue('guess_number') || '').trim();
    const guess = parseInt(raw, 10);
    if (!Number.isInteger(guess) || String(guess) !== raw || guess < match.minValid || guess > match.maxValid) {
      return interaction.reply({
        content: `Invalid number. Pick an integer between **${match.minValid}** and **${match.maxValid}**.`,
        ephemeral: true,
      });
    }

    await processGuess(match, guess, interaction.channel, interaction);
  },
};
