const http = require('http');
const crypto = require('crypto');
const db = require('./database');
const pavoTweakKey = require('./commands/pavoTweakKey');
const weaponWallet = require('./services/weaponWallet');

const TOWER_ROWS = 9;
const TOWER_COLS = 4;
const TOWER_MIN_CASHOUT_ROW = 4;
// Multiplier by cleared rows (1..9). Rows 1-3 are locked (must reach Row 4 to cash out and win!).
const TOWER_MULTIPLIERS = [0, 0, 0, 0, 2, 3, 4, 5, 7, 10];

/**
 * Pavo OAuth2 & Verification Web Server
 */
class OAuthServer {
  constructor(client, config) {
    this.client = client;
    this.config = config;
    this.server = null;
    this.giveawayHandler = null; // Will be attached by giveaway module
    this.botStatus = { loginState: 'init', loginError: null, lastError: null, readyAt: null };
    this.tweakDiscordSessions = new Map(); // state -> { hwid, status, result, createdAt }
    this.towerGames = new Map(); // discordId -> active server-side tower game
  }

  sanitizeTowerGame(game, revealAll = false) {
    if (!game) return null;
    const canCashout = game.status === 'active' && game.currentRow >= TOWER_MIN_CASHOUT_ROW;
    const curMult = TOWER_MULTIPLIERS[game.currentRow] || 0;
    const nextRow = Math.min(TOWER_ROWS, game.currentRow + 1);
    const nextMult = TOWER_MULTIPLIERS[nextRow] || 0;
    return {
      id: game.id,
      weapon: game.weapon,
      bet: game.bet,
      rows: TOWER_ROWS,
      cols: TOWER_COLS,
      minCashoutRow: TOWER_MIN_CASHOUT_ROW,
      currentRow: game.currentRow,
      status: game.status,
      picks: game.picks, // array of { row, col, safe }
      canCashout,
      multiplier: curMult,
      payout: canCashout ? game.bet * curMult : (game.payout || 0),
      nextMultiplier: nextMult,
      nextPayout: game.bet * nextMult,
      // Only reveal bomb positions once the game is finished (won or lost)
      bombs: (revealAll || game.status !== 'active') ? game.bombs : null
    };
  }

  signTweakResponse(valid, keyOrUser, hwid, expires, ts) {
    const secret = process.env.PAVO_TWEAK_HMAC_SECRET || 'PAVO_TWEAK_V2_HMAC_9F4C2A7E1B8D6035';
    const signPayload = `${valid ? '1' : '0'}|${keyOrUser}|${hwid}|${expires}|${ts}`;
    return crypto.createHmac('sha256', secret).update(signPayload).digest('hex');
  }

  isStoreOwnerUser(discordId) {
    if (!discordId) return false;
    const uid = String(discordId).trim();
    const envIds = String(process.env.STORE_OWNER_DISCORD_IDS || '')
      .split(',')
      .map(s => s.trim())
      .filter(Boolean);
    if (envIds.includes(uid)) return true;
    try {
      const mainGuildId = String(this.config?.guildId || process.env.GUILD_ID || '1532173407158800464');
      const mainGuild = this.client?.guilds?.cache?.get(mainGuildId);
      if (mainGuild && mainGuild.ownerId && String(mainGuild.ownerId) === uid) {
        return true;
      }
    } catch { }
    return false;
  }

  signStoreSessionToken(discordId, username) {
    const secret = process.env.PAVO_TWEAK_HMAC_SECRET || 'PAVO_TWEAK_V2_HMAC_9F4C2A7E1B8D6035';
    const exp = Date.now() + 7 * 24 * 60 * 60 * 1000;
    const payload = Buffer.from(JSON.stringify({ id: String(discordId || ''), u: String(username || ''), exp, v: 3 })).toString('base64url');
    const sig = crypto.createHmac('sha256', secret).update(`store_session_v3|${payload}`).digest('hex');
    return `${payload}.${sig}`;
  }

  verifyStoreSessionToken(token) {
    try {
      const [payload, sig] = String(token || '').split('.');
      if (!payload || !sig) return null;
      const secret = process.env.PAVO_TWEAK_HMAC_SECRET || 'PAVO_TWEAK_V2_HMAC_9F4C2A7E1B8D6035';
      const expected = crypto.createHmac('sha256', secret).update(`store_session_v3|${payload}`).digest('hex');
      if (sig.length !== expected.length || !crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(expected))) return null;
      const data = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
      if (!data || data.v !== 3 || !data.id || !data.exp || Date.now() > Number(data.exp)) return null;
      return {
        id: String(data.id),
        username: String(data.u || 'DiscordUser'),
        isOwner: this.isStoreOwnerUser(data.id)
      };
    } catch {
      return null;
    }
  }

  parseCookies(req) {
    const out = {};
    const raw = String(req.headers.cookie || '');
    if (!raw) return out;
    for (const part of raw.split(';')) {
      const idx = part.indexOf('=');
      if (idx === -1) continue;
      const k = part.slice(0, idx).trim();
      const v = part.slice(idx + 1).trim();
      if (k) out[k] = decodeURIComponent(v);
    }
    return out;
  }

  getAllowedStoreOrigin(req) {
    const origin = String(req.headers.origin || '').trim();
    const allowed = new Set([
      'https://pavoservice.xyz',
      'https://www.pavoservice.xyz'
    ]);
    return allowed.has(origin) ? origin : null;
  }

  applyStoreCors(req, res, methods = 'GET, POST, OPTIONS') {
    const allowedOrigin = this.getAllowedStoreOrigin(req);
    if (allowedOrigin) {
      res.setHeader('Access-Control-Allow-Origin', allowedOrigin);
      res.setHeader('Access-Control-Allow-Credentials', 'true');
      res.setHeader('Vary', 'Origin');
    }
    res.setHeader('Access-Control-Allow-Methods', methods);
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
    return allowedOrigin;
  }

  getClientIp(req) {
    const xff = String(req.headers['x-forwarded-for'] || '').split(',')[0].trim();
    return xff || req.socket?.remoteAddress || 'unknown';
  }

  hashIp(ip) {
    const secret = process.env.PAVO_TWEAK_HMAC_SECRET || 'PAVO_TWEAK_V2_HMAC_9F4C2A7E1B8D6035';
    return crypto.createHmac('sha256', secret).update(String(ip || 'unknown')).digest('hex').slice(0, 16);
  }

  checkRateLimit(ip, bucket, maxReq, windowMs) {
    if (!this._rateLimits) this._rateLimits = new Map();
    const now = Date.now();
    // Bounded map cleanup to prevent memory exhaustion under DDoS
    if (this._rateLimits.size > 5000) {
      for (const [k, entry] of this._rateLimits.entries()) {
        if (now > entry.resetAt) this._rateLimits.delete(k);
      }
      if (this._rateLimits.size > 5000) this._rateLimits.clear();
    }
    const key = `${bucket}:${ip}`;
    let entry = this._rateLimits.get(key);
    if (!entry || now > entry.resetAt) {
      entry = { count: 1, resetAt: now + windowMs };
      this._rateLimits.set(key, entry);
      return { ok: true, remaining: maxReq - 1 };
    }
    entry.count++;
    if (entry.count > maxReq) {
      return { ok: false, retryAfter: Math.max(1, Math.ceil((entry.resetAt - now) / 1000)) };
    }
    return { ok: true, remaining: maxReq - entry.count };
  }

  setBotStatus(statusObj) {
    this.botStatus = statusObj;
  }

  setGiveawayHandler(handler) {
    this.giveawayHandler = handler;
  }

  getClientId() {
    return process.env.DISCORD_CLIENT_ID || (this.client?.user?.id) || this.config.clientId || '';
  }

  getClientSecret() {
    return process.env.DISCORD_CLIENT_SECRET || this.config.clientSecret || '';
  }

  getRedirectUri(req) {
    if (process.env.OAUTH_REDIRECT_URI && !process.env.OAUTH_REDIRECT_URI.includes('localhost')) {
      return process.env.OAUTH_REDIRECT_URI;
    }
    if (process.env.RENDER_EXTERNAL_URL) return `${process.env.RENDER_EXTERNAL_URL}/oauth/callback`;
    if (this.config.oauthRedirectUri && !this.config.oauthRedirectUri.includes('localhost')) {
      return this.config.oauthRedirectUri;
    }
    if (req && req.headers && req.headers.host && !req.headers.host.includes('localhost')) {
      const proto = req.headers['x-forwarded-proto'] || 'https';
      return `${proto}://${req.headers.host}/oauth/callback`;
    }
    return `https://pavo-bot-xaz2.onrender.com/oauth/callback`;
  }

  getPublicUrl(req) {
    if (process.env.PUBLIC_URL && !process.env.PUBLIC_URL.includes('localhost')) {
      return process.env.PUBLIC_URL;
    }
    if (process.env.RENDER_EXTERNAL_URL) return process.env.RENDER_EXTERNAL_URL;
    if (this.config.publicUrl && !this.config.publicUrl.includes('localhost')) {
      return this.config.publicUrl;
    }
    if (req && req.headers && req.headers.host && !req.headers.host.includes('localhost')) {
      const proto = req.headers['x-forwarded-proto'] || 'https';
      return `${proto}://${req.headers.host}`;
    }
    return `https://pavo-bot-xaz2.onrender.com`;
  }

  start(port = process.env.PORT || 10000) {
    this.server = http.createServer((req, res) => this.handleRequest(req, res));
    this.server.listen(port, '0.0.0.0', () => {
      console.log(`[OAUTH & HEALTH] Pavo Verification Web Server active on 0.0.0.0:${port}`);
    });
    return this.server;
  }

  async handleRequest(req, res) {
    try {
      // Global security headers
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('X-Frame-Options', 'DENY');
      res.setHeader('Referrer-Policy', 'no-referrer');
      res.setHeader('X-XSS-Protection', '0');

      const host = req.headers.host || 'localhost';
      const parsedUrl = new URL(req.url, `http://${host}`);
      const pathname = parsedUrl.pathname;
      const query = Object.fromEntries(parsedUrl.searchParams.entries());
      const clientIp = this.getClientIp(req);

      // Per-IP L7 rate limiting (skip /health)
      if (pathname !== '/health') {
        const isStrict = (pathname === '/api/store/stock' && req.method === 'POST') || pathname === '/api/tweak/discord/start';
        const rl = this.checkRateLimit(clientIp, isStrict ? 'strict' : 'global', isStrict ? 15 : 120, 60 * 1000);
        if (!rl.ok) {
          res.setHeader('Retry-After', String(rl.retryAfter));
          res.writeHead(429, { 'Content-Type': 'application/json' });
          return res.end(JSON.stringify({ ok: false, error: 'Too many requests. Please slow down.' }));
        }
      }

      // 1. Health check endpoint
      if (pathname === '/health') {
        const buildTag = 'pavo-bot-diag-20261214';
        if (query.json === '1') {
          res.writeHead(200, { 'Content-Type': 'application/json', 'X-Pavo-Build': buildTag });
          return res.end(JSON.stringify({
            ok: true,
            build: buildTag,
            ready: Boolean(this.client?.isReady?.()),
            botTag: this.client?.user?.tag || null,
            wsStatus: this.client?.ws?.status ?? null,
            pingMs: this.client?.ws?.ping ?? null,
            loginState: this.botStatus?.loginState || 'unknown',
            loginError: this.botStatus?.loginError || null,
            lastError: this.botStatus?.lastError || null,
            readyAt: this.botStatus?.readyAt || null,
            uptimeSec: Math.round(process.uptime())
          }));
        }
        res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8', 'X-Pavo-Build': buildTag });
        return res.end('Pavo Bot is alive');
      }

      // 1.5 Global Live Items Sync API (Legendary & Omega)
      if (pathname === '/api/live-items') {
        res.setHeader('Access-Control-Allow-Origin', '*');
        res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
        res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
        if (req.method === 'OPTIONS') {
          res.writeHead(204);
          return res.end();
        }
        this._liveRooms = this._liveRooms || new Map();
        const TTL_MS = 15 * 60 * 1000;
        const BLOCKED_WEAPONS = new Set(['silver mop', 'uzi']);
        const NON_XENO_EXECS = new Set(['delta', 'volt', 'real', 'madium']);
        const normalizeExec = (val) => {
          const low = String(val || '').trim().toLowerCase();
          if (!low) return '';
          if (low.includes('xeno')) return 'xeno';
          if (low.includes('delta')) return 'delta';
          if (low.includes('volt')) return 'volt';
          if (low.includes('real')) return 'real';
          if (low.includes('madium') || low.includes('medium')) return 'madium';
          return '';
        };
        const isAllowedWeapon = (nm) => {
          const low = String(nm || '').trim().toLowerCase();
          return low.length > 0 && !BLOCKED_WEAPONS.has(low) && !low.includes('silver mop');
        };
        const prune = (rm) => {
          const cutoff = Date.now() - TTL_MS;
          for (const [k, v] of rm.entries()) {
            if (v.lastSeen < cutoff || !isAllowedWeapon(v.name)) rm.delete(k);
          }
        };
        if (req.method === 'GET') {
          const room = String(query.room || 'pavo_global').slice(0, 64);
          const isXenoRoom = room.toLowerCase().includes('xeno') || room.toLowerCase().includes('xbox');
          const rm = this._liveRooms.get(room);
          if (!rm) {
            res.writeHead(200, { 'Content-Type': 'application/json' });
            return res.end(JSON.stringify({ success: true, items: [] }));
          }
          prune(rm);
          const list = [...rm.values()]
            .filter(v => {
              if (!v || !isAllowedWeapon(v.name)) return false;
              const ex = normalizeExec(v.executor);
              if (isXenoRoom) return ex === 'xeno';
              return NON_XENO_EXECS.has(ex);
            })
            .sort((a, b) => (a.rarity !== b.rarity ? (a.rarity === 'omega' ? -1 : 1) : b.lastSeen - a.lastSeen));
          res.writeHead(200, { 'Content-Type': 'application/json' });
          return res.end(JSON.stringify({ success: true, items: list }));
        }
        if (req.method === 'POST') {
          let raw = '';
          req.on('data', chunk => { if (raw.length < 1048576) raw += chunk; });
          req.on('end', () => {
            try {
              const body = JSON.parse(raw || '{}');
              const requestedRoom = String(body.room || 'pavo_global').slice(0, 64);
              const jobId = String(body.jobId || '').trim();
              const players = Number(body.players) || 0;
              const bodyExec = normalizeExec(body.executor);
              const items = Array.isArray(body.items) ? body.items : [];
              if (!jobId) {
                res.writeHead(400, { 'Content-Type': 'application/json' });
                return res.end(JSON.stringify({ success: false, error: 'Missing jobId' }));
              }
              const now = Date.now();
              let added = 0;
              let lastRoomSize = 0;
              for (const it of items.slice(0, 50)) {
                if (!it || typeof it !== 'object') continue;
                const rarity = String(it.rarity || '').toLowerCase();
                const name = String(it.name || '').trim().slice(0, 80);
                const owner = String(it.owner || 'Unknown').trim().slice(0, 64);
                const status = String(it.status || 'Equipped').trim().slice(0, 40);
                const placeId = Number(it.placeId) || undefined;
                const executor = normalizeExec(it.executor) || bodyExec;
                if (!executor) continue;
                const isXeno = executor === 'xeno';
                if (!isXeno && !NON_XENO_EXECS.has(executor)) continue;
                const isPlus = requestedRoom.endsWith('_plus') || placeId === 95898900045000;
                const targetRoom = isXeno
                  ? (isPlus ? 'pavo_xeno_xbox_plus' : 'pavo_xeno_xbox')
                  : (isPlus ? 'pavo_global_plus' : 'pavo_global');
                if ((rarity !== 'legendary' && rarity !== 'omega') || !isAllowedWeapon(name)) continue;
                let rm = this._liveRooms.get(targetRoom);
                if (!rm) { rm = new Map(); this._liveRooms.set(targetRoom, rm); }
                prune(rm);
                rm.set(`${jobId}|${owner}|${name}`, {
                  name,
                  rarity,
                  owner,
                  status,
                  jobId,
                  players,
                  ...(placeId ? { placeId } : {}),
                  executor,
                  isXbox: isXeno,
                  lastSeen: now
                });
                added++;
                if (rm.size > 300) {
                  const sorted = [...rm.entries()].sort((a, b) => a[1].lastSeen - b[1].lastSeen);
                  for (let i = 0; i < rm.size - 300; i++) rm.delete(sorted[i][0]);
                }
                lastRoomSize = rm.size;
              }
              res.writeHead(200, { 'Content-Type': 'application/json' });
              return res.end(JSON.stringify({ success: true, recorded: added, total: lastRoomSize }));
            } catch (e) {
              res.writeHead(400, { 'Content-Type': 'application/json' });
              return res.end(JSON.stringify({ success: false, error: 'Invalid JSON' }));
            }
          });
          return;
        }
      }

      // 2. Landing / Verification Hub
      if (pathname === '/' || pathname === '/oauth' || pathname === '/oauth/login') {
        return this.renderLandingPage(req, res, query);
      }

      // 3. Initiate Discord OAuth2 authorization
      if (pathname === '/oauth/authorize') {
        return this.handleAuthorize(req, res, query);
      }

      // 4. Discord OAuth2 callback
      if (pathname === '/oauth/callback') {
        return this.handleCallback(req, res, query);
      }

      // 5. Revoke / Disconnect account
      if (pathname === '/oauth/revoke') {
        return this.handleRevoke(req, res, query);
      }

      // 5.22 Pavo Cross (Chicken Highway) — Server-Authoritative API (MP5, Remington & RPG only; 2x min cashout; true odds up to 10x)
      if (pathname === '/api/cross/state' || pathname === '/api/cross/start' || pathname === '/api/cross/step' || pathname === '/api/cross/cashout') {
        const CROSS_LANES = [
          { lane: 1, mult: 1.25, stepChance: 77.60, cumChance: 77.60, cashoutUnlocked: false },
          { lane: 2, mult: 1.60, stepChance: 78.13, cumChance: 60.63, cashoutUnlocked: false },
          { lane: 3, mult: 2.00, stepChance: 80.00, cumChance: 48.50, cashoutUnlocked: true  },
          { lane: 4, mult: 3.00, stepChance: 66.67, cumChance: 32.33, cashoutUnlocked: true  },
          { lane: 5, mult: 4.00, stepChance: 75.00, cumChance: 24.25, cashoutUnlocked: true  },
          { lane: 6, mult: 5.00, stepChance: 80.00, cumChance: 19.40, cashoutUnlocked: true  },
          { lane: 7, mult: 6.00, stepChance: 83.33, cumChance: 16.17, cashoutUnlocked: true  },
          { lane: 8, mult: 7.00, stepChance: 85.71, cumChance: 13.86, cashoutUnlocked: true  },
          { lane: 9, mult: 8.00, stepChance: 87.50, cumChance: 12.13, cashoutUnlocked: true  },
          { lane: 10, mult: 9.00, stepChance: 88.89, cumChance: 10.78, cashoutUnlocked: true },
          { lane: 11, mult: 10.00, stepChance: 90.00, cumChance: 9.70, cashoutUnlocked: true }
        ];
        const CROSS_ALLOWED = new Set(['mp5', 'remi', 'rpg']);
        if (!this.crossGames) this.crossGames = new Map();

        this.applyStoreCors(req, res, 'GET, POST, OPTIONS');
        if (req.method === 'OPTIONS') {
          res.writeHead(204);
          return res.end();
        }
        const cookies = this.parseCookies(req);
        const session = this.verifyStoreSessionToken(cookies.pavo_store_session);

        if (pathname === '/api/cross/state' && req.method === 'GET') {
          if (!session) {
            res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
            return res.end(JSON.stringify({
              ok: true,
              authenticated: false,
              wallet: { anaconda: 0, rpg: 0, mp5: 0, remi: 0 },
              lanes: CROSS_LANES,
              game: null
            }));
          }
          const wallet = await weaponWallet.getBalance(session.id);
          const game = this.crossGames.get(session.id) || null;
          res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
          return res.end(JSON.stringify({
            ok: true,
            authenticated: true,
            discordId: session.id,
            username: session.username,
            wallet,
            lanes: CROSS_LANES,
            game
          }));
        }

        if (req.method === 'POST') {
          if (!this.isTrustedMutationRequest(req)) {
            res.writeHead(403, { 'Content-Type': 'application/json' });
            return res.end(JSON.stringify({ ok: false, error: 'Cross-origin request blocked' }));
          }
          if (!session) {
            res.writeHead(401, { 'Content-Type': 'application/json' });
            return res.end(JSON.stringify({ ok: false, error: 'Please log in with Discord first.' }));
          }
          let bodyStr = '';
          req.on('data', chunk => {
            bodyStr += chunk;
            if (bodyStr.length > 4096) req.destroy();
          });
          req.on('end', async () => {
            try {
              const payload = bodyStr ? JSON.parse(bodyStr) : {};

              if (pathname === '/api/cross/start') {
                const existing = this.crossGames.get(session.id);
                if (existing && existing.status === 'active') {
                  res.writeHead(409, { 'Content-Type': 'application/json' });
                  return res.end(JSON.stringify({ ok: false, error: 'Finish your current Pavo Cross run first.', game: existing }));
                }
                const weapon = weaponWallet.normalizeWeapon(payload.weapon);
                const bet = Math.floor(Number(payload.bet));
                if (!weapon || !CROSS_ALLOWED.has(weapon)) {
                  res.writeHead(400, { 'Content-Type': 'application/json' });
                  return res.end(JSON.stringify({ ok: false, error: 'Only MP5, Remington, or RPG can be gambled on Pavo Cross (no Anacondas).' }));
                }
                if (!Number.isFinite(bet) || bet < 1 || bet > 5000) {
                  res.writeHead(400, { 'Content-Type': 'application/json' });
                  return res.end(JSON.stringify({ ok: false, error: 'Bet quantity must be between 1 and 5000.' }));
                }
                let wallet;
                try {
                  wallet = await weaponWallet.adjustBalance(session.id, weapon, -bet);
                } catch (e) {
                  res.writeHead(400, { 'Content-Type': 'application/json' });
                  return res.end(JSON.stringify({ ok: false, error: e.message }));
                }
                const game = {
                  id: crypto.randomBytes(8).toString('hex'),
                  weapon,
                  bet,
                  laneIndex: 0, // 0 = sidewalk start, 1..11 = lanes
                  multiplier: 0,
                  payout: 0,
                  status: 'active',
                  createdAt: Date.now()
                };
                this.crossGames.set(session.id, game);
                res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
                return res.end(JSON.stringify({ ok: true, wallet, game }));
              }

              if (pathname === '/api/cross/step') {
                const game = this.crossGames.get(session.id);
                if (!game || game.status !== 'active') {
                  res.writeHead(400, { 'Content-Type': 'application/json' });
                  return res.end(JSON.stringify({ ok: false, error: 'No active Pavo Cross run.' }));
                }
                const nextLaneObj = CROSS_LANES[game.laneIndex];
                if (!nextLaneObj) {
                  res.writeHead(400, { 'Content-Type': 'application/json' });
                  return res.end(JSON.stringify({ ok: false, error: 'Already at max lane (10x).' }));
                }

                // True crypto-random roll against exact lane survival chance (basis points 0..9999)
                const roll = crypto.randomInt(0, 10000);
                const threshold = Math.round(nextLaneObj.stepChance * 100);
                const survived = roll < threshold;

                if (!survived) {
                  game.laneIndex = nextLaneObj.lane;
                  game.status = 'lost';
                  game.multiplier = 0;
                  game.payout = 0;
                  this.crossGames.delete(session.id);
                  const wallet = await weaponWallet.getBalance(session.id);
                  res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
                  return res.end(JSON.stringify({ ok: true, outcome: 'crash', lane: nextLaneObj.lane, wallet, game }));
                }

                game.laneIndex = nextLaneObj.lane;
                game.multiplier = nextLaneObj.mult;
                game.payout = nextLaneObj.cashoutUnlocked ? Math.round(game.bet * nextLaneObj.mult) : 0;

                // Auto-win jackpot at Lane 11 (10x)
                if (game.laneIndex >= CROSS_LANES.length) {
                  game.status = 'won';
                  this.crossGames.delete(session.id);
                  const wallet = await weaponWallet.adjustBalance(session.id, game.weapon, game.payout);
                  res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
                  return res.end(JSON.stringify({ ok: true, outcome: 'jackpot', lane: nextLaneObj.lane, payout: game.payout, wallet, game }));
                }

                const wallet = await weaponWallet.getBalance(session.id);
                res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
                return res.end(JSON.stringify({ ok: true, outcome: 'safe', lane: nextLaneObj.lane, wallet, game }));
              }

              if (pathname === '/api/cross/cashout') {
                const game = this.crossGames.get(session.id);
                if (!game || game.status !== 'active') {
                  res.writeHead(400, { 'Content-Type': 'application/json' });
                  return res.end(JSON.stringify({ ok: false, error: 'No active Pavo Cross run to cash out.' }));
                }
                const curLaneObj = CROSS_LANES[game.laneIndex - 1];
                if (!curLaneObj || !curLaneObj.cashoutUnlocked) {
                  res.writeHead(400, { 'Content-Type': 'application/json' });
                  return res.end(JSON.stringify({ ok: false, error: 'You must reach at least 2.00x (Lane 3) to cash out!' }));
                }
                const payout = Math.round(game.bet * curLaneObj.mult);
                game.status = 'won';
                game.payout = payout;
                this.crossGames.delete(session.id);
                const wallet = await weaponWallet.adjustBalance(session.id, game.weapon, payout);
                res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
                return res.end(JSON.stringify({ ok: true, payout, wallet, game }));
              }
            } catch {
              res.writeHead(400, { 'Content-Type': 'application/json' });
              return res.end(JSON.stringify({ ok: false, error: 'Invalid JSON body' }));
            }
          });
          return;
        }
      }

      // 5.25 Store Session Verification & Logout (HttpOnly cookie — never stored in localStorage)
      if (pathname === '/api/tower/state' || pathname === '/api/tower/start' || pathname === '/api/tower/pick' || pathname === '/api/tower/cashout') {
        const allowedOrigin = this.applyStoreCors(req, res, 'GET, POST, OPTIONS');
        if (req.method === 'OPTIONS') {
          res.writeHead(204);
          return res.end();
        }
        const cookies = this.parseCookies(req);
        const session = this.verifyStoreSessionToken(cookies.pavo_store_session);

        if (pathname === '/api/tower/state' && req.method === 'GET') {
          if (!session) {
            res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
            return res.end(JSON.stringify({
              ok: true,
              authenticated: false,
              wallet: { anaconda: 0, rpg: 0 },
              minCashoutRow: TOWER_MIN_CASHOUT_ROW,
              multipliers: TOWER_MULTIPLIERS,
              game: null
            }));
          }
          const wallet = await weaponWallet.getBalance(session.id);
          const active = this.towerGames.get(session.id) || null;
          res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
          return res.end(JSON.stringify({
            ok: true,
            authenticated: true,
            discordId: session.id,
            username: session.username,
            wallet,
            minCashoutRow: TOWER_MIN_CASHOUT_ROW,
            multipliers: TOWER_MULTIPLIERS,
            game: this.sanitizeTowerGame(active, false)
          }));
        }

        if (req.method === 'POST') {
          if (!allowedOrigin) {
            res.writeHead(403, { 'Content-Type': 'application/json' });
            return res.end(JSON.stringify({ ok: false, error: 'Forbidden origin' }));
          }
          if (!session) {
            res.writeHead(401, { 'Content-Type': 'application/json' });
            return res.end(JSON.stringify({ ok: false, error: 'Please log in with Discord first.' }));
          }
          let raw = '';
          let aborted = false;
          req.on('data', chunk => {
            if (aborted) return;
            raw += chunk;
            if (raw.length > 2048) {
              aborted = true;
              res.writeHead(413, { 'Content-Type': 'application/json' });
              res.end(JSON.stringify({ ok: false, error: 'Payload too large' }));
              req.destroy();
            }
          });
          req.on('end', async () => {
            if (aborted) return;
            try {
              const body = JSON.parse(raw || '{}');

              if (pathname === '/api/tower/start') {
                const existing = this.towerGames.get(session.id);
                if (existing && existing.status === 'active') {
                  const wallet = await weaponWallet.getBalance(session.id);
                  res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
                  return res.end(JSON.stringify({ ok: true, wallet, game: this.sanitizeTowerGame(existing, false) }));
                }
                const weapon = weaponWallet.normalizeWeapon(body.weapon);
                const bet = Math.floor(Number(body.bet));
                if (!weapon) {
                  res.writeHead(400, { 'Content-Type': 'application/json' });
                  return res.end(JSON.stringify({ ok: false, error: 'Choose Anaconda or RPG.' }));
                }
                if (!Number.isFinite(bet) || bet < 1 || bet > 1000) {
                  res.writeHead(400, { 'Content-Type': 'application/json' });
                  return res.end(JSON.stringify({ ok: false, error: 'Bet must be a whole number (min 1).' }));
                }
                let wallet;
                try {
                  wallet = await weaponWallet.adjustBalance(session.id, weapon, -bet);
                } catch (balErr) {
                  res.writeHead(400, { 'Content-Type': 'application/json' });
                  return res.end(JSON.stringify({ ok: false, error: balErr.message }));
                }
                // Generate 9 server-side cryptographically random bomb columns (1 bomb, 3 safe tiles per row)
                const bombs = [];
                for (let r = 0; r < TOWER_ROWS; r++) {
                  bombs.push(crypto.randomInt(0, TOWER_COLS));
                }
                const game = {
                  id: crypto.randomBytes(8).toString('hex'),
                  weapon,
                  bet,
                  bombs,
                  currentRow: 0,
                  picks: [],
                  status: 'active',
                  payout: 0,
                  createdAt: Date.now()
                };
                this.towerGames.set(session.id, game);
                res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
                return res.end(JSON.stringify({ ok: true, wallet, game: this.sanitizeTowerGame(game, false) }));
              }

              if (pathname === '/api/tower/pick') {
                const game = this.towerGames.get(session.id);
                if (!game || game.status !== 'active') {
                  res.writeHead(400, { 'Content-Type': 'application/json' });
                  return res.end(JSON.stringify({ ok: false, error: 'No active game. Start a new game first.' }));
                }
                const col = body.random === true ? crypto.randomInt(0, TOWER_COLS) : Math.floor(Number(body.col));
                if (!Number.isFinite(col) || col < 0 || col >= TOWER_COLS) {
                  res.writeHead(400, { 'Content-Type': 'application/json' });
                  return res.end(JSON.stringify({ ok: false, error: 'Invalid tile selection.' }));
                }
                const rowIdx = game.currentRow;
                const isBomb = (col === game.bombs[rowIdx]);
                game.picks.push({ row: rowIdx, col, safe: !isBomb });

                if (isBomb) {
                  game.status = 'lost';
                  game.payout = 0;
                  this.towerGames.delete(session.id);
                  const wallet = await weaponWallet.getBalance(session.id);
                  res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
                  return res.end(JSON.stringify({ ok: true, outcome: 'bomb', col, wallet, game: this.sanitizeTowerGame(game, true) }));
                }

                game.currentRow = rowIdx + 1;
                if (game.currentRow >= TOWER_ROWS) {
                  // Reached the top row (Row 9) -> auto cashout!
                  const payout = game.bet * (TOWER_MULTIPLIERS[TOWER_ROWS] || 10);
                  game.status = 'won';
                  game.payout = payout;
                  this.towerGames.delete(session.id);
                  const wallet = await weaponWallet.adjustBalance(session.id, game.weapon, payout);
                  res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
                  return res.end(JSON.stringify({ ok: true, outcome: 'jackpot', col, payout, wallet, game: this.sanitizeTowerGame(game, true) }));
                }

                const wallet = await weaponWallet.getBalance(session.id);
                res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
                return res.end(JSON.stringify({ ok: true, outcome: 'safe', col, wallet, game: this.sanitizeTowerGame(game, false) }));
              }

              if (pathname === '/api/tower/cashout') {
                const game = this.towerGames.get(session.id);
                if (!game || game.status !== 'active') {
                  res.writeHead(400, { 'Content-Type': 'application/json' });
                  return res.end(JSON.stringify({ ok: false, error: 'No active game to cash out.' }));
                }
                if (game.currentRow < TOWER_MIN_CASHOUT_ROW) {
                  res.writeHead(400, { 'Content-Type': 'application/json' });
                  return res.end(JSON.stringify({ ok: false, error: `You must reach at least Row ${TOWER_MIN_CASHOUT_ROW} to cash out and win!` }));
                }
                const mult = TOWER_MULTIPLIERS[game.currentRow] || 2;
                const payout = game.bet * mult;
                game.status = 'won';
                game.payout = payout;
                this.towerGames.delete(session.id);
                const wallet = await weaponWallet.adjustBalance(session.id, game.weapon, payout);
                res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
                return res.end(JSON.stringify({ ok: true, payout, wallet, game: this.sanitizeTowerGame(game, true) }));
              }
            } catch {
              res.writeHead(400, { 'Content-Type': 'application/json' });
              return res.end(JSON.stringify({ ok: false, error: 'Invalid JSON body' }));
            }
          });
          return;
        }
      }

      // 5.22 Pavo Cross (Chicken Highway) — Server-Authoritative API (MP5, Remington & RPG only; 2x min cashout; true odds up to 10x)
      if (pathname === '/api/cross/state' || pathname === '/api/cross/start' || pathname === '/api/cross/step' || pathname === '/api/cross/cashout') {
        const CROSS_LANES = [
          { lane: 1, mult: 1.25, stepChance: 77.60, cumChance: 77.60, cashoutUnlocked: false },
          { lane: 2, mult: 1.60, stepChance: 78.13, cumChance: 60.63, cashoutUnlocked: false },
          { lane: 3, mult: 2.00, stepChance: 80.00, cumChance: 48.50, cashoutUnlocked: true  },
          { lane: 4, mult: 3.00, stepChance: 66.67, cumChance: 32.33, cashoutUnlocked: true  },
          { lane: 5, mult: 4.00, stepChance: 75.00, cumChance: 24.25, cashoutUnlocked: true  },
          { lane: 6, mult: 5.00, stepChance: 80.00, cumChance: 19.40, cashoutUnlocked: true  },
          { lane: 7, mult: 6.00, stepChance: 83.33, cumChance: 16.17, cashoutUnlocked: true  },
          { lane: 8, mult: 7.00, stepChance: 85.71, cumChance: 13.86, cashoutUnlocked: true  },
          { lane: 9, mult: 8.00, stepChance: 87.50, cumChance: 12.13, cashoutUnlocked: true  },
          { lane: 10, mult: 9.00, stepChance: 88.89, cumChance: 10.78, cashoutUnlocked: true },
          { lane: 11, mult: 10.00, stepChance: 90.00, cumChance: 9.70, cashoutUnlocked: true }
        ];
        const CROSS_ALLOWED = new Set(['mp5', 'remi', 'rpg']);
        if (!this.crossGames) this.crossGames = new Map();

        this.applyStoreCors(req, res, 'GET, POST, OPTIONS');
        if (req.method === 'OPTIONS') {
          res.writeHead(204);
          return res.end();
        }
        const cookies = this.parseCookies(req);
        const session = this.verifyStoreSessionToken(cookies.pavo_store_session);

        if (pathname === '/api/cross/state' && req.method === 'GET') {
          if (!session) {
            res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
            return res.end(JSON.stringify({
              ok: true,
              authenticated: false,
              wallet: { anaconda: 0, rpg: 0, mp5: 0, remi: 0 },
              lanes: CROSS_LANES,
              game: null
            }));
          }
          const wallet = await weaponWallet.getBalance(session.id);
          const game = this.crossGames.get(session.id) || null;
          res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
          return res.end(JSON.stringify({
            ok: true,
            authenticated: true,
            discordId: session.id,
            username: session.username,
            wallet,
            lanes: CROSS_LANES,
            game
          }));
        }

        if (req.method === 'POST') {
          if (!this.isTrustedMutationRequest(req)) {
            res.writeHead(403, { 'Content-Type': 'application/json' });
            return res.end(JSON.stringify({ ok: false, error: 'Cross-origin request blocked' }));
          }
          if (!session) {
            res.writeHead(401, { 'Content-Type': 'application/json' });
            return res.end(JSON.stringify({ ok: false, error: 'Please log in with Discord first.' }));
          }
          let bodyStr = '';
          req.on('data', chunk => {
            bodyStr += chunk;
            if (bodyStr.length > 4096) req.destroy();
          });
          req.on('end', async () => {
            try {
              const payload = bodyStr ? JSON.parse(bodyStr) : {};

              if (pathname === '/api/cross/start') {
                const existing = this.crossGames.get(session.id);
                if (existing && existing.status === 'active') {
                  res.writeHead(409, { 'Content-Type': 'application/json' });
                  return res.end(JSON.stringify({ ok: false, error: 'Finish your current Pavo Cross run first.', game: existing }));
                }
                const weapon = weaponWallet.normalizeWeapon(payload.weapon);
                const bet = Math.floor(Number(payload.bet));
                if (!weapon || !CROSS_ALLOWED.has(weapon)) {
                  res.writeHead(400, { 'Content-Type': 'application/json' });
                  return res.end(JSON.stringify({ ok: false, error: 'Only MP5, Remington, or RPG can be gambled on Pavo Cross (no Anacondas).' }));
                }
                if (!Number.isFinite(bet) || bet < 1 || bet > 5000) {
                  res.writeHead(400, { 'Content-Type': 'application/json' });
                  return res.end(JSON.stringify({ ok: false, error: 'Bet quantity must be between 1 and 5000.' }));
                }
                let wallet;
                try {
                  wallet = await weaponWallet.adjustBalance(session.id, weapon, -bet);
                } catch (e) {
                  res.writeHead(400, { 'Content-Type': 'application/json' });
                  return res.end(JSON.stringify({ ok: false, error: e.message }));
                }
                const game = {
                  id: crypto.randomBytes(8).toString('hex'),
                  weapon,
                  bet,
                  laneIndex: 0, // 0 = sidewalk start, 1..11 = lanes
                  multiplier: 0,
                  payout: 0,
                  status: 'active',
                  createdAt: Date.now()
                };
                this.crossGames.set(session.id, game);
                res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
                return res.end(JSON.stringify({ ok: true, wallet, game }));
              }

              if (pathname === '/api/cross/step') {
                const game = this.crossGames.get(session.id);
                if (!game || game.status !== 'active') {
                  res.writeHead(400, { 'Content-Type': 'application/json' });
                  return res.end(JSON.stringify({ ok: false, error: 'No active Pavo Cross run.' }));
                }
                const nextLaneObj = CROSS_LANES[game.laneIndex];
                if (!nextLaneObj) {
                  res.writeHead(400, { 'Content-Type': 'application/json' });
                  return res.end(JSON.stringify({ ok: false, error: 'Already at max lane (10x).' }));
                }

                // True crypto-random roll against exact lane survival chance (basis points 0..9999)
                const roll = crypto.randomInt(0, 10000);
                const threshold = Math.round(nextLaneObj.stepChance * 100);
                const survived = roll < threshold;

                if (!survived) {
                  game.laneIndex = nextLaneObj.lane;
                  game.status = 'lost';
                  game.multiplier = 0;
                  game.payout = 0;
                  this.crossGames.delete(session.id);
                  const wallet = await weaponWallet.getBalance(session.id);
                  res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
                  return res.end(JSON.stringify({ ok: true, outcome: 'crash', lane: nextLaneObj.lane, wallet, game }));
                }

                game.laneIndex = nextLaneObj.lane;
                game.multiplier = nextLaneObj.mult;
                game.payout = nextLaneObj.cashoutUnlocked ? Math.round(game.bet * nextLaneObj.mult) : 0;

                // Auto-win jackpot at Lane 11 (10x)
                if (game.laneIndex >= CROSS_LANES.length) {
                  game.status = 'won';
                  this.crossGames.delete(session.id);
                  const wallet = await weaponWallet.adjustBalance(session.id, game.weapon, game.payout);
                  res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
                  return res.end(JSON.stringify({ ok: true, outcome: 'jackpot', lane: nextLaneObj.lane, payout: game.payout, wallet, game }));
                }

                const wallet = await weaponWallet.getBalance(session.id);
                res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
                return res.end(JSON.stringify({ ok: true, outcome: 'safe', lane: nextLaneObj.lane, wallet, game }));
              }

              if (pathname === '/api/cross/cashout') {
                const game = this.crossGames.get(session.id);
                if (!game || game.status !== 'active') {
                  res.writeHead(400, { 'Content-Type': 'application/json' });
                  return res.end(JSON.stringify({ ok: false, error: 'No active Pavo Cross run to cash out.' }));
                }
                const curLaneObj = CROSS_LANES[game.laneIndex - 1];
                if (!curLaneObj || !curLaneObj.cashoutUnlocked) {
                  res.writeHead(400, { 'Content-Type': 'application/json' });
                  return res.end(JSON.stringify({ ok: false, error: 'You must reach at least 2.00x (Lane 3) to cash out!' }));
                }
                const payout = Math.round(game.bet * curLaneObj.mult);
                game.status = 'won';
                game.payout = payout;
                this.crossGames.delete(session.id);
                const wallet = await weaponWallet.adjustBalance(session.id, game.weapon, payout);
                res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
                return res.end(JSON.stringify({ ok: true, payout, wallet, game }));
              }
            } catch {
              res.writeHead(400, { 'Content-Type': 'application/json' });
              return res.end(JSON.stringify({ ok: false, error: 'Invalid JSON body' }));
            }
          });
          return;
        }
      }

      // 5.25 Store Session Verification & Logout (HttpOnly cookie — never stored in localStorage)
      if (pathname === '/api/store/session') {
        this.applyStoreCors(req, res, 'GET, OPTIONS');
        if (req.method === 'OPTIONS') {
          res.writeHead(204);
          return res.end();
        }
        if (req.method === 'GET') {
          const cookies = this.parseCookies(req);
          const session = this.verifyStoreSessionToken(cookies.pavo_store_session);
          res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
          if (!session) {
            return res.end(JSON.stringify({ ok: true, authenticated: false, isOwner: false }));
          }
          return res.end(JSON.stringify({
            ok: true,
            authenticated: true,
            discordId: session.id,
            username: session.username,
            isOwner: session.isOwner
          }));
        }
      }

      if (pathname === '/api/store/logout') {
        const allowedOrigin = this.applyStoreCors(req, res, 'POST, OPTIONS');
        if (req.method === 'OPTIONS') {
          res.writeHead(204);
          return res.end();
        }
        if (req.method === 'POST') {
          if (!allowedOrigin) {
            res.writeHead(403, { 'Content-Type': 'application/json' });
            return res.end(JSON.stringify({ ok: false, error: 'Forbidden origin' }));
          }
          res.setHeader('Set-Cookie', 'pavo_store_session=; Domain=.pavoservice.xyz; HttpOnly; Secure; SameSite=None; Path=/; Max-Age=0');
          res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
          return res.end(JSON.stringify({ ok: true }));
        }
      }

      // 5.3 Global Store Stock API (public GET, server-verified HttpOnly cookie + Origin-locked POST)
      if (pathname === '/api/store/stock') {
        const allowedOrigin = this.applyStoreCors(req, res, 'GET, POST, OPTIONS');
        if (req.method === 'OPTIONS') {
          res.writeHead(204);
          return res.end();
        }
        const defaultStock = { drop: 25, script: 40, rpg: 12, anaconda: 8 };
        if (req.method === 'GET') {
          const saved = await db.getServerConfig('store_stock', null);
          const stock = {
            drop: Number.isFinite(Number(saved?.drop)) ? Math.max(0, Math.floor(Number(saved.drop))) : defaultStock.drop,
            script: Number.isFinite(Number(saved?.script)) ? Math.max(0, Math.floor(Number(saved.script))) : defaultStock.script,
            rpg: Number.isFinite(Number(saved?.rpg)) ? Math.max(0, Math.floor(Number(saved.rpg))) : defaultStock.rpg,
            anaconda: Number.isFinite(Number(saved?.anaconda)) ? Math.max(0, Math.floor(Number(saved.anaconda))) : defaultStock.anaconda
          };
          res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
          return res.end(JSON.stringify({ ok: true, stock }));
        }
        if (req.method === 'POST') {
          if (!allowedOrigin) {
            res.writeHead(403, { 'Content-Type': 'application/json' });
            return res.end(JSON.stringify({ ok: false, error: 'Forbidden origin' }));
          }
          const cookies = this.parseCookies(req);
          const verified = this.verifyStoreSessionToken(cookies.pavo_store_session);
          if (!verified || !verified.isOwner) {
            res.writeHead(403, { 'Content-Type': 'application/json' });
            return res.end(JSON.stringify({ ok: false, error: 'Unauthorized: owner Discord login required' }));
          }
          let raw = '';
          let aborted = false;
          req.on('data', chunk => {
            if (aborted) return;
            raw += chunk;
            if (raw.length > 4096) {
              aborted = true;
              res.writeHead(413, { 'Content-Type': 'application/json' });
              res.end(JSON.stringify({ ok: false, error: 'Payload too large' }));
              req.destroy();
            }
          });
          req.on('end', async () => {
            if (aborted) return;
            try {
              const body = JSON.parse(raw || '{}');
              const clamp = (v, fb) => {
                const n = Number(v);
                return Number.isFinite(n) ? Math.min(99999, Math.max(0, Math.floor(n))) : fb;
              };
              const cur = await db.getServerConfig('store_stock', defaultStock);
              const next = {
                drop: clamp(body.drop, cur?.drop ?? defaultStock.drop),
                script: clamp(body.script, cur?.script ?? defaultStock.script),
                rpg: clamp(body.rpg, cur?.rpg ?? defaultStock.rpg),
                anaconda: clamp(body.anaconda, cur?.anaconda ?? defaultStock.anaconda)
              };
              await db.setServerConfig('store_stock', next);
              res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
              return res.end(JSON.stringify({ ok: true, stock: next }));
            } catch {
              res.writeHead(400, { 'Content-Type': 'application/json' });
              return res.end(JSON.stringify({ ok: false, error: 'Invalid JSON body' }));
            }
          });
          return;
        }
      }

      // 5.4 Pavo Tweak Auto-Updater Version Endpoint
      if (pathname === '/api/tweak/version' && req.method === 'GET') {
        const defaultVersion = '1.1.1';
        const defaultUrl = 'https://pavoservice.xyz/dl/9f4c2a7e8b1d6035/PavoTweak.exe';
        const defaultSha = '0e15f37bf42e95a269454b9e7f7ae274549f7b67925a9c36c3d63c5f5c58db54';
        const defaultChangelog = 'Update v1.1.1: Fixed colored folder preview icons & standalone folder icon extraction + all v1.1.0 Mega Update optimizations.';
        const stored = await db.getServerConfig('tweak_release', null);
        const cmpVer = (a, b) => {
          const pa = String(a || '0.0.0').split('.').map(n => parseInt(n, 10) || 0);
          const pb = String(b || '0.0.0').split('.').map(n => parseInt(n, 10) || 0);
          for (let i = 0; i < 3; i++) { if ((pa[i] || 0) !== (pb[i] || 0)) return (pa[i] || 0) - (pb[i] || 0); }
          return 0;
        };
        const useStored = stored?.version && cmpVer(stored.version, defaultVersion) > 0;
        const rel = useStored
          ? {
              version: stored.version,
              downloadUrl: stored.downloadUrl || defaultUrl,
              sha256: stored.sha256 || defaultSha,
              changelog: stored.changelog || defaultChangelog,
              mandatory: Boolean(stored.mandatory)
            }
          : {
              version: defaultVersion,
              downloadUrl: defaultUrl,
              sha256: defaultSha,
              changelog: defaultChangelog,
              mandatory: false
            };
        res.writeHead(200, {
          'Content-Type': 'application/json',
          'Access-Control-Allow-Origin': '*'
        });
        return res.end(JSON.stringify(rel));
      }

      // 5.5 Pavo Tweak Auth APIs (Verify Key, Register, Login, Discord OAuth2)
      if ((pathname === '/api/tweak/verify' || pathname === '/api/tweak/register' || pathname === '/api/tweak/login') && req.method === 'POST') {
        let rawBody = '';
        req.on('data', chunk => {
          rawBody += chunk;
          if (rawBody.length > 8192) req.destroy();
        });
        req.on('end', async () => {
          try {
            const body = JSON.parse(rawBody || '{}');
            const hwid = String(body.hwid || '').trim().toUpperCase();
            const ts = Number(body.ts || Date.now());
            let result;

            if (pathname === '/api/tweak/register') {
              result = await db.registerTweakAccount(body.username, body.password, body.key, hwid);
            } else if (pathname === '/api/tweak/login') {
              result = await db.loginTweakAccount(body.username, body.password, hwid);
            } else {
              const key = String(body.key || '').trim().toUpperCase();
              result = await db.verifyTweakKey(key, hwid);
            }

            const expires = result.license?.expiresAt || 'LIFETIME';
            const signId = (result.license?.key || String(body.key || body.username || '')).trim().toUpperCase();
            const sig = this.signTweakResponse(result.valid, signId, hwid, expires, ts);

            // Invia log completo con HWID + Info PC al canale 1584209649803071528 quando la key viene registrata/attivata
            if (result.valid && (pathname === '/api/tweak/register' || result.code === 'ACTIVATED')) {
              pavoTweakKey.sendRedeemLog(this.client, {
                title: pathname === '/api/tweak/register' ? 'Account Registered & Key Activated' : 'Key Activated on PC',
                discordId: result.license?.discordId || null,
                username: result.username || result.license?.boundUsername || result.license?.discordTag || '',
                key: result.license?.key || '',
                expiresAt: expires,
                hwid,
                pcInfo: body.pcInfo || {},
                source: pathname === '/api/tweak/register' ? 'Pavo Tweak Register' : 'Pavo Tweak App'
              }).catch(() => { });
            }

            res.writeHead(result.valid ? 200 : 403, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({
              valid: result.valid,
              code: result.code,
              message: result.message,
              username: result.username || result.license?.boundUsername || result.license?.discordTag || '',
              avatarUrl: result.license?.discordAvatarUrl || '',
              key: result.license?.key || '',
              expiresAt: expires,
              ts,
              sig
            }));
          } catch (e) {
            res.writeHead(400, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ valid: false, code: 'BAD_REQUEST', message: 'Invalid request.' }));
          }
        });
        return;
      }

      if (pathname === '/api/tweak/discord/start' && req.method === 'GET') {
        const state = String(query.state || '').trim();
        const isWeb = state.startsWith('tweakweb_');
        const hwid = String(query.hwid || '').trim().toUpperCase();
        let pcInfo = {};
        try { if (query.pc) pcInfo = JSON.parse(Buffer.from(String(query.pc), 'base64url').toString('utf8')); } catch { }
        const validStateFormat = /^(tweakweb|tweak)_[a-zA-Z0-9_-]{16,80}$/.test(state);
        if (!validStateFormat || (!isWeb && !hwid)) {
          res.writeHead(400, { 'Content-Type': 'text/plain' });
          return res.end('Invalid Discord login request.');
        }

        // Pulisci sessioni scadute (>10 min) e limita il numero massimo (anti-flood)
        const now = Date.now();
        for (const [k, v] of this.tweakDiscordSessions.entries()) {
          if (now - v.createdAt > 10 * 60 * 1000) this.tweakDiscordSessions.delete(k);
        }
        if (this.tweakDiscordSessions.size > 2000) {
          res.writeHead(503, { 'Content-Type': 'text/plain' });
          return res.end('Too many pending login sessions. Try again shortly.');
        }
        this.tweakDiscordSessions.set(state, {
          hwid,
          isWeb,
          pcInfo,
          ipHash: this.hashIp(clientIp),
          status: 'pending',
          result: null,
          createdAt: now
        });

        const clientId = this.getClientId();
        const redirectUri = this.getRedirectUri(req);
        const url = `https://discord.com/api/oauth2/authorize?client_id=${encodeURIComponent(clientId)}&redirect_uri=${encodeURIComponent(redirectUri)}&response_type=code&scope=identify&state=${encodeURIComponent(state)}`;
        res.writeHead(302, { Location: url });
        return res.end();
      }

      if (pathname === '/api/tweak/discord/poll' && (req.method === 'GET' || req.method === 'OPTIONS')) {
        const state = String(query.state || '').trim();
        const isWeb = state.startsWith('tweakweb_');
        if (isWeb) {
          this.applyStoreCors(req, res, 'GET, OPTIONS');
          if (req.method === 'OPTIONS') {
            res.writeHead(204);
            return res.end();
          }
        } else {
          res.setHeader('Access-Control-Allow-Origin', '*');
        }
        if (!/^(tweakweb|tweak)_[a-zA-Z0-9_-]{16,80}$/.test(state)) {
          res.writeHead(400, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
          return res.end(JSON.stringify({ status: 'expired' }));
        }
        const sess = this.tweakDiscordSessions.get(state);
        if (!sess || (Date.now() - sess.createdAt > 10 * 60 * 1000)) {
          if (sess) this.tweakDiscordSessions.delete(state);
          res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
          return res.end(JSON.stringify({ status: 'expired' }));
        }
        if (isWeb && sess.ipHash && sess.ipHash !== this.hashIp(clientIp)) {
          res.writeHead(403, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
          return res.end(JSON.stringify({ status: 'expired' }));
        }
        if (sess.status === 'done') {
          this.tweakDiscordSessions.delete(state);
          const safeResult = { ...sess.result };
          delete safeResult.ownerToken;
          if (isWeb && safeResult.discordId) {
            const sessionCookie = this.signStoreSessionToken(safeResult.discordId, safeResult.username || 'DiscordUser');
            const cookieDomain = String(req.headers.host || '').toLowerCase().endsWith('pavoservice.xyz') ? ' Domain=.pavoservice.xyz;' : '';
            res.setHeader('Set-Cookie', `pavo_store_session=${encodeURIComponent(sessionCookie)};${cookieDomain} HttpOnly; Secure; SameSite=None; Path=/; Max-Age=604800`);
          }
          res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
          return res.end(JSON.stringify({ status: 'done', ...safeResult }));
        }
        res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
        return res.end(JSON.stringify({ status: 'pending' }));
      }

      // 6. Reverse Proxy for License Backend API (/api/*)
      if (pathname.startsWith('/api/')) {
        const backendPort = process.env.INTERNAL_BACKEND_PORT || 5000;
        const proxyReq = http.request({
          hostname: '127.0.0.1',
          port: backendPort,
          path: req.url,
          method: req.method,
          headers: {
            ...req.headers,
            host: `127.0.0.1:${backendPort}`
          }
        }, (proxyRes) => {
          res.writeHead(proxyRes.statusCode, proxyRes.headers);
          proxyRes.pipe(res, { end: true });
        });

        proxyReq.on('error', (err) => {
          console.error('[API PROXY ERROR]', err.message);
          res.writeHead(502, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ success: false, error: 'BadGateway', message: 'Backend service unreachable' }));
        });

        req.pipe(proxyReq, { end: true });
        return;
      }

      // 404 Not Found
      res.writeHead(404, { 'Content-Type': 'text/html; charset=utf-8' });
      return res.end(this.renderLayout('404 Not Found', `
        <div class="status-icon warn">⚠️</div>
        <h1>Page Not Found</h1>
        <p class="subtitle">The requested resource could not be located.</p>
        <div class="actions">
          <a href="/" class="btn btn-primary">Return to Home</a>
        </div>
      `));
    } catch (err) {
      console.error('[OAUTH ERROR]', err);
      res.writeHead(500, { 'Content-Type': 'text/html; charset=utf-8' });
      return res.end(this.renderLayout('Server Error', `
        <div class="status-icon error">❌</div>
        <h1>Internal Server Error</h1>
        <p class="subtitle">${this.escapeHtml(err.message || 'An unexpected error occurred.')}</p>
        <div class="actions">
          <a href="/" class="btn btn-primary">Return Home</a>
        </div>
      `));
    }
  }

  async handleAuthorize(req, res, query) {
    const clientId = this.getClientId();
    const redirectUri = this.getRedirectUri(req);

    if (!clientId) {
      res.writeHead(500, { 'Content-Type': 'text/html; charset=utf-8' });
      return res.end(this.renderLayout('Configuration Error', `
        <div class="status-icon error">⚙️</div>
        <h1>OAuth Not Configured</h1>
        <p class="subtitle">DISCORD_CLIENT_ID is missing from server configuration.</p>
      `));
    }

    // Generate cryptographic state token
    const state = crypto.randomBytes(24).toString('hex');
    const giveawayId = query.giveaway_id || query.giveawayId || null;
    const userId = query.user_id || query.userId || null;

    // Save state in database (expires automatically in 30 mins)
    await db.createOAuthState(state, userId, giveawayId);

    // Build official Discord OAuth2 URL with identify + guilds.join scopes
    const scopes = encodeURIComponent('identify guilds.join');
    const discordAuthUrl = `https://discord.com/api/oauth2/authorize?client_id=${encodeURIComponent(clientId)}&redirect_uri=${encodeURIComponent(redirectUri)}&response_type=code&scope=${scopes}&state=${encodeURIComponent(state)}&prompt=consent`;

    // 302 Redirect to real Discord OAuth screen
    res.writeHead(302, { Location: discordAuthUrl });
    return res.end();
  }

  async handleTweakDiscordCallback(req, res, code, state) {
    const sess = this.tweakDiscordSessions.get(state);
    if (!sess) {
      res.writeHead(403, { 'Content-Type': 'text/html; charset=utf-8' });
      return res.end(this.renderLayout('Session Expired', `
        <div class="status-icon warn">⏳</div>
        <h1>Session Expired</h1>
        <p class="subtitle">Please click Login with Discord again inside Pavo Tweak.</p>
      `));
    }

    try {
      const params = new URLSearchParams();
      params.append('client_id', this.getClientId());
      params.append('client_secret', this.getClientSecret());
      params.append('grant_type', 'authorization_code');
      params.append('code', code);
      params.append('redirect_uri', this.getRedirectUri(req));

      const tokenRes = await fetch('https://discord.com/api/v10/oauth2/token', {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: params.toString()
      });
      const tokenData = await tokenRes.json();
      if (!tokenRes.ok || !tokenData.access_token) throw new Error('Discord token exchange failed.');

      const userRes = await fetch('https://discord.com/api/v10/users/@me', {
        headers: { Authorization: `Bearer ${tokenData.access_token}` }
      });
      const userData = await userRes.json();
      if (!userRes.ok || !userData.id) throw new Error('Failed to fetch Discord profile.');

      const avatarUrl = userData.avatar
        ? `https://cdn.discordapp.com/avatars/${userData.id}/${userData.avatar}.png?size=128`
        : `https://cdn.discordapp.com/embed/avatars/${Number(BigInt(userData.id) >> 22n) % 6}.png`;

      // Web Download Portal verification (does NOT touch or bind PC HWID)
      if (sess.isWeb) {
        const displayName = userData.global_name || userData.username;
        const bl = await db.isTweakBlacklisted(userData.id);
        const rec = await db.getDiscordTweakLicense(userData.id);
        let webValid = false;
        let webCode = 'NO_LICENSE';
        let webMessage = 'No active Pavo Tweak license key found for this Discord account. Redeem your key in Discord first!';

        if (bl) {
          webCode = 'BLACKLISTED';
          webMessage = 'Your Discord account is blacklisted from Pavo Tweak.';
        } else if (rec) {
          if (rec.revoked) {
            webCode = 'BANNED';
            webMessage = 'Your license key has been banned/revoked by an administrator.';
          } else if (rec.frozen) {
            webCode = 'FROZEN';
            webMessage = 'Your license key is currently frozen. Contact support in Discord.';
          } else if (rec.expiresAt && rec.expiresAt !== 'LIFETIME' && new Date(rec.expiresAt).getTime() <= Date.now()) {
            webCode = 'EXPIRED';
            webMessage = 'Your license key has expired. Renew on Discord to unlock downloads.';
          } else {
            webValid = true;
            webCode = 'OK';
            webMessage = 'License verified! Loader download unlocked.';
          }
        }

        const defaultVersion = '1.1.1';
        const defaultUrl = 'https://pavoservice.xyz/dl/9f4c2a7e8b1d6035/PavoTweak.exe';
        const defaultSha = '0e15f37bf42e95a269454b9e7f7ae274549f7b67925a9c36c3d63c5f5c58db54';
        const storedRel = webValid ? await db.getServerConfig('tweak_release', null) : null;
        const cmpVerWeb = (a, b) => {
          const pa = String(a || '0.0.0').split('.').map(n => parseInt(n, 10) || 0);
          const pb = String(b || '0.0.0').split('.').map(n => parseInt(n, 10) || 0);
          for (let i = 0; i < 3; i++) { if ((pa[i] || 0) !== (pb[i] || 0)) return (pa[i] || 0) - (pb[i] || 0); }
          return 0;
        };
        const useStoredWeb = storedRel?.version && cmpVerWeb(storedRel.version, defaultVersion) > 0;
        const rel = webValid
          ? {
              version: useStoredWeb ? storedRel.version : defaultVersion,
              downloadUrl: useStoredWeb ? (storedRel.downloadUrl || defaultUrl) : defaultUrl,
              sha256: useStoredWeb ? (storedRel.sha256 || defaultSha) : defaultSha
            }
          : null;

        const maskedKey = rec?.key
          ? rec.key.slice(0, 9) + '-****-' + rec.key.slice(-4)
          : '';

        const isOwner = this.isStoreOwnerUser(userData.id);

        sess.status = 'done';
        sess.result = {
          valid: webValid,
          code: webCode,
          message: webMessage,
          discordId: userData.id,
          username: displayName,
          avatarUrl,
          isOwner,
          keyMasked: maskedKey,
          expiresAt: rec?.expiresAt || '',
          version: rel?.version || '1.0.0',
          downloadUrl: rel?.downloadUrl || '',
          sha256: rel?.sha256 || ''
        };

        if (webValid) {
          res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
          return res.end(this.renderLayout('Download Unlocked', `
            <div class="status-icon ok">✅</div>
            <h1>License Verified, ${this.escapeHtml(displayName)}!</h1>
            <p class="subtitle">The Pavo Tweak Loader is now unlocked on the website. You can close this tab.</p>
            <script>setTimeout(function(){ try { window.close(); } catch(e){} }, 1200);</script>
          `));
        } else {
          res.writeHead(403, { 'Content-Type': 'text/html; charset=utf-8' });
          return res.end(this.renderLayout('Download Locked', `
            <div class="status-icon error">🔒</div>
            <h1>License Required</h1>
            <p class="subtitle">${this.escapeHtml(webMessage)}</p>
            <script>setTimeout(function(){ try { window.close(); } catch(e){} }, 2500);</script>
          `));
        }
      }

      const verify = await db.verifyDiscordTweakAccess(userData.id, sess.hwid);

      if (verify.valid && verify.license) {
        await db.updateTweakLicenseAvatar(verify.license.key, avatarUrl, userData.global_name || userData.username);
        pavoTweakKey.sendRedeemLog(this.client, {
          title: 'Discord Login & PC Hardware Bound',
          discordId: userData.id,
          username: userData.global_name || userData.username,
          key: verify.license.key,
          expiresAt: verify.license.expiresAt || 'LIFETIME',
          hwid: sess.hwid,
          pcInfo: sess.pcInfo || {},
          source: 'Discord OAuth2 Login'
        }).catch(() => { });
      }

      const ts = Date.now();
      const expires = verify.license?.expiresAt || 'LIFETIME';
      const key = verify.license?.key || '';
      const sig = this.signTweakResponse(verify.valid, key, sess.hwid, expires, ts);

      sess.status = 'done';
      sess.result = {
        valid: verify.valid,
        code: verify.code,
        message: verify.message,
        username: userData.global_name || userData.username,
        avatarUrl,
        key,
        expiresAt: expires,
        ts,
        sig
      };

      if (verify.valid) {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        return res.end(this.renderLayout('Pavo Tweak Unlocked', `
          <div class="status-icon ok">✅</div>
          <h1>Welcome, ${this.escapeHtml(sess.result.username)}!</h1>
          <p class="subtitle">Pavo Tweak is now unlocked. You can close this browser tab and return to the app.</p>
        `));
      } else {
        res.writeHead(403, { 'Content-Type': 'text/html; charset=utf-8' });
        return res.end(this.renderLayout('No Active Key', `
          <div class="status-icon error">🔒</div>
          <h1>Access Denied</h1>
          <p class="subtitle">${this.escapeHtml(verify.message)}</p>
        `));
      }
    } catch (err) {
      sess.status = 'done';
      sess.result = { valid: false, code: 'OAUTH_ERROR', message: 'Discord login failed. Please try again.' };
      res.writeHead(500, { 'Content-Type': 'text/html; charset=utf-8' });
      return res.end(this.renderLayout('Login Error', `
        <div class="status-icon error">❌</div>
        <h1>Discord Login Failed</h1>
        <p class="subtitle">${this.escapeHtml(err.message)}</p>
      `));
    }
  }

  async handleCallback(req, res, query) {
    const { code, state, error, error_description } = query;

    if (error) {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      return res.end(this.renderLayout('Authorization Cancelled', `
        <div class="status-icon warn">🔒</div>
        <h1>Authorization Cancelled</h1>
        <p class="subtitle">${this.escapeHtml(error_description || 'You declined or cancelled the Discord authorization.')}</p>
        <div class="actions">
          <a href="/" class="btn btn-primary">Try Again</a>
        </div>
      `));
    }

    if (!code || !state) {
      res.writeHead(400, { 'Content-Type': 'text/html; charset=utf-8' });
      return res.end(this.renderLayout('Invalid Request', `
        <div class="status-icon error">❌</div>
        <h1>Missing Parameters</h1>
        <p class="subtitle">Authorization code or state parameter is missing.</p>
        <div class="actions">
          <a href="/" class="btn btn-primary">Return to Home</a>
        </div>
      `));
    }

    // Flusso dedicato Login Discord per Pavo Tweak Desktop App
    if (String(state).startsWith('tweak_') || String(state).startsWith('tweakweb_')) {
      return this.handleTweakDiscordCallback(req, res, code, state);
    }

    // Validate state token from database
    const stateData = await db.consumeOAuthState(state);
    if (!stateData) {
      res.writeHead(403, { 'Content-Type': 'text/html; charset=utf-8' });
      return res.end(this.renderLayout('Session Expired', `
        <div class="status-icon warn">⏳</div>
        <h1>Session Expired</h1>
        <p class="subtitle">Your authorization session has expired or was invalid. Please try again from Discord.</p>
        <div class="actions">
          <a href="/" class="btn btn-primary">Go to Home</a>
        </div>
      `));
    }

    const clientId = this.getClientId();
    const clientSecret = this.getClientSecret();
    const redirectUri = this.getRedirectUri(req);

    if (!clientSecret) {
      res.writeHead(500, { 'Content-Type': 'text/html; charset=utf-8' });
      return res.end(this.renderLayout('Configuration Error', `
        <div class="status-icon error">⚙️</div>
        <h1>Missing Client Secret</h1>
        <p class="subtitle">DISCORD_CLIENT_SECRET is missing from server configuration.</p>
      `));
    }

    // Securely exchange authorization code for access token via Discord API
    try {
      const params = new URLSearchParams();
      params.append('client_id', clientId);
      params.append('client_secret', clientSecret);
      params.append('grant_type', 'authorization_code');
      params.append('code', code);
      params.append('redirect_uri', redirectUri);

      const tokenResponse = await fetch('https://discord.com/api/v10/oauth2/token', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded'
        },
        body: params.toString()
      });

      if (!tokenResponse.ok) {
        const errJson = await tokenResponse.json().catch(() => ({}));
        console.error('[OAUTH TOKEN ERROR]', errJson);
        res.writeHead(400, { 'Content-Type': 'text/html; charset=utf-8' });
        return res.end(this.renderLayout('Exchange Failed', `
          <div class="status-icon error">❌</div>
          <h1>Authorization Failed</h1>
          <p class="subtitle">Discord rejected the token exchange: ${this.escapeHtml(errJson.error_description || errJson.error || 'Token exchange failed')}</p>
          <div class="actions">
            <a href="/" class="btn btn-primary">Try Again</a>
          </div>
        `));
      }

      const tokenData = await tokenResponse.json();

      // Fetch user profile from Discord
      const userResponse = await fetch('https://discord.com/api/v10/users/@me', {
        headers: {
          Authorization: `${tokenData.token_type} ${tokenData.access_token}`
        }
      });

      if (!userResponse.ok) {
        throw new Error('Failed to fetch user identity from Discord.');
      }

      const userData = await userResponse.json();

      // Automatically add user to the guild/server using guilds.join scope
      if (this.config.guildId && process.env.DISCORD_TOKEN) {
        try {
          await fetch(`https://discord.com/api/v10/guilds/${this.config.guildId}/members/${userData.id}`, {
            method: 'PUT',
            headers: {
              'Authorization': `Bot ${process.env.DISCORD_TOKEN}`,
              'Content-Type': 'application/json'
            },
            body: JSON.stringify({
              access_token: tokenData.access_token
            })
          });
          console.log(`[OAUTH] Automatically ensured user @${userData.username} (${userData.id}) is in server ${this.config.guildId}`);
        } catch (joinErr) {
          console.warn('[OAUTH] Warning: Could not automatically join user to guild:', joinErr.message);
        }
      }

      // Save authorized user in database
      const expiresAt = Date.now() + (tokenData.expires_in * 1000);
      await db.saveOAuthUser({
        discordId: userData.id,
        username: userData.username,
        discriminator: userData.discriminator,
        avatar: userData.avatar,
        accessToken: tokenData.access_token,
        refreshToken: tokenData.refresh_token,
        expiresAt: expiresAt
      });

      // Handle target giveaway entry if state included giveawayId
      let giveawayResultHtml = '';
      if (stateData.giveawayId) {
        const giveaway = await db.getGiveaway(stateData.giveawayId);
        if (giveaway && giveaway.status === 'ACTIVE') {
          const entryResult = await db.addGiveawayParticipant(stateData.giveawayId, userData.id);
          if (entryResult.success) {
            giveawayResultHtml = `
              <div class="giveaway-box success">
                <div class="giveaway-header">🎉 Giveaway Entry Confirmed!</div>
                <div class="giveaway-prize">Prize: <strong>${this.escapeHtml(giveaway.prize)}</strong></div>
                <div class="giveaway-details">You have been automatically registered as participant #${entryResult.count}.</div>
              </div>
            `;
            // Trigger Discord embed live update
            if (this.giveawayHandler && this.giveawayHandler.updateGiveawayMessage) {
              this.giveawayHandler.updateGiveawayMessage(this.client, giveaway.id, this.config).catch(err => {
                console.error('[OAUTH] Failed to update giveaway message embed:', err.message);
              });
            }
          } else if (entryResult.reason === 'ALREADY_ENTERED') {
            giveawayResultHtml = `
              <div class="giveaway-box info">
                <div class="giveaway-header">⚠️ Already Participating</div>
                <div class="giveaway-prize">Prize: <strong>${this.escapeHtml(giveaway.prize)}</strong></div>
                <div class="giveaway-details">You were already registered for this giveaway!</div>
              </div>
            `;
          } else if (entryResult.reason === 'FULL') {
            giveawayResultHtml = `
              <div class="giveaway-box warn">
                <div class="giveaway-header">🔒 Giveaway Full</div>
                <div class="giveaway-details">This giveaway reached its maximum participant capacity.</div>
              </div>
            `;
          }
        }
      }

      const avatarUrl = userData.avatar
        ? `https://cdn.discordapp.com/avatars/${userData.id}/${userData.avatar}.png?size=128`
        : `https://cdn.discordapp.com/embed/avatars/${parseInt(userData.discriminator || '0') % 5}.png`;

      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      return res.end(this.renderLayout('Verification Complete', `
        <div class="user-badge">
          <img src="${avatarUrl}" alt="${this.escapeHtml(userData.username)}" class="avatar" />
          <div class="user-meta">
            <span class="user-name">@${this.escapeHtml(userData.username)}</span>
            <span class="verified-tag">✓ Verified with Discord</span>
          </div>
        </div>

        <div class="status-icon success">✅</div>
        <h1>Verification Complete</h1>
        <p class="subtitle">Your Discord account has been successfully verified with Pavo.</p>

        ${giveawayResultHtml}

        <div class="feature-card">
          <div class="feature-item">
            <span class="feature-bullet">🍀</span>
            <span>You are eligible for all verified Pavo community giveaways.</span>
          </div>
          <div class="feature-item">
            <span class="feature-bullet">🛡️</span>
            <span>Your credentials remain safe. Only your public Discord ID is stored.</span>
          </div>
        </div>

        <div class="actions">
          <a href="https://discord.com/channels/@me" class="btn btn-primary">Return to Discord</a>
          <a href="/oauth/revoke?user_id=${userData.id}" class="btn btn-secondary">Manage Connection</a>
        </div>
      `));
    } catch (err) {
      console.error('[OAUTH CALLBACK ERROR]', err);
      res.writeHead(500, { 'Content-Type': 'text/html; charset=utf-8' });
      return res.end(this.renderLayout('Verification Error', `
        <div class="status-icon error">❌</div>
        <h1>Verification Error</h1>
        <p class="subtitle">${this.escapeHtml(err.message || 'An error occurred during verification.')}</p>
        <div class="actions">
          <a href="/" class="btn btn-primary">Try Again</a>
        </div>
      `));
    }
  }

  async handleRevoke(req, res, query) {
    const userId = query.user_id;
    if (req.method === 'POST' || query.confirm === 'true') {
      if (userId) {
        await db.revokeOAuthUser(userId);
      }
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      return res.end(this.renderLayout('Authorization Revoked', `
        <div class="status-icon success">🔌</div>
        <h1>Connection Disconnected</h1>
        <p class="subtitle">Your Discord OAuth2 authorization has been disconnected from Pavo.</p>
        <div class="actions">
          <a href="/" class="btn btn-primary">Return Home</a>
        </div>
      `));
    }

    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    return res.end(this.renderLayout('Disconnect Account', `
      <div class="status-icon warn">⚠️</div>
      <h1>Disconnect Pavo Verification</h1>
      <p class="subtitle">Disconnecting your Discord authorization will remove your verified status for future giveaways.</p>
      <div class="actions">
        <a href="/oauth/revoke?user_id=${encodeURIComponent(userId || '')}&confirm=true" class="btn btn-danger">Confirm Disconnect</a>
        <a href="/" class="btn btn-secondary">Cancel</a>
      </div>
    `));
  }

  renderLandingPage(req, res, query) {
    const giveawayId = query.giveaway_id || query.giveawayId || '';
    const userId = query.user_id || query.userId || '';
    const authUrl = `/oauth/authorize?giveaway_id=${encodeURIComponent(giveawayId)}&user_id=${encodeURIComponent(userId)}`;

    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    return res.end(this.renderLayout('Discord Verification', `
      <div class="brand-badge">
        <span class="pavo-icon">🦚</span>
        <span class="brand-name">PAVO VERIFICATION</span>
      </div>

      <h1>Connect with Discord</h1>
      <p class="subtitle">Authorize the official Pavo application to verify your Discord account and participate in exclusive community giveaways.</p>

      <div class="feature-card">
        <div class="feature-item">
          <span class="feature-bullet">🔐</span>
          <div>
            <strong>Official Discord OAuth2</strong>
            <p>Discord will show you exactly what access the application requests before you confirm.</p>
          </div>
        </div>
        <div class="feature-item">
          <span class="feature-bullet">🛡️</span>
          <div>
            <strong>Strict Privacy & Minimal Scopes</strong>
            <p>We only request the basic <code>identify</code> scope. We never see or store your passwords, tokens, or personal information.</p>
          </div>
        </div>
        <div class="feature-item">
          <span class="feature-bullet">🎉</span>
          <div>
            <strong>Instant Giveaway Entry</strong>
            <p>Once verified, your entries into Pavo giveaways are automatically confirmed.</p>
          </div>
        </div>
      </div>

      <div class="actions">
        <a href="${authUrl}" class="btn btn-primary btn-large">
          <svg class="discord-logo" viewBox="0 0 24 24" width="20" height="20" fill="currentColor">
            <path d="M20.317 4.37a19.791 19.791 0 0 0-4.885-1.515.074.074 0 0 0-.079.037c-.21.375-.444.864-.608 1.25a18.27 18.27 0 0 0-5.487 0 12.64 12.64 0 0 0-.617-1.25.077.077 0 0 0-.079-.037A19.736 19.736 0 0 0 3.677 4.37a.07.07 0 0 0-.032.027C.533 9.046-.32 13.58.099 18.057a.082.082 0 0 0 .031.057 19.9 19.9 0 0 0 5.993 3.03.078.078 0 0 0 .084-.028c.462-.63.874-1.295 1.226-1.994.021-.041.001-.09-.041-.106a13.107 13.107 0 0 1-1.872-.892.077.077 0 0 1-.008-.128 10.2 10.2 0 0 0 .372-.292.074.074 0 0 1 .077-.01c3.929 1.793 8.18 1.793 12.061 0a.074.074 0 0 1 .078.01c.12.098.246.198.373.292a.077.077 0 0 1-.006.127 12.299 12.299 0 0 1-1.873.893.077.077 0 0 0-.041.107c.36.698.772 1.362 1.225 1.993a.076.076 0 0 0 .084.028 19.839 19.839 0 0 0 6.002-3.03.077.077 0 0 0 .032-.054c.5-5.177-.838-9.674-3.549-13.66a.061.061 0 0 0-.031-.028zM8.02 15.33c-1.183 0-2.157-1.085-2.157-2.419 0-1.333.956-2.419 2.157-2.419 1.21 0 2.176 1.096 2.157 2.42 0 1.333-.956 2.418-2.157 2.418zm7.975 0c-1.183 0-2.157-1.085-2.157-2.419 0-1.333.955-2.419 2.157-2.419 1.21 0 2.176 1.096 2.157 2.42 0 1.333-.946 2.418-2.157 2.418z"/>
          </svg>
          Authorize with Discord
        </a>
      </div>
    `));
  }

  escapeHtml(str) {
    if (!str) return '';
    return String(str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#039;');
  }

  renderLayout(title, bodyContent) {
    return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>${this.escapeHtml(title)} — Pavo Verification</title>
  <link rel="preconnect" href="https://fonts.googleapis.com">
  <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
  <link href="https://fonts.googleapis.com/css2?family=Outfit:wght@400;500;600;700;800&family=Inter:wght@400;500;600&display=swap" rel="stylesheet">
  <style>
    :root {
      --bg-base: #0a0d14;
      --bg-surface: rgba(18, 24, 38, 0.75);
      --bg-surface-border: rgba(99, 102, 241, 0.2);
      --primary: #4f46e5;
      --primary-hover: #4338ca;
      --primary-light: #6366f1;
      --accent-glow: rgba(99, 102, 241, 0.35);
      --emerald: #10b981;
      --emerald-glow: rgba(16, 185, 129, 0.25);
      --amber: #f59e0b;
      --rose: #ef4444;
      --text-main: #f8fafc;
      --text-muted: #94a3b8;
      --text-dim: #64748b;
    }

    * {
      box-sizing: border-box;
      margin: 0;
      padding: 0;
    }

    body {
      background-color: var(--bg-base);
      color: var(--text-main);
      font-family: 'Inter', sans-serif;
      min-height: 100vh;
      display: flex;
      flex-direction: column;
      align-items: center;
      justify-content: center;
      padding: 24px;
      position: relative;
      overflow-x: hidden;
    }

    /* Ambient background glows */
    body::before {
      content: '';
      position: fixed;
      top: -20%;
      left: 30%;
      width: 600px;
      height: 600px;
      background: radial-gradient(circle, rgba(79, 70, 229, 0.18) 0%, rgba(10, 13, 20, 0) 70%);
      border-radius: 50%;
      pointer-events: none;
      z-index: 0;
    }

    body::after {
      content: '';
      position: fixed;
      bottom: -15%;
      right: 25%;
      width: 500px;
      height: 500px;
      background: radial-gradient(circle, rgba(16, 185, 129, 0.12) 0%, rgba(10, 13, 20, 0) 70%);
      border-radius: 50%;
      pointer-events: none;
      z-index: 0;
    }

    .container {
      position: relative;
      z-index: 1;
      width: 100%;
      max-width: 520px;
      background: var(--bg-surface);
      backdrop-filter: blur(20px);
      -webkit-backdrop-filter: blur(20px);
      border: 1px solid var(--bg-surface-border);
      border-radius: 24px;
      padding: 40px 32px;
      box-shadow: 0 25px 50px -12px rgba(0, 0, 0, 0.5), 0 0 35px var(--accent-glow);
      text-align: center;
      animation: fadeIn 0.4s ease-out forwards;
    }

    @keyframes fadeIn {
      from { opacity: 0; transform: translateY(12px); }
      to { opacity: 1; transform: translateY(0); }
    }

    .brand-badge {
      display: inline-flex;
      align-items: center;
      gap: 8px;
      padding: 6px 14px;
      background: rgba(99, 102, 241, 0.12);
      border: 1px solid rgba(99, 102, 241, 0.3);
      border-radius: 9999px;
      font-family: 'Outfit', sans-serif;
      font-size: 0.82rem;
      font-weight: 700;
      letter-spacing: 0.08em;
      color: var(--primary-light);
      margin-bottom: 20px;
    }

    .status-icon {
      font-size: 3.5rem;
      line-height: 1;
      margin-bottom: 16px;
      display: inline-block;
      filter: drop-shadow(0 0 16px rgba(16, 185, 129, 0.4));
    }

    .status-icon.warn {
      filter: drop-shadow(0 0 16px rgba(245, 158, 11, 0.4));
    }

    .status-icon.error {
      filter: drop-shadow(0 0 16px rgba(239, 68, 68, 0.4));
    }

    h1 {
      font-family: 'Outfit', sans-serif;
      font-size: 1.85rem;
      font-weight: 700;
      color: #ffffff;
      margin-bottom: 10px;
      letter-spacing: -0.02em;
    }

    p.subtitle {
      font-size: 0.95rem;
      line-height: 1.55;
      color: var(--text-muted);
      margin-bottom: 24px;
    }

    .user-badge {
      display: flex;
      align-items: center;
      justify-content: center;
      gap: 12px;
      padding: 12px 18px;
      background: rgba(255, 255, 255, 0.04);
      border: 1px solid rgba(255, 255, 255, 0.08);
      border-radius: 14px;
      margin-bottom: 24px;
    }

    .avatar {
      width: 44px;
      height: 44px;
      border-radius: 50%;
      border: 2px solid var(--primary-light);
    }

    .user-meta {
      text-align: left;
      display: flex;
      flex-direction: column;
    }

    .user-name {
      font-family: 'Outfit', sans-serif;
      font-weight: 700;
      font-size: 1rem;
      color: #fff;
    }

    .verified-tag {
      font-size: 0.75rem;
      color: var(--emerald);
      font-weight: 600;
    }

    .feature-card {
      background: rgba(0, 0, 0, 0.25);
      border: 1px solid rgba(255, 255, 255, 0.06);
      border-radius: 16px;
      padding: 18px;
      text-align: left;
      margin-bottom: 28px;
      display: flex;
      flex-direction: column;
      gap: 14px;
    }

    .feature-item {
      display: flex;
      align-items: flex-start;
      gap: 12px;
      font-size: 0.88rem;
      color: var(--text-muted);
      line-height: 1.45;
    }

    .feature-item strong {
      color: #ffffff;
      font-weight: 600;
      display: block;
      margin-bottom: 2px;
    }

    .feature-item p {
      font-size: 0.82rem;
      color: var(--text-dim);
    }

    .feature-bullet {
      font-size: 1.2rem;
      line-height: 1.2;
      flex-shrink: 0;
    }

    .giveaway-box {
      border-radius: 14px;
      padding: 16px;
      margin-bottom: 20px;
      text-align: left;
    }

    .giveaway-box.success {
      background: rgba(16, 185, 129, 0.1);
      border: 1px solid rgba(16, 185, 129, 0.3);
    }

    .giveaway-box.info {
      background: rgba(99, 102, 241, 0.1);
      border: 1px solid rgba(99, 102, 241, 0.3);
    }

    .giveaway-box.warn {
      background: rgba(245, 158, 11, 0.1);
      border: 1px solid rgba(245, 158, 11, 0.3);
    }

    .giveaway-header {
      font-family: 'Outfit', sans-serif;
      font-weight: 700;
      font-size: 0.95rem;
      color: #fff;
      margin-bottom: 4px;
    }

    .giveaway-prize {
      font-size: 0.88rem;
      color: var(--text-muted);
      margin-bottom: 4px;
    }

    .giveaway-details {
      font-size: 0.82rem;
      color: var(--text-dim);
    }

    .actions {
      display: flex;
      flex-direction: column;
      gap: 10px;
    }

    .btn {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      gap: 10px;
      padding: 14px 24px;
      border-radius: 12px;
      font-family: 'Outfit', sans-serif;
      font-weight: 600;
      font-size: 0.98rem;
      text-decoration: none;
      transition: all 0.2s cubic-bezier(0.4, 0, 0.2, 1);
      cursor: pointer;
      border: none;
    }

    .btn-large {
      padding: 16px 28px;
      font-size: 1.05rem;
    }

    .btn-primary {
      background: linear-gradient(135deg, #4f46e5 0%, #7c3aed 100%);
      color: #ffffff;
      box-shadow: 0 10px 25px -5px rgba(79, 70, 229, 0.5);
    }

    .btn-primary:hover {
      transform: translateY(-2px);
      box-shadow: 0 15px 30px -5px rgba(79, 70, 229, 0.65);
      background: linear-gradient(135deg, #4338ca 0%, #6d28d9 100%);
    }

    .btn-secondary {
      background: rgba(255, 255, 255, 0.06);
      color: var(--text-muted);
      border: 1px solid rgba(255, 255, 255, 0.1);
    }

    .btn-secondary:hover {
      background: rgba(255, 255, 255, 0.1);
      color: #ffffff;
    }

    .btn-danger {
      background: rgba(239, 68, 68, 0.15);
      color: #f87171;
      border: 1px solid rgba(239, 68, 68, 0.3);
    }

    .btn-danger:hover {
      background: rgba(239, 68, 68, 0.25);
      color: #ffffff;
    }

    .footer {
      margin-top: 24px;
      font-size: 0.78rem;
      color: var(--text-dim);
    }

    .footer a {
      color: var(--text-muted);
      text-decoration: underline;
    }
  </style>
</head>
<body>
  <div class="container">
    ${bodyContent}
    <div class="footer">
      <span>🦚 Pavo Tweak Official Verification</span>
    </div>
  </div>
</body>
</html>`;
  }
}

module.exports = OAuthServer;
