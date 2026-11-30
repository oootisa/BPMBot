import { parse } from 'set-cookie-parser';

/**
 * Класс для управления HTTP-сессией и cookies BPMSoft.
 * Отвечает за авторизацию, хранение cookies и авторизованные запросы.
 */
export class SessionManager {
    /**
     * @param {string} baseUrl - базовый URL приложения BPMSoft (без завершающего слэша)
     */
    constructor(baseUrl) {
        if (!baseUrl) {
            throw new Error('baseUrl is required for SessionManager');
        }
        this.cookies = new Map();
        this.baseUrl = baseUrl;
        this.isAuthenticated = false;
        /** @type {{ username: string, password: string } | null} */
        this.credentials = null;
    }

    /**
     * Парсинг и сохранение cookies из заголовка Set-Cookie
     * @param {string | null | undefined} setCookieHeader - заголовок Set-Cookie ответа сервера
     */
    updateCookies(setCookieHeader) {
        if (!setCookieHeader) return;

        const cookies = parse(setCookieHeader, {
            decodeValues: false
        });

        cookies.forEach(cookie => {
            if (cookie.name && cookie.value) {
                this.cookies.set(cookie.name, cookie.value);
            }
        });
    }

    /**
     * Сохранение всех Set-Cookie из ответа fetch (Node getSetCookie + fallback)
     * @param {Response} response - ответ HTTP
     * @private
     */
    _storeCookiesFromResponse(response) {
        const setCookies = response.headers.getSetCookie?.() ?? [];
        if (setCookies.length > 0) {
            for (const header of setCookies) {
                this.updateCookies(header);
            }
            return;
        }
        this.updateCookies(response.headers.get('set-cookie'));
    }

    /**
     * Формирование заголовка Cookie для HTTP-запроса
     * @returns {string} строка для заголовка Cookie
     */
    getCookieHeader() {
        return Array.from(this.cookies.entries())
            .map(([name, value]) => `${name}=${value}`)
            .join('; ');
    }

    /**
     * Получение CSRF-токена BPMSoft из cookies
     * @returns {string} значение BPMCSRF или пустая строка
     */
    getCsrfToken() {
        return this.cookies.get('BPMCSRF') || '';
    }

    /**
     * Сохранение учётных данных для повторного входа (без смены cookies)
     * @param {string} username - имя пользователя интеграции
     * @param {string} password - пароль пользователя интеграции
     */
    setCredentials(username, password) {
        this.credentials = { username, password };
    }

    /**
     * Авторизация в системе BPM через AuthService
     * @param {string} username - имя пользователя интеграции
     * @param {string} password - пароль пользователя интеграции
     * @returns {Promise<boolean>} true при успешном входе
     */
    async login(username, password) {
        this.setCredentials(username, password);

        try {
            const response = await fetch(
                `${this.baseUrl}/ServiceModel/AuthService.svc/Login`,
                {
                    method: 'POST',
                    headers: {
                        'Content-Type': 'application/json',
                    },
                    body: JSON.stringify({
                        UserName: username,
                        UserPassword: password
                    })
                }
            );

            const text = await response.text();
            let data = null;
            try {
                data = text ? JSON.parse(text) : null;
            } catch {
                data = null;
            }

            // AuthService часто отвечает HTTP 200 и при ошибке; успех — Code === 0 и cookie BPMCSRF.
            const codeOk = data == null || data.Code === 0 || data.Code === undefined;
            this._storeCookiesFromResponse(response);
            this.isAuthenticated = response.ok && codeOk && Boolean(this.getCsrfToken());

            if (!this.isAuthenticated) {
                const detail = data?.Message || data?.Exception?.Message || text || response.statusText;
                console.error('Login failed:', detail);
            }

            return this.isAuthenticated;
        } catch (error) {
            console.error('Login error:', error);
            this.isAuthenticated = false;
            return false;
        }
    }

    /**
     * Выполнение авторизованного HTTP-запроса к BPMSoft.
     * При 401/403 выполняет повторный вход и один повтор запроса.
     * @param {string} url - полный URL запроса
     * @param {RequestInit} [options={}] - опции fetch (method, body, headers и т.д.)
     * @returns {Promise<Response>} ответ сервера
     */
    async makeRequest(url, options = {}) {
        let response = await this._request(url, options);

        if (this._isSessionExpired(response) && this.credentials) {
            this.clear();
            const { username, password } = this.credentials;
            if (await this.login(username, password)) {
                response = await this._request(url, options);
            }
        }

        return response;
    }

    /**
     * Один HTTP-запрос с подстановкой Cookie и BPMCSRF
     * @param {string} url - полный URL запроса
     * @param {RequestInit} options - опции fetch
     * @returns {Promise<Response>} ответ сервера
     * @private
     */
    _request(url, options) {
        const requestOptions = {
            ...options,
            headers: {
                'Content-Type': 'application/json',
                ...options.headers,
                Cookie: this.getCookieHeader(),
                BPMCSRF: this.getCsrfToken(),
            },
        };

        return fetch(url, requestOptions).then((response) => {
            this._storeCookiesFromResponse(response);
            return response;
        });
    }

    /**
     * Признак истёкшей или недействительной сессии BPMSoft
     * @param {Response} response - ответ HTTP
     * @returns {boolean} true для статусов 401 и 403
     * @private
     */
    _isSessionExpired(response) {
        return response.status === 401 || response.status === 403;
    }

    /**
     * Проверка, считается ли сессия авторизованной после последнего login
     * @returns {boolean} true, если последний login завершился успешно
     */
    getIsAuthenticated() {
        return this.isAuthenticated;
    }

    /**
     * Сброс cookies и флага авторизации (учётные данные для re-login сохраняются)
     */
    clear() {
        this.cookies.clear();
        this.isAuthenticated = false;
    }
}
