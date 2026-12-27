'use strict';

const TTL = 5 * 60 * 1000;
const GROUP_LIST_TTL = 5 * 60 * 1000;
const FAILURE_PAUSE_MS = 60 * 1000;

const sockets = new WeakMap();
let activeSocket;

function getCachedGroupMetadata(jid, sock = activeSocket) {
  const cache = sockets.get(sock)?.cache;
  const e = cache?.get(jid);
  if (e && Date.now() - e.ts < TTL) return e.data;
  if (e) cache.delete(jid);
  return undefined;
}

function socketState(sock) {
  if (!sock) return null;
  let state = sockets.get(sock);
  if (!state) {
    state = {
      cache: new Map(),
      inflight: new Map(),
      fetchFresh: sock.groupMetadata?.bind(sock),
      fetchGroups: sock.groupFetchAllParticipating?.bind(sock),
      groups: {},
      groupsAt: 0,
      groupsFailedAt: 0,
      groupsInflight: null,
      installed: false,
    };
    sockets.set(sock, state);
  }
  return state;
}

async function fetchMetadata(jid, sock) {
  const cached = getCachedGroupMetadata(jid, sock);
  if (cached) return cached;
  const { cache, inflight, fetchFresh } = sockets.get(sock);
  if (inflight.has(jid)) return inflight.get(jid);

  const p = fetchFresh(jid)
    .then(data => {
      if (data?.participants && inflight.get(jid) === p) cache.set(jid, { data, ts: Date.now() });
      if (data?.id) {
        const state = sockets.get(sock);
        if (state) state.groups[data.id] = data;
      }
      return data;
    })
    .finally(() => {
      if (inflight.get(jid) === p) inflight.delete(jid);
    });
  inflight.set(jid, p);
  return p;
}

async function cachedGroupMetadata(jid, sock = activeSocket) {
  try { return await fetchMetadata(jid, sock); } catch { return undefined; }
}

/**
 * Lista de grupos. Pedirla completa es la consulta que WhatsApp limita ("rate-overlimit"),
 * así que se renueva cada cinco minutos y entre medias se mantiene al día con los eventos.
 */
async function cachedGroupList(sock = activeSocket, { ttlMs = GROUP_LIST_TTL } = {}) {
  const state = socketState(sock);
  if (!state || typeof state.fetchGroups !== 'function') return {};
  if (state.groupsAt && Date.now() - state.groupsAt < ttlMs) return state.groups;
  if (state.groupsInflight) return state.groupsInflight;
  if (Date.now() - state.groupsFailedAt < FAILURE_PAUSE_MS && Object.keys(state.groups).length) return state.groups;
  state.groupsInflight = Promise.resolve()
    .then(() => state.fetchGroups())
    .then(groups => {
      state.groups = groups && typeof groups === 'object' ? groups : {};
      state.groupsAt = Date.now();
      state.groupsFailedAt = 0;
      const ts = Date.now();
      for (const [jid, data] of Object.entries(state.groups)) {
        if (data?.participants?.length) state.cache.set(jid, { data, ts });
      }
      return state.groups;
    })
    .catch(error => {
      state.groupsFailedAt = Date.now();
      if (Object.keys(state.groups).length) return state.groups;
      throw error;
    })
    .finally(() => { state.groupsInflight = null; });
  return state.groupsInflight;
}

const participantId = value => (typeof value === 'string' ? value : value?.id || value?.lid || value?.phoneNumber || null);

const bareId = id => String(id).replace(/:\d+(?=@)/, '');

/** Aplica altas, bajas y cambios de rango a la copia local sin volver a consultar todo. */
function applyParticipants(group, { action, participants = [] } = {}) {
  if (!Array.isArray(group?.participants)) return group;
  const ids = new Set(participants.map(participantId).filter(Boolean));
  const matches = item => [item.id, item.lid, item.phoneNumber].some(id => id && ids.has(id));
  let list = group.participants;
  if (action === 'remove') list = list.filter(item => !matches(item));
  else if (action === 'add') {
    const missing = participants.filter(value => {
      const id = participantId(value);
      return id && !list.some(item => [item.id, item.lid, item.phoneNumber].includes(id));
    }).map(value => (typeof value === 'string' ? { id: value, admin: null } : { admin: null, ...value }));
    list = [...list, ...missing];
  } else if (action === 'promote' || action === 'demote') {
    list = list.map(item => (matches(item) ? { ...item, admin: action === 'promote' ? 'admin' : null } : item));
  } else return group;
  return { ...group, participants: list };
}

function installGroupCache(sock, onParticipantsUpdate) {
  if (!sock) return sock;
  const state = socketState(sock);
  if (state.installed) return sock;
  state.fetchFresh = sock.groupMetadata.bind(sock);
  state.fetchGroups = typeof sock.groupFetchAllParticipating === 'function'
    ? sock.groupFetchAllParticipating.bind(sock)
    : null;
  state.installed = true;
  // Una reconexión de la misma cuenta aprovecha la lista reciente del socket anterior.
  const previous = sockets.get(activeSocket);
  if (previous && previous !== state) {
    state.groups = { ...previous.groups };
    state.groupsAt = previous.groupsAt;
  }
  activeSocket = sock;
  sock.groupMetadata = jid => fetchMetadata(jid, sock);

  const invalidate = jid => {
    state.cache.delete(jid);
    state.inflight.delete(jid);
  };

  sock.ev.on('group-participants.update', update => {
    invalidate(update.id);
    // Si quien sale es el propio bot, el grupo deja de ser suyo en ese momento.
    const own = [sock.user?.id, sock.user?.lid].filter(Boolean).map(bareId);
    if (update.action === 'remove' && (update.participants || []).some(item => [item?.id ?? item, item?.lid, item?.phoneNumber].some(id => id && own.includes(bareId(id))))) {
      delete state.groups[update.id];
    } else if (state.groups[update.id]) state.groups[update.id] = applyParticipants(state.groups[update.id], update);
    onParticipantsUpdate?.(update);
  });
  sock.ev.on('groups.update', updates => {
    for (const u of updates || []) {
      if (!u?.id) continue;
      if (state.groups[u.id]) state.groups[u.id] = { ...state.groups[u.id], ...u };
      invalidate(u.id);
    }
  });
  sock.ev.on('groups.upsert', groups => {
    for (const g of groups || []) {
      if (g?.id) state.groups[g.id] = { ...(state.groups[g.id] || {}), ...g };
      if (g?.id && g.participants) {
        state.inflight.delete(g.id);
        state.cache.set(g.id, { data: g, ts: Date.now() });
      }
    }
  });

  return sock;
}

/** Nombre ya conocido, sin consultar a WhatsApp. No caduca con los permisos: un nombre viejo es mejor que ninguno. */
function knownGroupName(jid, sock = activeSocket) {
  const subject = (getCachedGroupMetadata(jid, sock) || sockets.get(sock)?.groups?.[jid])?.subject;
  return subject ? String(subject).slice(0, 100) : null;
}

/** Nombre de un grupo para mostrar a personas; nunca su identificador interno completo. */
async function groupLabel(jid, sock = activeSocket) {
  if (!jid) return 'sin vincular';
  try {
    const known = knownGroupName(jid, sock);
    if (known) return known;
    const data = await sock?.groupMetadata?.(jid);
    if (data?.subject) return String(data.subject).slice(0, 100);
  } catch {}
  return `grupo terminado en ${String(jid).split('@')[0].slice(-4)}`;
}

module.exports = { groupLabel, knownGroupName, installGroupCache, cachedGroupMetadata, cachedGroupList, getCachedGroupMetadata, applyParticipants };
