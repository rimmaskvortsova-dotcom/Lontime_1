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
const DAY_PRICE = 500000;
const TRIAL_DAYS = 3;
const PAY_FORWARD_NICK = 'Mayncraft12592';

let botPaused = false;
let adminAction = null;
const adConfig = { enabled: false, text: 'Лучший бот мониторинга ивентов Lontime!' };

const scheduledAlerts = new Set();
const recentAnnounces = new Map();
const users = new Map();
const pendingLinks = new Map();
const promoCodes = new Map();

const anarchyStats = {
  '1': { name: 'Анархия #1', online: null, max: 110 },
  '2': { name: 'Анархия #2', online: null, max: 110 }
};

let totalServerOnline = null;

function isAdmin(id) { return ADMIN_IDS.has(String(id)); }

function hasBotAccess(chatId) {
  if (isAdmin(chatId)) return true;
  if (botPaused) return false;
  const u = ensureUser(chatId);
  if (u.banned) return false;
  return u.subUntil && u.subUntil > Date.now();
}

function getDayPrice(u) {
  const disc = u && u.activeDiscount ? u.activeDiscount : 0;
  return Math.max(1, Math.round(DAY_PRICE * (100 - disc) / 100));
}

function ensureUser(chatId, from = {}) {
  const id = String(chatId);
  if (!users.has(id)) {
    users.set(id, {
      id,
      name: from.first_name || 'Игрок',
      username: from.username || null,
      notify: true,
      liveChat: false,
      banned: false,
      mcNick: null,
      statusMsgId: null,
      subUntil: Date.now() + TRIAL_DAYS * 24 * 60 * 60 * 1000,
      activeDiscount: 0,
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
  const subText = isAdmin(chatId)
    ? '👑 Безлимит (Администратор)'
    : (hasBotAccess(chatId)
      ? `✅ Активна до ${new Date(u.subUntil).toLocaleString('ru-RU', { timeZone: 'Europe/Moscow' })} МСК`
      : '❌ Истекла (нажмите «💳 Подписка»)');
  return `🤖 *Мониторинг ивентов Lontime*\n\n🌐 Локация: *Анархия #${currentAnarchy || '?'}*\n👤 Ник: *${u.mcNick || 'не привязан'}*\n💳 Подписка: *${subText}*`;
}

function getMenuButtons(chatId) {
  const u = ensureUser(chatId);
  const rows = [
    [{ text: u.notify ? '🔕 Выключить уведомления' : '🔔 Включить уведомления', callback_data: u.notify ? 'notify_off' : 'notify_on' }],
    [{ text: '📊 Онлайн серверов', callback_data: 'online_menu' }, { text: '🎯 Фильтр ивентов', callback_data: 'filter_menu' }],
    [{ text: '🔗 Привязка аккаунта', callback_data: 'link_menu' }, { text: '💳 Подписка', callback_data: 'sub_menu' }],
    [{ text: u.liveChat ? '📺 Трансляция чата: ВКЛ 🟢' : '📺 Трансляция чата: ВЫКЛ 🔴', callback_data: 'toggle_live_chat' }],
  ];
  if (isAdmin(chatId)) rows.push([{ text: '⚙️ Админ-панель', callback_data: 'admin_menu' }]);
  return { reply_markup: { inline_keyboard: rows } };
}

function getOnlineText() {
  const lines = Object.keys(anarchyStats).map(k => `• *${anarchyStats[k].name}*: ${anarchyStats[k].online}/${anarchyStats[k].max}`);
  return `📊 *Онлайн серверов Lontime*\n\n${lines.join('\n') || 'Нет данных'}`;
}

function getFilterButtons(chatId) {
  const u = ensureUser(chatId);
  const items = [
    ['grinch', '🎅 Похититель Гринч'],
    ['dragon', '🐉 Дракон'],
    ['tree', '🌳 Древо Тьмы'],
    ['chest', '💀 Сундуки'],
    ['gold', '💰 Золотая Лихорадка'],
    ['meteor', '☄️ Метеорит'],
    ['other', '✨ Прочие ивенты']
  ];
  const rows = items.map(([k, label]) => [
    { text: `${u.prefs[k] ? '✅' : '❌'} ${label}`, callback_data: `flt_${k}` }
  ]);
  rows.push([{ text: '🔙 В меню', callback_data: 'main_menu' }]);
  return { reply_markup: { inline_keyboard: rows } };
}


function getSubMenuText(chatId) {
  const u = ensureUser(chatId);
  const price = getDayPrice(u);
  const discLine = u.activeDiscount ? `\n🎟 Активная скидка: *${u.activeDiscount}%*` : '';
  return `💳 *Управление подпиской*\n\n🎁 Новым пользователям даётся *3 дня бесплатно*.\n💰 Текущая цена 1 дня: *$${price.toLocaleString('ru-RU')}*${discLine}\n\n*Как продлить:*\n1. Привяжите игровой ник в главном меню.\n2. Зайдите на *Анархию #1* и переведите сумму:\n\`/pay ${BOT_NICK} ${price}\`\n\nБот автоматически начислит дни сразу после перевода!`;
}

function getSubMenuButtons() {
  return {
    reply_markup: {
      inline_keyboard: [
        [{ text: 'ℹ️ Информация о подписке', callback_data: 'sub_info' }],
        [{ text: '🎟 Ввести промокод', callback_data: 'enter_promo' }],
        [{ text: '🔙 Назад в меню', callback_data: 'main_menu' }]
      ]
    }
  };
}


function getAdminMenuText() {
  return `⚙️ *Админ-панель*\n\n👥 Пользователей: *${users.size}*\n🚦 Статус для игроков: *${botPaused ? '⛔ ОСТАНОВЛЕН' : '✅ РАБОТАЕТ'}*\n📢 Автореклама (/ad каждые 10 мин): *${adConfig.enabled ? 'ВКЛ' : 'ВЫКЛ'}*\n📝 Текст рекламы: \`${adConfig.text || 'не задан'}\``;
}

function getAdminMenuButtons() {
  return {
    reply_markup: {
      inline_keyboard: [
        [{ text: botPaused ? '▶️ Запустить бота для всех' : '⛔ Остановить бота для всех', callback_data: 'adm_toggle_pause' }],        [{ text: '👥 Пользователи', callback_data: 'adm_users' }, { text: '🔨 Бан / Разбан', callback_data: 'adm_ban' }],

        [{ text: '🎁 Выдать подписку', callback_data: 'adm_give_sub' }, { text: '🎟 Создать промокод', callback_data: 'adm_make_promo' }],
        [{ text: adConfig.enabled ? '🔇 Выключить /ad' : '📢 Включить /ad', callback_data: 'adm_toggle_ad' }, { text: '✏️ Текст /ad', callback_data: 'adm_set_ad' }],
        [{ text: '🔙 Назад в меню', callback_data: 'main_menu' }]
      ]
    }
  };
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
  while (true) {
    try {
      const res = await fetch(`${tgApi('getUpdates')}?offset=${lastUpdateId + 1}&timeout=25`);
      const data = await res.json();
      if (!data.ok || !Array.isArray(data.result)) { await new Promise(r => setTimeout(r, 2000)); continue; }

      for (const u of data.result) {
        lastUpdateId = u.update_id;

        if (u.callback_query) {
          const cb = u.callback_query;
          const chat = String(cb.message.chat.id);
          const user = ensureUser(chat, cb.from);
          const ans = (t, alert = false) => fetch(tgApi('answerCallbackQuery'), {
            method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ callback_query_id: cb.id, text: t, show_alert: alert })
          }).catch(() => {});

          if (!isAdmin(chat) && botPaused) {
            await ans('🛠 Бот временно остановлен на техработы.', true);
            continue;
          }

          if (cb.data === 'sub_menu') {
            await ans('');
            if (user.statusMsgId) await deleteTgMsg(chat, user.statusMsgId);
            const id = await sendTg(getSubMenuText(chat), chat, getSubMenuButtons());
            if (id) user.statusMsgId = id;
            continue;
          } else if (cb.data === 'sub_info') {
            await ans('');
            const expStr = isAdmin(chat)
              ? 'Безлимит (Администратор)'
              : (hasBotAccess(chat)
                ? `Активна до ${new Date(user.subUntil).toLocaleString('ru-RU', { timeZone: 'Europe/Moscow' })} (МСК)\n⏳ Осталось: ~${Math.max(1, Math.ceil((user.subUntil - Date.now()) / 3600000))} ч.`
                : 'Не активна (срок истёк)');
            const infoText = `ℹ️ *Информация о вашей подписке*\n\n👤 Игровой ник: *${user.mcNick || 'не привязан'}*\n💳 Статус: *${expStr}*\n🎟 Активная скидка: *${user.activeDiscount || 0}%*\n💰 Цена продления: *$${getDayPrice(user).toLocaleString('ru-RU')} / день*\n\n🎁 Новым пользователям предоставляется пробный период на *3 дня*.\n📌 Для оплаты привяжите ник и переведите нужную сумму на *Анархии #1*:\n\`/pay ${BOT_NICK} ${getDayPrice(user)}\``;
            if (user.statusMsgId) await deleteTgMsg(chat, user.statusMsgId);
            const id = await sendTg(infoText, chat, { reply_markup: { inline_keyboard: [[{ text: '🔙 К подписке', callback_data: 'sub_menu' }]] } });
            if (id) user.statusMsgId = id;
            continue;
          } else if (cb.data === 'enter_promo') {
            await ans('');
            user.awaitingPromo = true;
            await sendTg('🎟 Введите промокод на скидку ответным сообщением:', chat);
            continue;
          }

          if (!hasBotAccess(chat) && !['main_menu', 'link_menu', 'sub_menu', 'sub_info', 'enter_promo'].includes(cb.data)) {
            await ans('⏳ Ваша подписка истекла! Продлите её в разделе «💳 Подписка».', true);
            continue;
          }

          if (cb.data === 'main_menu') {
            await ans('');
            await sendStatusUpdate(chat, user.notify);
          } else if (cb.data === 'notify_on' || cb.data === 'notify_off') {
            user.notify = cb.data === 'notify_on';
            await ans(user.notify ? '🔔 Уведомления включены' : '🔕 Уведомления выключены');
            await sendStatusUpdate(chat, user.notify);
          } else if (cb.data === 'toggle_live_chat') {
            user.liveChat = !user.liveChat;
            await ans(user.liveChat ? '📺 Трансляция чата включена' : '📺 Трансляция чата выключена');
            await sendStatusUpdate(chat, user.notify);
          } else if (cb.data === 'online_menu') {
            await ans('');
            if (user.statusMsgId) await deleteTgMsg(chat, user.statusMsgId);
            const id = await sendTg(getOnlineText(), chat, { reply_markup: { inline_keyboard: [[{ text: '🔙 Назад', callback_data: 'main_menu' }]] } });
            if (id) user.statusMsgId = id;
          } else if (cb.data === 'filter_menu') {
            await ans('');
            if (user.statusMsgId) await deleteTgMsg(chat, user.statusMsgId);
            const id = await sendTg('🎯 *Настройка фильтра ивентов:*', chat, getFilterButtons(chat));
            if (id) user.statusMsgId = id;
          } else if (cb.data.startsWith('flt_')) {
            const k = cb.data.slice(4);
            user.prefs[k] = !user.prefs[k];
            await ans('Сохранено');
            if (user.statusMsgId) await deleteTgMsg(chat, user.statusMsgId);
            const id = await sendTg('🎯 *Настройка фильтра ивентов:*', chat, getFilterButtons(chat));
            if (id) user.statusMsgId = id;
          } else if (cb.data === 'link_menu') {
            await ans('');
            user.awaitingNick = true;
            await sendTg(`🔗 Текущий ник: *${user.mcNick || 'не привязан'}*\n\nОтправьте ваш игровой ник (3–16 символов):`, chat);
          } else if (cb.data === 'admin_menu' && isAdmin(chat)) {
            await ans('');
            if (user.statusMsgId) await deleteTgMsg(chat, user.statusMsgId);
            const id = await sendTg(getAdminMenuText(), chat, getAdminMenuButtons());
            if (id) user.statusMsgId = id;
          } else if (cb.data === 'adm_toggle_pause' && isAdmin(chat)) {
            botPaused = !botPaused;
            await ans(botPaused ? '⛔ Бот остановлен для игроков' : '✅ Бот запущен для игроков');
            if (user.statusMsgId) await deleteTgMsg(chat, user.statusMsgId);
            const id = await sendTg(getAdminMenuText(), chat, getAdminMenuButtons());
            if (id) user.statusMsgId = id;
          } else if (cb.data === 'adm_give_sub' && isAdmin(chat)) {
            await ans('');
            adminAction = 'give_sub';
            await sendTg('🎁 Отправьте через пробел: `ID_или_ник количество_дней`\nПример: `123456789 7`', chat);
          } else if (cb.data === 'adm_make_promo' && isAdmin(chat)) {
            await ans('');
            adminAction = 'make_promo';
            await sendTg('🎟 Отправьте через пробел: `КОД СКИДКА_% ЛИМИТ`\nПример: `SALE50 50 10`', chat);
          } else if (cb.data === 'adm_toggle_ad' && isAdmin(chat)) {
            adConfig.enabled = !adConfig.enabled;
            await ans(adConfig.enabled ? '📢 Автореклама включена' : '🔇 Автореклама выключена');
            if (user.statusMsgId) await deleteTgMsg(chat, user.statusMsgId);
            const id = await sendTg(getAdminMenuText(), chat, getAdminMenuButtons());
            if (id) user.statusMsgId = id;
          } else if (cb.data === 'adm_set_ad' && isAdmin(chat)) {
            await ans('');
            adminAction = 'set_ad';
            await sendTg('✏️ Отправьте текст рекламы для команды `/ad`:', chat);
          } else if (cb.data === 'adm_users' && isAdmin(chat)) {
            await ans('');
            const list = Array.from(users.values()).map((x, i) => {
              const st = x.banned ? '🚫 БАН' : (hasBotAccess(x.id) ? '✅' : '⏳');
              return `${i + 1}. ${st} *${x.name}* (\`${x.id}\`) — ник: *${x.mcNick || 'нет'}*`;
            });
            const msg = `👥 *Пользователи бота (${users.size}):*\n\n${list.join('\n') || 'Пока пусто'}`;
            if (user.statusMsgId) await deleteTgMsg(chat, user.statusMsgId);
            const id = await sendTg(msg, chat, { reply_markup: { inline_keyboard: [[{ text: '🔙 В админку', callback_data: 'admin_menu' }]] } });
            if (id) user.statusMsgId = id;
          } else if (cb.data === 'adm_ban' && isAdmin(chat)) {
            await ans('');
            adminAction = 'ban_user';
            await sendTg('🔨 Отправьте *ID пользователя* (или игровой ник), чтобы выдать или снять бан:', chat);
          }

          continue;
        }
        if (u.message && u.message.text) {
          const chat = String(u.message.chat.id);
          const txt = u.message.text.trim();
          const user = ensureUser(chat, u.message.from);

          if (!isAdmin(chat) && botPaused) {
            await sendTg('🛠 *Технические работы.*\nБот временно приостановлен администратором.', chat);
            continue;
          }

          if (isAdmin(chat) && adminAction) {
            const act = adminAction;
            adminAction = null;
            if (act === 'give_sub') {
              const [target, daysStr] = txt.split(/\s+/);
              const days = parseInt(daysStr, 10);
              let found = users.get(target);
              if (!found) {
                for (const item of users.values()) {
                  if (item.mcNick && item.mcNick.toLowerCase() === target.toLowerCase()) { found = item; break; }
                }
              }
              if (!found || !days || days < 1) {
                await sendTg('❌ Пользователь не найден или неверно указаны дни.', chat);
              } else {
                found.subUntil = Math.max(Date.now(), found.subUntil || 0) + days * 86400000;
                await sendTg(`✅ Выдана подписка на *${days} дн.* пользователю \`${found.id}\`.`, chat);
                await sendTg(`🎁 Администратор выдал вам бесплатную подписку на *${days} дн.*!`, found.id);
              }
              continue;
            }
            if (act === 'make_promo') {
              const [codeRaw, discStr, usesStr] = txt.split(/\s+/);
              const disc = parseInt(discStr, 10);
              const uses = parseInt(usesStr, 10) || 1;
              if (!codeRaw || !disc || disc < 1 || disc > 99) {
                await sendTg('❌ Неверный формат. Пример: `SALE50 50 10`', chat);
              } else {
                promoCodes.set(codeRaw.toUpperCase(), { discount: disc, usesLeft: uses });
                await sendTg(`✅ Промокод *${codeRaw.toUpperCase()}* на *${disc}%* (${uses} акт.) создан!`, chat);
              }
              continue;
            }
            if (act === 'set_ad') {
              adConfig.text = txt.replace(/^\/ad\s+/i, '');
              await sendTg(`✅ Текст авторекламы сохранён:\n\`/ad ${adConfig.text}\``, chat);
              continue;
            }            if (act === 'ban_user') {
              let targetUser = users.get(txt);
              if (!targetUser) {
                for (const item of users.values()) {
                  if (item.mcNick && item.mcNick.toLowerCase() === txt.toLowerCase()) { targetUser = item; break; }
                }
              }
              if (!targetUser) {
                await sendTg('❌ Пользователь с таким ID или ником не найден.', chat);
              } else if (isAdmin(targetUser.id)) {
                await sendTg('❌ Нельзя заблокировать администратора.', chat);
              } else {
                targetUser.banned = !targetUser.banned;
                await sendTg(targetUser.banned ? `🚫 Пользователь *${targetUser.name}* (\`${targetUser.id}\`) заблокирован.` : `✅ С пользователя *${targetUser.name}* (\`${targetUser.id}\`) снят бан.`, chat);
              }
              continue;
            }

          }

          if (user.awaitingPromo) {
            user.awaitingPromo = false;
            const p = promoCodes.get(txt.toUpperCase());
            if (!p || p.usesLeft <= 0) {
              await sendTg('❌ Промокод не найден или исчерпан.', chat);
            } else {
              p.usesLeft -= 1;
              user.activeDiscount = p.discount;
              await sendTg(`✅ Промокод активирован! Скидка: *${p.discount}%* (цена дня: *$${getDayPrice(user).toLocaleString('ru-RU')}*).`, chat);
            }
            continue;
          }

          if (user.awaitingNick) {
            user.awaitingNick = false;
            if (!/^[a-zA-Z0-9_]{3,16}$/.test(txt)) {
              await sendTg('❌ Неверный ник. Используйте 3–16 латинских букв, цифр или `_`.', chat);
            } else {
              const code = String(Math.floor(1000 + Math.random() * 9000));
              pendingLinks.set(chat, { nick: txt, code, expiresAt: Date.now() + 180000 });
              await sendTg(`🔗 Зайдите на *Анархию #1* с ника *${txt}* и напишите в чат код: \`${code}\` (3 мин).`, chat);
            }
            continue;
          }

          if (txt === '/start' || txt.startsWith('/start ')) {
            await sendStatusUpdate(chat, user.notify);
          }
        }
      }
    } catch (e) {
      await new Promise(r => setTimeout(r, 3000));
    }
  }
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
  const num = anarchyNum > 0 ? anarchyNum : 1;
  const loc = coords ? `\n📍 Координаты:\n\`${coords}\`\n` : '';
  return `🔔 ──── ✦ ИВЕНТ НА ${num} АНАРХИИ ✦ ────\n\n${icon} *${title.toUpperCase()}* ${icon}\n────────────────────\n${loc}\n✨ ИВЕНТ АКТИВЕН!`;
}

function formatEndedCard(anarchyNum, title) {
  const icon = getEventIcon(title.toLowerCase());
  const num = anarchyNum > 0 ? anarchyNum : 1;
  return `🏁 ──── ✦ ИВЕНТ ЗАВЕРШЁН ✦ ────\n\n${icon} *${title.toUpperCase()}* ${icon}\n────────────────────\n\n🌐 Анархия #${num}`;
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
        const icon = getEventIcon(lower);
    const shortName = normalizeEventTitle(cleanMsg).replace(/^Через\s+\d+\s+минут[уы]?\s+появится\s+/i, '').trim();
    const warnText = `🔔 ──── ✦ ВНИМАНИЕ ✦ ────\n\n${icon} Через *${delay.label}* появится\n💚 *${shortName.toUpperCase()}!*\n\n⚡ Готовьтесь к началу ивента!`;
    broadcastEvent(warnText, detectFilterKey(lower));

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
  const fullCmd = cmd.startsWith('/') ? cmd : '/' + cmd;
  console.log('[CMD ОТПРАВКА]:', fullCmd);
  try {
    activeClient.write('command_request', {
      command: fullCmd,
      origin: { type: 0, uuid: '', request_id: '' },
      internal: false,
      version: 66
    });
  } catch (e) {
    console.log('[CMD ERR]:', e.message);
  }
  return true;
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
          console.log('Отправлен выбор: Анархия #1');          if (!global.refunded500k) {
            global.refunded500k = true;
              if (!global.refunded500k) {
            global.refunded500k = true;
            setTimeout(() => sendMcCommand('/pay Mayncraft_12592 500000'), 10000);
            setTimeout(() => sendMcCommand('/pay Mayncraft12592 500000'), 12500);
          }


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
