const http = require('http');
const bedrock = require('bedrock-protocol');

const BOT_TOKEN = (process.env.BOT_TOKEN || '').trim();
const CHAT_ID = (process.env.CHAT_ID || '').trim();

const SERVER_IP = 'play.Lontime.fun';
const SERVER_PORT = 19132;
const BOT_NICK = 'LontimeWatch1';

const EVENTS = ['дракон', 'киллер', 'древ', 'мистик', 'лихорадк', 'сундук', 'убийц', 'гринч', 'похитител'];

let currentAnarchy = 1;
let pendingEvent = null;
let activeClient = null;
let reconnectTimer = null;
const scheduledAlerts = new Set();

async function sendTelegram(text) {
  if (!BOT_TOKEN || !CHAT_ID) return;
  const url = 'https://' + 'api.telegram.org/bot' + BOT_TOKEN + '/sendMessage';
  try {
    await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        chat_id: CHAT_ID,
        text: text,
        parse_mode: 'Markdown'
      })
    });
  } catch (e) {
    console.log('Сбой Telegram:', e.message);
  }
}

const port = process.env.PORT || 10000;
http.createServer((req, res) => {
  res.writeHead(200);
  res.end(`Bot is watching Anarchy ${currentAnarchy}`);
}).listen(port);

function isPlayerChat(cleanMsg) {
  if (cleanMsg.includes('→')) return true;
  if (/^[ⓁⒼ]\s*<>/.test(cleanMsg)) return true;
  if (/^\[(L|G|Л|Г)\]\s*<>/.test(cleanMsg)) return true;
  return false;
}

function getEventIcon(titleLower) {
  if (titleLower.includes('гринч') || titleLower.includes('похитител')) return '🎄';
  if (titleLower.includes('дракон')) return '🐉';
  if (titleLower.includes('древ')) return '🌳';
  if (titleLower.includes('сундук') || titleLower.includes('убийц') || titleLower.includes('киллер')) return '💀';
  if (titleLower.includes('лихорадк')) return '💰';
  if (titleLower.includes('мистик')) return '🔮';
  return '🔥';
}

function cleanEventTitle(rawMsg) {
  return rawMsg
    .replace(/✦\s*ивент\s*✦/gi, '')
    .replace(/[*_`]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .toUpperCase();
}

function formatActiveCard(anarchyNum, title, coords) {
  const icon = getEventIcon(title.toLowerCase());
  const coordLine = coords ? `\n\n📍 Координаты:\n\`${coords}\`\n` : '\n';
  return (
    `🔔 ───── ✦ ИВЕНТ НА ${anarchyNum} АНАРХИИ ✦\n\n` +
    `${icon} *${title}* ${icon}\n` +
    `────────────────────` +
    `${coordLine}\n` +
    `✨ ИВЕНТ АКТИВЕН!\n` +
    `────────────────────`
  );
}

function formatWarningCard(timeText, title) {
  const icon = getEventIcon(title.toLowerCase());
  return (
    `🔔 ───── ✦ ВНИМАНИЕ ✦\n\n` +
    `⏳ Через *${timeText}* появится\n` +
    `${icon} *${title}!*\n\n` +
    `⚡ Готовьтесь к началу ивента!`
  );
}

function extractDelayMs(msgLower) {
  const minMatch = msgLower.match(/(\d+)\s*(?:мин|мин\.|минут|минуты|m\b)/);
  if (minMatch) return { ms: parseInt(minMatch[1], 10) * 60 * 1000, label: minMatch[0] };

  const secMatch = msgLower.match(/(\d+)\s*(?:сек|сек\.|секунд|секунды|s\b)/);
  if (secMatch) return { ms: parseInt(secMatch[1], 10) * 1000, label: secMatch[0] };

  const clockMatch = msgLower.match(/\b(\d{1,2}):(\d{2})\b/);
  if (clockMatch) {
    const mins = parseInt(clockMatch[1], 10);
    const secs = parseInt(clockMatch[2], 10);
    if (mins <= 60 && secs < 60) return { ms: (mins * 60 + secs) * 1000, label: clockMatch[0] };
  }

  return null;
}

function scheduleEventStartTimer(title, anarchyNum, delayMs) {
  if (delayMs <= 5000 || delayMs > 60 * 60 * 1000) return;

  const approxTargetMinute = Math.round((Date.now() + delayMs) / 60000);
  const alertKey = `${anarchyNum}_${title}_${approxTargetMinute}`;
  if (scheduledAlerts.has(alertKey)) return;

  scheduledAlerts.add(alertKey);
  setTimeout(() => {
    scheduledAlerts.delete(alertKey);
    sendTelegram(formatActiveCard(anarchyNum, title, null));
  }, delayMs);
}

function flushPendingEvent() {
  if (!pendingEvent) return;
  const ev = pendingEvent;
  pendingEvent = null;
  sendTelegram(formatActiveCard(ev.anarchy, ev.title, null));
}

function checkAndNotify(rawText, sourceLabel) {
  if (!rawText) return;
  const cleanMsg = rawText.replace(/§[0-9a-fk-or]/gi, '').trim();
  if (!cleanMsg) return;

  if (sourceLabel === 'ЧАТ' && isPlayerChat(cleanMsg)) {
    return;
  }

  if (cleanMsg.includes('Подключаем к Анархия #1')) {
    currentAnarchy = 1;
  }

  console.log(`[Анка ${currentAnarchy} ${sourceLabel}]:`, cleanMsg);
  const msgLower = cleanMsg.toLowerCase();

  // Если сразу после названия ивента пришли координаты — объединяем в одну карточку
  if (pendingEvent && (msgLower.includes('координат') || /-?\d+\s*,\s*\d+\s*,\s*-?\d+/.test(cleanMsg))) {
    const coordMatch = cleanMsg.match(/-?\d+\s*,\s*\d+\s*,\s*-?\d+/);
    const coords = coordMatch ? coordMatch[0] : cleanMsg.replace(/координаты\s*:?\s*/i, '').trim();
    clearTimeout(pendingEvent.timer);
    const ev = pendingEvent;
    pendingEvent = null;
    sendTelegram(formatActiveCard(ev.anarchy, ev.title, coords));
    return;
  }

  const isNewEventBanner = msgLower.includes('✦ ивент ✦') || (msgLower.includes('ивент') && !msgLower.includes('активные ивенты') && !msgLower.includes('активных ивентов') && !msgLower.includes('готовьтесь') && !msgLower.includes('добычу'));
  const foundKeyword = EVENTS.find(word => msgLower.includes(word));

  if (foundKeyword || isNewEventBanner) {
    const delayInfo = extractDelayMs(msgLower);

    // Если это предупреждение о скором начале (например, "Через 3 минуты...")
    if (delayInfo && (msgLower.includes('через') || msgLower.includes('появится') || msgLower.includes('начн'))) {
      let shortTitle = foundKeyword ? foundKeyword.toUpperCase() : 'ИВЕНТ';
      if (msgLower.includes('гринч') || msgLower.includes('похитител')) shortTitle = 'ПОХИТИТЕЛЬ ГРИНЧ';
      else if (msgLower.includes('дракон')) shortTitle = 'ДЫХАНИЕ ДРАКОНА';
      else if (msgLower.includes('древ')) shortTitle = 'ДРЕВО ТЬМЫ';
      else if (msgLower.includes('сундук') || msgLower.includes('убийц')) shortTitle = 'СУНДУК УБИЙЦЫ';
      else if (msgLower.includes('лихорадк')) shortTitle = 'ЗОЛОТАЯ ЛИХОРАДКА';

      sendTelegram(formatWarningCard(delayInfo.label, shortTitle));
      scheduleEventStartTimer(shortTitle, currentAnarchy, delayInfo.ms);
      return;
    }

    // Если это объявление об активном ивенте — ждём 2.5 сек строчку с координатами
    if (pendingEvent) {
      clearTimeout(pendingEvent.timer);
      flushPendingEvent();
    }

    const title = cleanEventTitle(cleanMsg) || (foundKeyword ? foundKeyword.toUpperCase() : 'ИВЕНТ');
    pendingEvent = {
      anarchy: currentAnarchy,
      title: title,
      timer: setTimeout(flushPendingEvent, 2500)
    };
  }
}

function scheduleRestart() {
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
  console.log(`Подключаюсь к ${SERVER_IP}:${SERVER_PORT}...`);

  const client = bedrock.createClient({
    host: SERVER_IP,
    port: SERVER_PORT,
    username: BOT_NICK,
    offline: true
  });

  activeClient = client;
  let attempts = 0;

  client.on('spawn', () => {
    console.log('Бот зашёл на сервер!');
  });

  client.on('modal_form_request', (packet) => {
    attempts++;
    if (attempts > 5) return;
    setTimeout(() => {
      client.write('modal_form_response', {
        form_id: packet.form_id,
        has_response_data: true,
        data: '0'
      });
    }, 1000);
  });

  client.on('text', (packet) => {
    checkAndNotify(packet.message, 'ЧАТ');
  });

  client.on('boss_event', (packet) => {
    if (packet.title) {
      checkAndNotify(packet.title, 'БОССБАР');
    }
  });

  client.on('kick', (reason) => {
    console.log('Кик:', JSON.stringify(reason));
    scheduleRestart();
  });

  client.on('error', (err) => {
    console.log('Ошибка:', err.message);
    scheduleRestart();
  });
}

sendTelegram('✅ Бот обновлён (тихий режим без `/event list` + новое оформление карточек)!');
setTimeout(startBot, 30000);
