const http = require('http');
const bedrock = require('bedrock-protocol');

const BOT_TOKEN = (process.env.BOT_TOKEN || '').trim();
const CHAT_ID = (process.env.CHAT_ID || '').trim();
const SERVER_IP = 'play.Lontime.fun';
const SERVER_PORT = 19132;
const BOT_NICK = 'LontimeWatch1';
const EVENTS = ['дракон', 'киллер', 'древ', 'мистик', 'лихорадк', 'сундук', 'убийц', 'гринч', 'похитител'];
const TICK = String.fromCharCode(96);

const EVENT_FILTERS = [
  { key: 'tree', label: '🌳 Древо тьмы', words: ['древ'] },
  { key: 'grinch', label: '🎄 Похититель Гринч', words: ['гринч', 'похитител'] },
  { key: 'dragon', label: '🐉 Дыхание дракона', words: ['дракон'] },
  { key: 'killer', label: '💀 Сундук убийцы / Киллер', words: ['сундук', 'убийц', 'киллер'] },
  { key: 'gold', label: '💰 Золотая лихорадка', words: ['лихорадк'] },
  { key: 'mystic', label: '🔮 Мистический сундук', words: ['мистик'] }
];

const anarchyStats = {
  1: { name: 'Анархия #1', online: null, max: 100 },
  2: { name: 'Анархия #2', online: null, max: 100 },
  3: { name: 'Анархия #3', online: null, max: 100 }
};
let totalServerOnline = { online: null, max: null, updatedAt: null };

let lastUpdateId = 0;
let currentAnarchy = 1;
let pendingEvent = null;
let activeClient = null;
let reconnectTimer = null;
let adminAction = null;
let lastRestartAlertTime = 0;
const scheduledAlerts = new Set();

const defaultPrefs = () => ({ tree: true, grinch: true, dragon: true, killer: true, gold: true, mystic: true });
const users = new Map();
if (CHAT_ID) {
  users.set(CHAT_ID, { name: 'Владелец', username: '', enabled: true, banned: false, statusMsgId: null, prefs: defaultPrefs() });
}

const isAdmin = (id) => String(id) === CHAT_ID;
const tgApi = (m) => 'https://' + 'api.telegram.org/bot' + BOT_TOKEN + '/' + m;

function ensureUser(chatId, fromObj) {
  const id = String(chatId);
  if (!users.has(id)) {
    const name = fromObj ? [fromObj.first_name, fromObj.last_name].filter(Boolean).join(' ') : 'Игрок';
    const username = fromObj && fromObj.username ? '@' + fromObj.username : '';
    users.set(id, { name: name || 'Игрок', username, enabled: true, banned: false, statusMsgId: null, prefs: defaultPrefs() });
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
  const rows = [
    [
      { text: '🔔 Включить', callback_data: 'notify_on' },
      { text: '🔕 Выключить', callback_data: 'notify_off' }
    ],
    [
      { text: '🎯 Выбор ивентов', callback_data: 'filter_menu' },
      { text: '📊 Онлайн', callback_data: 'online_menu' }
    ]
  ];
  if (isAdmin(chatId)) rows.push([{ text: '👑 Админ-панель', callback_data: 'admin_panel' }]);
  return { reply_markup: { inline_keyboard: rows } };
}

function getMainMenuText(chatId) {
  const u = ensureUser(chatId);
  const badge = u.enabled ? '🟢 *ВКЛЮЧЕНЫ*' : '🔴 *ВЫКЛЮЧЕНЫ*';
  return '⚙️ ───── ✦ ПАНЕЛЬ УПРАВЛЕНИЯ ✦\n\n📡 Сервер: *LonTime (Анархия #' + currentAnarchy + ')*\n📊 Статус: ' + badge + '\n────────────────────\nВыбери действие кнопкой ниже:';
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
  let listText = '';
  const keyboard = [];
  let idx = 1;
  for (const [id, u] of users.entries()) {
    if (isAdmin(id)) continue;
    const state = u.banned ? '🚫 ЗАБАНЕН' : '✅ АКТИВЕН';
    const tag = u.username ? ' (' + u.username + ')' : '';
    listText += idx + '. *' + u.name.replace(/[*_`]/g, '') + '*' + tag + '\n   ID: ' + TICK + id + TICK + ' — ' + state + '\n';
    keyboard.push([{ text: (u.banned ? '✅ Разбанить: ' : '🚫 Забанить: ') + u.name.slice(0, 18), callback_data: 'toggle_ban_' + id }]);
    idx++;
  }
  if (!listText) listText = '_Пока нет других пользователей._\n';
  keyboard.push([{ text: '📢 Сделать рассылку', callback_data: 'admin_broadcast' }]);
  keyboard.push([{ text: '🔨 Бан / Разбан по ID', callback_data: 'ban_by_id' }]);
  keyboard.push([{ text: '🔙 Назад в меню', callback_data: 'back_main' }]);
  return {
    text: '👑 ───── ✦ АДМИН-ПАНЕЛЬ ✦\n\n👥 *Пользователи бота (' + users.size + '):*\n────────────────────\n' + listText + '────────────────────\nУправляй доступом или отправь объявление всем:',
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
            const p = getAdminPanelData();
            const id = await sendTg(p.text, chat, p.extra);
            if (id) user.statusMsgId = id;
          } else if (cb.data === 'ban_by_id' && isAdmin(chat)) {
            adminAction = 'ban_id';
            await ans('Введи ID');
            await sendTg('✍️ Отправь числовой *ID пользователя* в чат, чтобы забанить или разбанить его:', chat);
          } else if (cb.data === 'back_main') {
            adminAction = null;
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

function getEventIcon(t) {
  if (t.includes('гринч') || t.includes('похитител')) return '🎄';
  if (t.includes('дракон')) return '🐉';
  if (t.includes('древ')) return '🌳';
  if (t.includes('сундук') || t.includes('убийц') || t.includes('киллер')) return '💀';
  if (t.includes('лихорадк')) return '💰';
  if (t.includes('мистик')) return '🔮';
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
  if (!cleanMsg || (sourceLabel === 'ЧАТ' && isPlayerChat(cleanMsg))) return;
  if (cleanMsg.includes('Подключаем к Анархия #1')) currentAnarchy = 1;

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
    if (++attempts <= 5) setTimeout(() => client.write('modal_form_response', { form_id: p.form_id, has_response_data: true, data: '0' }), 1000);
  });
  client.on('text', (p) => checkAndNotify(p.message, 'ЧАТ'));
  client.on('boss_event', (p) => { if (p.title) checkAndNotify(p.title, 'БОССБАР'); });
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
