// Persistent weapon wallet storage for Pavo Tower (Anaconda & RPG balances)
// Backed by pavo-bot's database.js server_config so it works across JSON, SQLite, and Postgres on Render.
const db = require('../database');

const WALLET_CONFIG_KEY = 'pavo_weapon_wallets_v1';
const VALID_WEAPONS = new Set(['anaconda', 'rpg']);

// Simple in-process async mutex to prevent race conditions on concurrent bets/topups
let _queue = Promise.resolve();
function withWalletLock(fn) {
  const next = _queue.then(fn, fn);
  _queue = next.catch(() => {});
  return next;
}

function normalizeWeapon(weapon) {
  const w = String(weapon || '').trim().toLowerCase();
  if (w === 'anaconda' || w === 'anacondas') return 'anaconda';
  if (w === 'rpg' || w === 'rpgs') return 'rpg';
  return null;
}

function normalizeWallet(entry) {
  return {
    anaconda: Math.max(0, Math.floor(Number(entry?.anaconda) || 0)),
    rpg: Math.max(0, Math.floor(Number(entry?.rpg) || 0))
  };
}

async function getAllWallets() {
  const raw = await db.getServerConfig(WALLET_CONFIG_KEY, {});
  return (raw && typeof raw === 'object' && !Array.isArray(raw)) ? raw : {};
}

async function getBalance(discordId) {
  if (!discordId) return { anaconda: 0, rpg: 0 };
  const all = await getAllWallets();
  return normalizeWallet(all[String(discordId)]);
}

async function adjustBalance(discordId, weapon, delta) {
  const w = normalizeWeapon(weapon);
  if (!w || !VALID_WEAPONS.has(w)) throw new Error('Invalid weapon (must be anaconda or rpg)');
  const amount = Math.trunc(Number(delta));
  if (!Number.isFinite(amount) || amount === 0) throw new Error('Invalid amount');
  const uid = String(discordId || '').trim();
  if (!/^\d{15,22}$/.test(uid)) throw new Error('Invalid Discord user ID');

  return withWalletLock(async () => {
    const all = await getAllWallets();
    const cur = normalizeWallet(all[uid]);
    const nextVal = cur[w] + amount;
    if (nextVal < 0) {
      throw new Error(`Insufficient ${w === 'anaconda' ? 'Anaconda' : 'RPG'} balance (available: ${cur[w]})`);
    }
    cur[w] = Math.min(999999, nextVal);
    all[uid] = cur;
    await db.setServerConfig(WALLET_CONFIG_KEY, all);
    return { ...cur };
  });
}

module.exports = {
  normalizeWeapon,
  getBalance,
  adjustBalance
};
