const https = require('https');

const DEFAULT_PROJECT_OR_SCRIPT_ID = '96b2b4b9fff356ef6c6405f8feed0f6d';
const DEFAULT_API_KEY = 'd0b0ddc3211ed0cccb1164ed5b55ca204080ed50593e4b677040';

let cachedDetails = null;
let cachedDetailsAt = 0;
let cachedResolvedProject = null;

function getCredentials(config = {}, savedSettings = {}) {
  const apiKey = (
    savedSettings?.apiKey ||
    process.env.LUARMOR_API_KEY ||
    config?.luarmor?.apiKey ||
    DEFAULT_API_KEY
  ).trim();
  const configuredId = (
    savedSettings?.projectId ||
    process.env.LUARMOR_PROJECT_ID ||
    config?.luarmor?.projectId ||
    DEFAULT_PROJECT_OR_SCRIPT_ID
  ).trim();
  return { apiKey, projectId: configuredId };
}

function requestJson(method, url, apiKey, body = null) {
  return new Promise((resolve, reject) => {
    const parsed = new URL(url);
    const payload = body ? JSON.stringify(body) : null;

    const headers = {
      'Authorization': apiKey,
      'Content-Type': 'application/json',
      'Accept': 'application/json',
      'User-Agent': 'PavoBot-LuarmorClient/1.1'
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

/**
 * Automatically resolves the real Luarmor project_id & script_id from GET /v3/keys/:api_key/details!
 * Handles the common case where the user pasted a 32-char script_id instead of project_id,
 * or matches the "pavo HUB" project by name automatically.
 */
async function resolveProjectContext(config = {}, savedSettings = {}, forceRefresh = false) {
  const { apiKey, projectId: hintId } = getCredentials(config, savedSettings);

  if (!forceRefresh && cachedResolvedProject && cachedResolvedProject.hintId === hintId && Date.now() - cachedResolvedProject.ts < 5 * 60 * 1000) {
    return { apiKey, ...cachedResolvedProject };
  }

  try {
    const details = await getKeyDetails(config, forceRefresh);
    const projects = Array.isArray(details?.projects) ? details.projects : [];

    if (projects.length > 0) {
      // 1. Exact project.id match
      let matchedProject = projects.find(p => p.id === hintId);
      let matchedScript = null;

      // 2. Match if hintId is actually a script_id inside one of the projects!
      if (!matchedProject) {
        for (const p of projects) {
          const s = (p.scripts || []).find(sc => sc.script_id === hintId);
          if (s) {
            matchedProject = p;
            matchedScript = s;
            break;
          }
        }
      }

      // 3. Match by "pavo" project name
      if (!matchedProject) {
        matchedProject = projects.find(p => String(p.name || '').toLowerCase().includes('pavo'));
      }

      // 4. Fallback to first project on the account
      if (!matchedProject) {
        matchedProject = projects[0];
      }

      if (matchedProject) {
        if (!matchedScript && Array.isArray(matchedProject.scripts) && matchedProject.scripts.length > 0) {
          matchedScript = matchedProject.scripts.find(s => !s.ffa) || matchedProject.scripts[0];
        }

        cachedResolvedProject = {
          hintId,
          projectId: matchedProject.id,
          projectName: matchedProject.name || 'Pavo HUB',
          scriptId: matchedScript?.script_id || null,
          allProjects: projects,
          ts: Date.now()
        };
        return { apiKey, ...cachedResolvedProject };
      }
    }
  } catch (_) {
    // Fall back to hintId if /details fails
  }

  return {
    apiKey,
    projectId: hintId,
    projectName: 'Pavo HUB',
    scriptId: null,
    allProjects: []
  };
}

async function getApiStats(config = {}) {
  const { apiKey } = getCredentials(config);
  const { data } = await requestJson('GET', `https://api.luarmor.net/v3/keys/${encodeURIComponent(apiKey)}/stats?noUsers=false`, apiKey);
  return data;
}

async function getUserByDiscord(discordId, config = {}, savedSettings = {}) {
  const { apiKey, projectId } = await resolveProjectContext(config, savedSettings);
  const url = `https://api.luarmor.net/v3/projects/${encodeURIComponent(projectId)}/users?discord_id=${encodeURIComponent(discordId)}`;
  const { data } = await requestJson('GET', url, apiKey);
  if (!data.success) {
    throw new Error(data.message || 'Failed to query Luarmor user.');
  }
  const users = Array.isArray(data.users) ? data.users : [];
  return users[0] || null;
}

async function getUserByKey(userKey, config = {}, savedSettings = {}) {
  const { apiKey, projectId } = await resolveProjectContext(config, savedSettings);
  const cleanKey = String(userKey || '').trim();
  const url = `https://api.luarmor.net/v3/projects/${encodeURIComponent(projectId)}/users?user_key=${encodeURIComponent(cleanKey)}`;
  const { data } = await requestJson('GET', url, apiKey);
  if (!data.success) {
    throw new Error(data.message || 'Failed to query Luarmor key.');
  }
  const users = Array.isArray(data.users) ? data.users : [];
  return users[0] || null;
}

async function linkDiscord(userKey, discordId, force = false, config = {}, savedSettings = {}) {
  const { apiKey, projectId } = await resolveProjectContext(config, savedSettings);
  const url = `https://api.luarmor.net/v3/projects/${encodeURIComponent(projectId)}/users/linkdiscord`;
  const { data } = await requestJson('POST', url, apiKey, {
    user_key: String(userKey || '').trim(),
    discord_id: String(discordId),
    force: Boolean(force)
  });
  return data;
}

async function resetHwid(userKey, force = true, config = {}, savedSettings = {}) {
  const { apiKey, projectId } = await resolveProjectContext(config, savedSettings);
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

  const ctx = await resolveProjectContext(config, savedSettings);
  if (ctx.scriptId) return ctx.scriptId;

  // If the configured ID was actually a script_id, use it as fallback
  if (/^[a-f0-9]{32}$/i.test(DEFAULT_PROJECT_OR_SCRIPT_ID)) {
    return DEFAULT_PROJECT_OR_SCRIPT_ID;
  }
  return null;
}

async function buildPureBuyerScript(userKey, config = {}, savedSettings = {}) {
  const customLoader = (savedSettings?.scriptLoader || process.env.LUARMOR_SCRIPT_LOADER || config?.luarmor?.scriptLoader || '').trim();

  let loaderLine = '';
  if (customLoader) {
    loaderLine = customLoader
      .replace(/^```(?:lua)?\s*/i, '')
      .replace(/\s*```$/, '')
      .trim();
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
  resolveProjectContext,
  getApiStats,
  getUserByDiscord,
  getUserByKey,
  linkDiscord,
  resetHwid,
  resolveProjectScriptId,
  buildPureBuyerScript
};
