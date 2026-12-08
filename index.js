const http = require('http');
const bedrock = require('bedrock-protocol');

const BOT_TOKEN = (process.env.BOT_TOKEN || '').trim();
const CHAT_ID = (process.env.CHAT_ID || '').trim();
const SERVER_IP = 'play.Lontime.fun';
const SERVER_PORT = 19132;
const BOT_NICK = 'LontimeWatch1';
const EVENTS = ['дракон', 'киллер', 'древ', 'мистик', 'лихорадк', 'сундук', 'убийц', 'гринч', 'похитител'];
const TICK = String.fromCharCode(96);

let notificationsEnabled = true;
let lastUpdateId = 0;
let lastStatusMsgId = null;
let currentAnarchy = 1;
let pendingEvent = null;
let activeClient = null;
let reconnectTimer = null;
const scheduledAlerts = new Set();

const tgApi = (m) => 'https://' + 'api.telegram.org/bot' + BOT_TOKEN + '/' + m;

async function deleteTelegramMsg(chatId, messageId) {
  if (!BOT_TOKEN || !chatId || !messageId) return;
  try {
    await fetch(tgApi('deleteMessage'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ chat_id: chatId, message_id: messageId })
    });
  } catch (e) {}
}

async function sendTelegram(text, targetChatId = CHAT_ID, extra = {}) {
  if (!BOT_TOKEN || !targetChatId) return null;
  try {
    const res = await fetch(tgApi('sendMessage'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ chat_id: targetChatId, text, parse_mode: 'Markdown', ...extra })
    });
    const data = await res.json();
    return data.ok ? data.result.message_id : null;
  } catch (e) {
    console.log('Сбой Telegram:', e.message);
    return null;
  }
}

async function sendStatusUpdate(chatId, isEnabled) {
  if (lastStatusMsgId) {
    await deleteTelegramMsg(chatId, lastStatusMsgId);
  }
  const newId = await sendTelegram(getStatusCard(isEnabled), chatId, getMenuButtons());
  if (newId) lastStatusMsgId = newId;
}

async function notifyUser(text) {
  if (notificationsEnabled) await sendTelegram(text);
}

const getMainMenuText = () =>
  '⚙️ ───── ✦ ПАНЕЛЬ УПРАВЛЕНИЯ ✦\n\n📡 Сервер: *LonTime (Анархия #1)*\n📊 Статус: ' +
  (notificationsEnabled ? '🟢 *ВКЛЮЧЕНЫ*' : '🔴 *ВЫКЛЮЧЕНЫ*') +
  '\n────────────────────\nНажми на кнопку ниже, чтобы включить или выключить оповещения об ивентах:';

const getMenuButtons = () => ({
  reply_markup: {
    inline_keyboard: [[
      { text: '🔔 Включить', callback_data: 'notify_on' },
      { text: '🔕 Выключить', callback_data: 'notify_off' }
    ]]
  }
});

const getStatusCard = (on) => on
  ? '🔔 ───── ✦ СТАТУС ОБНОВЛЁН ✦\n\n✅ *УВЕДОМЛЕНИЯ ВКЛЮЧЕНЫ*\n────────────────────\nТеперь ты будешь получать все оповещения об ивентах на *1 Анархии*!'
  : '🔕 ───── ✦ СТАТУС ОБНОВЛЁН ✦\n\n⛔ *УВЕДОМЛЕНИЯ ВЫКЛЮЧЕНЫ*\n────────────────────\nОповещения поставлены на паузу. Нажми *«🔔 Включить»*, чтобы вернуть их.';

async function initTelegramPolling() {
  if (!BOT_TOKEN) return;
  try {
    const res = await fetch(tgApi('getUpdates') + '?offset=-1&limit=1');
    const data = await res.json();
    if (data.ok && data.result.length > 0) {
      lastUpdateId = data.result[0].update_id;
    }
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
          const chat = cb.message ? String(cb.message.chat.id) : CHAT_ID;
          if (cb.data === 'notify_on' || cb.data === 'notify_off') {
            notificationsEnabled = cb.data === 'notify_on';
            await fetch(tgApi('answerCallbackQuery'), {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ callback_query_id: cb.id, text: notificationsEnabled ? '🔔 Включено' : '🔕 Выключено' })
            }).catch(() => {});
            await sendStatusUpdate(chat, notificationsEnabled);
          }
          continue;
        }
        if (u.message && u.message.text) {
          const chat = String(u.message.chat.id);
          const cmd = u.message.text.trim().toLowerCase();
          if (cmd.startsWith('/start') || cmd.includes('меню')) {
            if (lastStatusMsgId) await deleteTelegramMsg(chat, lastStatusMsgId);
            const id = await sendTelegram(getMainMenuText(), chat, getMenuButtons());
            if (id) lastStatusMsgId = id;
          } else if (cmd.includes('/on') || cmd.includes('включить')) {
            notificationsEnabled = true;
            await sendStatusUpdate(chat, true);
          } else if (cmd.includes('/off') || cmd.includes('выключить')) {
            notificationsEnabled = false;
            await sendStatusUpdate(chat, false);
          }
        }
      }
    }
  } catch (e) { console.log('Ошибка опроса Telegram:', e.message); }
  setTimeout(pollTelegramUpdates, 1000);
} http.createServer((req, res) => { res.writeHead(200); res.end('Bot OK'); }).listen(process.env.PORT || 10000);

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
  notifyUser(formatActiveCard(ev.anarchy, ev.title, null));
}

function checkAndNotify(rawText, sourceLabel) {
  if (!rawText) return;
  const cleanMsg = rawText.replace(/§[0-9a-fk-or]/gi, '').trim();
  if (!cleanMsg || (sourceLabel === 'ЧАТ' && isPlayerChat(cleanMsg))) return;
  if (cleanMsg.includes('Подключаем к Анархия #1')) currentAnarchy = 1;

  console.log('[Анка ' + currentAnarchy + ' ' + sourceLabel + ']:', cleanMsg);
  const msgLower = cleanMsg.toLowerCase();

  if (pendingEvent && (msgLower.includes('координат') || /-?\d+\s*,\s*\d+\s*,\s*-?\d+/.test(cleanMsg))) {
    const coordMatch = cleanMsg.match(/-?\d+\s*,\s*\d+\s*,\s*-?\d+/);
    const coords = coordMatch ? coordMatch[0] : cleanMsg.replace(/координаты\s*:?\s*/i, '').trim();
    clearTimeout(pendingEvent.timer);
    const ev = pendingEvent;
    pendingEvent = null;
    notifyUser(formatActiveCard(ev.anarchy, ev.title, coords));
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
      notifyUser('🔔 ───── ✦ ВНИМАНИЕ ✦\n\n⏳ Через *' + delayInfo.label + '* появится\n' + icon + ' *' + shortTitle + '!*\n\n⚡ Готовьтесь к началу ивента!');

      const key = currentAnarchy + '_' + shortTitle + '_' + Math.round((Date.now() + delayInfo.ms) / 60000);
      if (delayInfo.ms > 5000 && delayInfo.ms <= 3600000 && !scheduledAlerts.has(key)) {
        scheduledAlerts.add(key);
        setTimeout(() => { scheduledAlerts.delete(key); notifyUser(formatActiveCard(currentAnarchy, shortTitle, null)); }, delayInfo.ms);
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
    if (++attempts <= 5) setTimeout(() => client.write('modal_form_response', { form_id: p.form_id, has_response_data: true, data: '0' }), 1000);
  });
  client.on('text', (p) => checkAndNotify(p.message, 'ЧАТ'));
  client.on('boss_event', (p) => { if (p.title) checkAndNotify(p.title, 'БОССБАР'); });
  client.on('kick', (r) => { console.log('Кик:', JSON.stringify(r)); scheduleRestart(); });
  client.on('error', (e) => { console.log('Ошибка:', e.message); scheduleRestart(); });
}

sendTelegram(getMainMenuText(), CHAT_ID, getMenuButtons()).then((id) => { if (id) lastStatusMsgId = id; });
initTelegramPolling();
setTimeout(startBot, 30000);

