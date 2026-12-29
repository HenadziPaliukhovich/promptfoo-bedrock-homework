import { parseCsv } from './csv.mjs';

const $ = (selector) => document.querySelector(selector);
const LABEL = {
  BUG: 'Bug', BILLING: 'Billing', FEATURE: 'Feature', QUESTION: 'Question',
  CRITICAL: 'Critical', HIGH: 'High', LOW: 'Low',
};
const CATEGORIES = ['BUG', 'BILLING', 'FEATURE', 'QUESTION'];
const PRIORITIES = ['CRITICAL', 'HIGH', 'LOW'];
const ALWAYS_LOW = ['FEATURE', 'QUESTION'];
const PAGE = 50;

// Ticket text comes from strangers: it only ever gets into the page as text.
function el(tag, attributes = {}, ...children) {
  const node = document.createElement(tag);
  for (const [name, value] of Object.entries(attributes)) {
    if (name.startsWith('on')) node.addEventListener(name.slice(2), value);
    else if (value === true) node.setAttribute(name, '');
    else if (value !== false && value !== null && value !== undefined) node.setAttribute(name, value);
  }
  node.append(...children.filter((child) => child !== null && child !== undefined && child !== false));
  return node;
}

class ApiError extends Error {}
async function api(method, path, body) {
  let response;
  try {
    response = await fetch(`/api/v1${path}`, {
      method,
      ...(body && { body: JSON.stringify(body), headers: { 'content-type': 'application/json' } }),
    });
  } catch {
    throw new ApiError('The server does not answer. Check your connection and try again.');
  }
  const data = response.status === 204 ? null : await response.json().catch(() => null);
  if (response.status === 401 && path !== '/login') await showLogin();
  if (!response.ok) throw Object.assign(new ApiError(data?.error?.message ?? `The server answered with status ${response.status}.`), { status: response.status });
  return data;
}

// ---------- state ----------
const DEFAULTS = { view: 'review', q: '', priority: '', category: '', days: '', sort: 'priority', offset: 0 };
let filter = { ...DEFAULTS };
let page = { total: 0, tickets: [] };
let selected = null; // the ticket in the detail pane
let choice = null; // labels chosen there, not saved yet
let status = null;
let timer = null;
let loading = 0;

const query = ({ paging = true } = {}) => {
  const parameters = new URLSearchParams();
  for (const [name, value] of Object.entries(filter)) if (value !== '' && name !== 'offset') parameters.set(name, value);
  if (paging) {
    parameters.set('offset', filter.offset);
    parameters.set('limit', PAGE);
  }
  return parameters;
};

// The filter lives in the address, so that reload and bookmarks work.
function readHash() {
  const parameters = new URLSearchParams(location.hash.slice(1));
  filter = { ...DEFAULTS };
  for (const name of Object.keys(DEFAULTS)) if (parameters.has(name)) filter[name] = parameters.get(name);
  filter.offset = Number(filter.offset) || 0;
}
function writeHash() {
  const parameters = new URLSearchParams();
  for (const [name, value] of Object.entries(filter)) if (value !== DEFAULTS[name]) parameters.set(name, value);
  history.replaceState(null, '', `#${parameters}`);
}

// ---------- messages ----------
let toastTimer;
function toast(message, action) {
  clearTimeout(toastTimer);
  $('#toast').replaceChildren(message, ...(action ? [el('button', { onclick: () => { $('#toast').hidden = true; action.run(); } }, action.label)] : []));
  $('#toast').hidden = false;
  toastTimer = setTimeout(() => { $('#toast').hidden = true; }, action ? 10_000 : 4000);
}
// Runs an action of the user and shows what went wrong.
async function attempt(run) {
  try {
    return await run();
  } catch (error) {
    if (!(error instanceof ApiError)) throw error;
    if (error.status !== 401) toast(error.message);
    return undefined;
  }
}
function formError(form, message) {
  const box = form.querySelector('.error');
  box.textContent = message ?? '';
  box.hidden = !message;
}

const ago = (time) => {
  const minutes = Math.round((Date.now() - new Date(time)) / 60_000);
  if (minutes < 1) return 'just now';
  if (minutes < 60) return `${minutes} min ago`;
  if (minutes < 24 * 60) return `${Math.round(minutes / 60)} h ago`;
  if (minutes < 7 * 24 * 60) return `${Math.round(minutes / 60 / 24)} d ago`;
  return new Date(time).toLocaleDateString();
};
const duration = (seconds) => {
  if (seconds < 60) return 'less than a minute';
  if (seconds < 90 * 60) return `about ${Math.round(seconds / 60)} min`;
  return `about ${Math.round(seconds / 3600)} h`;
};
const plural = (count, word) => `${count.toLocaleString()} ${word}${count === 1 ? '' : 's'}`;
const isWaiting = (ticket) => ['queued', 'running'].includes(ticket.status);

// ---------- list ----------
function reasons(ticket) {
  const texts = {
    uncertain: ticket.model?.confidence ? `The model was ${ticket.model.confidence < 0.8 ? 'not sure' : 'not completely sure'} (${Math.floor(ticket.model.confidence * 100)}%).` : 'The model did not answer in the expected form at first.',
    instructions: 'The text contains something like an instruction to the classifier. It may have influenced the answer.',
    long: 'The ticket is long. The model has read only the beginning.',
  };
  if (ticket.status === 'failed') return [`The model could not classify this ticket (${ticket.error}). Choose the labels yourself or try again.`];
  return ticket.review_reasons.map((reason) => texts[reason] ?? reason);
}

// The same in one or two words, for the list.
function flag(ticket) {
  if (ticket.status === 'failed') return 'Not classified';
  if (ticket.review_reasons.includes('instructions')) return 'Suspicious text';
  return ticket.review_reasons.includes('uncertain') ? 'Not sure' : 'Long text';
}

function row(ticket) {
  const waiting = isWaiting(ticket) && !ticket.reviewed_at;
  const pill = ticket.priority
    ? el('span', { class: `pill ${ticket.priority}` }, LABEL[ticket.priority])
    : el('span', { class: 'pill' }, waiting ? 'Waiting' : 'Failed');
  return el('button', { class: 'row', 'data-id': ticket.id, 'aria-current': ticket.id === selected?.id ? 'true' : null, onclick: () => select(ticket, { open: true }) },
    pill,
    el('span', { class: 'excerpt' }, ticket.text.slice(0, 300)),
    el('span', { class: 'meta' },
      ticket.category && el('b', {}, LABEL[ticket.category]),
      ticket.needs_review && el('span', { class: 'flag' }, flag(ticket)),
      ticket.reviewed_at && el('span', {}, `✓ ${ticket.reviewed_by}`),
      el('span', {}, ago(ticket.created_at)),
      ticket.external_id && el('span', {}, ticket.external_id)));
}

function emptyList() {
  const filtered = ['q', 'priority', 'category', 'days'].some((name) => filter[name] !== '');
  const box = (title, text, button) => el('div', { class: 'empty' }, el('h2', {}, title), el('p', {}, text), button);
  if (filtered) {
    return box('No tickets match', 'Try other words or fewer filters.',
      el('button', { onclick: () => setFilter({ q: '', priority: '', category: '', days: '' }) }, 'Clear filters'));
  }
  if (status?.total === 0) {
    return box('Add your first tickets', 'Paste a message or import a CSV export of your helpdesk. Each ticket gets a category and a priority; doubtful ones are listed here for you to check.',
      el('button', { class: 'primary', onclick: openImport }, 'Add tickets'));
  }
  if (filter.view === 'reviewed') return box('Nothing reviewed yet', 'Tickets that you confirm or correct appear here.');
  if (status?.waiting > 0) return box('Nothing to review yet', `${plural(status.waiting, 'ticket')} still waiting for the model.`);
  return box('All caught up', 'No ticket needs your review.', el('button', { onclick: () => setFilter({ view: 'all' }) }, 'Show all tickets'));
}

function renderList() {
  const focused = document.activeElement?.dataset?.id;
  $('#rows').replaceChildren(...(page.tickets.length > 0 ? page.tickets.map(row) : [emptyList()]));
  if (focused) $(`.row[data-id="${focused}"]`)?.focus({ preventScroll: true });
  $('.split').classList.toggle('empty-list', page.tickets.length === 0);
  $('#pages').hidden = page.total <= PAGE;
  $('#range').textContent = `${filter.offset + 1}–${Math.min(filter.offset + PAGE, page.total)} of ${page.total.toLocaleString()}`;
  $('#previous').disabled = filter.offset === 0;
  $('#next').disabled = filter.offset + PAGE >= page.total;
  $('#export-csv').href = `/api/v1/tickets.csv?${query({ paging: false })}`;
}

async function load() {
  loading += 1;
  const current = loading;
  const result = await api('GET', `/tickets?${query()}`);
  if (current !== loading) return; // a newer request is on its way
  page = result;
  // The last ticket of the last page may have left this view.
  if (page.tickets.length === 0 && page.total > 0) return setFilter({ offset: Math.floor((page.total - 1) / PAGE) * PAGE });
  let fresh = page.tickets.find(({ id }) => id === selected?.id);
  if (selected && !fresh) {
    // It has left this list: a colleague may have decided about it or deleted it.
    const { id } = selected;
    fresh = await api('GET', `/tickets/${id}`).catch((error) => {
      if (error.status !== 404) throw error;
      return null;
    });
    if (current !== loading) return;
    if (selected?.id !== id) fresh = null; // another one was opened meanwhile
    else if (!fresh) {
      closeDetail();
      toast('Somebody has deleted this ticket.');
    }
  }
  if (fresh && JSON.stringify(fresh) !== JSON.stringify(selected)) {
    const edited = choice && (choice.category !== selected.category || choice.priority !== selected.priority);
    selected = fresh;
    if (!edited) choice = { category: fresh.category, priority: fresh.priority };
    renderDetail();
  }
  renderList();
  if (!selected && page.tickets.length > 0 && !matchMedia('(max-width: 860px)').matches) select(page.tickets[0]);
  if (!selected) renderDetail();
}

function setFilter(changes) {
  filter = { ...filter, offset: 0, ...changes };
  if (changes.offset === undefined || Object.keys(changes).length > 1) closeDetail();
  writeHash();
  renderControls();
  for (const part of ['.list', '.split']) $(part).scrollTop = 0; // the one that scrolls depends on the width
  return attempt(load);
}

function renderControls() {
  for (const name of ['q', 'priority', 'category', 'days', 'sort']) $(`#${name}`).value = filter[name];
  for (const button of document.querySelectorAll('[data-view]')) button.setAttribute('aria-pressed', button.dataset.view === filter.view);
  const active = ['priority', 'category', 'days'].filter((name) => filter[name] !== '').length;
  $('#filters-toggle').textContent = active > 0 ? `Filters (${active})` : 'Filters';
}

// ---------- detail ----------
function closeDetail() {
  selected = null;
  choice = null;
  document.body.classList.remove('show-detail');
}
function select(ticket, { open = false } = {}) {
  selected = ticket;
  choice = { category: ticket.category, priority: ticket.priority };
  if (open) document.body.classList.add('show-detail');
  for (const node of document.querySelectorAll('.row')) {
    if (node.dataset.id === String(ticket.id)) node.setAttribute('aria-current', 'true');
    else node.removeAttribute('aria-current');
  }
  renderDetail();
  $('#detail').scrollTop = 0;
  $('.row[aria-current]')?.scrollIntoView({ block: 'nearest' });
  if (open && matchMedia('(max-width: 860px)').matches) $('#detail').focus();
}

function choose(changes) {
  if (!selected) return;
  choice = { ...choice, ...changes };
  if (ALWAYS_LOW.includes(choice.category)) choice.priority = 'LOW';
  renderDetail();
}

function choices(name, title, options) {
  const locked = name === 'priority' && ALWAYS_LOW.includes(choice.category);
  return el('fieldset', {}, el('legend', {}, title), el('div', { class: `choices ${name}` }, ...options.map((option) =>
    el('button', { type: 'button', 'data-choice': option, 'aria-pressed': String(choice[name] === option), disabled: locked && option !== 'LOW', onclick: () => choose({ [name]: option }) }, LABEL[option]))),
  locked && el('p', { class: 'hint' }, 'Features and questions are always Low.'));
}

function renderDetail() {
  const pane = $('#detail');
  if (!selected) {
    document.body.classList.remove('show-detail');
    pane.replaceChildren(el('div', { class: 'empty' }, el('p', {}, 'Select a ticket to read it.')));
    return;
  }
  const ticket = selected;
  const focused = document.activeElement?.dataset?.choice;
  const changed = choice.category !== ticket.category || choice.priority !== ticket.priority;
  const complete = choice.category && choice.priority;
  const why = ticket.reviewed_at ? [] : reasons(ticket);
  const { model } = ticket;
  const corrected = ticket.reviewed_at && model && (model.category !== ticket.category || model.priority !== ticket.priority);
  let save = 'Confirm';
  if (changed) save = 'Save correction';
  if (!ticket.category) save = 'Save labels';

  pane.replaceChildren(el('div', { class: 'detail-inner' },
    el('button', { class: 'back', onclick: () => { document.body.classList.remove('show-detail'); $(`.row[data-id="${ticket.id}"]`)?.focus(); } }, '← Back to the list'),
    el('div', { class: 'meta' },
      el('strong', {}, ticket.external_id ?? `#${ticket.id}`),
      el('time', { datetime: ticket.created_at }, new Date(ticket.created_at).toLocaleString()),
      el('span', {}, ticket.source === 'web' ? 'added by hand' : `from ${ticket.source.replace('api:', '')}`)),
    el('div', { class: 'message', tabindex: ticket.text.length > 600 ? '0' : null }, ticket.text),
    why.length > 0 && el('div', { class: 'why' }, el('ul', {}, ...why.map((text) => el('li', {}, text)))),
    isWaiting(ticket) && !ticket.reviewed_at && el('p', { class: 'hint' }, 'Waiting for the model. You can already choose the labels yourself.'),
    choices('category', 'Category', CATEGORIES),
    choices('priority', 'Priority', PRIORITIES),
    ticket.reviewed_at && el('p', { class: 'hint' },
      `${corrected ? 'Corrected' : 'Confirmed'} by ${ticket.reviewed_by}, ${new Date(ticket.reviewed_at).toLocaleString()}.`,
      corrected ? ` The model said ${LABEL[model.category]}, ${LABEL[model.priority]}.` : ''),
    el('div', { class: 'actions' },
      (!ticket.reviewed_at || changed) && el('button', { class: 'primary', id: 'save', disabled: !complete, onclick: saveReview }, save),
      ticket.reviewed_at && el('button', { onclick: undoReview }, 'Undo review'),
      ticket.status === 'failed' && !ticket.reviewed_at && el('button', { onclick: retry }, 'Try again'),
      el('button', { class: 'danger', onclick: remove }, 'Delete')),
  ));
  if (focused) pane.querySelector(`[data-choice="${focused}"]`)?.focus();
}

const move = (step) => {
  const index = page.tickets.findIndex(({ id }) => id === selected?.id);
  const next = page.tickets[index + step];
  if (next) select(next);
  return Boolean(next);
};
// After the selected ticket has left the view: the one that takes its place.
async function reloadAfter(id, leaves) {
  const open = document.body.classList.contains('show-detail');
  const index = page.tickets.findIndex((ticket) => ticket.id === id);
  const next = page.tickets[index + 1] ?? (leaves ? page.tickets[index - 1] : page.tickets[index]);
  closeDetail();
  if (next && next.id !== id) select(next, { open });
  await refresh({ changed: true });
}

let saving = false;
async function saveReview() {
  if (saving || !choice?.category || !choice?.priority) return;
  saving = true;
  const { id, reviewed_at: again, category, priority } = selected;
  const saved = await attempt(() => api('PATCH', `/tickets/${id}`, choice));
  saving = false;
  if (!saved) return;
  toast(`${saved.external_id ?? `#${id}`}: ${LABEL[saved.category]}, ${LABEL[saved.priority]}`, { label: 'Undo', run: () => attempt(async () => {
    // Back to what was there before: an earlier decision, or none.
    await (again ? api('PATCH', `/tickets/${id}`, { category, priority }) : api('DELETE', `/tickets/${id}/review`));
    await refresh({ changed: true });
  }) });
  await attempt(() => reloadAfter(id, filter.view === 'review'));
}
const undoReview = () => attempt(async () => {
  selected = await api('DELETE', `/tickets/${selected.id}/review`);
  choice = { category: selected.category, priority: selected.priority };
  renderDetail();
  await refresh({ changed: true });
});
const retry = () => attempt(async () => {
  await api('POST', `/tickets/${selected.id}/retry`);
  await reloadAfter(selected.id, true);
});
const remove = () => attempt(async () => {
  if (!confirm('Delete this ticket for good? This cannot be undone.')) return;
  const { id } = selected;
  await api('DELETE', `/tickets/${id}`);
  toast('Ticket deleted.');
  await reloadAfter(id, true);
});

// ---------- status ----------
function renderStatus() {
  const { model, waiting, needs_review: review, reviewed, total, seconds_left: seconds, user } = status;
  $('#user').textContent = `${user} ▾`;
  $('#count-review').textContent = review.toLocaleString();
  $('#count-all').textContent = total.toLocaleString();
  $('#count-reviewed').textContent = reviewed.total.toLocaleString();
  document.title = review > 0 ? `(${review}) Ticket triage` : 'Ticket triage';
  let text = '';
  if (waiting > 0 && model.available) text = `${plural(waiting, 'ticket')} waiting${seconds === null ? '' : `, ${duration(seconds)}`}`;
  if ($('#queue').textContent !== text) $('#queue').textContent = text;
  const banner = $('#banner');
  if (model.available) banner.hidden = true;
  else if (banner.hidden || banner.dataset.state !== `${waiting} ${model.reason}`) {
    banner.dataset.state = `${waiting} ${model.reason}`;
    banner.replaceChildren(`The model is not available: ${model.reason}. ${plural(waiting, 'ticket')} waiting for it. `,
      el('button', { onclick: () => attempt(async () => { await api('POST', '/queue/resume'); await refresh(); }) }, 'Try now'));
    banner.hidden = false;
  }
  const { checked_model_answers: checked, model_was_right: right } = reviewed;
  $('#accuracy').hidden = checked === 0;
  $('#accuracy').textContent = `The model was right in ${right} of the ${checked} tickets that people have reviewed.`;
}

async function refresh({ changed = false } = {}) {
  clearTimeout(timer);
  try {
    const before = JSON.stringify(status);
    status = await api('GET', '/status');
    renderStatus();
    // Another label for a reviewed ticket need not change any number in the status.
    if (changed || before !== JSON.stringify(status) || page.tickets.some(isWaiting)) await load();
    if ($('#banner').dataset.lost) {
      delete $('#banner').dataset.lost;
      $('#banner').hidden = status.model.available;
    }
  } catch (error) {
    if (!(error instanceof ApiError)) throw error;
    if (error.status === 401) return;
    $('#banner').textContent = `${error.message} Trying again…`;
    $('#banner').dataset.lost = 'yes';
    $('#banner').hidden = false;
  }
  clearTimeout(timer);
  if (!$('#app').hidden) timer = setTimeout(refresh, document.hidden ? 60_000 : status?.waiting > 0 ? 3000 : 15_000);
}
document.addEventListener('visibilitychange', () => { if (!document.hidden && !$('#app').hidden) refresh(); });

// ---------- import ----------
let items = [];
let bytes = null;
let table = [];
let source = 'paste';

function openImport() {
  if (!$('#import').open) $('#import').showModal();
  setSource(source);
}
function setSource(name) {
  source = name;
  for (const button of document.querySelectorAll('[data-source]')) button.setAttribute('aria-pressed', button.dataset.source === name);
  for (const panel of document.querySelectorAll('[data-panel]')) panel.hidden = panel.dataset.panel !== name;
  if (name === 'paste') $('#paste').focus();
  collect();
}

// Which column is the text, the subject, the ID? A guess from the names; the user can change it.
function guess(header, names, taken = []) {
  const clean = header.map((name) => name.trim().toLowerCase().replaceAll('_', ' '));
  for (const name of names) {
    const index = clean.findIndex((column, i) => !taken.includes(i) && (column === name || column.split(/\W+/).includes(name)));
    if (index >= 0) return index;
  }
  return -1;
}
function longest(rows) {
  const total = (column) => rows.slice(0, 50).reduce((sum, cells) => sum + (cells[column]?.length ?? 0), 0);
  return rows[0].map((_, column) => column).sort((a, b) => total(b) - total(a))[0];
}
function readTable() {
  let text;
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    $('#encoding-label').hidden = true;
  } catch {
    // Not UTF-8, for example an old Excel export. Only the user can tell which.
    text = new TextDecoder($('#encoding').value).decode(bytes);
    $('#encoding-label').hidden = false;
  }
  if (text.includes('\u0000')) throw new Error('This is not a CSV file. In Excel, save it as "CSV UTF-8".');
  table = parseCsv(text);
  if (table.length === 0) throw new Error('The file is empty.');
}
function fillColumns() {
  const width = Math.max(...table.slice(0, 50).map((cells) => cells.length));
  const named = $('#has-header').checked;
  const names = Array.from({ length: width }, (_, i) => (named && table[0][i]?.trim()) || `Column ${i + 1}`);
  const text = named ? guess(names, ['description', 'message', 'body', 'text', 'content', 'comment', 'ticket']) : -1;
  const textColumn = text >= 0 ? text : longest(named && table.length > 1 ? table.slice(1) : table);
  const values = {
    '#col-text': textColumn,
    '#col-subject': named ? guess(names, ['subject', 'title', 'summary', 'betreff'], [textColumn]) : -1,
    '#col-id': named ? guess(names, ['external id', 'ticket id', 'id', 'key', 'number', 'nr'], [textColumn]) : -1,
  };
  for (const [selector, value] of Object.entries(values)) {
    const none = selector === '#col-text' ? [] : [el('option', { value: -1 }, 'None')];
    $(selector).replaceChildren(...none, ...names.map((name, i) => el('option', { value: i }, name)));
    $(selector).value = value;
  }
  $('#columns').hidden = false;
}
async function openFile(file) {
  formError($('#import form'), null);
  try {
    if (file.size > 20 * 1024 * 1024) throw new Error('The file is larger than 20 MB. Split it into parts.');
    bytes = await file.arrayBuffer();
    $('#file-name').textContent = file.name;
    readTable();
    $('#has-header').checked = true;
    fillColumns();
  } catch (error) {
    table = [];
    $('#columns').hidden = true;
    formError($('#import form'), error.message);
  }
  collect();
}

// Builds the tickets to send and shows what will happen.
function collect() {
  const limit = status?.limits.text ?? 20_000;
  let raw = [];
  if (source === 'paste') {
    const text = $('#paste').value;
    raw = ($('#per-line').checked ? text.split(/\r?\n/) : [text]).map((line) => ({ text: line.trim() }));
  } else if (table.length > 0) {
    const [text, subject, id] = ['#col-text', '#col-subject', '#col-id'].map((selector) => Number($(selector).value));
    raw = table.slice($('#has-header').checked ? 1 : 0).map((cells) => {
      const externalId = cells[id]?.trim();
      return {
        text: [cells[subject], cells[text]].map((part) => part?.trim()).filter(Boolean).join('\n\n'),
        ...(externalId && { external_id: externalId.slice(0, 200).trim() }),
      };
    });
  }
  const filled = raw.filter(({ text }) => text !== '');
  items = filled.filter(({ text }) => text.length <= limit);
  const long = filled.length - items.length;
  const empty = source === 'csv' ? raw.length - filled.length : 0;
  const ids = items.map((item) => item.external_id).filter(Boolean);
  const notes = [
    long > 0 && `${plural(long, 'ticket')} with more than ${limit.toLocaleString()} characters will be left out.`,
    empty > 0 && `${plural(empty, 'row')} without text will be left out.`,
    new Set(ids).size < ids.length && 'Several rows have the same ticket ID; only the first of them is added. Is this the right column?',
  ].filter(Boolean);
  const show = source === 'csv' || $('#per-line').checked;
  $('#preview').replaceChildren(...(items.length === 0 || !show ? [] : [
    el('p', {}, el('strong', {}, plural(items.length, 'ticket'))),
    ...items.slice(0, 3).map(({ text, external_id: id }) => el('p', { class: 'sample' }, `${id ? `${id}: ` : ''}${text.slice(0, 160)}`)),
  ]), ...notes.map((note) => el('p', { class: 'error' }, note)));
  $('#import-send').disabled = items.length === 0;
  $('#import-send').textContent = items.length > 1 ? `Add ${plural(items.length, 'ticket')}` : 'Add';
}

async function sendImport() {
  const form = $('#import form');
  formError(form, null);
  $('#import-send').disabled = true;
  const batches = [];
  let created = 0;
  let sent = 0;
  const all = items;
  const size = status.limits.batch;
  try {
    while (sent < all.length) {
      // Parts of at most `batch` tickets and about 2 million characters.
      let end = sent;
      for (let characters = 0; end < all.length && end - sent < size && characters < 2_000_000; end += 1) characters += all[end].text.length;
      if (all.length > size) $('#import-send').textContent = `Sending ${end} of ${all.length}…`;
      const result = await api('POST', '/tickets', { tickets: all.slice(sent, end) });
      created += result.created;
      if (result.batch) batches.push(result.batch);
      sent = end;
    }
  } catch (error) {
    // Everything before `sent` is stored. Offer only the rest again.
    // Without a session the sign-in page says what to do; the text stays here.
    if (error.status === 401 && sent === 0) return;
    formError(form, sent > 0 ? `${error.message} The first ${sent} tickets are added; ${all.length - sent} are not.` : error.message);
    items = all.slice(sent);
    $('#import-send').textContent = `Add the other ${items.length}`;
    $('#import-send').disabled = false;
    if (sent > 0) refresh();
    return;
  }
  const known = all.length - created;
  $('#import').close();
  $('#paste').value = '';
  $('#file').value = '';
  $('#file-name').textContent = 'Choose a CSV file or drop it here';
  $('#columns').hidden = true;
  table = [];
  toast(`${plural(created, 'ticket')} added.${known > 0 ? ` ${known} already known by ID.` : ''}`,
    batches.length > 0 && created > 0 ? { label: 'Undo', run: () => undoImport(batches) } : undefined);
  await setFilter({ ...DEFAULTS, view: 'all', sort: 'newest' });
  await refresh();
}
const undoImport = (batches) => attempt(async () => {
  let deleted = 0;
  for (const batch of batches) deleted += (await api('DELETE', `/batches/${batch}`)).deleted;
  closeDetail();
  toast(`${plural(deleted, 'ticket')} removed again.`);
  await refresh();
});

// ---------- sign in ----------
async function showLogin() {
  clearTimeout(timer);
  for (const dialog of document.querySelectorAll('dialog[open]')) dialog.close();
  $('#app').hidden = true;
  $('#login').hidden = false;
  document.title = 'Sign in - Ticket triage';
  $('#login-form').elements.name.focus();
  const setup = await fetch('/api/v1/setup').then((response) => response.json()).catch(() => ({ has_users: true }));
  $('#first-run').hidden = setup.has_users;
}
async function showApp() {
  readHash();
  renderControls();
  status = await api('GET', '/status');
  $('#login').hidden = true;
  $('#app').hidden = false;
  renderStatus();
  await load();
  refresh();
}

// ---------- events ----------
$('#login-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  const form = event.target;
  const button = form.querySelector('button');
  formError(form, null);
  button.disabled = true;
  try {
    await api('POST', '/login', { name: form.elements.name.value, password: form.elements.password.value });
    form.elements.password.value = '';
    await showApp();
  } catch (error) {
    formError(form, error.message);
    form.elements.password.select();
  } finally {
    button.disabled = false;
  }
});
$('#password-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  const form = event.target;
  formError(form, null);
  try {
    await api('POST', '/password', { current: form.elements.current.value, password: form.elements.password.value });
    form.reset();
    $('#password').close();
    toast('Password changed.');
  } catch (error) {
    formError(form, error.message);
  }
});

for (const button of document.querySelectorAll('.menu > button')) {
  const list = button.nextElementSibling;
  const toggle = (open) => {
    list.hidden = !open;
    button.setAttribute('aria-expanded', String(open));
  };
  button.addEventListener('click', () => toggle(list.hidden));
  document.addEventListener('click', (event) => { if (!button.contains(event.target)) toggle(false); });
  button.parentElement.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape' || list.hidden) return;
    toggle(false);
    button.focus();
  });
}
for (const button of document.querySelectorAll('[data-close]')) button.addEventListener('click', () => button.closest('dialog').close());
$('[data-action=password]').addEventListener('click', () => { $('#password-form').reset(); formError($('#password-form'), null); $('#password').showModal(); });
$('[data-action=help]').addEventListener('click', () => $('#help').showModal());
$('[data-action=logout]').addEventListener('click', () => attempt(async () => {
  await api('POST', '/logout');
  location.reload(); // forgets the tickets on this page too
}));

for (const button of document.querySelectorAll('[data-view]')) button.addEventListener('click', (event) => {
  if (event.detail > 0) button.blur(); // after a mouse click, Enter belongs to the ticket again
  return setFilter({ view: button.dataset.view, sort: button.dataset.view === 'review' ? 'priority' : filter.sort });
});
for (const name of ['priority', 'category', 'days', 'sort']) $(`#${name}`).addEventListener('change', (event) => setFilter({ [name]: event.target.value }));
let typing;
$('#q').addEventListener('input', (event) => {
  clearTimeout(typing);
  typing = setTimeout(() => setFilter({ q: event.target.value.trim() }), 250);
});
$('#filters-toggle').addEventListener('click', (event) => {
  const open = $('#filters').classList.toggle('open');
  event.target.setAttribute('aria-expanded', String(open));
});
$('#previous').addEventListener('click', () => setFilter({ offset: Math.max(0, filter.offset - PAGE) }));
$('#next').addEventListener('click', () => setFilter({ offset: filter.offset + PAGE }));
window.addEventListener('hashchange', () => { readHash(); closeDetail(); renderControls(); attempt(load); });

$('#import-open').addEventListener('click', openImport);
for (const button of document.querySelectorAll('[data-source]')) button.addEventListener('click', () => setSource(button.dataset.source));
$('#import form').addEventListener('submit', (event) => event.preventDefault());
$('#import-send').addEventListener('click', sendImport);
for (const selector of ['#paste', '#per-line', '#col-text', '#col-subject', '#col-id']) $(selector).addEventListener('input', collect);
$('#has-header').addEventListener('change', () => { fillColumns(); collect(); });
$('#encoding').addEventListener('change', () => { readTable(); fillColumns(); collect(); });
$('#file').addEventListener('change', (event) => { if (event.target.files[0]) openFile(event.target.files[0]); });
for (const type of ['dragover', 'dragleave', 'drop']) {
  $('#drop').addEventListener(type, (event) => {
    event.preventDefault();
    $('#drop').classList.toggle('over', type === 'dragover');
    if (type === 'drop' && event.dataTransfer.files[0]) openFile(event.dataTransfer.files[0]);
  });
}

document.addEventListener('keydown', (event) => {
  if (event.ctrlKey || event.metaKey || event.altKey || $('#app').hidden || $('dialog[open]')) return;
  if (event.target.closest('input, select, textarea')) return;
  const key = event.key.toLowerCase();
  if (key === 'enter') {
    // Enter on a button presses it; on a row or a choice it saves.
    if (event.target.closest('button, a') && !event.target.closest('.row, .choices')) return;
    const row = event.target.closest('.row');
    if (row && row.dataset.id !== String(selected?.id)) return;
    event.preventDefault();
    if (choice && (!selected.reviewed_at || $('#save'))) saveReview();
    return;
  }
  const actions = {
    j: () => move(1), k: () => move(-1),
    1: () => choose({ category: 'BUG' }), 2: () => choose({ category: 'BILLING' }),
    3: () => choose({ category: 'FEATURE' }), 4: () => choose({ category: 'QUESTION' }),
    c: () => choose({ priority: 'CRITICAL' }), h: () => choose({ priority: 'HIGH' }), l: () => choose({ priority: 'LOW' }),
    '/': () => $('#q').focus(), i: openImport, '?': () => $('#help').showModal(),
    escape: () => document.body.classList.remove('show-detail'),
  };
  if (!Object.hasOwn(actions, key)) return;
  event.preventDefault();
  actions[key]();
  if ('jk1234chl'.includes(key)) $('#detail').focus({ preventScroll: true }); // so that Enter saves
});

showApp().catch((error) => {
  if (error.status === 401) return;
  const again = () => {
    if (error.status === 400) history.replaceState(null, '', '/'); // a wrong filter in the address
    location.reload();
  };
  document.body.replaceChildren(el('p', { class: 'loading' }, error.message, ' ', el('button', { onclick: again }, 'Try again')));
});
