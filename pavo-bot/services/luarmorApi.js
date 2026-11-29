const https = require('https');

const DEFAULT_PROJECT_ID = '96b2b4b9fff356ef6c6405f8feed0f6d';
const DEFAULT_API_KEY = 'd0b0ddc3211ed0cccb1164ed5b55ca204080ed50593e4b677040';

let cachedDetails = null;
let cachedDetailsAt = 0;

function getCredentials(config = {}) {
  const apiKey = (process.env.LUARMOR_API_KEY || config?.luarmor?.apiKey || DEFAULT_API_KEY).trim();
  const projectId = (process.env.LUARMOR_PROJECT_ID || config?.luarmor?.projectId || DEFAULT_PROJECT_ID).trim();
  return { apiKey, projectId };
}

function requestJson(method, url, apiKey, body = null) {
  return new Promise((resolve, reject) => {
    const parsed = new URL(url);
    const payload = body ? JSON.stringify(body) : null;

    const headers = {
      'Authorization': apiKey,
      'Content-Type': 'application/json',
      'Accept': 'application/json',
      'User-Agent': 'PavoBot-LuarmorClient/1.0'
    };
    if (payload) {
      headers['Content-Length'] = Buffer.byteLength(payload);
    }

    const req = https.request(
      {
        hostname: parsed.hostname,
        path: parsed.pathname + parsed.search,
        method,
        headers,
        timeout: 15000
      },
      res => {
        let raw = '';
        res.on('data', chunk => (raw += chunk));
        res.on('end', () => {
          let json = null;
          try {
            json = JSON.parse(raw);
          } catch (_) {}

          if (res.statusCode === 403 && !json) {
            getOutboundIp().then(ip => {
              reject(new Error(
                `Luarmor API returned HTTP 403 (IP not whitelisted). Add IP \`${ip}\` in Luarmor Dashboard → Account → API Settings.`
              ));
            });
            return;
          }
          if (res.statusCode === 429) {
            return reject(new Error('Luarmor API rate limit reached. Please wait a few seconds and try again.'));
          }
          if (!json) {
            return reject(new Error(`Unexpected Luarmor API response (HTTP ${res.statusCode}).`));
          }
          resolve({ status: res.statusCode, data: json });
        });
      }
    );

    req.on('timeout', () => {
      req.destroy();
      reject(new Error('Luarmor API request timed out.'));
    });
    req.on('error', err => reject(err));

    if (payload) req.write(payload);
    req.end();
  });
}

async function getOutboundIp() {
  return new Promise(resolve => {
    https.get('https://api.ipify.org?format=json', { timeout: 6000 }, res => {
      let raw = '';
      res.on('data', c => (raw += c));
      res.on('end', () => {
        try {
          resolve(JSON.parse(raw).ip || 'Unknown');
        } catch (_) {
          resolve('Unknown');
        }
      });
    }).on('error', () => resolve('Unknown'));
  });
}

async function getKeyDetails(config = {}, forceRefresh = false) {
  const { apiKey } = getCredentials(config);
  if (!forceRefresh && cachedDetails && Date.now() - cachedDetailsAt < 5 * 60 * 1000) {
    return cachedDetails;
  }
  const { data } = await requestJson('GET', `https://api.luarmor.net/v3/keys/${encodeURIComponent(apiKey)}/details`, apiKey);
  if (data && data.success) {
    cachedDetails = data;
    cachedDetailsAt = Date.now();
  }
  return data;
}

async function getApiStats(config = {}) {
  const { apiKey } = getCredentials(config);
  const { data } = await requestJson('GET', `https://api.luarmor.net/v3/keys/${encodeURIComponent(apiKey)}/stats?noUsers=false`, apiKey);
  return data;
}

async function getUserByDiscord(discordId, config = {}) {
  const { apiKey, projectId } = getCredentials(config);
  const url = `https://api.luarmor.net/v3/projects/${encodeURIComponent(projectId)}/users?discord_id=${encodeURIComponent(discordId)}`;
  const { data } = await requestJson('GET', url, apiKey);
  if (!data.success) {
    throw new Error(data.message || 'Failed to query Luarmor user.');
  }
  const users = Array.isArray(data.users) ? data.users : [];
  return users[0] || null;
}

async function getUserByKey(userKey, config = {}) {
  const { apiKey, projectId } = getCredentials(config);
  const cleanKey = String(userKey || '').trim();
  const url = `https://api.luarmor.net/v3/projects/${encodeURIComponent(projectId)}/users?user_key=${encodeURIComponent(cleanKey)}`;
  const { data } = await requestJson('GET', url, apiKey);
  if (!data.success) {
    throw new Error(data.message || 'Failed to query Luarmor key.');
  }
  const users = Array.isArray(data.users) ? data.users : [];
  return users[0] || null;
}

async function linkDiscord(userKey, discordId, force = false, config = {}) {
  const { apiKey, projectId } = getCredentials(config);
  const url = `https://api.luarmor.net/v3/projects/${encodeURIComponent(projectId)}/users/linkdiscord`;
  const { data } = await requestJson('POST', url, apiKey, {
    user_key: String(userKey || '').trim(),
    discord_id: String(discordId),
    force: Boolean(force)
  });
  return data;
}

async function resetHwid(userKey, force = true, config = {}) {
  const { apiKey, projectId } = getCredentials(config);
  const url = `https://api.luarmor.net/v3/projects/${encodeURIComponent(projectId)}/users/resethwid`;
  const { data } = await requestJson('POST', url, apiKey, {
    user_key: String(userKey || '').trim(),
    force: Boolean(force)
  });
  return data;
}

async function resolveProjectScriptId(config = {}, savedSettings = {}) {
  if (savedSettings?.scriptId) return String(savedSettings.scriptId).trim();
  if (process.env.LUARMOR_SCRIPT_ID) return process.env.LUARMOR_SCRIPT_ID.trim();
  if (config?.luarmor?.scriptId) return String(config.luarmor.scriptId).trim();

  const { projectId } = getCredentials(config);
  const details = await getKeyDetails(config);
  if (details?.projects && Array.isArray(details.projects)) {
    const proj = details.projects.find(p => p.id === projectId) || details.projects[0];
    if (proj?.scripts && proj.scripts.length > 0) {
      // Prefer non-FFA (paid buyer) script if multiple exist, otherwise first script
      const paidScript = proj.scripts.find(s => !s.ffa) || proj.scripts[0];
      if (paidScript?.script_id) return paidScript.script_id;
    }
  }
  return null;
}

async function buildPureBuyerScript(userKey, config = {}, savedSettings = {}) {
  const customLoader = (savedSettings?.scriptLoader || process.env.LUARMOR_SCRIPT_LOADER || config?.luarmor?.scriptLoader || '').trim();

  let loaderLine = '';
  if (customLoader) {
    // Strip markdown codeblocks if staff pasted ```lua ... ```
    loaderLine = customLoader
      .replace(/^```(?:lua)?\s*/i, '')
      .replace(/\s*```$/, '')
      .trim();
    // If someone passed just a 32-hex script_id, expand to full Luarmor loader
    if (/^[a-f0-9]{24,40}$/i.test(loaderLine)) {
      loaderLine = `loadstring(game:HttpGet("https://api.luarmor.net/files/v3/loaders/${loaderLine}.lua"))()`;
    }
  } else {
    const scriptId = await resolveProjectScriptId(config, savedSettings);
    if (!scriptId) {
      throw new Error('Could not auto-detect script ID from Luarmor. Ask an admin to set it with `/luarmor-panel set-script`.');
    }
    loaderLine = `loadstring(game:HttpGet("https://api.luarmor.net/files/v3/loaders/${scriptId}.lua"))()`;
  }

  if (userKey && !loaderLine.includes('script_key')) {
    return `script_key="${userKey}";\n${loaderLine}`;
  }
  return loaderLine;
}

module.exports = {
  getCredentials,
  getOutboundIp,
  getKeyDetails,
  getApiStats,
  getUserByDiscord,
  getUserByKey,
  linkDiscord,
  resetHwid,
  resolveProjectScriptId,
  buildPureBuyerScript
};
