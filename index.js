const http = require('http');
const bedrock = require('bedrock-protocol');

const BOT_TOKEN = (process.env.BOT_TOKEN || '').trim();
const CHAT_ID = (process.env.CHAT_ID || '').trim();

const SERVER_IP = 'play.Lontime.fun';
const SERVER_PORT = 19132;
const BOT_NICK = 'LontimeWatch1';

const EVENTS = [
  'дракон',
  'киллер',
  'древ',
  'мистик'
];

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
  res.end('Bot Anarchy 1 is running!');
}).listen(port);

function startBot() {
  console.log(`Подключаюсь к ${SERVER_IP}:${SERVER_PORT}...`);
  const client = bedrock.createClient({
    host: SERVER_IP,
    port: SERVER_PORT,
    username: BOT_NICK,
    offline: true
  });

  let attempts = 0;
  let lastMessage = '';

  client.on('spawn', () => {
    console.log('Бот успешно зашёл в лобби!');
  });

  client.on('modal_form_request', (packet) => {
    attempts++;
    if (attempts > 5) return;
    console.log(`Выбираю Анархию #1 в меню (попытка ${attempts})...`);
    setTimeout(() => {
      client.write('modal_form_response', {
        form_id: packet.form_id,
        has_response_data: true,
        data: '0'
      });
    }, 1000);
  });

  client.on('text', (packet) => {
    const rawMsg = packet.message || '';
    if (!rawMsg) return;

    const cleanMsg = rawMsg.replace(/§[0-9a-fk-or]/gi, '').trim();
    if (!cleanMsg || cleanMsg === lastMessage) return;

    console.log('[Анка 1 ЧАТ]:', cleanMsg);
    const msgLower = cleanMsg.toLowerCase();

    if (EVENTS.some(word => msgLower.includes(word))) {
      lastMessage = cleanMsg;
      sendTelegram(`🔔 Ивент на 1 Анархии!\n\n${cleanMsg}`);
    }
  });

  client.on('kick', (reason) => {
    console.log('Кик с сервера:', JSON.stringify(reason));
    setTimeout(startBot, 15000);
  });

  client.on('error', (err) => {
    console.log('Ошибка подключения:', err.message);
    setTimeout(startBot, 15000);
  });
}

sendTelegram('✅ Бот для 1 Анархии запущен! Ивенты: Драконье дыхание, Сундук киллера, Древо тьмы и Мистики.');
startBot();
