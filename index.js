const fs = require('fs');
const path = require('path');

function patchAllModules(dir) {
  if (!fs.existsSync(dir)) return;
  for (const entry of fs.readdirSync(dir)) {
    const fullPath = path.join(dir, entry);
    let stat;
    try { stat = fs.statSync(fullPath); } catch (e) { continue; }
    if (stat.isDirectory()) {
      patchAllModules(fullPath);
    } else if (entry.endsWith('.js')) {
      let content = fs.readFileSync(fullPath, 'utf8');
      if (content.includes('DeviceOS')) {
        const updated = content
          .replace(/(DeviceOS\s*:\s*)7\b/g, '$11')
          .replace(/(DeviceOS\s*\|\|\s*)7\b/g, '$11')
          .replace(/(CurrentInputMode\s*:\s*)1\b/g, '$12')
          .replace(/(CurrentInputMode\s*\|\|\s*)1\b/g, '$12')
          .replace(/(DefaultInputMode\s*:\s*)1\b/g, '$12')
          .replace(/(DefaultInputMode\s*\|\|\s*)1\b/g, '$12');
        if (updated !== content) {
          fs.writeFileSync(fullPath, updated, 'utf8');
        }
      }
    }
  }
}
patchAllModules(path.join(__dirname, 'node_modules', 'bedrock-protocol'));

const http = require('http');
const bedrock = require('bedrock-protocol');

const BOT_TOKEN = (process.env.BOT_TOKEN || '').trim();
const CHAT_ID = (process.env.CHAT_ID || '').trim();

const SERVER_IP = 'play.Lontime.fun';
const SERVER_PORT = 19132;
const MS_EMAIL = 'lontime_bot_watch@outlook.com';

const EVENTS = ['дракон', 'киллер', 'древ', 'мистик', 'лихорадк', 'сундук', 'убийц', 'гринч', 'похитител'];
const SWITCH_MINUTES = 2;
const DEDUP_MINUTES = 20;

let currentAnarchy = 1;
let lastEventTimestamp = 0;
let activeClient = null;
let reconnectTimer = null;
const sentEventHistory = new Map();
const scheduledAlerts = new Set();

async function sendTelegram(text) {
  if (!BOT_TOKEN || !CHAT_ID) return;
  const url = 'https://' + 'api.telegram.org/bot' + BOT_TOKEN + '/sendMessage';
  try {
    await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ chat_id: CHAT_ID, text })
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

function sendCommand(client, cmd) {
  try {
    client.queue('command_request', {
      command: cmd,
      origin: {
        type: 'player',
        uuid: '00000000-0000-0000-0000-000000000000',
        request_id: '',
        player_entity_id: client.entityId || 0n
      },
      internal: false,
      version: '1.26.60'
    });
  } catch (e) {
    console.log('Ошибка команды:', e.message);
  }
}

function isPlayerChat(cleanMsg) {
  if (cleanMsg.includes('→')) return true;
  if (/^[ⓁⒼ]\s*<>/.test(cleanMsg)) return true;
  if (/^\[(L|G|Л|Г)\]\s*<>/.test(cleanMsg)) return true;
  return false;
}

function isRecentlySent(anarchyNum, cleanMsg) {
  const now = Date.now();
  const ttlMs = DEDUP_MINUTES * 60 * 1000;

  for (const [key, timestamp] of sentEventHistory.entries()) {
    if (now - timestamp > ttlMs) {
      sentEventHistory.delete(key);
    }
  }

  const msgKey = `${anarchyNum}_${cleanMsg}`;
  if (sentEventHistory.has(msgKey)) {
    return true;
  }

  sentEventHistory.set(msgKey, now);
  return false;
}

function extractDelayMs(msgLower) {
  const minMatch = msgLower.match(/(\d+)\s*(?:мин|мин\.|минут|минуты|m\b)/);
  if (minMatch) return parseInt(minMatch[1], 10) * 60 * 1000;

  const secMatch = msgLower.match(/(\d+)\s*(?:сек|сек\.|секунд|секунды|s\b)/);
  if (secMatch) return parseInt(secMatch[1], 10) * 1000;

  const clockMatch = msgLower.match(/\b(\d{1,2}):(\d{2})\b/);
  if (clockMatch) {
    const mins = parseInt(clockMatch[1], 10);
    const secs = parseInt(clockMatch[2], 10);
    if (mins <= 60 && secs < 60) return (mins * 60 + secs) * 1000;
  }

  return 0;
}

function scheduleEventStartTimer(eventName, anarchyNum, delayMs) {
  if (delayMs <= 5000 || delayMs > 60 * 60 * 1000) return;

  const approxTargetMinute = Math.round((Date.now() + delayMs) / 60000);
  const alertKey = `${anarchyNum}_${eventName}_${approxTargetMinute}`;
  if (scheduledAlerts.has(alertKey)) return;

  scheduledAlerts.add(alertKey);
  const minsLeft = Math.round(delayMs / 60000);
  console.log(`Таймер поставлен: ${eventName} на ${anarchyNum} Анархии через ~${minsLeft} мин.`);

  setTimeout(() => {
    scheduledAlerts.delete(alertKey);
    sendTelegram(`⏰ Начался ивент «${eventName.toUpperCase()}» на ${anarchyNum} Анархии!`);
  }, delayMs);
}

function checkAndNotify(rawText, sourceLabel, client) {
  if (!rawText) return;
  const cleanMsg = rawText.replace(/§[0-9a-fk-or]/gi, '').trim();
  if (!cleanMsg) return;

  if (sourceLabel === 'ЧАТ' && isPlayerChat(cleanMsg)) {
    return;
  }

  if (!cleanMsg.includes('kicked') && !cleanMsg.includes('только для')) {
    if (cleanMsg.includes('Подключаем к Анархия #1')) {
      currentAnarchy = 1;
      setTimeout(() => sendCommand(client, '/event list'), 3000);
    } else if (cleanMsg.includes('Подключаем к Анархия #2')) {
      currentAnarchy = 2;
      setTimeout(() => sendCommand(client, '/event list'), 3000);
    } else if (cleanMsg.includes('Анархия #1')) {
      currentAnarchy = 1;
    } else if (cleanMsg.includes('Анархия #2')) {
      currentAnarchy = 2;
    }
  }

  console.log(`[Анка ${currentAnarchy} ${sourceLabel}]:`, cleanMsg);

  const msgLower = cleanMsg.toLowerCase();
  const isNewEventBanner = msgLower.includes('✦ ивент ✦') || (msgLower.includes('ивент') && !msgLower.includes('активные ивенты') && !msgLower.includes('активных ивентов'));
  const foundEvent = EVENTS.find(word => msgLower.includes(word)) || (isNewEventBanner ? 'ивент' : null);
  const isCoordAfterEvent = msgLower.includes('координат') && (Date.now() - lastEventTimestamp < 15000);

  if (foundEvent || isCoordAfterEvent) {
    if (foundEvent) lastEventTimestamp = Date.now();

    if (isRecentlySent(currentAnarchy, cleanMsg)) {
      console.log(`Дубль ивента пропущен (уже отправлялось): ${cleanMsg}`);
      return;
    }

    sendTelegram(`🔔 Ивент на ${currentAnarchy} Анархии!\n\n${cleanMsg}`);

    if (foundEvent) {
      const delayMs = extractDelayMs(msgLower);
      if (delayMs > 0) {
        scheduleEventStartTimer(foundEvent, currentAnarchy, delayMs);
      }
    }
  }
}

function scheduleRestart(switchInterval) {
  if (switchInterval) clearInterval(switchInterval);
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
  console.log(`Подключаюсь к ${SERVER_IP}:${SERVER_PORT} через аккаунт Microsoft...`);

  const client = bedrock.createClient({
    host: SERVER_IP,
    port: SERVER_PORT,
    username: MS_EMAIL,
    offline: false,
    profilesFolder: './auth_cache',
    skinData: {
      DeviceOS: 1,
      DeviceModel: 'Samsung SM-S911B',
      CurrentInputMode: 2,
      DefaultInputMode: 2,
      UIProfile: 1
    },
    onMsaCode: (data) => {
      console.log('Код входа Microsoft:', data);
      sendTelegram(
        `🔑 Код входа Microsoft:\n` +
        `1. Ссылка: ${data.verification_uri}\n` +
        `2. Код: ${data.user_code}`
      );
    }
  });

  activeClient = client;
  let attempts = 0;
  let switchInterval = null;

  client.on('spawn', () => {
    console.log('Бот зашёл на сервер!');

    if (!switchInterval) {
      switchInterval = setInterval(() => {
        const nextAnarchy = currentAnarchy === 1 ? 2 : 1;
        const targetCmd = `/server anarchy${nextAnarchy}`;
        console.log(`Переключаюсь с ${currentAnarchy} на ${nextAnarchy} Анархию: ${targetCmd}`);
        sendCommand(client, targetCmd);
      }, SWITCH_MINUTES * 60 * 1000);
    }
  });

  // Подтверждение спавна и смены измерения при переходе между Анархиями
  client.on('respawn', (packet) => {
    console.log('Пакет respawn при переходе, state:', packet.state);
    if (packet.state === 1) {
      try {
        client.write('respawn', {
          position: packet.position,
          state: 2,
          runtime_entity_id: client.entityId
        });
      } catch (e) {}
    }
  });

  client.on('change_dimension', () => {
    console.log('Смена измерения при переходе между серверами...');
    try {
      client.write('player_action', {
        runtime_entity_id: client.entityId,
        action: 'dimension_change_ack',
        position: { x: 0, y: 0, z: 0 },
        result_position: { x: 0, y: 0, z: 0 },
        face: 0
      });
    } catch (e) {}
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
    checkAndNotify(packet.message, 'ЧАТ', client);
  });

  client.on('boss_event', (packet) => {
    if (packet.title) {
      checkAndNotify(packet.title, 'БОССБАР', client);
    }
  });

  client.on('kick', (reason) => {
    console.log('Кик:', JSON.stringify(reason));
    scheduleRestart(switchInterval);
  });

  client.on('error', (err) => {
    console.log('Ошибка:', err.message);
    scheduleRestart(switchInterval);
  });
}

sendTelegram('✅ Бот обновлён (подтверждение спавна при переходе на 2 Анархию)!');
setTimeout(startBot, 30000);
