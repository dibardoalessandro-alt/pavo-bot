// Resolves custom/animated server emojis (by exact name or keyword list) for buttons and text, with unicode fallbacks.
let clientRef = null;

function setClient(client) {
  clientRef = client;
}

function btnEmoji(name, fallback) {
  try {
    if (clientRef && clientRef.emojis && clientRef.emojis.cache) {
      const lower = String(name).toLowerCase();
      const exact = clientRef.emojis.cache.find(e => e.name && e.name.toLowerCase() === lower && e.available !== false);
      if (exact) return { id: exact.id, name: exact.name, animated: Boolean(exact.animated) };
    }
  } catch (_) {}
  return fallback;
}

function btnEmojiKeywords(keywords = [], fallback = '💸') {
  try {
    if (clientRef && clientRef.emojis && clientRef.emojis.cache) {
      const available = clientRef.emojis.cache.filter(e => e.name && e.available !== false);
      // 1. Prefer animated emojis matching any keyword
      for (const kw of keywords) {
        const lower = String(kw).toLowerCase();
        const animMatch = available.find(e => e.animated && e.name.toLowerCase().includes(lower));
        if (animMatch) return { id: animMatch.id, name: animMatch.name, animated: true };
      }
      // 2. Any server emoji matching any keyword
      for (const kw of keywords) {
        const lower = String(kw).toLowerCase();
        const staticMatch = available.find(e => e.name.toLowerCase().includes(lower));
        if (staticMatch) return { id: staticMatch.id, name: staticMatch.name, animated: Boolean(staticMatch.animated) };
      }
    }
  } catch (_) {}
  return fallback;
}

function textEmoji(name, fallback) {
  try {
    if (clientRef && clientRef.emojis && clientRef.emojis.cache) {
      const lower = String(name).toLowerCase();
      const found = clientRef.emojis.cache.find(e => e.name && e.name.toLowerCase() === lower && e.available !== false);
      if (found) return `<${found.animated ? 'a' : ''}:${found.name}:${found.id}>`;
    }
  } catch (_) {}
  return fallback;
}

module.exports = { setClient, btnEmoji, btnEmojiKeywords, textEmoji };
