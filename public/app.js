(() => {
  'use strict';

  const STORES = {
    plati: { mark: 'PL', label: 'Plati.Market', sub: 'маркетплейс' },
    ggsel: { mark: 'GG', label: 'GGSel', sub: 'маркетплейс' },
    steambuy: { mark: 'SB', label: 'Steambuy', sub: 'магазин ключей' },
    kupikod: { mark: 'KK', label: 'Kupikod', sub: 'витрина подарков Steam' },
    steam: { mark: 'ST', label: 'Steam', sub: 'официальный магазин' },
  };
  const SOURCE_ORDER = ['plati', 'ggsel', 'steambuy', 'kupikod', 'steam'];
  const QUICK_QUERIES = ['Cyberpunk 2077', 'The Witcher 3', 'It Takes Two', 'ELDEN RING'];
  const VISIBLE_OFFERS = 8;
  const HINTS = {
    game: 'Минимум 2 символа. Можно писать по-русски или по-английски.',
    dlc: 'Ищем только DLC и дополнения. Минимум 2 символа.',
  };
  const PLACEHOLDERS = {
    game: 'Например, Cyberpunk 2077',
    dlc: 'Например, Cyberpunk 2077 Phantom Liberty',
  };

  const ICON_ARROW =
    '<svg viewBox="0 0 16 16" fill="none" aria-hidden="true"><path d="M4.5 11.5 11.5 4.5M6 4.5h5.5V10" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>';
  const ICON_BOLT =
    '<svg viewBox="0 0 16 16" fill="none" aria-hidden="true"><path d="M9.2 1.5 3.6 9h3.6l-.6 5.5L12.4 7H8.7l.5-5.5Z" fill="currentColor"/></svg>';
  const ICON_SEARCH_EMPTY =
    '<svg viewBox="0 0 24 24" fill="none" aria-hidden="true"><circle cx="10.5" cy="10.5" r="6.5" stroke="currentColor" stroke-width="1.9"/><path d="m15.5 15.5 4.5 4.5M8 10.5h5" stroke="currentColor" stroke-width="1.9" stroke-linecap="round"/></svg>';
  const ICON_ALERT =
    '<svg viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="M12 3.5 21 19.5H3L12 3.5Z" stroke="currentColor" stroke-width="1.9" stroke-linejoin="round"/><path d="M12 9.5v4.5" stroke="currentColor" stroke-width="2" stroke-linecap="round"/><circle cx="12" cy="16.8" r="1.1" fill="currentColor"/></svg>';
  const ICON_SUGGEST =
    '<svg viewBox="0 0 20 20" fill="none" aria-hidden="true"><circle cx="9" cy="9" r="5.5" stroke="currentColor" stroke-width="1.8"/><path d="m13.2 13.2 3.6 3.6" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg>';

  const priceFormatter = new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 0 });
  const timeFormatter = new Intl.DateTimeFormat('ru-RU', { hour: '2-digit', minute: '2-digit' });

  const els = {
    form: document.getElementById('search-form'),
    input: document.getElementById('search-input'),
    clear: document.getElementById('search-clear'),
    submit: document.getElementById('search-submit'),
    submitLabel: document.querySelector('.search-form__submit-label'),
    hint: document.getElementById('search-hint'),
    results: document.getElementById('results'),
    suggestions: document.getElementById('search-suggestions'),
    modeInputs: Array.from(document.querySelectorAll('input[name="mode"]')),
  };

  const state = {
    controller: null,
    data: null,
    query: '',
    mode: 'game',
    loading: false,
    suggestions: [],
    suggestIndex: -1,
    suggestController: null,
    suggestTimer: null,
  };

  // ---------------------------------------------------------------------------
  // Helpers
  // ---------------------------------------------------------------------------

  function esc(value) {
    return String(value ?? '').replace(/[&<>"']/g, (character) => {
      switch (character) {
        case '&':
          return '&amp;';
        case '<':
          return '&lt;';
        case '>':
          return '&gt;';
        case '"':
          return '&quot;';
        case "'":
          return '&#39;';
        default:
          return character;
      }
    });
  }

  function safeUrl(value) {
    try {
      const url = new URL(String(value), window.location.origin);
      if (url.protocol === 'https:' || url.protocol === 'http:') return url.href;
    } catch {
      // Ignore malformed URLs and fall through.
    }
    return '#';
  }

  function externalLink(url, className, inner) {
    return `<a class="${className}" href="${esc(safeUrl(url))}" target="_blank" rel="noopener noreferrer">${inner}</a>`;
  }

  function formatNumber(value) {
    return priceFormatter.format(Math.round(Number(value) || 0));
  }

  function priceText(value) {
    const price = Number(value) || 0;
    return price <= 0 ? 'Бесплатно' : `${formatNumber(price)} ₽`;
  }

  function discountPercent(price, oldPrice) {
    if (!oldPrice || !Number.isFinite(oldPrice) || oldPrice <= price || price <= 0) return null;
    const percent = Math.round((1 - price / oldPrice) * 100);
    return percent >= 1 ? percent : null;
  }

  function plural(count, forms) {
    const mod10 = count % 10;
    const mod100 = count % 100;
    if (mod10 === 1 && mod100 !== 11) return forms[0];
    if (mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14)) return forms[1];
    return forms[2];
  }

  function offersWord(count) {
    return plural(count, ['предложение', 'предложения', 'предложений']);
  }

  function formatTime(iso) {
    try {
      return timeFormatter.format(new Date(iso));
    } catch {
      return '';
    }
  }

  function normalizeInput() {
    return els.input.value.replace(/\s+/g, ' ').trim();
  }

  function normalizeMode(value) {
    return value === 'dlc' ? 'dlc' : 'game';
  }

  function selectedMode() {
    const checked = els.modeInputs.find((input) => input.checked);
    return normalizeMode(checked ? checked.value : state.mode);
  }

  function setMode(value) {
    state.mode = normalizeMode(value);
    els.modeInputs.forEach((input) => {
      input.checked = input.value === state.mode;
    });
    els.input.placeholder = PLACEHOLDERS[state.mode];
    if (!els.hint.classList.contains('is-error')) els.hint.textContent = HINTS[state.mode];
  }

  function inputErrorText() {
    return state.mode === 'dlc'
      ? 'Введите название игры или DLC — минимум 2 символа.'
      : 'Введите название игры — минимум 2 символа.';
  }

  function resultsEyebrow(mode) {
    return normalizeMode(mode) === 'dlc' ? 'Результаты поиска · только DLC' : 'Результаты поиска';
  }

  function storeMeta(source) {
    return STORES[source] || { mark: '??', label: 'Магазин', sub: 'магазин' };
  }

  function storeMark(source, large = false) {
    const meta = storeMeta(source);
    return `<span class="store-mark${large ? ' store-mark--lg' : ''} store-mark--${esc(source)}" aria-hidden="true">${esc(meta.mark)}</span>`;
  }

  function storeIdentity(source, large = false) {
    const meta = storeMeta(source);
    return `<div class="store-identity">${storeMark(source, large)}<div class="store-identity__text"><span class="store-identity__name">${esc(meta.label)}</span><span class="store-identity__sub">${esc(meta.sub)}</span></div></div>`;
  }

  function chipsFor(offer) {
    const formatClass = offer.format === 'gift' ? 'chip--gift' : offer.format === 'key' ? 'chip--key' : 'chip--steam';
    let chips = `<span class="chip ${formatClass}">${esc(offer.formatLabel)}</span>`;
    if (offer.format !== 'steam' && offer.platform) {
      chips += `<span class="chip">${esc(offer.platform)}</span>`;
    }
    return chips;
  }

  function oldPriceHtml(offer, className) {
    if (!offer.oldPrice || offer.oldPrice <= offer.price) return '';
    return `<span class="${className}">${formatNumber(offer.oldPrice)} ₽</span>`;
  }

  function discountHtml(offer, className) {
    const percent = discountPercent(offer.price, offer.oldPrice);
    return percent ? `<span class="${className}">−${percent}%</span>` : '';
  }

  function offerMeta(offer) {
    const parts = [];
    if (offer.seller) {
      let seller = `Продавец: ${offer.seller}`;
      if (typeof offer.rating === 'number' && offer.rating > 0) seller += ` · ★ ${offer.rating.toFixed(1)}`;
      parts.push(seller);
    }
    if (offer.note) parts.push(offer.note);
    return parts.join(' · ');
  }

  // ---------------------------------------------------------------------------
  // Rendering
  // ---------------------------------------------------------------------------

  function resultsHeadHtml(data, withStats) {
    const lowest = data.stats.lowest;
    const stats = withStats && lowest !== null;
    const time = formatTime(data.generatedAt);

    let statsHtml = '';
    if (stats) {
      const savings = data.stats.savings
        ? `<div class="stat"><span class="stat__label">Выгода до</span><strong class="stat__value">${formatNumber(data.stats.savings)} ₽</strong></div>`
        : '';
      statsHtml = `<div class="summary-stats">
        <div class="stat stat--accent"><span class="stat__label">Цена от</span><strong class="stat__value">${esc(priceText(lowest))}</strong></div>
        ${savings}
        <div class="stat"><span class="stat__label">Предложений</span><strong class="stat__value">${data.stats.offersCount}</strong></div>
      </div>`;
    }

    const summary = stats
      ? `Найдено <strong>${data.stats.offersCount} ${offersWord(data.stats.offersCount)}</strong> · магазинов с ценой: <strong>${data.stats.storesWithOffers} из ${data.stats.storesTotal}</strong>${time ? ` · обновлено в ${esc(time)}` : ''}`
      : `Проверили <strong>${data.stats.storesTotal} магазинов</strong>${time ? ` · обновлено в ${esc(time)}` : ''}`;

    return `<div class="results-head">
      <div class="results-head__main">
        <p class="eyebrow">${resultsEyebrow(data.mode)}</p>
        <h2>«${esc(data.query)}»</h2>
        <p class="results-sub">${summary}</p>
      </div>
      ${statsHtml}
    </div>`;
  }

  function failedNoteHtml(data) {
    const failed = data.sources.filter((source) => !source.ok);
    if (failed.length === 0) return '';
    const names = failed.map((source) => esc(source.name)).join(', ');
    return `<div class="results-note">Не все магазины ответили: ${names}. Остальные результаты уже собраны. <button class="link-button" type="button" data-action="retry">Повторить поиск</button></div>`;
  }

  function renderShowcase(data) {
    const best = data.offers[0];
    if (!best) return '';

    const firstByStore = new Map();
    for (const offer of data.offers) {
      if (!firstByStore.has(offer.source)) firstByStore.set(offer.source, offer);
    }
    const others = Array.from(firstByStore.values())
      .filter((offer) => offer.id !== best.id)
      .sort((a, b) => a.price - b.price)
      .slice(0, 3);

    const bestMeta = offerMeta(best) || `Цена проверена в ${formatTime(data.generatedAt)}`;
    const bestCta = best.price <= 0 ? 'Открыть в Steam' : 'Перейти в магазин';

    const bestHtml = `<article class="best-deal" aria-label="Лучшее предложение">
      <div class="best-deal__top">
        ${storeIdentity(best.source, true)}
        <span class="deal-badge">${ICON_BOLT}Лучшая цена</span>
      </div>
      <h3 class="best-deal__title">${esc(best.title)}</h3>
      <div class="chips">${chipsFor(best)}</div>
      <div class="best-deal__footer">
        <div class="price-row">
          <span class="price-main">${esc(priceText(best.price))}</span>
          ${oldPriceHtml(best, 'price-old')}
          ${discountHtml(best, 'discount-badge')}
        </div>
        <div class="best-deal__actions">
          ${externalLink(best.url, 'btn btn--primary', `${esc(bestCta)} ${ICON_ARROW}`)}
          <span class="deal-meta">${esc(bestMeta)}</span>
        </div>
      </div>
    </article>`;

    const sideHtml = others
      .map((offer) => {
        const cta = offer.price <= 0 ? 'Открыть' : 'Перейти';
        const note = offer.note || (offer.seller ? `Продавец: ${offer.seller}` : 'Проверено сейчас');
        return `<article class="side-deal">
          <div class="side-deal__top">
            ${storeIdentity(offer.source)}
            <div class="side-deal__price">
              <strong>${esc(priceText(offer.price))}</strong>
              ${oldPriceHtml(offer, 'side-deal__price-old')}
            </div>
          </div>
          <p class="side-deal__title">${esc(offer.title)}</p>
          <div class="chips">${chipsFor(offer)}</div>
          <div class="side-deal__footer">
            <span class="side-deal__note" title="${esc(note)}">${esc(note)}</span>
            ${externalLink(offer.url, 'btn btn--ghost btn--sm', `${cta} ${ICON_ARROW}`)}
          </div>
        </article>`;
      })
      .join('');

    return `<div class="showcase${others.length === 0 ? ' showcase--single' : ''}">
      ${bestHtml}
      ${others.length > 0 ? `<div class="side-deals">${sideHtml}</div>` : ''}
    </div>`;
  }

  function renderStoreCard(sourceResult, lowest) {
    const source = sourceResult.id;
    const meta = storeMeta(source);
    const best = sourceResult.offers[0];
    const name = sourceResult.name;

    const head = `<div class="store-card__head">${storeMark(source)}<div><div class="store-card__name">${esc(name)}</div><div class="store-card__sub">${esc(meta.sub)}</div></div></div>`;

    if (!best) {
      const failed = !sourceResult.ok;
      const status = failed ? 'Магазин не ответил. Попробуйте повторить поиск позже.' : sourceResult.note || 'Нет подходящих предложений.';
      return `<article class="store-card store-card--muted${failed ? ' store-card--error' : ''}">
        ${head}
        <p class="store-card__status">${esc(status)}</p>
        <div class="store-card__footer">
          ${externalLink(sourceResult.siteUrl, 'store-card__link', `Открыть магазин ${ICON_ARROW}`)}
        </div>
      </article>`;
    }

    const delta = lowest !== null ? Math.round(best.price - lowest) : 0;
    const isBest = delta <= 0;
    const deltaHtml = isBest
      ? '<span class="store-card__delta store-card__delta--best">лучшая цена</span>'
      : `<span class="store-card__delta">+${formatNumber(delta)} ₽</span>`;
    const priceHtml =
      best.price <= 0
        ? '<strong>Бесплатно</strong>'
        : `<span class="store-card__from">от</span><strong>${esc(priceText(best.price))}</strong>`;

    return `<article class="store-card${isBest ? ' store-card--best' : ''}">
      ${head}
      <div class="store-card__price">${priceHtml}</div>
      ${deltaHtml}
      <div class="chips">${chipsFor(best)}</div>
      <div class="store-card__title">${esc(best.title)}</div>
      <div class="store-card__footer">
        ${externalLink(best.url, 'store-card__link', `${best.price <= 0 ? 'Открыть' : 'К предложению'} ${ICON_ARROW}`)}
      </div>
    </article>`;
  }

  function renderStores(data) {
    const byId = new Map(data.sources.map((source) => [source.id, source]));
    return SOURCE_ORDER.map((id) => {
      const source = byId.get(id);
      return source ? renderStoreCard(source, data.stats.lowest) : '';
    }).join('');
  }

  function renderOfferRow(offer, index) {
    const meta = offerMeta(offer);
    const hidden = index >= VISIBLE_OFFERS ? ' hidden data-extra="true"' : '';
    const ctaText = offer.price <= 0 ? 'Открыть' : 'Купить';

    return `<article class="offer-row${index === 0 ? ' offer-row--top' : ''}"${hidden}>
      <span class="offer-row__rank" aria-hidden="true">${String(index + 1).padStart(2, '0')}</span>
      <div class="offer-row__main">
        <div class="offer-row__store">
          ${storeMark(offer.source)}
          <span class="offer-row__store-name">${esc(offer.storeName)}</span>
          ${chipsFor(offer)}
        </div>
        <div class="offer-row__title">${esc(offer.title)}</div>
        ${meta ? `<div class="offer-row__note">${esc(meta)}</div>` : ''}
      </div>
      <div class="offer-row__price">
        ${oldPriceHtml(offer, 'offer-row__price-old')}
        <strong>${esc(priceText(offer.price))}</strong>
        ${discountHtml(offer, 'offer-row__discount')}
      </div>
      ${externalLink(offer.url, 'offer-row__cta', `${ctaText} ${ICON_ARROW}`)}
    </article>`;
  }

  function renderOffers(data) {
    const count = data.offers.length;
    const extra = count - VISIBLE_OFFERS;
    const rows = data.offers.map(renderOfferRow).join('');
    const moreButton =
      extra > 0
        ? `<button type="button" class="show-more" data-action="show-more">Показать ещё ${extra} ${offersWord(extra)}</button>`
        : '';

    return `<div class="offers-panel">
      <div class="offers-panel__head">
        <h3>Все предложения</h3>
        <span>${count} ${offersWord(count)} · сортировка по цене</span>
      </div>
      ${rows}
      ${moreButton}
    </div>`;
  }

  function quickChipsHtml() {
    return QUICK_QUERIES.map((query) => `<button type="button" class="quick-chip" data-query="${esc(query)}">${esc(query)}</button>`).join('');
  }

  function renderResults(data) {
    els.results.innerHTML = '';
    let html = resultsHeadHtml(data, data.offers.length > 0);

    if (data.offers.length === 0) {
      const failed = failedNoteHtml(data);
      const isDlc = data.mode === 'dlc';
      const emptyTitle = isDlc
        ? `По запросу «${esc(data.query)}» не нашли DLC`
        : `По запросу «${esc(data.query)}» ничего не нашли`;
      const emptyText = isDlc
        ? 'Среди проверенных магазинов нет подходящих DLC и дополнений. Проверьте название игры или DLC и попробуйте другой запрос.'
        : 'Среди проверенных магазинов нет подходящих ключей или подарков. Проверьте название игры или попробуйте другой вариант запроса.';
      html += `${failed}
      <div class="state-card">
        <div class="state-card__icon">${ICON_SEARCH_EMPTY}</div>
        <h2>${emptyTitle}</h2>
        <p>${emptyText}</p>
        <div class="state-card__chips">${quickChipsHtml()}</div>
      </div>`;
    } else {
      html += failedNoteHtml(data);
      html += renderShowcase(data);
      html += `<div class="block-head"><h3>По магазинам</h3><span>Лучшее предложение каждого магазина</span></div>`;
      html += `<div class="store-grid">${renderStores(data)}</div>`;
      html += renderOffers(data);
    }

    els.results.innerHTML = html;
    els.results.hidden = false;
    els.results.setAttribute('aria-busy', 'false');
  }

  function renderLoading(query, mode) {
    const isDlc = normalizeMode(mode) === 'dlc';
    const cards = Array.from(
      { length: 5 },
      () =>
        '<div class="skeleton-card" aria-hidden="true"><div class="skeleton" style="width:42px;height:32px;border-radius:10px"></div><div class="skeleton skeleton--line-sm"></div><div class="skeleton skeleton--title-sm"></div><div class="skeleton skeleton--line"></div></div>',
    ).join('');

    els.results.innerHTML = `<div class="results-head">
        <div class="results-head__main">
          <p class="eyebrow">${resultsEyebrow(mode)}</p>
          <h2>«${esc(query)}»</h2>
          <p class="results-sub">Проверяем пять магазинов…</p>
        </div>
      </div>
      <div class="loading-banner" role="status">
        <span class="spinner" aria-hidden="true"></span>
        <div class="loading-banner__text">
          <strong>Ищем «${esc(query)}» в 5 магазинах</strong>
          <span>${isDlc ? 'Смотрим только DLC и дополнения, отсеиваем аккаунты и аренду.' : 'Смотрим ключи и подарки, отсеиваем аккаунты, аренду и офлайн-доступ.'}</span>
        </div>
      </div>
      <div class="skeleton-showcase" aria-hidden="true">
        <div class="skeleton-panel">
          <div class="skeleton skeleton--pill"></div>
          <div class="skeleton skeleton--title"></div>
          <div class="skeleton skeleton--chips"></div>
          <div class="skeleton skeleton--price"></div>
          <div class="skeleton skeleton--line"></div>
        </div>
        <div class="skeleton-panel skeleton-panel--side">
          <div class="skeleton skeleton--title-sm"></div>
          <div class="skeleton skeleton--price-sm"></div>
          <div class="skeleton skeleton--line"></div>
          <div class="skeleton skeleton--title-sm"></div>
          <div class="skeleton skeleton--price-sm"></div>
          <div class="skeleton skeleton--line"></div>
        </div>
      </div>
      <div class="skeleton-grid" aria-hidden="true">${cards}</div>`;

    els.results.hidden = false;
    els.results.setAttribute('aria-busy', 'true');
  }

  function renderError(message, query) {
    els.results.innerHTML = `<div class="results-head">
        <div class="results-head__main">
          <p class="eyebrow">${resultsEyebrow(state.mode)}</p>
          <h2>«${esc(query)}»</h2>
        </div>
      </div>
      <div class="state-card state-card--error">
        <div class="state-card__icon">${ICON_ALERT}</div>
        <h2>Не получилось выполнить поиск</h2>
        <p>${esc(message)}</p>
        <button class="btn btn--primary" type="button" data-action="retry">Попробовать снова</button>
      </div>`;
    els.results.hidden = false;
    els.results.setAttribute('aria-busy', 'false');
  }

  // ---------------------------------------------------------------------------
  // State and requests
  // ---------------------------------------------------------------------------

  // ---------------------------------------------------------------------------
  // Title suggestions
  // ---------------------------------------------------------------------------

  const SUGGEST_DELAY_MS = 160;

  function highlightSuggestion(title, query) {
    const lowerTitle = title.toLowerCase();
    const lowerQuery = query.toLowerCase();
    const index = lowerQuery ? lowerTitle.indexOf(lowerQuery) : -1;
    if (index < 0) return esc(title);
    return `${esc(title.slice(0, index))}<mark>${esc(title.slice(index, index + lowerQuery.length))}</mark>${esc(title.slice(index + lowerQuery.length))}`;
  }

  function cancelSuggestRequest() {
    if (state.suggestController) {
      state.suggestController.abort();
      state.suggestController = null;
    }
    if (state.suggestTimer) {
      clearTimeout(state.suggestTimer);
      state.suggestTimer = null;
    }
  }

  function hideSuggestions() {
    state.suggestions = [];
    state.suggestIndex = -1;
    els.suggestions.hidden = true;
    els.suggestions.innerHTML = '';
    els.input.setAttribute('aria-expanded', 'false');
    els.input.removeAttribute('aria-activedescendant');
  }

  function renderSuggestions(items, query) {
    if (items.length === 0) {
      hideSuggestions();
      return;
    }
    state.suggestions = items;
    state.suggestIndex = -1;
    els.suggestions.innerHTML = items
      .map(
        (title, index) => `<li class="search-suggestion" id="search-suggestion-${index}" role="option" aria-selected="false" data-suggestion="${esc(title)}"><span class="search-suggestion__icon" aria-hidden="true">${ICON_SUGGEST}</span><span class="search-suggestion__text">${highlightSuggestion(title, query)}</span></li>`,
      )
      .join('');
    els.suggestions.hidden = false;
    els.suggestions.scrollTop = 0;
    els.input.setAttribute('aria-expanded', 'true');
  }

  function updateSuggestionActive() {
    const items = els.suggestions.querySelectorAll('.search-suggestion');
    items.forEach((item, index) => {
      const active = index === state.suggestIndex;
      item.setAttribute('aria-selected', active ? 'true' : 'false');
      if (active) {
        els.input.setAttribute('aria-activedescendant', item.id);
        item.scrollIntoView({ block: 'nearest' });
      }
    });
    if (state.suggestIndex < 0) els.input.removeAttribute('aria-activedescendant');
  }

  async function fetchSuggestions(query) {
    if (state.suggestController) {
      state.suggestController.abort();
      state.suggestController = null;
    }
    const controller = new AbortController();
    state.suggestController = controller;
    const mode = state.mode;
    try {
      const response = await fetch(`/api/suggest?q=${encodeURIComponent(query)}&mode=${encodeURIComponent(mode)}`, {
        signal: controller.signal,
        headers: { Accept: 'application/json' },
      });
      if (state.suggestController !== controller) return;
      if (!response.ok) {
        state.suggestController = null;
        hideSuggestions();
        return;
      }
      const data = await response.json();
      if (state.suggestController !== controller || normalizeInput() !== query || state.mode !== mode) return;
      state.suggestController = null;
      const items = data && Array.isArray(data.items) ? data.items.filter((item) => typeof item === 'string') : [];
      renderSuggestions(items, query);
    } catch (error) {
      if (error && error.name === 'AbortError') return;
      if (state.suggestController === controller) {
        state.suggestController = null;
        hideSuggestions();
      }
    }
  }

  function scheduleSuggestions() {
    cancelSuggestRequest();
    const query = normalizeInput();
    if (query.length < 2) {
      hideSuggestions();
      return;
    }
    state.suggestTimer = setTimeout(() => {
      state.suggestTimer = null;
      fetchSuggestions(query);
    }, SUGGEST_DELAY_MS);
  }

  function chooseSuggestion(title) {
    if (!title) return;
    cancelSuggestRequest();
    hideSuggestions();
    els.input.value = title;
    toggleClear();
    hideInputError();
    runSearch(title, { pushUrl: true });
  }

  function setSubmitLoading(loading) {
    els.submit.disabled = loading;
    els.submitLabel.textContent = loading ? 'Ищем…' : 'Найти';
  }

  function toggleClear() {
    els.clear.hidden = els.input.value.length === 0;
  }

  function showInputError(message) {
    els.form.classList.add('is-invalid');
    els.hint.classList.add('is-error');
    els.hint.textContent = message;
    els.input.setAttribute('aria-invalid', 'true');
    els.input.focus();
  }

  function hideInputError() {
    els.form.classList.remove('is-invalid');
    els.hint.classList.remove('is-error');
    els.hint.textContent = HINTS[state.mode];
    els.input.removeAttribute('aria-invalid');
  }

  function updateUrl(query, push, mode) {
    const url = new URL(window.location.href);
    if (query) url.searchParams.set('q', query);
    else url.searchParams.delete('q');
    if (query && normalizeMode(mode) === 'dlc') url.searchParams.set('mode', 'dlc');
    else url.searchParams.delete('mode');
    const historyState = { q: query, mode: normalizeMode(mode) };
    if (push) window.history.pushState(historyState, '', url);
    else window.history.replaceState(historyState, '', url);
  }

  function abortPending() {
    if (state.controller) {
      state.controller.abort();
      state.controller = null;
    }
    state.loading = false;
    setSubmitLoading(false);
  }

  function goHome(push) {
    cancelSuggestRequest();
    hideSuggestions();
    abortPending();
    state.data = null;
    state.query = '';
    document.body.classList.remove('has-results');
    els.results.hidden = true;
    els.results.innerHTML = '';
    els.results.setAttribute('aria-busy', 'false');
    if (push) updateUrl('', true);
  }

  async function runSearch(rawQuery, options = {}) {
    const query = rawQuery.replace(/\s+/g, ' ').trim();
    if (query.length < 2) return;
    const mode = options.mode ? normalizeMode(options.mode) : selectedMode();
    if (options.mode) setMode(mode);

    abortPending();
    const controller = new AbortController();
    state.controller = controller;
    state.loading = true;
    state.query = query;
    state.mode = mode;

    if (options.pushUrl) updateUrl(query, true, mode);

    document.body.classList.add('has-results');
    renderLoading(query, mode);
    setSubmitLoading(true);

    try {
      const response = await fetch(`/api/search?q=${encodeURIComponent(query)}&mode=${encodeURIComponent(mode)}`, {
        signal: controller.signal,
        headers: { Accept: 'application/json' },
      });

      let data = null;
      try {
        data = await response.json();
      } catch {
        data = null;
      }

      if (!response.ok) {
        throw new Error((data && data.error) || 'Сервис поиска временно недоступен. Попробуйте ещё раз.');
      }
      if (!data || !Array.isArray(data.offers) || !Array.isArray(data.sources)) {
        throw new Error('Сервис вернул неожиданный ответ. Попробуйте ещё раз.');
      }
      if (state.controller !== controller) return;

      state.data = data;
      state.query = data.query || query;
      renderResults(data);
    } catch (error) {
      if (error && error.name === 'AbortError') return;
      if (state.controller !== controller) return;
      state.data = null;
      const message =
        error && error.message
          ? error.message
          : 'Проверьте подключение к интернету и попробуйте ещё раз.';
      renderError(message, query);
    } finally {
      if (state.controller === controller) {
        state.controller = null;
        state.loading = false;
        setSubmitLoading(false);
        els.results.setAttribute('aria-busy', 'false');
      }
    }
  }

  // ---------------------------------------------------------------------------
  // Events
  // ---------------------------------------------------------------------------

  els.form.addEventListener('submit', (event) => {
    event.preventDefault();
    cancelSuggestRequest();
    hideSuggestions();
    const query = normalizeInput();
    if (query.length < 2) {
      showInputError(inputErrorText());
      return;
    }
    hideInputError();
    toggleClear();
    runSearch(query, { pushUrl: true });
  });

  els.modeInputs.forEach((input) => {
    input.addEventListener('change', () => {
      if (!input.checked) return;
      cancelSuggestRequest();
      hideSuggestions();
      setMode(input.value);
      const typed = normalizeInput();
      const query = typed.length >= 2 ? typed : state.query;
      if (query.length >= 2) {
        if (typed.length < 2) els.input.value = query;
        toggleClear();
        hideInputError();
        runSearch(query, { pushUrl: true, mode: state.mode });
      }
    });
  });

  els.input.addEventListener('input', () => {
    toggleClear();
    if (els.form.classList.contains('is-invalid') && normalizeInput().length >= 2) hideInputError();
    scheduleSuggestions();
  });

  els.input.addEventListener('focus', () => {
    if (els.suggestions.hidden && normalizeInput().length >= 2) scheduleSuggestions();
  });

  els.clear.addEventListener('click', () => {
    cancelSuggestRequest();
    hideSuggestions();
    els.input.value = '';
    toggleClear();
    hideInputError();
    goHome(true);
    els.input.focus();
  });

  els.input.addEventListener('keydown', (event) => {
    const open = !els.suggestions.hidden && state.suggestions.length > 0;
    if (open && event.key === 'ArrowDown') {
      event.preventDefault();
      state.suggestIndex = (state.suggestIndex + 1) % state.suggestions.length;
      updateSuggestionActive();
      return;
    }
    if (open && event.key === 'ArrowUp') {
      event.preventDefault();
      state.suggestIndex = state.suggestIndex <= 0 ? state.suggestions.length - 1 : state.suggestIndex - 1;
      updateSuggestionActive();
      return;
    }
    if (open && event.key === 'Enter' && state.suggestIndex >= 0) {
      event.preventDefault();
      chooseSuggestion(state.suggestions[state.suggestIndex]);
      return;
    }
    if (event.key === 'Escape') {
      if (open) {
        event.preventDefault();
        cancelSuggestRequest();
        hideSuggestions();
        return;
      }
      if (els.input.value.length > 0) {
        event.preventDefault();
        els.input.value = '';
        toggleClear();
        hideInputError();
        hideSuggestions();
      }
    }
  });

  document.addEventListener('click', (event) => {
    const target = event.target instanceof Element ? event.target : null;
    if (!target) return;

    const suggestionEl = target.closest('[data-suggestion]');
    if (suggestionEl) {
      chooseSuggestion(suggestionEl.getAttribute('data-suggestion') || '');
      return;
    }

    if (!target.closest('.search-box')) {
      cancelSuggestRequest();
      hideSuggestions();
    }

    const brand = target.closest('.brand');
    if (brand) {
      event.preventDefault();
      els.input.value = '';
      toggleClear();
      hideInputError();
      goHome(true);
      window.scrollTo({ top: 0, behavior: 'smooth' });
      els.input.focus({ preventScroll: true });
      return;
    }

    const quick = target.closest('[data-query]');
    if (quick) {
      const query = quick.getAttribute('data-query') || '';
      if (query.length >= 2) {
        els.input.value = query;
        toggleClear();
        hideInputError();
        runSearch(query, { pushUrl: true });
      }
      return;
    }

    const actionEl = target.closest('[data-action]');
    if (actionEl) {
      const action = actionEl.getAttribute('data-action');
      if (action === 'show-more') {
        els.results.querySelectorAll('.offer-row[data-extra="true"]').forEach((row) => row.removeAttribute('hidden'));
        actionEl.remove();
      } else if (action === 'retry') {
        const query = state.query || normalizeInput();
        if (query.length >= 2) runSearch(query, { pushUrl: false });
      }
    }
  });

  window.addEventListener('popstate', () => {
    cancelSuggestRequest();
    hideSuggestions();
    const params = new URLSearchParams(window.location.search);
    const query = (params.get('q') || '').replace(/\s+/g, ' ').trim();
    const mode = normalizeMode(params.get('mode'));
    setMode(mode);
    if (query.length >= 2) {
      els.input.value = query;
      toggleClear();
      hideInputError();
      if (query !== state.query || mode !== state.mode || !state.data) runSearch(query, { pushUrl: false, mode });
    } else {
      els.input.value = '';
      toggleClear();
      hideInputError();
      goHome(false);
    }
  });

  // ---------------------------------------------------------------------------
  // Boot
  // ---------------------------------------------------------------------------

  (function init() {
    toggleClear();
    const params = new URLSearchParams(window.location.search);
    const initialQuery = (params.get('q') || '').replace(/\s+/g, ' ').trim();
    setMode(normalizeMode(params.get('mode')));
    if (initialQuery.length >= 2) {
      els.input.value = initialQuery;
      toggleClear();
      runSearch(initialQuery, { pushUrl: false, mode: state.mode });
    }
  })();
})();
