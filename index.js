const http = require('http');
const bedrock = require('bedrock-protocol');

const BOT_TOKEN = (process.env.BOT_TOKEN || '').trim();
const CHAT_ID = (process.env.CHAT_ID || '').trim();

const SERVER_IP = 'play.Lontime.fun';
const SERVER_PORT = 19132;
const BOT_NICK = 'LontimeWatch1';

const EVENTS = ['дракон', 'киллер', 'древ', 'мистик'];
const SWITCH_MINUTES = 2;

let currentAnarchy = 1;
let lastSentMessage = '';
let activeClient = null;
let reconnectTimer = null;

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
    client.queue('text', {
      type: 'chat',
      needs_translation: false,
      source_name: BOT_NICK,
      xuid: '',
      platform_chat_id: '',
      filtered_message: '',
      message: cmd
    });
  } catch (e) {
    console.log('Ошибка команды:', e.message);
  }
}

function checkAndNotify(rawText, anarchyNum, sourceLabel) {
  if (!rawText) return;
  const cleanMsg = rawText.replace(/§[0-9a-fk-or]/gi, '').trim();
  if (!cleanMsg || cleanMsg === lastSentMessage) return;

  console.log(`[Анка ${anarchyNum} ${sourceLabel}]:`, cleanMsg);
  const msgLower = cleanMsg.toLowerCase();

  if (EVENTS.some(word => msgLower.includes(word))) {
    lastSentMessage = cleanMsg;
    sendTelegram(`🔔 Ивент на ${anarchyNum} Анархии!\n\n${cleanMsg}`);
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
  console.log(`Подключаюсь к ${SERVER_IP}:${SERVER_PORT}...`);

  const client = bedrock.createClient({
    host: SERVER_IP,
    port: SERVER_PORT,
    username: BOT_NICK,
    offline: true
  });

  activeClient = client;
  let attempts = 0;
  let switchInterval = null;

  client.on('spawn', () => {
    console.log('Бот зашёл на сервер!');

    setTimeout(() => {
      sendCommand(client, '/events list');
    }, 4000);

    if (!switchInterval) {
      switchInterval = setInterval(() => {
        currentAnarchy = currentAnarchy === 1 ? 2 : 1;
        const targetCmd = `/server anarchy${currentAnarchy}`;
        console.log(`Переключаюсь командой: ${targetCmd}`);
        sendCommand(client, targetCmd);

        setTimeout(() => {
          sendCommand(client, '/events list');
        }, 4000);
      }, SWITCH_MINUTES * 60 * 1000);
    }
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
    checkAndNotify(packet.message, currentAnarchy, 'ЧАТ');
  });

  client.on('boss_event', (packet) => {
    if (packet.title) {
      checkAndNotify(packet.title, currentAnarchy, 'БОССБАР');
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

sendTelegram('✅ Бот обновлён (ник LontimeWatch1, команды через чат)!');
setTimeout(startBot, 30000);
