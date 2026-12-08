const http = require('http');
const bedrock = require('bedrock-protocol');

const PORT = process.env.PORT || 3000;
http.createServer((req, res) => { res.writeHead(200); res.end('OK'); }).listen(PORT);

const BOT_TOKEN = (process.env.BOT_TOKEN || 'ВСТАВЬ_СЮДА_ТОКЕН_БОТА').trim();
const CHAT_ID = String(process.env.CHAT_ID || 'ВСТАВЬ_СЮДА_СВОЙ_ID').trim();
const ADMIN_IDS = new Set([CHAT_ID]);

const SERVER_IP = 'play.Lontime.fun';
const SERVER_PORT = 19132;
const BOT_NICK = (process.env.BOT_NICK || 'LontimeWatch1').trim();

const TICK = String.fromCharCode(96);
const EVENTS = ['дракон', 'киллер', 'древ', 'мистик', 'лихорадк', 'сундук', 'убийц', 'гринч', 'похитител', 'метеорит'];

let activeClient = null;
let reconnectTimer = null;
let currentAnarchy = 0;
let pendingEvent = null;
let lastRestartAlertTime = 0;
let lastUpdateId = 0;
let adminAction = null;

const scheduledAlerts = new Set();
const recentAnnounces = new Map();
const users = new Map();
const pendingLinks = new Map();
const userAction = new Map();

const anarchyStats = {
  '1': { name: 'Анархия #1', online: null, max: 100 },
  '2': { name: 'Анархия #2', online: null, max: 100 },
  '3': { name: 'Анархия #3', online: null, max: 100 },
  '4': { name: 'Анархия #4', online: null, max: 100 },
  '5': { name: 'Анархия #5', online: null, max: 100 }
};
let totalServerOnline = null;

function isAdmin(id) { return ADMIN_IDS.has(String(id)); }

function ensureUser(chatId, from = {}) {
  const id = String(chatId);
  if (!users.has(id)) {
    users.set(id, {
      id,
      name: from.first_name || 'Игрок',
      username: from.username || null,
      notify: true,
      banned: false,
      mcNick: null,
      statusMsgId: null,
      prefs: { grinch: true, dragon: true, tree: true, chest: true, gold: true, meteor: true, other: true }
    });
  } else if (from.first_name) {
    const u = users.get(id);
    u.name = from.first_name;
    if (from.username) u.username = from.username;
  }
  return users.get(id);
}
ensureUser(CHAT_ID, { first_name: 'Admin' });
function tgApi(method) {
  return 'https://' + 'api.telegram.org/bot' + BOT_TOKEN + '/' + method;
}
async function sendTg(text, chatId = CHAT_ID, extra = {}) {
  if (!BOT_TOKEN || BOT_TOKEN.includes('ВСТАВЬ')) return null;
  try {
    const res = await fetch(tgApi('sendMessage'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ chat_id: chatId, text, parse_mode: 'Markdown', ...extra })
    });
    const data = await res.json();
    return data.ok ? data.result.message_id : null;
  } catch (e) { return null; }
}

async function deleteTgMsg(chatId, messageId) {
  if (!BOT_TOKEN || !messageId) return;
  try {
    await fetch(tgApi('deleteMessage'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ chat_id: chatId, message_id: messageId })
    });
  } catch (e) {}
}

function getMainMenuText(chatId) {
  const u = ensureUser(chatId);
  const st = u.notify ? '🔔 Включены' : '🔕 Выключены';
  const nick = u.mcNick ? `✅ *${u.mcNick}*` : '_не привязан_';
  const anka = currentAnarchy > 0 ? `Анархия #${currentAnarchy}` : 'Хаб / Подключение';
  return `🎮 *LONTIME EVENT MONITOR*\n───────────────\n📡 Сервер: ${TICK}${SERVER_IP}${TICK}\n📍 Локация: *${anka}*\n🔔 Уведомления: *${st}*\n👤 Ник: ${nick}\n───────────────\nВыбери действие ниже:`;
}

function getMenuButtons(chatId) {
  const u = ensureUser(chatId);
  const rows = [
    [{ text: u.notify ? '🔕 Выключить уведомления' : '🔔 Включить уведомления', callback_data: u.notify ? 'notify_off' : 'notify_on' }],
    [{ text: '📊 Онлайн серверов', callback_data: 'online_menu' }, { text: '🎯 Фильтр ивентов', callback_data: 'filter_menu' }],
    [{ text: '🔗 Привязка аккаунта', callback_data: 'link_menu' }]
  ];
  if (isAdmin(chatId)) rows.push([{ text: '👑 Админ-панель', callback_data: 'admin_panel' }]);
  return { reply_markup: { inline_keyboard: rows } };
}

async function sendStatusUpdate(chatId, state) {
  const u = ensureUser(chatId);
  u.notify = state;
  if (u.statusMsgId) await deleteTgMsg(chatId, u.statusMsgId);
  const id = await sendTg(getMainMenuText(chatId), chatId, getMenuButtons(chatId));
  if (id) u.statusMsgId = id;
}

function getOnlineMenuData() {
  const totalStr = totalServerOnline !== null ? `*${totalServerOnline}* чел.` : '_обновляется..._';
  const kb = Object.keys(anarchyStats).map(k => [{
    text: `${anarchyStats[k].name}${anarchyStats[k].online !== null ? ` (${anarchyStats[k].online}/${anarchyStats[k].max})` : ''}`,
    callback_data: 'anka_info_' + k
  }]);
  kb.push([{ text: '🔄 Обновить', callback_data: 'refresh_online' }], [{ text: '🔙 В меню', callback_data: 'back_main' }]);
  return { text: `📊 *ОНЛАЙН СЕРВЕРА*\n───────────────\n👥 Общий онлайн: ${totalStr}\n\nНажми на анархию для подробностей:`, extra: { reply_markup: { inline_keyboard: kb } } };
}

function getFilterMenuData(chatId) {
  const p = ensureUser(chatId).prefs;
  const items = [
    ['grinch', '🎅 Похититель Гринч'], ['dragon', '🐉 Дыхание Дракона'],
    ['tree', '🌳 Древо Тьмы'], ['chest', '💀 Сундук Убийцы'],
    ['gold', '💰 Золотая Лихорадка'], ['meteor', '☄️ Падение Метеорита'],
    ['other', '✨ Прочие ивенты']
  ];
  const kb = items.map(([k, label]) => [{ text: `${p[k] ? '✅' : '❌'} ${label}`, callback_data: 'toggle_ev_' + k }]);
  kb.push([{ text: '🔙 В меню', callback_data: 'back_main' }]);
  return { text: '🎯 *ФИЛЬТР ИВЕНТОВ*\n───────────────\nВыбери, о каких ивентах присылать уведомления:', extra: { reply_markup: { inline_keyboard: kb } } };
}
function generateLinkCode() { return 'LT-' + Math.floor(1000 + Math.random() * 9000); }

function getLinkMenuData(chatId) {
  const u = ensureUser(chatId);
  const kb = [];
  let text = '🔗 *ПРИВЯЗКА ИГРОВОГО НИКА*\n───────────────\n';
  if (u.mcNick) {
    text += `✅ Привязан ник: *${u.mcNick}*\n\nТы можешь отвязать его в любой момент.`;
    kb.push([{ text: '❌ Отвязать ник', callback_data: 'unlink_nick' }]);
  } else {
    const p = pendingLinks.get(chatId);
    if (p && p.expiresAt > Date.now()) {
      text += `⏳ Ник: *${p.nick}*\n🔑 Код подтверждения: ${TICK}${p.code}${TICK}\n\nНапиши этот код в игровой чат на сервере, чтобы завершить привязку.`;
      kb.push([{ text: '🔄 Новый код', callback_data: 'regen_link_code' }]);
    } else {
      text += 'Привяжи свой ник с сервера, чтобы получать персональные оповещения.';
      kb.push([{ text: '✍️ Указать ник', callback_data: 'start_link_nick' }]);
    }
  }
  kb.push([{ text: '🔙 В меню', callback_data: 'back_main' }]);
  return { text, extra: { reply_markup: { inline_keyboard: kb } } };
}

function getAdminPanelData() {
  return {
    text: `👑 *АДМИН-ПАНЕЛЬ*\n───────────────\n👥 Всего пользователей: *${users.size}*\n📍 Текущая анархия бота: *#${currentAnarchy}*`,
    extra: { reply_markup: { inline_keyboard: [
      [{ text: '👥 Игроки бота', callback_data: 'admin_users_list' }],
      [{ text: '📢 Рассылка всем', callback_data: 'admin_broadcast' }],
      [{ text: '🔨 Бан по ID', callback_data: 'ban_by_id' }],
      [{ text: '🔙 В меню', callback_data: 'back_main' }]
    ] } }
  };
}

function getAdminUsersListData() {
  let listText = '';
  const keyboard = [];
  let idx = 1;
  for (const [id, u] of users.entries()) {
    const roleTag = isAdmin(id) ? ' 👑' : '';
    const state = u.banned ? '🚫 ЗАБАНЕН' : '✅ АКТИВЕН';
    const tgTag = u.username ? ` (@${u.username})` : '';
    const nickInfo = u.mcNick ? `🎮 Ник: *${u.mcNick.replace(/[*_`]/g, '')}* ✅` : '🎮 Ник: _не привязан_';
    listText += `${idx}. *${u.name.replace(/[*_`]/g, '')}*${tgTag}${roleTag}\n   ${nickInfo}\n   ID: ${TICK}${id}${TICK} — ${state}\n\n`;
    if (!isAdmin(id)) {
      const btnLabel = (u.banned ? '✅ Разбанить: ' : '🚫 Забанить: ') + (u.mcNick || u.name).slice(0, 18);
      keyboard.push([{ text: btnLabel, callback_data: 'toggle_ban_' + id }]);
    }
    idx++;
  }
  if (!listText) listText = '_Список пользователей пуст._\n';
  keyboard.push([{ text: '🔄 Обновить список', callback_data: 'admin_users_list' }]);
  keyboard.push([{ text: '🔙 В админ-панель', callback_data: 'admin_panel' }]);
  return { text: '👥 ─────────────── ✦ ИГРОКИ БОТА ✦\n\n' + listText + '───────────────\nНажми на кнопку ниже, чтобы забанить или разбанить игрока:', extra: { reply_markup: { inline_keyboard: keyboard } } };
}

async function initTelegramPolling() {
  if (!BOT_TOKEN || BOT_TOKEN.includes('ВСТАВЬ')) return;
  try {
    const res = await fetch(tgApi('getUpdates') + '?offset=-1&limit=1');
    const data = await res.json();
    if (data.ok && data.result.length > 0) lastUpdateId = data.result[0].update_id;
  } catch (e) {}
  pollTelegramUpdates();
}
async function pollTelegramUpdates() {
  if (!BOT_TOKEN) return;
  try {
    const res = await fetch(tgApi('getUpdates') + '?offset=' + (lastUpdateId + 1) + '&timeout=20');
    const data = await res.json();
    if (data.ok && Array.isArray(data.result)) {
      for (const u of data.result) {
        lastUpdateId = u.update_id;
        if (u.callback_query) {
          const cb = u.callback_query;
          const chat = cb.message ? String(cb.message.chat.id) : String(cb.from.id);
          const user = ensureUser(chat, cb.from);
          const ans = (t, alert = false) => fetch(tgApi('answerCallbackQuery'), { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ callback_query_id: cb.id, text: t, show_alert: alert }) }).catch(() => {});

          if (user.banned && !isAdmin(chat)) { await ans('🚫 Вы заблокированы в боте.'); continue; }

          if (cb.data === 'notify_on' || cb.data === 'notify_off') {
            await ans(cb.data === 'notify_on' ? '🔔 Включено' : '🔕 Выключено');
            await sendStatusUpdate(chat, cb.data === 'notify_on');
          } else if (cb.data === 'online_menu' || cb.data === 'refresh_online') {
            await refreshServerPing();
            await ans(cb.data === 'refresh_online' ? '🔄 Онлайн обновлён!' : '📊 Онлайн серверов');
            if (user.statusMsgId) await deleteTgMsg(chat, user.statusMsgId);
            const om = getOnlineMenuData();
            const id = await sendTg(om.text, chat, om.extra);
            if (id) user.statusMsgId = id;
          } else if (cb.data.startsWith('anka_info_')) {
            const info = anarchyStats[cb.data.replace('anka_info_', '')];
            if (info) await ans(info.online !== null ? `${info.name}: сейчас играет ${info.online} из ${info.max} чел.` : `${info.name}: точный онлайн появится после захода бота в хаб.`, true);
          } else if (cb.data === 'link_menu') {
            userAction.delete(chat);
            await ans('🔗 Привязка аккаунта');
            if (user.statusMsgId) await deleteTgMsg(chat, user.statusMsgId);
            const lm = getLinkMenuData(chat);
            const id = await sendTg(lm.text, chat, lm.extra);
            if (id) user.statusMsgId = id;
          } else if (cb.data === 'start_link_nick') {
            userAction.set(chat, 'link_nick');
            await ans('✍️ Введи свой ник');
            await sendTg('✍️ Отправь свой *игровой ник* в чат (от 3 до 16 символов, латинские буквы, цифры или `_`), или напиши `отмена`:', chat);
          } else if (cb.data === 'regen_link_code') {
            const pending = pendingLinks.get(chat);
            if (pending) {
              pending.code = generateLinkCode();
              pending.expiresAt = Date.now() + 10 * 60 * 1000;
              await ans('🔄 Новый код создан');
              if (user.statusMsgId) await deleteTgMsg(chat, user.statusMsgId);
              const lm = getLinkMenuData(chat);
              const id = await sendTg(lm.text, chat, lm.extra);
              if (id) user.statusMsgId = id;
            }
          } else if (cb.data === 'unlink_nick') {
            user.mcNick = null;
            pendingLinks.delete(chat);
            userAction.delete(chat);
            await ans('❌ Аккаунт отвязан');
            if (user.statusMsgId) await deleteTgMsg(chat, user.statusMsgId);
            const lm = getLinkMenuData(chat);
            const id = await sendTg(lm.text, chat, lm.extra);
            if (id) user.statusMsgId = id;
          } else if (cb.data === 'filter_menu') {
            await ans('🎯 Выбор ивентов');
            if (user.statusMsgId) await deleteTgMsg(chat, user.statusMsgId);
            const fm = getFilterMenuData(chat);
            const id = await sendTg(fm.text, chat, fm.extra);
            if (id) user.statusMsgId = id;
          } else if (cb.data.startsWith('toggle_ev_')) {
            const key = cb.data.replace('toggle_ev_', '');
            if (Object.prototype.hasOwnProperty.call(user.prefs, key)) {
              user.prefs[key] = !user.prefs[key];
              await ans(user.prefs[key] ? '✅ Включено' : '❌ Отключено');
              if (user.statusMsgId) await deleteTgMsg(chat, user.statusMsgId);
              const fm = getFilterMenuData(chat);
              const id = await sendTg(fm.text, chat, fm.extra);
              if (id) user.statusMsgId = id;
            }
          } else if (cb.data === 'admin_panel' && isAdmin(chat)) {
            adminAction = null;
            await ans('👑 Админ-панель');
            if (user.statusMsgId) await deleteTgMsg(chat, user.statusMsgId);
            const p = getAdminPanelData();
            const id = await sendTg(p.text, chat, p.extra);
            if (id) user.statusMsgId = id;
          } else if (cb.data === 'admin_users_list' && isAdmin(chat)) {
            await ans('👥 Игроки бота');
            if (user.statusMsgId) await deleteTgMsg(chat, user.statusMsgId);
            const ul = getAdminUsersListData();
            const id = await sendTg(ul.text, chat, ul.extra);
            if (id) user.statusMsgId = id;
          } else if (cb.data === 'admin_broadcast' && isAdmin(chat)) {
            adminAction = 'broadcast';
            await ans('📢 Рассылка');
            await sendTg('📢 Напиши *текст объявления*, которое нужно отправить всем пользователям бота (или напиши `отмена`):', chat);
          } else if (cb.data.startsWith('toggle_ban_') && isAdmin(chat)) {
            const targetUser = ensureUser(cb.data.replace('toggle_ban_', ''));
            targetUser.banned = !targetUser.banned;
            await ans(targetUser.banned ? '🚫 Забанен' : '✅ Разбанен');
            if (user.statusMsgId) await deleteTgMsg(chat, user.statusMsgId);
            const ul = getAdminUsersListData();
            const id = await sendTg(ul.text, chat, ul.extra);
            if (id) user.statusMsgId = id;
          } else if (cb.data === 'ban_by_id' && isAdmin(chat)) {
            adminAction = 'ban_id';
            await ans('Введи ID');
            await sendTg('✍️ Отправь числовой *ID пользователя* в чат, чтобы забанить или разбанить его:', chat);
          } else if (cb.data === 'back_main') {
            adminAction = null;
            userAction.delete(chat);
            await ans('Меню');
            await sendStatusUpdate(chat, user.notify);
          }
        } else if (u.message && u.message.text) {
          const chat = String(u.message.chat.id);
          const txt = u.message.text.trim();
          const user = ensureUser(chat, u.message.from);
          if (user.banned && !isAdmin(chat)) continue;

          if (txt.toLowerCase() === 'отмена') {
            adminAction = null;
            userAction.delete(chat);
            await sendStatusUpdate(chat, user.notify);
            continue;
          }
          if (isAdmin(chat) && adminAction === 'broadcast') {
            adminAction = null;
            for (const [id, usr] of users.entries()) {
              if (!usr.banned) await sendTg(`📢 *ОБЪЯВЛЕНИЕ АДМИНИСТРАЦИИ*\n───────────────\n${txt}`, id);
            }
            await sendTg('✅ Рассылка завершена!', chat);
            continue;
          }
          if (isAdmin(chat) && adminAction === 'ban_id') {
            adminAction = null;
            const target = ensureUser(txt);
            target.banned = !target.banned;
            await sendTg(`Пользователь ${TICK}${txt}${TICK}: ${target.banned ? '🚫 ЗАБАНЕН' : '✅ РАЗБАНЕН'}`, chat);
            continue;
          }
          if (userAction.get(chat) === 'link_nick') {
            if (/^[a-zA-Z0-9_]{3,16}$/.test(txt)) {
              userAction.delete(chat);
              const code = generateLinkCode();
              pendingLinks.set(chat, { nick: txt, code, expiresAt: Date.now() + 10 * 60 * 1000 });
              const lm = getLinkMenuData(chat);
              await sendTg(lm.text, chat, lm.extra);
            } else {
              await sendTg('❌ Некорректный ник. Используй от 3 до 16 латинских букв, цифр или `_`:', chat);
            }
            continue;
          }
          await sendStatusUpdate(chat, user.notify);
        }
      }
    }
  } catch (e) {}
  setTimeout(pollTelegramUpdates, 1500);
}
async function refreshServerPing() {
  try {
    const res = await bedrock.ping({ host: SERVER_IP, port: SERVER_PORT });
    if (res && res.playersOnline !== undefined) totalServerOnline = res.playersOnline;
  } catch (e) {}
}

function parseAnarchyOnlineFromForm(rawData) {
  if (!rawData) return;
  const text = String(rawData);
  const regex = /Анархия\s*#?(\d+)[^\d]{0,25}(\d+)\s*\/\s*(\d+)/gi;
  let m;
  while ((m = regex.exec(text)) !== null) {
    if (anarchyStats[m[1]]) {
      anarchyStats[m[1]].online = parseInt(m[2], 10);
      anarchyStats[m[1]].max = parseInt(m[3], 10);
    }
  }
}

function isPlayerChat(msg) { return /^\[[^\]]+\]\s*[^:]+:|^[a-zA-Z0-9_]{3,16}\s*(?:»|>|:)\s+/.test(msg); }

function checkIncomingVerification(cleanMsg) {
  for (const [chatId, data] of pendingLinks.entries()) {
    if (data.expiresAt < Date.now()) { pendingLinks.delete(chatId); continue; }
    if (cleanMsg.includes(data.code) && cleanMsg.toLowerCase().includes(data.nick.toLowerCase())) {
      const u = ensureUser(chatId);
      u.mcNick = data.nick;
      pendingLinks.delete(chatId);
      sendTg(`✅ Игровой ник *${data.nick}* успешно привязан к твоему аккаунту!`, chatId);
    }
  }
}

function getEventIcon(t) {
  if (t.includes('гринч') || t.includes('похитител')) return '🎅';
  if (t.includes('дракон')) return '🐉';
  if (t.includes('древ')) return '🌳';
  if (t.includes('сундук') || t.includes('убийц')) return '💀';
  if (t.includes('лихорадк')) return '💰';
  if (t.includes('метеорит')) return '☄️';
  return '✨';
}

function detectFilterKey(t) {
  if (t.includes('гринч') || t.includes('похитител')) return 'grinch';
  if (t.includes('дракон')) return 'dragon';
  if (t.includes('древ')) return 'tree';
  if (t.includes('сундук') || t.includes('убийц')) return 'chest';
  if (t.includes('лихорадк')) return 'gold';
  if (t.includes('метеорит')) return 'meteor';
  return 'other';
}

function formatActiveCard(anarchyNum, title, coords) {
  const icon = getEventIcon(title.toLowerCase());
  const ankaLabel = anarchyNum > 0 ? `Анархия #${anarchyNum}` : 'Сервер Lontime';
  const coordLine = coords ? `\n📍 Координаты: ${TICK}${coords}${TICK}` : '';
  return `🔥 ─────────────── ✦ ИВЕНТ НАЧАЛСЯ ✦\n\n${icon} *${title}*\n🌐 Режим: *${ankaLabel}*${coordLine}\n───────────────\n⚡ Успей забрать лут!`;
}

function formatEndedCard(anarchyNum, title) {
  const ankaLabel = anarchyNum > 0 ? `Анархия #${anarchyNum}` : 'Сервер Lontime';
  return `🏁 ─────────────── ✦ ИВЕНТ ЗАВЕРШЁН ✦\n\n🌳 *${title}* на *${ankaLabel}* закончилось.`;
}

function broadcastEvent(text, filterKey = null) {
  for (const [id, u] of users.entries()) {
    if (u.banned || !u.notify) continue;
    if (filterKey && u.prefs && u.prefs[filterKey] === false) continue;
    sendTg(text, id);
  }
}

function triggerEventAnnounce(anarchyNum, title, coords) {
  const dedupKey = `${anarchyNum}_${title}`;
  const now = Date.now();
  if (recentAnnounces.has(dedupKey) && now - recentAnnounces.get(dedupKey) < 120000) return;
  recentAnnounces.set(dedupKey, now);

  const fKey = detectFilterKey(title.toLowerCase());
  broadcastEvent(formatActiveCard(anarchyNum, title, coords), fKey);
  if (title.toLowerCase().includes('древ')) {
    setTimeout(() => {
      broadcastEvent(formatEndedCard(anarchyNum, 'ДРЕВО ТЬМЫ'), 'tree');
    }, 3 * 60 * 1000);
  }
}

function extractDelayMs(msgLower) {
  const minMatch = msgLower.match(/(\d+)\s*(?:мин|мин\.|минут|минуты|m\b)/);
  if (minMatch) return { ms: parseInt(minMatch[1], 10) * 60000, label: minMatch[0] };
  const secMatch = msgLower.match(/(\d+)\s*(?:сек|сек\.|секунд|секунды|s\b)/);
  if (secMatch) return { ms: parseInt(secMatch[1], 10) * 1000, label: secMatch[0] };
  const clockMatch = msgLower.match(/\b(\d{1,2}):(\d{2})\b/);
  if (clockMatch && parseInt(clockMatch[1], 10) <= 60) {
    return { ms: (parseInt(clockMatch[1], 10) * 60 + parseInt(clockMatch[2], 10)) * 1000, label: clockMatch[0] };
  }
  return null;
}

function flushPendingEvent() {
  if (!pendingEvent) return;
  const ev = pendingEvent;
  pendingEvent = null;
  triggerEventAnnounce(ev.anarchy, ev.title, null);
}
function checkAndNotify(rawText, sourceLabel) {
  if (!rawText) return;
  const cleanMsg = rawText.replace(/§[0-9a-fk-or]/gi, '').trim();
  if (!cleanMsg) return;

  const ankaSwitchMatch = cleanMsg.match(/Подключаем к Анархия #(\d+)/i);
  if (ankaSwitchMatch) {
    currentAnarchy = parseInt(ankaSwitchMatch[1], 10);
  } else if (/добро пожаловать в хаб|вы перемещены в хаб/i.test(cleanMsg)) {
    currentAnarchy = 0;
  }

  if (sourceLabel === 'ЧАТ') {
    checkIncomingVerification(cleanMsg);
    if (isPlayerChat(cleanMsg)) return;
  }

  console.log('[Анка ' + currentAnarchy + ' ' + sourceLabel + ']:', cleanMsg);
  const msgLower = cleanMsg.toLowerCase();

  if ((msgLower.includes('рестарт') || msgLower.includes('перезагруз') || msgLower.includes('техработ')) && Date.now() - lastRestartAlertTime > 60000) {
    lastRestartAlertTime = Date.now();
    const safeLine = cleanMsg.replace(/[*_`]/g, '');
    broadcastEvent('🔄 ─────────────── ✦ СКОРО РЕСТАРТ СЕРВЕРА ✦\n\n⚠️ *' + safeLine + '*\n───────────────\nГотовься зайти первым после перезагрузки!');
    return;
  }

  if (pendingEvent && (msgLower.includes('координат') || /-?\d+\s*,\s*\d+\s*,\s*-?\d+/.test(cleanMsg))) {
    const coordMatch = cleanMsg.match(/-?\d+\s*,\s*\d+\s*,\s*-?\d+/);
    const coords = coordMatch ? coordMatch[0] : cleanMsg.replace(/координаты\s*:?\s*/i, '').trim();
    clearTimeout(pendingEvent.timer);
    const ev = pendingEvent;
    pendingEvent = null;
    triggerEventAnnounce(ev.anarchy, ev.title, coords);
    return;
  }

  const isNewEventBanner = msgLower.includes('✦ ивент ✦') || (msgLower.includes('ивент') && !msgLower.includes('активные ивенты') && !msgLower.includes('активных ивентов') && !msgLower.includes('готовьтесь') && !msgLower.includes('добычу'));
  const foundKeyword = EVENTS.find(w => msgLower.includes(w));

  if (foundKeyword || isNewEventBanner) {
    const delayInfo = extractDelayMs(msgLower);
    if (delayInfo && (msgLower.includes('через') || msgLower.includes('появится') || msgLower.includes('начн'))) {
      let shortTitle = foundKeyword ? foundKeyword.toUpperCase() : 'ИВЕНТ';
      if (msgLower.includes('гринч') || msgLower.includes('похитител')) shortTitle = 'ПОХИТИТЕЛЬ ГРИНЧ';
      else if (msgLower.includes('дракон')) shortTitle = 'ДЫХАНИЕ ДРАКОНА';
      else if (msgLower.includes('древ')) shortTitle = 'ДРЕВО ТЬМЫ';
      else if (msgLower.includes('сундук') || msgLower.includes('убийц')) shortTitle = 'СУНДУК УБИЙЦЫ';
      else if (msgLower.includes('лихорадк')) shortTitle = 'ЗОЛОТАЯ ЛИХОРАДКА';
      else if (msgLower.includes('метеорит')) shortTitle = 'ПАДЕНИЕ МЕТЕОРИТА';

      const key = currentAnarchy + '_' + shortTitle;
      if (scheduledAlerts.has(key)) return;

      const icon = getEventIcon(shortTitle.toLowerCase());
      const fKey = detectFilterKey(shortTitle.toLowerCase());
      broadcastEvent('🔔 ─────────────── ✦ ВНИМАНИЕ ✦\n\n⏳ Через *' + delayInfo.label + '* появится\n' + icon + ' *' + shortTitle + '!*\n\n⚡ Готовься к началу ивента!', fKey);

      if (delayInfo.ms > 5000 && delayInfo.ms <= 3600000) {
        scheduledAlerts.add(key);
        setTimeout(() => {
          scheduledAlerts.delete(key);
          triggerEventAnnounce(currentAnarchy, shortTitle, null);
        }, delayInfo.ms);
      }
      return;
    }

    if (pendingEvent) {
      clearTimeout(pendingEvent.timer);
      flushPendingEvent();
    }
    const title = cleanMsg.replace(/✦\s*ивент\s*✦/gi, '').replace(/[*_`]/g, '').replace(/\s+/g, ' ').trim().toUpperCase() || (foundKeyword ? foundKeyword.toUpperCase() : 'ИВЕНТ');
    pendingEvent = { anarchy: currentAnarchy, title, timer: setTimeout(flushPendingEvent, 2500) };
  }
}

function scheduleRestart() {
  currentAnarchy = 0;
  if (activeClient) {
    try { activeClient.close(); } catch (e) {}
    activeClient = null;
  }
  if (reconnectTimer) return;
  reconnectTimer = setTimeout(() => {
    reconnectTimer = null;
    startBot();
  }, 35000);
}

function startBot() {
  if (activeClient) return;
  console.log('Подключаюсь к ' + SERVER_IP + ':' + SERVER_PORT + '...');
  const client = bedrock.createClient({ host: SERVER_IP, port: SERVER_PORT, username: BOT_NICK, offline: true });
  activeClient = client;
  let attempts = 0;

  client.on('spawn', () => console.log('Бот зашёл на сервер!'));
  client.on('modal_form_request', (p) => {
    console.log('ФОРМА ХАБА:', p.data);
    parseAnarchyOnlineFromForm(p.data);
    if (++attempts <= 5) {
      setTimeout(() => {
        client.write('modal_form_response', { form_id: p.form_id, has_response_data: true, data: '0' });
      }, 1000);
    }
  });

  client.on('text', (p) => checkAndNotify(p.message, 'ЧАТ'));
  client.on('kick', (r) => { console.log('Кик:', JSON.stringify(r)); scheduleRestart(); });
  client.on('error', (e) => { console.log('Ошибка:', e.message); scheduleRestart(); });
}

refreshServerPing();
setInterval(refreshServerPing, 60000);

sendTg(getMainMenuText(CHAT_ID), CHAT_ID, getMenuButtons(CHAT_ID)).then((id) => {
  if (id && users.has(CHAT_ID)) users.get(CHAT_ID).statusMsgId = id;
});
initTelegramPolling();
setTimeout(startBot, 30000);
