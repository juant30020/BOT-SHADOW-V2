const { integrationStore } = require('./integration');
const STICKER_SECONDS = { min: 5, max: 30, owner: 20, member: 12 };
const DEFAULTS = {
  groups: true, private: true, rateLimit: false, allowedGroups: [], packName: null, packAuthor: null,
  stickerSeconds: STICKER_SECONDS.owner, longForAll: false,
};

function getSetting(name) {
  return integrationStore.get().settings?.[name];
}

function setSetting(name, value) {
  integrationStore.update(next => { next.settings[name] = value; });
}

function allowGroup(id) {
  const allowed = integrationStore.get().settings.allowedGroups;
  if (allowed.includes(id)) return false;
  integrationStore.update(next => { next.settings.allowedGroups = [...new Set([...next.settings.allowedGroups, id])]; });
  return true;
}

function removeGroup(id) {
  const allowed = integrationStore.get().settings.allowedGroups;
  const i = allowed.indexOf(id);
  if (i < 0) return false;
  integrationStore.update(next => { next.settings.allowedGroups = next.settings.allowedGroups.filter(value => value !== id); });
  return true;
}

function isChatAllowed(isGroup, chatId) {
  const settings = integrationStore.get().settings;
  if (!isGroup) return settings.private !== false;
  if (settings.groups === false) return false;
  return !settings.allowedGroups.length || settings.allowedGroups.includes(chatId);
}

function ownerStickerSeconds() {
  const n = Number(integrationStore.get().settings.stickerSeconds);
  return Number.isInteger(n) && n >= STICKER_SECONDS.min && n <= STICKER_SECONDS.max ? n : STICKER_SECONDS.owner;
}

function stickerSeconds(owner) {
  const own = ownerStickerSeconds();
  const settings = integrationStore.get().settings;
  if (owner || settings.longForAll === true) return own;
  return Math.min(own, STICKER_SECONDS.member);
}

module.exports = {
  getSetting, setSetting, allowGroup, removeGroup, isChatAllowed, STICKER_SECONDS, stickerSeconds,
};
