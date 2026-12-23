# AllSaveModBot Neon/Postgres

Постоянная версия: Render + Neon Postgres. Сообщения хранятся во внешней базе и не пропадают после перезапуска Render.

## Render variables
BOT_TOKEN=токен бота
OWNER_ID=
SECRET_TOKEN=
VIEWER_KEY=
DATABASE_URL=postgresql://...neon...
MAX_MESSAGES_PER_DIALOG=3000

Build Command: npm install
Start Command: npm start

Webhook:
$BOT_TOKEN="твой_токен"
$URL="https://ТВОЙ-СЕРВИС.onrender.com/webhook"
$SECRET="ххххх"
$ALLOWED='["message","edited_message","business_connection","business_message","edited_business_message","deleted_business_messages"]'
curl.exe -X POST "https://api.telegram.org/bot$BOT_TOKEN/setWebhook" --data-urlencode "url=$URL" --data-urlencode "secret_token=$SECRET" --data-urlencode "allowed_updates=$ALLOWED"

## Бесплатный тариф Render
Render останавливает сервис после 15 минут без запросов. Сервер сам обращается к своему адресу каждые 10 минут (`lib/keep-awake.js`), а GitHub Actions дважды в час будит его, если он всё же остановился (`.github/workflows/wake.yml`).
Лимит 750 часов в месяц общий для всех бесплатных сервисов аккаунта, круглосуточная работа занимает до 744.
