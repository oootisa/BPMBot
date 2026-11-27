/**
 * Экранирование строкового литерала OData (одинарная кавычка → две)
 * @param {string} value
 * @returns {string}
 */
export function escapeODataString(value) {
    return String(value).replace(/'/g, "''");
}

/**
 * URL списка сущностей OData с $select и $filter
 * @param {string} baseUrl
 * @param {string} entitySet
 * @param {{ select?: string, filter?: string }} query
 * @returns {string}
 */
export function buildODataListUrl(baseUrl, entitySet, { select, filter }) {
    const params = new URLSearchParams();
    if (select) params.set('$select', select);
    if (filter) params.set('$filter', filter);
    return `${baseUrl}/odata/${entitySet}?${params.toString()}`;
}
