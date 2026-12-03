const byId = (id) => document.getElementById(id);
const categoryNames = {
  office: 'Office', retail: 'Retail', industrial: 'Industrial',
  healthcare: 'Healthcare', education: 'Education', hospitality: 'Hospitality',
};
const stages = { saved: 'Saved', contacted: 'Contacted', 'do-not-contact': 'Do not contact' };
const dollars = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' });
const saved = new Map();
let nearby = [];
let quoteUrl = '';
let activeId = null;
let activeOpener = null;
let prospectBusy = false;
let draftRecipient = '';
let senderFields = {};

const workspaceStatus = byId('workspace-status');
const searchForm = byId('search-form');
const searchStatus = byId('search-status');
const searchResults = byId('search-results');
const contactFilter = byId('contact-filter');
const savedResults = byId('saved-results');
const stageFilter = byId('stage-filter');
const awardsForm = byId('awards-form');
const awardsStatus = byId('awards-status');
const awardsResults = byId('awards-results');
const prospectDialog = byId('prospect-dialog');
const prospectStatus = byId('prospect-status');
const stageForm = byId('stage-form');
const emailForm = byId('email-form');
const evidenceForm = byId('evidence-form');
const emailSubject = byId('email-subject');
const emailBody = byId('email-body');
const emailLink = byId('open-email');
const clearEvidence = byId('clear-evidence');

function setStatus(element, message = '', error = false) {
  element.textContent = message;
  element.dataset.error = String(error);
}

async function api(path, method = 'GET', data) {
  const options = { method };
  if (data !== undefined) {
    options.headers = { 'Content-Type': 'application/json' };
    options.body = JSON.stringify(data);
  }
  const response = await fetch('/api/admin/' + path, options);
  const body = await response.json();
  if (!response.ok) throw new Error(body.error || 'The request failed. Try again.');
  return body;
}

function showEmpty(container, message) {
  const empty = document.createElement('p');
  empty.className = 'list-empty';
  empty.textContent = message;
  container.replaceChildren(empty);
}

function safeHttp(value) {
  try {
    const url = new URL(value);
    return ['https:', 'http:'].includes(url.protocol) && !url.username && !url.password ? url.href : '';
  } catch {
    return '';
  }
}

function setWebLink(anchor, url) {
  const href = safeHttp(url);
  anchor.hidden = !href;
  if (href) anchor.href = href;
  else anchor.removeAttribute('href');
}

function leadCard(lead) {
  const card = byId('lead-card').content.firstElementChild.cloneNode(true);
  const stored = saved.get(lead.id);
  card.querySelector('.lead-name').textContent = lead.name;
  card.querySelector('.lead-category').textContent = categoryNames[lead.category] ?? 'Business';
  card.querySelector('.lead-address').textContent = lead.address || 'Address is unavailable in map data.';
  card.querySelector('.lead-distance').textContent = Number.isFinite(lead.distance)
    ? lead.distance.toFixed(1) + ' mi from search center'
    : '';
  card.querySelector('.lead-email').textContent = lead.email ?? '';
  card.querySelector('.lead-phone').textContent = lead.phone ?? '';
  setWebLink(card.querySelector('.lead-website'), lead.website);
  setWebLink(card.querySelector('.lead-source'), lead.sourceUrl);

  const actions = card.querySelector('.lead-actions');
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'button ' + (stored ? 'button-outline' : 'button-dark');
  button.textContent = stored ? 'Review prospect' : 'Save prospect';
  button.setAttribute('aria-label', button.textContent + ' · ' + lead.name);
  button.dataset.prospect = lead.id;
  actions.append(button);

  if (stored) {
    const stage = document.createElement('span');
    stage.className = 'stage-tag';
    stage.dataset.stage = stored.status;
    stage.textContent = stages[stored.status];
    actions.append(stage);
    if (stored.evidence) {
      const evidence = document.createElement('a');
      evidence.className = 'evidence-tag';
      evidence.target = '_blank';
      evidence.rel = 'noopener noreferrer';
      const amount = Number.isFinite(stored.evidence.amount) ? ' · ' + dollars.format(stored.evidence.amount) : '';
      evidence.textContent = stored.evidence.vendor + amount;
      setWebLink(evidence, stored.evidence.sourceUrl);
      actions.append(evidence);
    }
  }

  button.addEventListener('click', async () => {
    if (saved.has(lead.id)) {
      openProspect(lead.id, button);
      return;
    }
    button.disabled = true;
    button.textContent = 'Saving…';
    setStatus(workspaceStatus);
    try {
      const { lead: added } = await api('leads', 'POST', lead);
      const hadFocus = document.activeElement === button;
      saved.set(added.id, added);
      renderSaved();
      renderSearch();
      if (hadFocus) prospectButton(searchResults, added.id)?.focus();
      setStatus(workspaceStatus, added.name + ' was saved.');
    } catch (error) {
      setStatus(workspaceStatus, error.message, true);
      button.disabled = false;
      button.textContent = 'Save prospect';
    }
  });
  return card;
}

function prospectButton(container, id) {
  return container.querySelector('[data-prospect="' + CSS.escape(id) + '"]');
}

function renderSaved() {
  byId('saved-count').textContent = saved.size;
  const stage = stageFilter.value;
  const visible = [...saved.values()].filter((lead) => stage === 'all' || lead.status === stage);
  if (!visible.length) {
    showEmpty(savedResults, stage === 'all' ? 'Save businesses from a search to start your prospect list.' : 'No prospects in this stage.');
    return;
  }
  savedResults.replaceChildren(...visible.map(leadCard));
}

function renderSearch() {
  if (!nearby.length) return;
  const visible = nearby.filter((lead) => contactFilter.value === 'all' || lead[contactFilter.value]);
  byId('results-count').textContent = visible.length + ' of ' + nearby.length + ' results shown';
  if (visible.length) searchResults.replaceChildren(...visible.map(leadCard));
  else showEmpty(searchResults, 'None of these listings publish the selected contact detail.');
}

function updateProspect(lead) {
  stageForm.elements.status.value = lead.status;
  const suppressed = lead.status === 'do-not-contact';
  byId('outreach-tools').hidden = suppressed;
  byId('outreach-suppressed').hidden = !suppressed;
  if (suppressed) resetEmailDraft();
  evidenceForm.elements.vendor.value = lead.evidence?.vendor ?? '';
  evidenceForm.elements.amount.value = lead.evidence?.amount ?? '';
  evidenceForm.elements.sourceUrl.value = lead.evidence?.sourceUrl ?? '';
  setWebLink(byId('evidence-link'), lead.evidence?.sourceUrl);
  clearEvidence.hidden = !lead.evidence;
}

function resetEmailDraft() {
  draftRecipient = '';
  byId('email-draft').hidden = true;
  emailLink.removeAttribute('href');
}

function openProspect(id, opener) {
  activeId = id;
  activeOpener = opener.closest('.result-list');
  const lead = saved.get(id);
  setStatus(prospectStatus);
  byId('prospect-title').textContent = lead.name;
  byId('prospect-address').textContent = lead.address || 'Address unavailable';
  prospectDialog.querySelectorAll('details').forEach((details) => { details.open = false; });
  emailForm.reset();
  emailForm.elements.recipient.value = lead.email ?? '';
  emailForm.elements.sender.value = senderFields.sender ?? '';
  emailForm.elements.quoteUrl.value = senderFields.quoteUrl ?? quoteUrl;
  emailForm.elements.mailingAddress.value = senderFields.mailingAddress ?? '';
  resetEmailDraft();
  byId('call-script').textContent = 'Hi, this is [your name] with EverWork. Could you point me to the person who handles commercial cleaning for '
    + lead.name + '? We offer floor care, custodial cleaning, and exterior cleaning. Is there a good way to share our service menu?';
  const phone = (lead.phone ?? '').split(/[;,#]|\s*(?:ext\.?|x)\s*\d/i)[0].replace(/[^+\d]/g, '');
  const hasPhone = /^\+?\d{7,15}$/.test(phone);
  const dialer = byId('open-dialer');
  dialer.hidden = !hasPhone;
  byId('no-phone').hidden = hasPhone;
  if (hasPhone) dialer.href = 'tel:' + phone;
  else dialer.removeAttribute('href');
  updateProspect(lead);
  prospectDialog.showModal();
}

async function patchProspect(changes, message) {
  if (prospectBusy) return;
  prospectBusy = true;
  setStatus(prospectStatus, 'Saving…');
  const buttons = [...prospectDialog.querySelectorAll('#stage-form button, #evidence-form button, [data-close]')];
  buttons.forEach((button) => { button.disabled = true; });
  try {
    const { lead } = await api('leads', 'PATCH', { id: activeId, ...changes });
    saved.set(lead.id, lead);
    updateProspect(lead);
    renderSaved();
    renderSearch();
    setStatus(prospectStatus, message);
  } catch (error) {
    setStatus(prospectStatus, error.message, true);
  } finally {
    prospectBusy = false;
    buttons.forEach((button) => { button.disabled = false; });
  }
}

stageForm.addEventListener('submit', (event) => {
  event.preventDefault();
  patchProspect({ status: stageForm.elements.status.value }, 'Stage updated.');
});

evidenceForm.addEventListener('submit', (event) => {
  event.preventDefault();
  const { vendor, amount, sourceUrl } = Object.fromEntries(new FormData(evidenceForm));
  if (!safeHttp(sourceUrl)) {
    setStatus(prospectStatus, 'Enter a source link starting with https:// or http://.', true);
    evidenceForm.elements.sourceUrl.focus();
    return;
  }
  patchProspect({ evidence: { vendor, amount: amount ? Number(amount) : null, sourceUrl } }, 'Prior service record saved.');
});

clearEvidence.addEventListener('click', () => patchProspect({ evidence: null }, 'Prior service record removed.'));

function updateEmailLink() {
  const recipient = encodeURIComponent(draftRecipient).replaceAll('%40', '@');
  emailLink.href = 'mailto:' + recipient + '?subject=' + encodeURIComponent(emailSubject.value)
    + '&body=' + encodeURIComponent(emailBody.value);
}

emailForm.addEventListener('submit', (event) => {
  event.preventDefault();
  const lead = saved.get(activeId);
  if (lead.status === 'do-not-contact') return;
  const fields = Object.fromEntries(new FormData(emailForm));
  fields.sender = fields.sender.trim();
  fields.mailingAddress = fields.mailingAddress.trim();
  fields.quoteUrl = fields.quoteUrl.trim();
  if (!fields.sender || !fields.mailingAddress || (fields.quoteUrl && !safeHttp(fields.quoteUrl))) {
    setStatus(prospectStatus, 'Enter your name, a mailing address, and a valid website link if you have one.', true);
    return;
  }
  senderFields = { sender: fields.sender, mailingAddress: fields.mailingAddress, quoteUrl: fields.quoteUrl };
  draftRecipient = fields.recipient.trim();
  emailSubject.value = ('Commercial cleaning for ' + lead.name).slice(0, 180);
  const nextStep = fields.quoteUrl
    ? 'You can see our service menu and request an estimate here: ' + safeHttp(fields.quoteUrl)
    : 'If you’re reviewing vendors, I’d be happy to send our service menu or put together an estimate.';
  emailBody.value = [
    'Hello ' + lead.name + ' team,',
    'I’m ' + fields.sender + ' with EverWork. We help Southern California properties with floor buffing, stripping and waxing, custodial cleaning, pressure washing, and high dusting.',
    nextStep,
    'Thanks,\n' + fields.sender + '\nEverWork\n' + fields.mailingAddress,
    'If you’d prefer to hear no further from EverWork, reply “opt out.”',
  ].join('\n\n');
  byId('email-draft').hidden = false;
  setStatus(prospectStatus);
  updateEmailLink();
  emailBody.focus();
});

emailSubject.addEventListener('input', updateEmailLink);
emailBody.addEventListener('input', updateEmailLink);
emailForm.elements.recipient.addEventListener('input', resetEmailDraft);

prospectDialog.querySelector('[data-close]').addEventListener('click', () => prospectDialog.close());
prospectDialog.addEventListener('cancel', (event) => {
  if (prospectBusy) event.preventDefault();
});
prospectDialog.addEventListener('close', () => {
  const next = prospectButton(activeOpener, activeId) ?? document.querySelector('[aria-current="page"]');
  next?.focus();
  activeId = null;
  activeOpener = null;
});

const workspaceNav = [...document.querySelectorAll('[data-view]')];
const panels = [...document.querySelectorAll('[data-panel]')];
for (const button of workspaceNav) {
  button.addEventListener('click', () => {
    for (const option of workspaceNav) {
      if (option === button) option.setAttribute('aria-current', 'page');
      else option.removeAttribute('aria-current');
    }
    for (const panel of panels) panel.hidden = panel.dataset.panel !== button.dataset.view;
    setStatus(workspaceStatus);
  });
}

searchForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  const { location, radius, category } = Object.fromEntries(new FormData(searchForm));
  const button = searchForm.querySelector('button[type="submit"]');
  if (button.disabled) return;
  button.disabled = true;
  nearby = [];
  byId('results-count').textContent = '';
  byId('contact-filter-label').hidden = true;
  searchResults.replaceChildren();
  setStatus(searchStatus, 'Searching published map listings…');
  try {
    const { center, leads } = await api('leads/search', 'POST', { location: location.trim(), radius: Number(radius), category });
    nearby = leads;
    setStatus(searchStatus, 'Search center · ' + center.label);
    if (leads.length) {
      byId('contact-filter-label').hidden = false;
      renderSearch();
    }
    else showEmpty(searchResults, 'No published listings match this search. Try a different radius or business type.');
  } catch (error) {
    setStatus(searchStatus, error.message, true);
  } finally {
    button.disabled = false;
  }
});

function awardCard(award) {
  const card = byId('award-card').content.firstElementChild.cloneNode(true);
  const date = award.date ? ' · Performance start ' + award.date : '';
  const location = typeof award.location === 'string' ? award.location : '';
  card.querySelector('.award-meta').textContent = location + date;
  card.querySelector('.lead-name').textContent = award.title || 'Federal cleaning award';
  card.querySelector('.award-vendor').textContent = award.vendor;
  card.querySelector('.award-value strong').textContent = Number.isFinite(award.amount) ? dollars.format(award.amount) : 'Unavailable';
  setWebLink(card.querySelector('.award-value a'), award.sourceUrl);
  return card;
}

awardsForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  const city = awardsForm.elements.city.value.trim();
  const button = awardsForm.querySelector('button[type="submit"]');
  if (button.disabled) return;
  button.disabled = true;
  byId('awards-count').textContent = '';
  awardsResults.replaceChildren();
  setStatus(awardsStatus, 'Checking federal award records…');
  try {
    const { awards } = await api('awards?city=' + encodeURIComponent(city));
    byId('awards-count').textContent = awards.length + (awards.length === 1 ? ' award' : ' awards');
    setStatus(awardsStatus);
    if (awards.length) awardsResults.replaceChildren(...awards.map(awardCard));
    else showEmpty(awardsResults, 'No matching recent federal cleaning awards were found.');
  } catch (error) {
    setStatus(awardsStatus, error.message, true);
  } finally {
    button.disabled = false;
  }
});

contactFilter.addEventListener('change', renderSearch);
stageFilter.addEventListener('change', renderSaved);
showEmpty(searchResults, 'Enter a city or ZIP code to bring up nearby businesses.');
showEmpty(awardsResults, 'Enter a city or county to see published cleaning awards, providers, and amounts.');
showEmpty(savedResults, 'Loading saved prospects…');
try {
  const result = await api('leads');
  quoteUrl = result.quoteUrl ?? '';
  for (const lead of result.leads) saved.set(lead.id, lead);
  renderSaved();
} catch (error) {
  showEmpty(savedResults, 'Saved prospects are currently unavailable.');
  setStatus(workspaceStatus, error.message, true);
}
