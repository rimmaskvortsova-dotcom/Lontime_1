const http = require('http');
const bedrock = require('bedrock-protocol');

const PORT = process.env.PORT || 10000;
http.createServer((req, res) => { res.writeHead(200); res.end('OK'); }).listen(PORT, '0.0.0.0');

const BOT_TOKEN = (process.env.BOT_TOKEN || '9296557316:AAFQBYu8p9jidL55FpUjXaLtzjTyYGNz7kw').trim();
const CHAT_ID = String(process.env.CHAT_ID || '7144728489').trim();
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
  '1': { name: 'Анархия #1', online: null, max: 111 },
  '2': { name: 'Анархия #2', online: null, max: 111 }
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
      notify: true,      liveChat: false,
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
async function sendTgRaw(text, chatId) {
  if (!BOT_TOKEN) return null;
  try {
    const res = await fetch(tgApi('sendMessage'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ chat_id: chatId, text: text, disable_web_page_preview: true })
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
    [{ text: '🔗 Привязка аккаунта', callback_data: 'link_menu' }],
        [{ text: u.liveChat ? '📺 Трансляция чата: ВКЛ 🟢' : '📺 Трансляция чата: ВЫКЛ 🔴', callback_data: 'toggle_live_chat' }],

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
                 } else if (cb.data === 'toggle_live_chat') {
          user.liveChat = !user.liveChat;
          await ans(user.liveChat ? '📺 Трансляция чата включена' : '📺 Трансляция чата выключена');
          if (user.statusMsgId) await deleteTgMsg(chat, user.statusMsgId);
          const id = await sendTg(getMainMenuText(chat), chat, getMenuButtons(chat));
          if (id) user.statusMsgId = id;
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
          if (txt === '/start' || txt.startsWith('/start ')) {
            await sendStatusUpdate(chat, user.notify);
          }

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
  const clean = String(rawData).replace(/§[0-9a-fk-or]/gi, '');
  const totalMatch = clean.match(/Всего игроков:\s*(\d+)/i);
  if (totalMatch) totalServerOnline = parseInt(totalMatch[1], 10);

  const regex = /Анархия\s*#?(\d+)[^0-9/]{0,35}(\d+)\s*\/\s*(\d+)/gi;
  let m;
  while ((m = regex.exec(clean)) !== null) {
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
    if (currentAnarchy !== 1) continue;
    if (cleanMsg.includes(data.code) && cleanMsg.toLowerCase().includes(data.nick.toLowerCase())) {
      const u = ensureUser(chatId);
      u.mcNick = data.nick;
      pendingLinks.delete(chatId);
      sendTg(`✅ Игровой ник *${data.nick}* успешно привязан к твоему аккаунту!`, chatId);
    }
  }
}
function checkIncomingPayment(cleanMsg) {
  if (currentAnarchy !== 1) return;
  const m = cleanMsg.match(/^Игрок\s+([a-zA-Z0-9_]{3,16})\s+перев[её]л\s+вам\s+\$?([\d\s,.]+)/i);
  if (!m) return;
  const senderNick = m[1];
  const amount = parseInt(m[2].replace(/[^\d]/g, ''), 10);
  if (!amount || amount <= 0) return;

  if (senderNick.toLowerCase() !== PAY_FORWARD_NICK.toLowerCase()) {
    setTimeout(() => sendMcCommand(`/pay ${PAY_FORWARD_NICK} ${amount}`), 1500);
  }

  let buyer = null;
  for (const u of users.values()) {
    if (u.mcNick && u.mcNick.toLowerCase() === senderNick.toLowerCase()) { buyer = u; break; }
  }
  if (!buyer) {
    sendTg('💸 Перевод $' + amount + ' от ' + senderNick + ' (ник не привязан, переведено на ' + PAY_FORWARD_NICK + ').', CHAT_ID);
    return;
  }

  const pricePerDay = getDayPrice(buyer);
  const days = Math.floor(amount / pricePerDay);
  if (days < 1) {
    sendTg('⚠️ Вы перевели $' + amount + ', но 1 день стоит $' + pricePerDay + '.', buyer.id);
    return;
  }

  const now = Date.now();
  const base = (buyer.subUntil && buyer.subUntil > now) ? buyer.subUntil : now;
  buyer.subUntil = base + days * 24 * 60 * 60 * 1000;
  buyer.activeDiscount = 0;
  const expDate = new Date(buyer.subUntil).toLocaleString('ru-RU', { timeZone: 'Europe/Moscow' });
  sendTg('✅ *Оплата получена!*\n💰 Сумма: *$' + amount + '*\n⏳ Начислено: *' + days + ' дн.*\n📅 Активна до: *' + expDate + ' (МСК)*', buyer.id);
  sendTg('💰 *Новая оплата!*\n👤 *' + senderNick + '* (ID: ' + buyer.id + ')\n💵 *$' + amount + '* (+' + days + ' дн.) → *' + PAY_FORWARD_NICK + '*', CHAT_ID);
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
  if (t.includes('гринч') || t.includes('похитит')) return 'grinch';
  if (t.includes('дракон')) return 'dragon';
  if (t.includes('древ')) return 'tree';
  if (t.includes('сундук') || t.includes('мист')) return 'chest';
  if (t.includes('лихорадк')) return 'gold';
  if (t.includes('метеорит')) return 'meteor';
  return 'other';
}

function normalizeEventTitle(raw) {
  return raw.replace(/[!.:]+$/g, '').trim();
}

function formatActiveCard(anarchyNum, title, coords) {
  const icon = getEventIcon(title.toLowerCase());
  const anka = anarchyNum > 0 ? `Анархия #${anarchyNum}` : 'Сервер';
  const loc = coords ? `\n📍 Координаты: \`${coords}\`` : '';
  return `🔥 ━━━━━━━━━━ ✦ ИВЕНТ НАЧАЛСЯ ✦ ━━━━━━━━━━\n${icon} *${title}*\n🌐 ${anka}${loc}`;
}

function formatEndedCard(anarchyNum, title) {
  const anka = anarchyNum > 0 ? `Анархия #${anarchyNum}` : 'Сервер';
  return `🏁 ━━━━━━━━━━ ✦ ИВЕНТ ЗАВЕРШЁН ✦ ━━━━━━━━━━\n✖️ *${title}* (${anka})`;
}

function broadcastEvent(text, filterKey) {
  for (const [id, u] of users.entries()) {
    if (!hasBotAccess(id) || !u.notify) continue;
    if (filterKey && u.prefs && u.prefs[filterKey] === false) continue;
    sendTg(text, id);
  }
}

function triggerEventAnnounce(anarchyNum, title, coords) {
  const cleanTitle = normalizeEventTitle(title);
  const dedupKey = `${anarchyNum}_${cleanTitle.toLowerCase()}`;
  const now = Date.now();
  if (recentAnnounces.has(dedupKey) && now - recentAnnounces.get(dedupKey) < 120000) return;
  recentAnnounces.set(dedupKey, now);

  const fKey = detectFilterKey(cleanTitle.toLowerCase());
  broadcastEvent(formatActiveCard(anarchyNum, cleanTitle, coords), fKey);

  if (cleanTitle.toLowerCase().includes('древ')) {
    setTimeout(() => {
      broadcastEvent(formatEndedCard(anarchyNum, cleanTitle), fKey);
    }, 3 * 60 * 1000);
  }
}

function extractDelayMs(msgLower) {
  const minMatch = msgLower.match(/(\d+)\s*(?:мин|m\b)/);
  if (minMatch) return { ms: parseInt(minMatch[1], 10) * 60000, label: `${minMatch[1]} мин.` };
  const secMatch = msgLower.match(/(\d+)\s*(?:сек|s\b)/);
  if (secMatch) return { ms: parseInt(secMatch[1], 10) * 1000, label: `${secMatch[1]} сек.` };
  const clockMatch = msgLower.match(/\b(\d{1,2}):(\d{2})\b/);
  if (clockMatch) {
    const mins = parseInt(clockMatch[1], 10);
    const secs = parseInt(clockMatch[2], 10);
    return { ms: (mins * 60 + secs) * 1000, label: `${mins} мин. ${secs} сек.` };
  }
  return null;
}
function flushPendingEvent() {
  if (!pendingEvent) return;
  const ev = pendingEvent;
  pendingEvent = null;
  if (ev.timer) clearTimeout(ev.timer);
  triggerEventAnnounce(ev.anarchy, ev.title, ev.coords);
}

function checkAndNotify(rawMsg) {
  const cleanMsg = rawMsg.replace(/§[0-9a-fk-or]/gi, '').trim();
  if (!cleanMsg) return;

  checkIncomingVerification(cleanMsg);  checkIncomingPayment(cleanMsg);

  const ankaMatch = cleanMsg.match(/(?:анархия|anarchy)\s*#?\s*(\d+)/i);
  if (ankaMatch) currentAnarchy = parseInt(ankaMatch[1], 10);

  if (isPlayerChat(cleanMsg)) return;

  const lower = cleanMsg.toLowerCase();

  if (lower.includes('перезагруз') || lower.includes('рестарт')) {
    if (Date.now() - lastRestartAlertTime > 60000) {
      lastRestartAlertTime = Date.now();
      broadcastEvent(`⚠️ *Внимание:* скоро перезагрузка Анархии #${currentAnarchy || '?'}`, null);
    }
    return;
  }

  const coordMatch = cleanMsg.match(/(-?\d{2,5})\s*[,;\s]\s*(-?\d{1,3})\s*[,;\s]\s*(-?\d{2,5})/);
  const coords = coordMatch ? `${coordMatch[1]} ${coordMatch[2]} ${coordMatch[3]}` : null;

  if (coords && pendingEvent && !pendingEvent.coords) {
    pendingEvent.coords = coords;
    flushPendingEvent();
    return;
  }

  const matchedKey = EVENTS.find(k => lower.includes(k));
  if (!matchedKey) return;

  const isEnded = lower.includes('заверш') || lower.includes('оконч') || lower.includes('убит') || lower.includes('исчез');
  if (isEnded) {
    broadcastEvent(formatEndedCard(currentAnarchy, cleanMsg), detectFilterKey(lower));
    return;
  }

  const delay = extractDelayMs(lower);
  if (delay && delay.ms > 0) {
    const alertId = `${currentAnarchy}_${matchedKey}_${delay.label}`;
    if (scheduledAlerts.has(alertId)) return;
    scheduledAlerts.add(alertId);
    setTimeout(() => scheduledAlerts.delete(alertId), 180000);
    broadcastEvent(`⏳ *Скоро ивент* (через ${delay.label})\n🌐 Анархия #${currentAnarchy || '?'}\n📢 ${cleanMsg}`, detectFilterKey(lower));
    return;
  }

  if (coords) {
    if (pendingEvent) flushPendingEvent();
    triggerEventAnnounce(currentAnarchy, cleanMsg, coords);
  } else {
    if (pendingEvent) flushPendingEvent();
    pendingEvent = {
      anarchy: currentAnarchy,
      title: cleanMsg,
      coords: null,
      timer: setTimeout(flushPendingEvent, 2500)
    };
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
function sendMcCommand(cmd) {
  if (!activeClient || currentAnarchy !== 1) return false;
  try {
    activeClient.write('command_request', {
      command: cmd.startsWith('/') ? cmd : '/' + cmd,
      origin: { type: 0, uuid: '', request_id: '' },
      internal: false,
      version: 66
    });
    return true;
  } catch (e) { return false; }
}

setInterval(() => {
  if (botPaused || !adConfig.enabled || !adConfig.text) return;
  sendMcCommand('/ad ' + adConfig.text);
}, 10 * 60 * 1000);

function startBot() {
  if (activeClient) return;
  console.log('Подключаюсь к ' + SERVER_IP + ':' + SERVER_PORT + '...');
    const client = bedrock.createClient({ host: SERVER_IP, port: SERVER_PORT, username: BOT_NICK, offline: true, connectTimeout: 25000 });
  activeClient = client;

  const hangTimer = setTimeout(() => {
    if (currentAnarchy === 0) {
      console.log('Таймаут входа в хаб, перезапуск...');
      scheduleRestart();
    }
  }, 30000);
  client.once('spawn', () => clearTimeout(hangTimer));

  client.on('spawn', () => console.log('Бот зашёл на сервер!'));

  client.on('modal_form_request', (p) => {
    console.log('ФОРМА:', p.data);
    parseAnarchyOnlineFromForm(p.data);
    const dataStr = String(p.data || '');
    if (dataStr.includes('ВЫБОР СЕРВЕРА') || dataStr.includes('Анархия #1')) {
      setTimeout(() => {
        try {
          client.write('modal_form_response', {
            form_id: p.form_id,
            has_response_data: true,
            data: '0\n',
            has_cancel_reason: false
          });
          currentAnarchy = 1;
          console.log('Отправлен выбор: Анархия #1');
        } catch (err) {
          console.log('Ошибка ответа на форму:', err.message);
        }
      }, 1200);
    }
  });

  client.on('text', (p) => {
    if (!p || !p.message) return;
    const raw = String(p.message);
    const cleanExact = raw.replace(/§[0-9a-fk-or]/gi, '');
    if (!cleanExact.trim()) return;

    console.log(`[ЧАТ АНК-${currentAnarchy}]:`, cleanExact);
    checkAndNotify(raw);

    for (const [id, u] of users.entries()) {
          if (!hasBotAccess(id) || !u.liveChat) continue;
      sendTgRaw(cleanExact, id);
    }
  });


  client.on('kick', (r) => { console.log('Кик:', JSON.stringify(r)); scheduleRestart(); });
  client.on('error', (e) => { console.log('Ошибка:', e.message); scheduleRestart(); });  client.on('close', () => { console.log('Соединение закрыто'); scheduleRestart(); });

}
process.on('uncaughtException', (err) => {
  console.log('Глобальная ошибка:', err.message);
  scheduleRestart();
});


refreshServerPing();
setInterval(refreshServerPing, 60000);

sendTg(getMainMenuText(CHAT_ID), CHAT_ID, getMenuButtons(CHAT_ID)).then((id) => {
  if (id && users.has(CHAT_ID)) users.get(CHAT_ID).statusMsgId = id;
});
initTelegramPolling();
setTimeout(startBot, 30000);
