# BPMBot

Сервис на **Node.js**, который связывает пользователя мессенджера **MAX** с записью **Контакт** в **BPMSoft**: сохраняет **MAX User Id** (`TisaMaxId`) и мобильный телефон. После привязки уведомления в MAX отправляет **пакет BPMSoft** («Отправка уведомлений в MAX»), а не этот процесс.

**Полная инструкция по решению** (установка BPMBot, пакета, настройка CRM, скриншоты): [инструкция пользователя](docs/USER_MANUAL.md).

## Назначение

| BPMBot делает | BPMBot не делает |
|---------------|------------------|
| Принимает `/start` и контакт (номер) в чате MAX | Массовую рассылку и шаблоны уведомлений |
| Ищет/создаёт/обновляет `Contact` через OData | Запуск бизнес-процессов CRM |
| Проверяет, что номер — **свой** (кнопка «Отправить номер») | Хранение токена бота для отправки из CRM (токен также в справочнике BPMSoft) |

## Сценарий для пользователя MAX

1. Пользователь открывает бота и отправляет **`/start`** (или начинает диалог — бот подсказывает ввести `/start`).
2. Сервис входит в BPMSoft под учётной записью из `.env` и ищет контакт с `TisaMaxId = user_id` MAX.
3. **Контакт найден** — приветствие с именем из CRM.
4. **Не найден** — бот просит номер и показывает клавиатуру **«Отправить номер»** (`request_contact`).
5. Пользователь отправляет визитку; бот принимает только контакт, у которого `max_info.user_id` совпадает с отправителем.
6. Номер из vCard нормализуется под формат РФ (**7XXXXXXXXXX**) и передаётся в логику регистрации:
   - нет контакта с таким `MobilePhone` → **создание** контакта (`Name`, `TisaMaxId`, `MobilePhone`);
   - контакт есть, `TisaMaxId` пуст → **обновление** `TisaMaxId`;
   - тот же MAX уже привязан → информационное сообщение;
   - номер привязан к **другому** MAX → отказ с сообщением об ошибке.

Тексты ответов задаются в `resources/messages.js`.

## Интеграция с BPMSoft

- **Авторизация:** `POST …/ServiceModel/AuthService.svc/Login`, cookies и `BPMCSRF` (`helpers/sessionManager.js`).
- **Запросы OData:** `GET/PATCH/POST` к `/odata/Contact` (`services/bpmService.js`).
- **Сессия:** при ответах **401/403** выполняется повторный вход и один повтор запроса.
- **Поля контакта:** `TisaMaxId` (идентификатор пользователя MAX), `MobilePhone`, `Name`.

API MAX: библиотека [`@maxhub/max-bot-api`](https://www.npmjs.com/package/@maxhub/max-bot-api) (long polling / обработчики `bot_started`, `message_created`, команда `start`).

## Структура проекта

```
index.js                 — точка входа, класс BPMBot, обработчики MAX
services/bpmService.js   — OData: поиск, создание, registerOrUpdateContact
helpers/sessionManager.js — login, cookies, авторизованный fetch
helpers/odata.js         — escapeODataString, buildODataListUrl
resources/messages.js    — тексты для пользователя
scripts/build-exe.mjs    — сборка одного файла для Windows и Linux
certs/russianTrustedRootCa.js — Russian Trusted Root CA для API MAX, входит в сборку
docs/                    — инструкция пользователя и media/
```

## Требования и переменные окружения

- **Node.js** ≥ 24.5.0
- Файл **`.env`** в корне BPMBot (не коммитить):

| Переменная | Назначение |
|------------|------------|
| `BOT_TOKEN` | Токен бота MAX |
| `BPM_BASE_URL` | URL BPMSoft без завершающего `/` |
| `BPM_USERNAME` | Пользователь интеграции (OData, Contact) |
| `BPM_PASSWORD` | Пароль |

При старте проверяется наличие всех переменных; `BPM_BASE_URL` обрезается от лишних `/`.

## Запуск

```bash
npm ci
npm start
```

Эквивалент: `node index.js`. Для постоянной работы используйте pm2, systemd или службу Windows (см. [раздел 3 инструкции](docs/USER_MANUAL.md#3-установка-компонента-отправки-уведомлений)).

## Сборка в один файл

Собранный файл уже содержит среду выполнения Node.js и корневой сертификат Минцифры для `platform-api2.max.ru`. На сервере достаточно этого файла и `.env` в одной папке. Собирать нужно на машине с **Node.js 25.5** или новее (`node -v`).

```bash
npm install
npm run build:exe
npm run build:linux
```

| Команда | Файл | Куда ставить |
|---------|------|----------------|
| `npm run build:exe` | `dist/BPMBot.exe` | Windows |
| `npm run build:linux` | `dist/BPMBot-linux-x64` | Linux x64 |
| `node scripts/build-exe.mjs --target linux-arm64` | `dist/BPMBot-linux-arm64` | Linux ARM64 |

Linux-файл можно собрать на Windows: скрипт скачивает официальный Linux-`node` той же версии, что установлена локально, и вшивает в него бота. Каталог `dist/` в git не входит.

**Windows.** Положите `.env` рядом с `BPMBot.exe` и запустите файл.

**Linux.** Скопируйте бинарник и `.env` в одну папку:

```bash
chmod +x BPMBot-linux-x64
./BPMBot-linux-x64
```

Переменные в `.env` те же: `BOT_TOKEN`, `BPM_BASE_URL`, `BPM_USERNAME`, `BPM_PASSWORD`. Пароль и токен остаются в этом файле. Упакованный скрипт из бинарника можно извлечь.

## Размещение

BPMBot — **отдельный** долгоживущий процесс: не размещайте его в каталоге установки BPMSoft и на app-сервере платформы, если политика заказчика это запрещает. Подробно — в [инструкции пользователя](docs/USER_MANUAL.md#321-где-размещать).

## Минимальная проверка

- В MAX: ответ на `/start`, при новом пользователе — кнопка номера и успешная привязка.
- В CRM: в контакте заполнены `TisaMaxId` и телефон.
- В консоли: нет повторяющихся ошибок login/OData; при проблемах с MAX — проверить `BOT_TOKEN` и сеть до API MAX.
