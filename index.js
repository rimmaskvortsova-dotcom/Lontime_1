const http = require('http');
const bedrock = require('bedrock-protocol');

const BOT_TOKEN = (process.env.BOT_TOKEN || '').trim();
const CHAT_ID = (process.env.CHAT_ID || '').trim();
const SERVER_IP = 'play.Lontime.fun';
const SERVER_PORT = 19132;
const BOT_NICK = (process.env.BOT_NICK || 'LontimeWatch1').trim();
const EVENTS = ['дракон', 'киллер', 'древ', 'мистик', 'лихорадк', 'сундук', 'убийц', 'гринч', 'похитител', 'метеорит'];
const TICK = String.fromCharCode(96);

const EVENT_FILTERS = [
  { key: 'tree', label: '🌳 Древо тьмы', words: ['древ'] },
  { key: 'grinch', label: '🎄 Похититель Гринч', words: ['гринч', 'похитител'] },
  { key: 'dragon', label: '🐉 Дыхание дракона', words: ['дракон'] },
  { key: 'killer', label: '💀 Сундук убийцы / Киллер', words: ['сундук', 'убийц', 'киллер'] },
  { key: 'gold', label: '💰 Золотая лихорадка', words: ['лихорадк'] },
  { key: 'mystic', label: '🔮 Мистический сундук', words: ['мистик'] },
  { key: 'meteor', label: '☄️ Падение метеорита', words: ['метеорит'] }
];

const anarchyStats = {
  1: { name: 'Анархия #1', online: null, max: 100 },
  2: { name: 'Анархия #2', online: null, max: 100 },
  3: { name: 'Анархия #3', online: null, max: 100 }
};
let totalServerOnline = { online: null, max: null, updatedAt: null };

let lastUpdateId = 0;
let currentAnarchy = 0;
let pendingEvent = null;
let activeClient = null;
let reconnectTimer = null;
let adminAction = null;
const userAction = new Map();
const pendingLinks = new Map();
let lastRestartAlertTime = 0;
const scheduledAlerts = new Set();

const defaultPrefs = () => ({ tree: true, grinch: true, dragon: true, killer: true, gold: true, mystic: true, meteor: true });
const users = new Map();
if (CHAT_ID) {
  users.set(CHAT_ID, {
    name: 'Владелец',
    username: '',
    mcNick: null,
    enabled: true,
    banned: false,
    statusMsgId: null,
    prefs: defaultPrefs()
  });
}

const isAdmin = (id) => String(id) === CHAT_ID;
const tgApi = (m) => 'https://' + 'api.telegram.org/bot' + BOT_TOKEN + '/' + m;

function generateLinkCode() {
  return 'LT-' + Math.floor(1000 + Math.random() * 9000);
}

function ensureUser(chatId, fromObj) {
  const id = String(chatId);
  if (!users.has(id)) {
    const name = fromObj ? [fromObj.first_name, fromObj.last_name].filter(Boolean).join(' ') : 'Игрок';
    const username = fromObj && fromObj.username ? '@' + fromObj.username : '';
    users.set(id, {
      name: name || 'Игрок',
      username,
      mcNick: null,
      enabled: true,
      banned: false,
      statusMsgId: null,
      prefs: defaultPrefs()
    });
  } else if (fromObj) {
    const u = users.get(id);
    const freshName = [fromObj.first_name, fromObj.last_name].filter(Boolean).join(' ');
    if (freshName) u.name = freshName;
    if (fromObj.username) u.username = '@' + fromObj.username;
  }
  return users.get(id);
}

async function deleteTgMsg(chatId, messageId) {
  if (!BOT_TOKEN || !chatId || !messageId) return;
  await fetch(tgApi('deleteMessage'), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ chat_id: chatId, message_id: messageId })
  }).catch(() => {});
}

async function sendTg(text, targetChatId, extra = {}) {
  if (!BOT_TOKEN || !targetChatId) return null;
  try {
    const res = await fetch(tgApi('sendMessage'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ chat_id: targetChatId, text, parse_mode: 'Markdown', ...extra })
    });
    const data = await res.json();
    return data.ok ? data.result.message_id : null;
  } catch (e) { return null; }
}

async function refreshServerPing() {
  try {
    const res = await bedrock.ping({ host: SERVER_IP, port: SERVER_PORT });
    if (res && res.playersOnline !== undefined) {
      totalServerOnline.online = Number(res.playersOnline);
      totalServerOnline.max = Number(res.playersMax) || 500;
      totalServerOnline.updatedAt = new Date().toLocaleTimeString('ru-RU', {
        timeZone: 'Europe/Moscow',
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit'
      });
    }
  } catch (e) {
    console.log('Ошибка пинга онлайна:', e.message);
  }
}

function parseAnarchyOnlineFromForm(rawFormData) {
  if (!rawFormData) return;
  try {
    const form = JSON.parse(rawFormData);
    if (!Array.isArray(form.buttons)) return;
    for (const btn of form.buttons) {
      const clean = String(btn.text || '').replace(/§[0-9a-fk-or]/gi, '');
      const numMatch = clean.match(/анархи[яи]\s*#?\s*(\d+)/i);
      if (!numMatch) continue;
      const ankaId = parseInt(numMatch[1], 10);
      if (!anarchyStats[ankaId]) {
        anarchyStats[ankaId] = { name: 'Анархия #' + ankaId, online: null, max: 100 };
      }
      const slashMatch = clean.match(/(\d+)\s*\/\s*(\d+)/);
      if (slashMatch) {
        anarchyStats[ankaId].online = parseInt(slashMatch[1], 10);
        anarchyStats[ankaId].max = parseInt(slashMatch[2], 10);
      } else {
        const singleMatch = clean.match(/(?:онлайн|игроков|чел)[:\s-]*(\d+)/i) || clean.match(/\[(\d+)\]/);
        if (singleMatch) anarchyStats[ankaId].online = parseInt(singleMatch[1], 10);
      }
    }
    totalServerOnline.updatedAt = new Date().toLocaleTimeString('ru-RU', {
      timeZone: 'Europe/Moscow',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit'
    });
  } catch (e) {}
}
function getOnlineMenuData() {
  const keyboard = Object.entries(anarchyStats).map(([id, info]) => {
    const countText = info.online !== null ? `${info.online}/${info.max} онл.` : 'нет данных';
    return [{
      text: `⚔️ ${info.name} — ${countText}`,
      callback_data: `anka_info_${id}`
    }];
  });

  keyboard.push([{ text: '🔄 Обновить', callback_data: 'refresh_online' }]);
  keyboard.push([{ text: '🔙 Назад в меню', callback_data: 'back_main' }]);

  const totalLine = totalServerOnline.online !== null
    ? `🌐 Общий онлайн: *${totalServerOnline.online}/${totalServerOnline.max}*\n`
    : '';
  const timeLine = totalServerOnline.updatedAt
    ? `🕒 Обновлено (МСК): ${TICK}${totalServerOnline.updatedAt}${TICK}\n`
    : '';

  return {
    text:
      '📊 ───── ✦ ОНЛАЙН СЕРВЕРА ✦\n\n' +
      totalLine +
      timeLine +
      '────────────────────\n' +
      'Нажми на анку или кнопку *«🔄 Обновить»*:',
    extra: { reply_markup: { inline_keyboard: keyboard } }
  };
}

function detectFilterKey(textLower) {
  for (const f of EVENT_FILTERS) {
    if (f.words.some((w) => textLower.includes(w))) return f.key;
  }
  return null;
}

async function broadcastEvent(text, filterKey = null) {
  for (const [id, u] of users.entries()) {
    if (u.banned || !u.enabled) continue;
    if (filterKey && u.prefs && u.prefs[filterKey] === false) continue;
    await sendTg(text, id);
  }
}

function getMenuButtons(chatId) {
  const u = ensureUser(chatId);
  const pending = pendingLinks.get(String(chatId));
  let linkLabel = '🔗 Привязать аккаунт';
  if (u.mcNick) linkLabel = `🎮 Аккаунт: ${u.mcNick}`;
  else if (pending) linkLabel = `⏳ Код: ${pending.code}`;

  const rows = [
    [
      { text: '🔔 Включить', callback_data: 'notify_on' },
      { text: '🔕 Выключить', callback_data: 'notify_off' }
    ],
    [
      { text: '🎯 Выбор ивентов', callback_data: 'filter_menu' },
      { text: '📊 Онлайн', callback_data: 'online_menu' }
    ],
    [{ text: linkLabel, callback_data: 'link_menu' }]
  ];
  if (isAdmin(chatId)) rows.push([{ text: '👑 Админ-панель', callback_data: 'admin_panel' }]);
  return { reply_markup: { inline_keyboard: rows } };
}

function getMainMenuText(chatId) {
  const u = ensureUser(chatId);
  const pending = pendingLinks.get(String(chatId));
  const badge = u.enabled ? '🟢 *ВКЛЮЧЕНЫ*' : '🔴 *ВЫКЛЮЧЕНЫ*';
  const ankaLabel = currentAnarchy > 0 ? `Анархия #${currentAnarchy}` : 'Хаб';
  let nickLine = '🎮 Аккаунт: _не привязан_\n';
  if (u.mcNick) {
    nickLine = `🎮 Аккаунт: *${u.mcNick.replace(/[*_`]/g, '')}* ✅\n`;
  } else if (pending) {
    nickLine = `⏳ Ожидает код (Анка #1): ${TICK}/msg ${BOT_NICK} ${pending.code}${TICK}\n`;
  }

  return (
    '⚙️ ───── ✦ ПАНЕЛЬ УПРАВЛЕНИЯ ✦\n\n' +
    `📡 Сервер: *LonTime (${ankaLabel})*\n` +
    nickLine +
    '📊 Уведомления: ' + badge + '\n' +
    '────────────────────\nВыбери действие кнопкой ниже:'
  );
}

function getLinkMenuData(chatId) {
  const id = String(chatId);
  const u = ensureUser(id);
  const pending = pendingLinks.get(id);
  const keyboard = [[{ text: u.mcNick ? '✏️ Сменить ник' : '➕ Ввести ник', callback_data: 'start_link_nick' }]];

  if (pending) {
    keyboard.push([{ text: '🔄 Новый код', callback_data: 'regen_link_code' }]);
    keyboard.push([{ text: '❌ Отменить привязку', callback_data: 'unlink_nick' }]);
  } else if (u.mcNick) {
    keyboard.push([{ text: '❌ Отвязать аккаунт', callback_data: 'unlink_nick' }]);
  }
  keyboard.push([{ text: '🔙 Назад в меню', callback_data: 'back_main' }]);

  let statusText = '⚠️ Игровой ник ещё не привязан.';
  if (u.mcNick) {
    statusText = `✅ Подтверждённый ник: *${u.mcNick.replace(/[*_`]/g, '')}*`;
  } else if (pending) {
    statusText =
      `⏳ Ожидается подтверждение ника *${pending.nick}*!\n\n` +
      `1️⃣ Зайди на *${SERVER_IP}* строго на *Анархию #1*\n` +
      `2️⃣ Напиши в чат команду:\n` +
      `${TICK}/msg ${BOT_NICK} ${pending.code}${TICK}\n\n` +
      `⚠️ _Сообщение принимается только на 1-й анархии! Код действует 10 минут._`;
  }

  return {
    text:
      '🔗 ───── ✦ ПРИВЯЗКА АККАУНТА ✦\n\n' +
      statusText + '\n' +
      '────────────────────',
    extra: { reply_markup: { inline_keyboard: keyboard } }
  };
}

function getStatusCard(on) {
  return on
    ? '🔔 ───── ✦ СТАТУС ОБНОВЛЁН ✦\n\n✅ *УВЕДОМЛЕНИЯ ВКЛЮЧЕНЫ*\n────────────────────\nТеперь ты будешь получать выбранные ивенты и предупреждения о рестартах!'
    : '🔕 ───── ✦ СТАТУС ОБНОВЛЁН ✦\n\n⛔ *УВЕДОМЛЕНИЯ ВЫКЛЮЧЕНЫ*\n────────────────────\nОповещения поставлены на паузу. Нажми *«🔔 Включить»*, чтобы вернуть их.';
}

async function sendStatusUpdate(chatId, isEnabled) {
  const u = ensureUser(chatId);
  u.enabled = isEnabled;
  if (u.statusMsgId) await deleteTgMsg(chatId, u.statusMsgId);
  const newId = await sendTg(getStatusCard(isEnabled), chatId, getMenuButtons(chatId));
  if (newId) u.statusMsgId = newId;
}

function getFilterMenuData(chatId) {
  const u = ensureUser(chatId);
  const keyboard = EVENT_FILTERS.map((f) => [{
    text: (u.prefs[f.key] ? '✅ ' : '❌ ') + f.label,
    callback_data: 'toggle_ev_' + f.key
  }]);
  keyboard.push([{ text: '🔙 Назад в меню', callback_data: 'back_main' }]);
  return {
    text: '🎯 ───── ✦ ФИЛЬТР ИВЕНТОВ ✦\n\nОтметь события, о которых хочешь получать уведомления:\n────────────────────',
    extra: { reply_markup: { inline_keyboard: keyboard } }
  };
}

function getAdminPanelData() {
  const totalUsers = users.size;
  let linkedCount = 0;
  let bannedCount = 0;
  for (const [, u] of users.entries()) {
    if (u.mcNick) linkedCount++;
    if (u.banned) bannedCount++;
  }

  const keyboard = [
    [{ text: `👥 Игроки бота (${totalUsers})`, callback_data: 'admin_users_list' }],
    [{ text: '📢 Сделать рассылку', callback_data: 'admin_broadcast' }],
    [{ text: '🔨 Бан / Разбан по ID', callback_data: 'ban_by_id' }],
    [{ text: '🔙 Назад в меню', callback_data: 'back_main' }]
  ];

  return {
    text:
      '👑 ───── ✦ АДМИН-ПАНЕЛЬ ✦\n\n' +
      `📊 Всего пользователей: *${totalUsers}*\n` +
      `🎮 Подтвердили аккаунт: *${linkedCount}*\n` +
      `🚫 В бане: *${bannedCount}*\n` +
      '────────────────────\nВыбери нужный раздел:',
    extra: { reply_markup: { inline_keyboard: keyboard } }
  };
}

function getAdminUsersListData() {
  let listText = '';
  const keyboard = [];
  let idx = 1;

  for (const [id, u] of users.entries()) {
    const roleTag = isAdmin(id) ? ' 👑' : '';
    const state = u.banned ? '🚫 ЗАБАНЕН' : '✅ АКТИВЕН';
    const tgTag = u.username ? ` (${u.username})` : '';
    const nickInfo = u.mcNick ? `🎮 Ник: *${u.mcNick.replace(/[*_`]/g, '')}* ✅` : '🎮 Ник: _не привязан_';

    listText +=
      `${idx}. *${u.name.replace(/[*_`]/g, '')}*${tgTag}${roleTag}\n` +
      `   ${nickInfo}\n` +
      `   ID: ${TICK}${id}${TICK} — ${state}\n\n`;

    if (!isAdmin(id)) {
      const btnLabel = (u.banned ? '✅ Разбанить: ' : '🚫 Забанить: ') + (u.mcNick || u.name).slice(0, 18);
      keyboard.push([{ text: btnLabel, callback_data: 'toggle_ban_' + id }]);
    }
    idx++;
  }

  if (!listText) listText = '_Список пользователей пуст._\n';
  keyboard.push([{ text: '🔄 Обновить список', callback_data: 'admin_users_list' }]);
  keyboard.push([{ text: '🔙 В админ-панель', callback_data: 'admin_panel' }]);

  return {
    text:
      '👥 ───── ✦ ИГРОКИ БОТА ✦\n\n' +
      listText +
      '────────────────────\nНажми на кнопку ниже, чтобы забанить или разбанить игрока:',
    extra: { reply_markup: { inline_keyboard: keyboard } }
  };
}
async function initTelegramPolling() {
  if (!BOT_TOKEN) return;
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
          const ans = (t, alert = false) => fetch(tgApi('answerCallbackQuery'), {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ callback_query_id: cb.id, text: t, show_alert: alert })
          }).catch(() => {});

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
            const ankaId = cb.data.replace('anka_info_', '');
            const info = anarchyStats[ankaId];
            if (info) {
              const txt = info.online !== null
                ? `${info.name}: сейчас играет ${info.online} из ${info.max} чел.`
                : `${info.name}: точный онлайн появится после захода бота в хаб.`;
              await ans(txt, true);
            }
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
            const targetId = cb.data.replace('toggle_ban_', '');
            const targetUser = ensureUser(targetId);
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
            if (user.statusMsgId) await deleteTgMsg(chat, user.statusMsgId);
            const id = await sendTg(getMainMenuText(chat), chat, getMenuButtons(chat));
            if (id) user.statusMsgId = id;
          }
          continue;
        }
        if (u.message && u.message.text) {
          const chat = String(u.message.chat.id);
          const user = ensureUser(chat, u.message.from);
          const txt = u.message.text.trim();
          const cmd = txt.toLowerCase();

          if (user.banned && !isAdmin(chat)) { await sendTg('🚫 *Доступ закрыт.* Вы заблокированы администратором бота.', chat); continue; }

          if (userAction.get(chat) === 'link_nick') {
            if (cmd === 'отмена') {
              userAction.delete(chat);
              await sendTg('❌ Привязка отменена.', chat, getMenuButtons(chat));
              continue;
            }
            if (!/^[a-zA-Z0-9_]{3,16}$/.test(txt)) {
              await sendTg('⚠️ Некорректный ник. Используй только латинские буквы, цифры и `_` (от 3 до 16 символов), либо напиши `отмена`:', chat);
              continue;
            }
            const code = generateLinkCode();
            pendingLinks.set(chat, { nick: txt, code, expiresAt: Date.now() + 10 * 60 * 1000 });
            userAction.delete(chat);
            if (user.statusMsgId) await deleteTgMsg(chat, user.statusMsgId);
            const lm = getLinkMenuData(chat);
            const id = await sendTg(lm.text, chat, lm.extra);
            if (id) user.statusMsgId = id;
            continue;
          }

          if (adminAction && isAdmin(chat)) {
            if (cmd === 'отмена') {
              adminAction = null;
              await sendTg('❌ Действие отменено.', chat, getMenuButtons(chat));
              continue;
            }
            if (adminAction === 'ban_id' && /^\d+$/.test(txt)) {
              adminAction = null;
              const targetUser = ensureUser(txt);
              targetUser.banned = !targetUser.banned;
              await sendTg((targetUser.banned ? '🚫 Пользователь `' + txt + '` *забанен*.' : '✅ Пользователь `' + txt + '` *разбанен*.'), chat, getMenuButtons(chat));
              continue;
            }
            if (adminAction === 'broadcast') {
              adminAction = null;
              const safeMsg = txt.replace(/[*_`]/g, '');
              const card = '📢 ───── ✦ ОБЪЯВЛЕНИЕ ОТ АДМИНА ✦\n\n' + safeMsg + '\n────────────────────';
              let count = 0;
              for (const [id, target] of users.entries()) {
                if (!target.banned) { await sendTg(card, id); count++; }
              }
              await sendTg('✅ Рассылка отправлена *' + count + '* пользователям!', chat, getMenuButtons(chat));
              continue;
            }
          }

          if (cmd.startsWith('/start') || cmd.includes('меню')) {
            if (user.statusMsgId) await deleteTgMsg(chat, user.statusMsgId);
            const id = await sendTg(getMainMenuText(chat), chat, getMenuButtons(chat));
            if (id) user.statusMsgId = id;
          } else if (cmd.startsWith('/link ')) {
            const nickArg = txt.slice(6).trim();
            if (/^[a-zA-Z0-9_]{3,16}$/.test(nickArg)) {
              const code = generateLinkCode();
              pendingLinks.set(chat, { nick: nickArg, code, expiresAt: Date.now() + 10 * 60 * 1000 });
              if (user.statusMsgId) await deleteTgMsg(chat, user.statusMsgId);
              const lm = getLinkMenuData(chat);
              const id = await sendTg(lm.text, chat, lm.extra);
              if (id) user.statusMsgId = id;
            } else {
              await sendTg('⚠️ Укажи корректный ник: `/link ТвойНик` (от 3 до 16 символов).', chat);
            }
          } else if (cmd.startsWith('/online') || cmd.includes('онлайн')) {
            await refreshServerPing();
            if (user.statusMsgId) await deleteTgMsg(chat, user.statusMsgId);
            const om = getOnlineMenuData();
            const id = await sendTg(om.text, chat, om.extra);
            if (id) user.statusMsgId = id;
          } else if (cmd.includes('/on') || cmd.includes('включить')) {
            await sendStatusUpdate(chat, true);
          } else if (cmd.includes('/off') || cmd.includes('выключить')) {
            await sendStatusUpdate(chat, false);
          }
        }
      }
    }
  } catch (e) {}
  setTimeout(pollTelegramUpdates, 1000);
}

http.createServer((req, res) => { res.writeHead(200); res.end('Bot OK'); }).listen(process.env.PORT || 10000);

const isPlayerChat = (m) => m.includes('→') || /^[ⓁⒼ]\s*<>/.test(m) || /^\[(L|G|Л|Г)\]\s*<>/.test(m);

async function checkIncomingVerification(cleanMsg) {
  if (pendingLinks.size === 0) return false;
  const msgUpper = cleanMsg.toUpperCase();
  const now = Date.now();

  for (const [chatId, req] of pendingLinks.entries()) {
    if (now > req.expiresAt) {
      pendingLinks.delete(chatId);
      continue;
    }
    if (!msgUpper.includes(req.code)) continue;
    if (currentAnarchy !== 1) continue;

    const senderRegex = new RegExp(`(?:^|[^a-zA-Z0-9_])${req.nick}(?:$|[^a-zA-Z0-9_])`, 'i');
    if (senderRegex.test(cleanMsg)) {
      pendingLinks.delete(chatId);
      const u = ensureUser(chatId);
      u.mcNick = req.nick;

      if (u.statusMsgId) await deleteTgMsg(chatId, u.statusMsgId);
      const newId = await sendTg(
        `✅ ───── ✦ АККАУНТ ПОДТВЕРЖДЁН ✦\n\n` +
        `🎮 Ник *${req.nick}* успешно привязан (Анархия #1)!\n` +
        `────────────────────`,
        chatId,
        getMenuButtons(chatId)
      );
      if (newId) u.statusMsgId = newId;
      console.log(`[ПРИВЯЗКА] Игрок ${req.nick} подтвердил аккаунт на 1 анке (Chat ID: ${chatId})`);
      return true;
    }
  }
  return false;
}
function getEventIcon(t) {
  if (t.includes('гринч') || t.includes('похитител')) return '🎄';
  if (t.includes('дракон')) return '🐉';
  if (t.includes('древ')) return '🌳';
  if (t.includes('сундук') || t.includes('убийц') || t.includes('киллер')) return '💀';
  if (t.includes('лихорадк')) return '💰';
  if (t.includes('мистик')) return '🔮';
  if (t.includes('метеорит')) return '☄️';
  return '🔥';
}

function formatActiveCard(anarchyNum, title, coords) {
  const icon = getEventIcon(title.toLowerCase());
  const coordLine = coords ? '\n\n📍 Координаты:\n' + TICK + coords + TICK + '\n' : '\n';
  return '🔔 ───── ✦ ИВЕНТ НА ' + anarchyNum + ' АНАРХИИ ✦\n\n' + icon + ' *' + title + '* ' + icon + '\n────────────────────' + coordLine + '\n✨ ИВЕНТ АКТИВЕН!\n────────────────────';
}

function formatEndedCard(anarchyNum, title) {
  const icon = getEventIcon(title.toLowerCase());
  return '🏁 ───── ✦ ИВЕНТ ЗАКОНЧЕН ✦\n\n' + icon + ' *' + title + '* ' + icon + '\n────────────────────\n🛑 Событие на *' + anarchyNum + ' Анархии* завершено!\n────────────────────';
}

function triggerEventAnnounce(anarchyNum, title, coords) {
  const fKey = detectFilterKey(title.toLowerCase());
  broadcastEvent(formatActiveCard(anarchyNum, title, coords), fKey);
  if (title.toLowerCase().includes('древ')) {
    setTimeout(() => { broadcastEvent(formatEndedCard(anarchyNum, 'ДРЕВО ТЬМЫ'), 'tree'); }, 3 * 60 * 1000);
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
    broadcastEvent('🔄 ───── ✦ СКОРО РЕСТАРТ СЕРВЕРА ✦\n\n⚠️ *' + safeLine + '*\n────────────────────\nГотовься зайти первым после перезагрузки!');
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

      const icon = getEventIcon(shortTitle.toLowerCase());
      const fKey = detectFilterKey(shortTitle.toLowerCase());
      broadcastEvent('🔔 ───── ✦ ВНИМАНИЕ ✦\n\n⏳ Через *' + delayInfo.label + '* появится\n' + icon + ' *' + shortTitle + '!*\n\n⚡ Готовьтесь к началу ивента!', fKey);

      const key = currentAnarchy + '_' + shortTitle + '_' + Math.round((Date.now() + delayInfo.ms) / 60000);
      if (delayInfo.ms > 5000 && delayInfo.ms <= 3600000 && !scheduledAlerts.has(key)) {
        scheduledAlerts.add(key);
        setTimeout(() => { scheduledAlerts.delete(key); triggerEventAnnounce(currentAnarchy, shortTitle, null); }, delayInfo.ms);
      }
      return;
    }

    if (pendingEvent) { clearTimeout(pendingEvent.timer); flushPendingEvent(); }
    const title = cleanMsg.replace(/✦\s*ивент\s*✦/gi, '').replace(/[*_`]/g, '').replace(/\s+/g, ' ').trim().toUpperCase() || (foundKeyword ? foundKeyword.toUpperCase() : 'ИВЕНТ');
    pendingEvent = { anarchy: currentAnarchy, title, timer: setTimeout(flushPendingEvent, 2500) };
  }
}

function scheduleRestart() {
  currentAnarchy = 0;
  if (activeClient) { try { activeClient.close(); } catch (e) {} activeClient = null; }
  if (reconnectTimer) return;
  reconnectTimer = setTimeout(() => { reconnectTimer = null; startBot(); }, 35000);
}

function startBot() {
  if (activeClient) return;
  console.log('Подключаюсь к ' + SERVER_IP + ':' + SERVER_PORT + '...');
  const client = bedrock.createClient({ host: SERVER_IP, port: SERVER_PORT, username: BOT_NICK, offline: true });
  activeClient = client;
  let attempts = 0;

  client.on('spawn', () => console.log('Бот зашёл на сервер!'));
  client.on('modal_form_request', (p) => {
    parseAnarchyOnlineFromForm(p.data);
    if (++attempts <= 5) {
      setTimeout(() => {
        client.write('modal_form_response', { form_id: p.form_id, has_response_data: true, data: '0' });
      }, 1000);
    }
  });
  client.on('text', (p) => checkAndNotify(p.message, 'ЧАТ'));
  client.on('boss_event', (p) => { if (p.title) checkAndNotify(p.title, 'БОССБАР')); });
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
