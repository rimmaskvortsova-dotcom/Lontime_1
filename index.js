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
      origin: { type: 'player', uuid: '', request_id: '' },
      internal: false,
      version: 52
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

function startBot() {
  console.log(`Подключаюсь к ${SERVER_IP}:${SERVER_PORT}...`);
  const client = bedrock.createClient({
    host: SERVER_IP,
    port: SERVER_PORT,
    username: BOT_NICK,
    offline: true
  });

  let switchInterval = null;

  client.on('spawn', () => {
    console.log('Бот зашёл на сервер!');

    // Каждые 2 минуты переключаемся между 1 и 2 Анархией через /server list
    switchInterval = setInterval(() => {
      currentAnarchy = currentAnarchy === 1 ? 2 : 1;
      console.log(`Переключаюсь на ${currentAnarchy} Анархию через /server list...`);
      sendCommand(client, '/server list');

      setTimeout(() => {
        sendCommand(client, '/event');
      }, 4000);
    }, SWITCH_MINUTES * 60 * 1000);
  });

  // Если при входе или после /server list открывается окно с кнопками — нажимаем нужную Анархию
  client.on('modal_form_request', (packet) => {
    const buttonIndex = currentAnarchy === 1 ? '0' : '1';
    console.log(`Открылось меню выбора -> нажимаю Анархию #${currentAnarchy}`);
    setTimeout(() => {
      client.write('modal_form_response', {
        form_id: packet.form_id,
        has_response_data: true,
        data: buttonIndex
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
    if (switchInterval) clearInterval(switchInterval);
    console.log('Кик:', JSON.stringify(reason));
    setTimeout(startBot, 15000);
  });

  client.on('error', (err) => {
    if (switchInterval) clearInterval(switchInterval);
    console.log('Ошибка:', err.message);
    setTimeout(startBot, 15000);
  });
}

sendTelegram('✅ Бот запущен! Прыгает между 1 и 2 Анархией через /server list каждые 2 минуты.');
startBot();
