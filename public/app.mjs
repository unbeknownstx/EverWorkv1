import { estimate, frequencies, services } from './pricing.mjs';

const dollars = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' });
const money = (cents) => dollars.format(cents / 100);
const catalog = new Map(services.map((service) => [service.id, service]));
const escapeHtml = (value) => String(value)
  .replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;');
const categories = { floors: 'Floor care', routine: 'Routine cleaning', specialty: 'Specialty' };
const cartKey = 'everwork-estimate-v1';
const scheduleForNeed = {
  shine: { id: 'floor-buffing', frequency: 'once' },
  finish: { id: 'strip-wax', frequency: 'once' },
  upkeep: { id: 'custodial', frequency: 'weekly' },
  outdoors: { id: 'pressure-washing', frequency: 'once' },
  height: { id: 'high-dusting', frequency: 'once' },
  repairs: { id: 'handyman', frequency: 'once' },
};

function restoreCart() {
  try {
    const items = JSON.parse(localStorage.getItem(cartKey) ?? '[]');
    estimate(items);
    return new Map(items.map((item) => [item.id, item]));
  } catch {
    return new Map();
  }
}

const cart = restoreCart();
const invalidQuantities = new Map();
let filter = 'all';
let recommendation = null;
let sending = false;
let pendingRequest = null;

const grid = document.querySelector('#service-grid');
const filterButtons = [...document.querySelectorAll('[data-filter]')];
const estimateItems = document.querySelector('#estimate-items');
const estimateTotal = document.querySelector('#estimate-total');
const estimateBasis = document.querySelector('#estimate-basis');
const requestButton = document.querySelector('#open-request');
const guideDialog = document.querySelector('#guide-dialog');
const guideOptions = [...guideDialog.querySelectorAll('[data-need]')];
const guideResult = document.querySelector('#guide-result');
const guideRecommendation = document.querySelector('#guide-recommendation');
const addRecommendation = document.querySelector('#add-recommendation');
const requestDialog = document.querySelector('#request-dialog');
const requestForm = document.querySelector('#request-form');
const requestError = document.querySelector('#request-error');
const requestSuccess = document.querySelector('#request-success');
const requestTitle = document.querySelector('#request-title');
const requestIntro = document.querySelector('#request-intro');
const sendButton = requestForm.querySelector('button[type="submit"]');

function persistCart() {
  try {
    localStorage.setItem(cartKey, JSON.stringify([...cart.values()]));
  } catch {
    // The estimate still works when browser storage is unavailable.
  }
}

function syncCardButtons() {
  for (const button of grid.querySelectorAll('[data-service]')) {
    const service = catalog.get(button.dataset.service);
    const selected = cart.has(service.id);
    button.setAttribute('aria-pressed', String(selected));
    button.setAttribute('aria-label', selected ? `Remove ${service.name} from estimate` : `Add ${service.name} to estimate`);
    button.textContent = selected ? '✓' : '+';
  }
}

function renderCatalog() {
  const visibleServices = services.filter(({ category }) => filter === 'all' || filter === category);
  grid.innerHTML = visibleServices.map((service) => {
    const billingUnit = service.unit === 'hours' ? 'hr' : service.unit;
    return `
      <article class="service-card">
        <div class="service-art ${service.id}"><span class="card-tag">${categories[service.category]}</span></div>
        <div class="service-copy">
          <h3>${escapeHtml(service.name)}</h3>
          <p>${escapeHtml(service.description)}</p>
          <div class="card-bottom">
            <span class="rate"><strong>${money(service.rate)}</strong> / ${escapeHtml(billingUnit)}</span>
            <button type="button" class="add-service" data-service="${service.id}"></button>
          </div>
        </div>
      </article>`;
  }).join('');
  syncCardButtons();
}

function updateTotals() {
  const { lines, total } = estimate([...cart.values()]);
  for (const line of lines) {
    const amount = estimateItems.querySelector(`[data-line-amount="${line.id}"]`);
    amount.textContent = invalidQuantities.has(line.id) ? '—' : money(line.total);
  }
  document.querySelector('#cart-count').textContent = cart.size;
  document.querySelector('#estimate-count').textContent = `${cart.size} ${cart.size === 1 ? 'service' : 'services'} selected`;
  estimateBasis.hidden = !lines.some(({ frequency }) => frequency !== 'once');
  estimateTotal.textContent = invalidQuantities.size ? '—' : money(total);
  requestButton.disabled = cart.size === 0 || invalidQuantities.size > 0 || sending;
}

function renderEstimate() {
  if (cart.size === 0) {
    estimateItems.innerHTML = `
      <div class="empty">
        <span class="empty-icon" aria-hidden="true">+</span>
        <strong>Start with a service</strong>
        <span>Add from the menu to get an estimate.</span>
      </div>`;
    updateTotals();
    return;
  }

  estimateItems.innerHTML = [...cart.values()].map((item) => {
    const service = catalog.get(item.id);
    const name = escapeHtml(service.name);
    const unit = escapeHtml(service.unit);
    const quantity = invalidQuantities.get(item.id) ?? item.quantity;
    const schedule = service.frequency ? `
      <label>Frequency
        <select data-frequency="${item.id}" aria-label="${name} frequency">
          ${frequencies.map(({ id, label }) => `<option value="${id}" ${id === item.frequency ? 'selected' : ''}>${label}</option>`).join('')}
        </select>
      </label>` : '';
    return `
      <div class="estimate-line">
        <div class="line-heading">
          <b>${name}</b>
          <strong data-line-amount="${item.id}"></strong>
        </div>
        <div class="line-fields">
          <label>Quantity (${unit})
            <input type="number" data-quantity="${item.id}" min="${service.quantityMin}" max="${service.quantityMax}" step="${service.step}"
              value="${quantity}" required aria-label="${name} quantity in ${unit}"
              aria-describedby="minimum-${item.id} quantity-error-${item.id}"
              aria-invalid="${invalidQuantities.has(item.id)}">
          </label>
          ${schedule}
        </div>
        <p class="line-minimum" id="minimum-${item.id}">Minimum ${money(service.minimum)} per visit</p>
        <p class="quantity-error" id="quantity-error-${item.id}" ${invalidQuantities.has(item.id) ? '' : 'hidden'}>Enter ${service.quantityMin.toLocaleString()}–${service.quantityMax.toLocaleString()} ${unit}.</p>
        <button type="button" class="remove-service" data-remove="${item.id}" aria-label="Remove ${name} from estimate">Remove</button>
      </div>`;
  }).join('');
  updateTotals();
}

function addToCart(id, frequency = 'once') {
  if (cart.has(id)) return;
  cart.set(id, { id, quantity: catalog.get(id).defaultQuantity, frequency });
  persistCart();
  syncCardButtons();
  renderEstimate();
}

function removeFromCart(id) {
  cart.delete(id);
  invalidQuantities.delete(id);
  persistCart();
  syncCardButtons();
  renderEstimate();
}

for (const button of filterButtons) {
  button.addEventListener('click', () => {
    filter = button.dataset.filter;
    for (const option of filterButtons) {
      option.setAttribute('aria-pressed', String(option === button));
    }
    renderCatalog();
  });
}

grid.addEventListener('click', (event) => {
  const button = event.target.closest('[data-service]');
  if (!button) return;
  const id = button.dataset.service;
  if (cart.has(id)) removeFromCart(id);
  else addToCart(id);
});

estimateItems.addEventListener('input', (event) => {
  const input = event.target.closest('[data-quantity]');
  if (!input) return;
  const id = input.dataset.quantity;
  const valid = input.validity.valid;
  if (valid) {
    invalidQuantities.delete(id);
    cart.get(id).quantity = input.valueAsNumber;
    persistCart();
  } else {
    invalidQuantities.set(id, input.value);
  }
  input.setAttribute('aria-invalid', String(!valid));
  document.querySelector(`#quantity-error-${id}`).hidden = valid;
  updateTotals();
});

estimateItems.addEventListener('change', (event) => {
  const select = event.target.closest('[data-frequency]');
  if (!select) return;
  cart.get(select.dataset.frequency).frequency = select.value;
  persistCart();
  updateTotals();
});

estimateItems.addEventListener('click', (event) => {
  const button = event.target.closest('[data-remove]');
  if (!button) return;
  removeFromCart(button.dataset.remove);
  const nextFocus = estimateItems.querySelector('[data-quantity]') ?? document.querySelector('.header-quote');
  nextFocus.focus();
});

for (const opener of document.querySelectorAll('[data-open-guide]')) {
  opener.addEventListener('click', () => {
    recommendation = null;
    guideResult.hidden = true;
    for (const option of guideOptions) option.setAttribute('aria-pressed', 'false');
    guideDialog.showModal();
  });
}

for (const option of guideOptions) {
  option.addEventListener('click', () => {
    recommendation = scheduleForNeed[option.dataset.need];
    const service = catalog.get(recommendation.id);
    for (const choice of guideOptions) choice.setAttribute('aria-pressed', String(choice === option));
    const label = recommendation.frequency === 'weekly' ? `Weekly ${service.name}` : service.name;
    guideRecommendation.textContent = `${label}. ${service.description}`;
    addRecommendation.textContent = cart.has(service.id) ? 'View estimate' : 'Add to estimate';
    guideResult.hidden = false;
  });
}

addRecommendation.addEventListener('click', () => {
  if (!recommendation) return;
  addToCart(recommendation.id, recommendation.frequency);
  guideDialog.close();
  estimateItems.querySelector(`[data-quantity="${recommendation.id}"]`).focus({ preventScroll: true });
  document.querySelector('#estimate').scrollIntoView({ block: 'start' });
});

for (const button of document.querySelectorAll('[data-close]')) {
  button.addEventListener('click', () => {
    if (!sending) button.closest('dialog').close();
  });
}
requestDialog.addEventListener('cancel', (event) => {
  if (sending) event.preventDefault();
});

requestButton.addEventListener('click', () => {
  requestTitle.textContent = 'Request service';
  requestIntro.hidden = false;
  requestError.hidden = true;
  requestSuccess.hidden = true;
  requestForm.hidden = false;
  requestDialog.showModal();
  requestForm.elements.name.focus();
});

requestForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  if (sending || cart.size === 0 || invalidQuantities.size > 0) return;
  sending = true;
  requestError.hidden = true;
  sendButton.disabled = true;
  sendButton.textContent = 'Sending…';
  const closeButton = requestDialog.querySelector('.close-dialog');
  closeButton.disabled = true;
  updateTotals();

  try {
    const details = Object.fromEntries(new FormData(requestForm));
    const payload = { ...details, items: [...cart.values()] };
    const snapshot = JSON.stringify(payload);
    if (pendingRequest?.snapshot !== snapshot) {
      pendingRequest = { snapshot, requestId: crypto.randomUUID?.() };
    }
    const response = await fetch('/api/requests', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...payload, requestId: pendingRequest.requestId }),
      signal: AbortSignal.timeout(15000),
    });
    const result = await response.json();
    if (!response.ok) {
      requestError.textContent = result.error ?? 'Could not save your request. Try again.';
      requestError.hidden = false;
      return;
    }
    requestTitle.textContent = 'Request received';
    requestIntro.hidden = true;
    requestForm.hidden = true;
    document.querySelector('#request-reference').textContent = result.reference;
    document.querySelector('#request-final-total').textContent = `Estimated total ${money(result.total)}`;
    requestSuccess.hidden = false;
    requestSuccess.querySelector('button').focus();

    requestForm.reset();
    pendingRequest = null;
    cart.clear();
    persistCart();
    syncCardButtons();
    renderEstimate();
  } catch {
    requestError.textContent = 'Could not confirm your request. Check your connection and try again.';
    requestError.hidden = false;
  } finally {
    sending = false;
    sendButton.disabled = false;
    sendButton.textContent = 'Send service request';
    closeButton.disabled = false;
    updateTotals();
  }
});

renderCatalog();
renderEstimate();
