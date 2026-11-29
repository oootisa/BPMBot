import { existsSync } from "node:fs";
import path from "node:path";
import tls from "node:tls";
import dotenv from "dotenv";
import { isSea } from "node:sea";
import { Bot } from "@maxhub/max-bot-api";
import { russianTrustedRootCaPem } from "./certs/russianTrustedRootCa.js";
import { SessionManager } from "./helpers/sessionManager.js";
import { BPMService } from "./services/bpmService.js";
import { messages } from "./resources/messages.js";

// platform-api2.max.ru подписан Russian Trusted Root CA. В хранилище Node его нет.
// Сертификаты ОС нужны для стенда BPMSoft, чей сертификат установлен локально.
if (typeof tls.setDefaultCACertificates !== "function" || typeof tls.getCACertificates !== "function") {
  throw new Error(
    `Для доверия к API MAX нужен Node.js 24.5 или новее (tls.setDefaultCACertificates). Сейчас ${process.version}.`
  );
}
tls.setDefaultCACertificates([
  ...tls.getCACertificates("default"),
  ...tls.getCACertificates("system"),
  russianTrustedRootCaPem,
]);

// В exe .env ищется рядом с файлом, в текущей папке и на уровень выше (сборка в dist/).
const envFile = resolveEnvPath();
dotenv.config({
  path: envFile.path,
  quiet: true,
});

// Загрузка переменных окружения
const BOT_TOKEN = process.env.BOT_TOKEN;
const BPM_USERNAME = process.env.BPM_USERNAME;
const BPM_PASSWORD = process.env.BPM_PASSWORD;
const BPM_BASE_URL = process.env.BPM_BASE_URL?.replace(/\/+$/, "");


/**
 * Класс бота для работы с BPM системой
 * Отвечает за обработку команд и сообщений бота (Single Responsibility Principle)
 */
class BPMBot {
  constructor(botToken, bpmUsername, bpmPassword, bpmBaseUrl) {
    this.bot = new Bot(botToken);
    this.bpmUsername = bpmUsername;
    this.bpmPassword = bpmPassword;
    this.sessionManager = new SessionManager(bpmBaseUrl);
    this.bpmService = new BPMService(this.sessionManager);
    
    this.setupHandlers();
  }

  /**
   * Настройка обработчиков событий бота
   */
  setupHandlers() {
    const commands = [
      { name: "start", description: messages.commands.start }
    ]    

    // Настройка команд бота
    void this.bot.api.setMyCommands(commands).catch((err) => {
      console.error("Failed to register bot commands:", err.message || err);
    });

    // Обработчик начала диалога
    this.bot.on("bot_started", (ctx) => {
      ctx.reply(messages.bot.started);
    });

    // Обработчик команды /start
    this.bot.command(["start"], async (ctx) => {
      await this.handleStart(ctx);
    });

    // Обработчик новых сообщений
    this.bot.on("message_created", async (ctx) => {
      await this.handleMessage(ctx);
    });

    // Обработчик ошибок
    this.bot.catch((err) => {
      console.error("⚠️ Bot error:", err.message || err);
    });
  }

  /**
   * Авторизация в BPMSoft; при ошибке отправляет сообщение пользователю
   * @param {Object} ctx - контекст бота
   * @returns {Promise<boolean>} true, если сессия BPM готова к запросам
   */
  async ensureBpmReady(ctx) {
    const isInitialized = await this.bpmService.initialize(
      this.bpmUsername,
      this.bpmPassword
    );
    if (!isInitialized) {
      await ctx.reply(messages.errors.bpmAuth);
      return false;
    }
    return true;
  }

  /**
   * Обработка команды /start
   * @param {Object} ctx - контекст бота
   */
  async handleStart(ctx) {
    console.log(`MAX: /start от пользователя ${ctx.user?.user_id}`);
    try {
      if (!(await this.ensureBpmReady(ctx))) {
        return;
      }

      const contact = await this.bpmService.findContactByTisaMaxId(
        ctx.user.user_id
      );

      if (contact) {
        await ctx.reply(messages.bot.welcome.replace("{0}", contact.Name));
      } else {
        await this.requestPhoneNumber(ctx);
      }
    } catch (error) {
      console.error("Error in handleStart:", error);
      await ctx.reply(messages.errors.general);
    }
  }

  /**
   * Обработка входящих сообщений
   * @param {Object} ctx - контекст бота
   */
  async handleMessage(ctx) {
    try {
      const msg = ctx.message;

      if (!msg.body?.attachments) {
        return;
      }

      for (const att of msg.body.attachments) {
        if (att.type !== "contact" || !att.payload?.vcf_info) {
          continue;
        }

        if (!this.isOwnMaxContact(att, ctx.user.user_id)) {
          await ctx.reply(messages.errors.phoneNotOwned);
          return;
        }

        const phoneNumber = this.extractPhoneFromVCard(att.payload.vcf_info);

        if (!phoneNumber) {
          await ctx.reply(messages.errors.phoneExtract);
          return;
        }

        console.log(`MAX: номер от пользователя ${ctx.user?.user_id}`);
        await this.handleContactRegistration(ctx, phoneNumber);
        return;
      }
    } catch (error) {
      console.error("Error in handleMessage:", error);
      await ctx.reply(messages.errors.general);
    }
  }

  /**
   * Обработка регистрации контакта по номеру телефона
   * @param {Object} ctx - контекст бота
   * @param {string} phoneNumber - номер телефона
   */
  async handleContactRegistration(ctx, phoneNumber) {
    try {
      if (!(await this.ensureBpmReady(ctx))) {
        return;
      }

      const result = await this.bpmService.registerOrUpdateContact(
        phoneNumber,
        ctx.user.user_id,
        ctx.user.name
      );

      if (result.success) {
        console.log(`BPMSoft: контакт пользователя ${ctx.user?.user_id} ${result.isNew ? "создан" : "обновлён"}`);
        const emoji = result.isNew ? "✅" : "ℹ️";
        await ctx.reply(`${emoji} ${result.message}`);
      } else {
        console.log(`BPMSoft: контакт пользователя ${ctx.user?.user_id} не записан`);
        await ctx.reply(`❌ ${result.message}`);
      }
    } catch (error) {
      console.error("Error in handleContactRegistration:", error);
      await ctx.reply(messages.errors.contactRegistration.replace('{0}', error.message));
    }
  }

  /**
   * Запрос номера телефона у пользователя
   * @param {Object} ctx - контекст бота
   */
  async requestPhoneNumber(ctx) {
    await ctx.reply(
      messages.bot.requestPhone,
      {
        attachments: [
          {
            type: "inline_keyboard",
            payload: {
              buttons: [
                [
                  {
                    type: "request_contact",
                    text: messages.bot.sendPhoneButton,
                  },
                ],
              ],
            },
          },
        ],
      }
    );
  }

  /**
   * Контакт подтверждён MAX как принадлежащий отправителю (кнопка request_contact)
   * @param {Object} attachment - вложение type: contact
   * @param {number} senderUserId - ctx.user.user_id
   * @returns {boolean}
   */
  isOwnMaxContact(attachment, senderUserId) {
    const ownerId = attachment.payload?.max_info?.user_id;
    return ownerId != null && String(ownerId) === String(senderUserId);
  }

  /**
   * Извлечение номера телефона из vCard
   * @param {string} vcf - строка vCard
   * @returns {string|null} - нормализованный номер телефона или null
   */
  extractPhoneFromVCard(vcf) {
    const telMatch = vcf.match(/TEL[^:\r\n]*:([^\r\n]+)/i);
    if (!telMatch) {
      return null;
    }
    const raw = telMatch[1].replace(/\D/g, "");
    return this.normalizeRuMobile(raw);
  }
  
  /**
   * Нормализация мобильного номера для BPMSoft (РФ: 7XXXXXXXXXX)
   * @param {string} digits - только цифры
   * @returns {string|null}
   */
  normalizeRuMobile(digits) {
    if (digits.length === 11 && digits.startsWith("8")) {
      return "7" + digits.slice(1);
    }
    if (digits.length === 10) {
      return "7" + digits;
    }
    if (digits.length === 11 && digits.startsWith("7")) {
      return digits;
    }
    return null;
  }

  /**
   * Запуск бота
   */
  async start() {
    console.log("BPMBot запускается…");
    console.log(`Конфигурация: ${envFile.path}`);
    console.log(`BPMSoft: ${BPM_BASE_URL}`);
    try {
      const info = await this.bot.api.getMyInfo();
      console.log(`MAX: подключён, бот ${formatBotTitle(info)}`);
      const bpmReady = await this.bpmService.initialize(this.bpmUsername, this.bpmPassword);
      console.log(bpmReady ? "BPMSoft: вход выполнен" : "BPMSoft: вход не выполнен. Бот продолжит работу и повторит вход при сообщении.");
      console.log("Ожидание сообщений. Окно не закрывайте.");
      await this.bot.start();
      console.log("BPMBot остановлен.");
    } catch (err) {
      console.error("Не удалось запустить BPMBot:", err?.message || err);
      process.exitCode = 1;
      holdConsole();
    }
  }
}

function resolveEnvPath() {
  const besideExe = path.join(path.dirname(process.execPath), ".env");
  const inCwd = path.resolve(".env");
  const aboveExe = path.join(path.dirname(process.execPath), "..", ".env");
  const candidates = isSea() ? [besideExe, inCwd, aboveExe] : [inCwd];
  const unique = [...new Set(candidates)];
  const found = unique.find((file) => existsSync(file));
  return { path: found ?? unique[0], lookedIn: unique };
}

function requireEnv(name, value) {
  if (value) {
    return;
  }
  throw new Error(`В конфигурации нет ${name}. Положите .env рядом с программой.\nИскал:\n${envFile.lookedIn.join("\n")}`);
}

function formatBotTitle(info) {
  const name = [info?.first_name, info?.last_name].filter(Boolean).join(" ");
  if (info?.username) {
    return name ? `${name} (@${info.username})` : `@${info.username}`;
  }
  return name || String(info?.user_id ?? "");
}

function holdConsole() {
  if (!isSea() || !process.stdin.isTTY) {
    return;
  }
  console.error("\nНажмите Enter, чтобы закрыть окно.");
  process.stdin.resume();
  process.stdin.once("data", () => {
    process.exit(process.exitCode ?? 1);
  });
}

try {
  requireEnv("BOT_TOKEN", BOT_TOKEN);
  requireEnv("BPM_USERNAME", BPM_USERNAME);
  requireEnv("BPM_PASSWORD", BPM_PASSWORD);
  requireEnv("BPM_BASE_URL", BPM_BASE_URL);
  const bot = new BPMBot(BOT_TOKEN, BPM_USERNAME, BPM_PASSWORD, BPM_BASE_URL);
  void bot.start();
} catch (err) {
  console.error(err instanceof Error ? err.message : err);
  process.exitCode = 1;
  holdConsole();
}
