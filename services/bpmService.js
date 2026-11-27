import { SessionManager } from '../helpers/sessionManager.js';
import { buildODataListUrl, escapeODataString } from '../helpers/odata.js';
import { messages } from "../resources/messages.js";

/**
 * Класс для работы с BPM API
 * Отвечает за бизнес-логику работы с контактами (Single Responsibility Principle)
 */
export class BPMService {
    constructor(sessionManager) {
        if (!(sessionManager instanceof SessionManager)) {
            throw new Error('BPMService requires SessionManager instance');
        }
        this.session = sessionManager;
    }

    /**
     * Инициализация сервиса с авторизацией
     * @param {string} username - имя пользователя
     * @param {string} password - пароль
     * @returns {Promise<boolean>} - успешность инициализации
     */    
    async initialize(username, password) {
        this.session.setCredentials(username, password);
        if (this.session.getIsAuthenticated()) {
            return true;
        }
        return await this.session.login(username, password);
    }

    /**
     * Поиск контакта по TisaMaxId
     * @param {string} tisaMaxId - ID пользователя в Max
     * @returns {Promise<Object|null>} - найденный контакт или null
     */
    async findContactByTisaMaxId(tisaMaxId) {
        const filter = `TisaMaxId eq '${escapeODataString(tisaMaxId)}'`;
        const url = buildODataListUrl(this.session.baseUrl, 'Contact', {
            select: 'Id,Name,TisaMaxId',
            filter,
        });
        const response = await this.session.makeRequest(url);

        if (!response.ok) {
            const errorData = await response.json().catch(() => ({}));
            throw new Error(`Failed to find contact: ${errorData.error?.message || response.statusText}`);
        }

        const data = await response.json();
        return data.value && data.value.length > 0 ? data.value[0] : null;
    }

    /**
     * Поиск контакта по номеру телефона
     * @param {string} phoneNumber - номер телефона
     * @returns {Promise<Object|null>} - найденный контакт или null
     */
    async findContactByPhone(phoneNumber) {
        const filter = `MobilePhone eq '${escapeODataString(phoneNumber)}'`;
        const url = buildODataListUrl(this.session.baseUrl, 'Contact', {
            select: 'Id,TisaMaxId',
            filter,
        });
        const response = await this.session.makeRequest(url);

        if (!response.ok) {
            const errorData = await response.json().catch(() => ({}));
            throw new Error(`Failed to find contact: ${errorData.error?.message || response.statusText}`);
        }

        const data = await response.json();
        return data.value && data.value.length > 0 ? data.value[0] : null;
    }

    /**
     * Обновление контакта
     * @param {string} contactId - ID контакта
     * @param {Object} updateData - данные для обновления
     * @returns {Promise<boolean>} - успешность обновления
     */
    async updateContact(contactId, updateData) {
        const contactKey = encodeURIComponent(String(contactId));
        const response = await this.session.makeRequest(
            `${this.session.baseUrl}/odata/Contact(${contactKey})`,
            {
                method: 'PATCH',
                body: JSON.stringify(updateData)
            }
        );

        if (!response.ok) {
            const errorData = await response.json().catch(() => ({}));
            throw new Error(errorData.error?.message || response.statusText);
        }

        return true;
    }

    /**
     * Создание нового контакта
     * @param {Object} contactData - данные контакта
     * @returns {Promise<Object>} - созданный контакт
     */
    async createContact(contactData) {
        const response = await this.session.makeRequest(
            `${this.session.baseUrl}/odata/Contact`,
            {
                method: 'POST',
                body: JSON.stringify(contactData)
            }
        );

        if (!response.ok) {
            const errorData = await response.json().catch(() => ({}));
            throw new Error(errorData.error?.message || response.statusText);
        }

        return await response.json();
    }

    /**
     * Регистрация или обновление контакта по номеру телефона
     * @param {string} phoneNumber - номер телефона
     * @param {string} tisaMaxId - ID пользователя в Max
     * @param {string} name - имя пользователя
     * @returns {Promise<{success: boolean, message: string, isNew: boolean}>}
     */
    async registerOrUpdateContact(phoneNumber, tisaMaxId, name) {
        const existingContact = await this.findContactByPhone(phoneNumber);

        if (existingContact) {
            const existingMaxId = existingContact.TisaMaxId
                ? String(existingContact.TisaMaxId)
                : null;
            const currentMaxId = String(tisaMaxId);

            if (existingMaxId && existingMaxId !== currentMaxId) {
                return {
                    success: false,
                    message: messages.errors.contactBoundToOtherMax,
                    isNew: false
                };
            }

            if (existingMaxId === currentMaxId) {
                return {
                    success: true,
                    message: messages.bot.contactAlreadyLinked,
                    isNew: false
                };
            }

            await this.updateContact(existingContact.Id, {
                Id: existingContact.Id,
                TisaMaxId: currentMaxId
            });
            return {
                success: true,
                message: messages.bot.contactUpdated,
                isNew: false
            };
        }

        await this.createContact({
            Name: name,
            TisaMaxId: `${tisaMaxId}`,
            MobilePhone: phoneNumber
        });

        return {
            success: true,
            message: messages.bot.contactAdded.replace('{0}', phoneNumber),
            isNew: true
        };
    }
}
