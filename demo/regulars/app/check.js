// Checking statement PDFs: read each one in turn on this computer, then show its rows beside its pages.
// A statement counts only when the person ticks it. Held in this window's memory only.
import { readRows, StatementError, money } from './regulars-ops.js';
const $ = id => document.getElementById(id);
const MAX_BYTES = 15 * 1024 * 1024, MAX_ROWS = 500;
const HEADINGS = { date: 'Date', 'text 1': 'Paid by', 'text 2': 'Description', 'paid out': 'Paid out', 'paid in': 'Paid in', balance: 'Balance' };
const rowsWord = n => `${n} ${n === 1 ? 'row' : 'rows'}`;

// count(draft) puts a ticked statement in the list, and returns a sentence when it could not.
export function bindChecking({ status, refuse, changed, count, finished }) {
  let drafts = [];                       // { name, file, state: waiting | reading | ready, rows, pages, sha, edited, first }
  const done = new Map();                // name -> the draft behind a statement in the list, kept for "Check again"
  let current = null, reading = null;

  const release = draft => { for (const url of draft?.pages || []) URL.revokeObjectURL(url); };
  const drop = draft => { drafts = drafts.filter(d => d !== draft); if (current === draft) current = null; };
  // Balances that do not add up come first. The place is fixed when it is read, so a correction does not move it.
  const inOrder = () => [...drafts].sort((a, b) => (b.first - a.first) || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));

  // ---- Reading, one at a time -----------------------------------------------------------------

  function add(files) {
    if (!files.length) return;
    for (const file of files) {
      if (!file.size) refuse(`${file.name}: this PDF is empty. Try downloading a fresh copy.`);
      else if (file.size > MAX_BYTES) refuse(`${file.name}: this PDF is over 15 MB. Choose one statement in each file.`);
      else if (drafts.some(d => d.name === file.name)) refuse(`${file.name}: a statement with this name is already waiting to be checked. Remove it first to read it again.`);
      else drafts.push({ name: file.name, file, state: 'waiting', rows: null, pages: [], edited: false, first: false });
    }
    draw(); readNext();
  }

  async function readNext() {
    if (reading) return;
    const draft = drafts.find(d => d.state === 'waiting');
    if (!draft) return settled();
    draft.state = 'reading'; draw();
    reading = { draft, controller: new AbortController() };
    try {
      const result = await ask(draft.file, reading.controller.signal);
      if (drafts.includes(draft)) take(draft, result);
    } catch (problem) {
      if (drafts.includes(draft)) { drop(draft); release(draft); status(''); refuse(`${draft.name}: ${problem.message}`); }
    }
    reading = null; draw(); readNext();
  }

  async function ask(file, signal) {
    let response, result;
    try {
      response = await fetch('/api/read', { method: 'POST', headers: { 'X-Kettle-Cup': '1', 'Content-Type': 'application/pdf' }, body: file, signal });
      result = await response.json();
    } catch { throw new Error('The reader could not be reached. Close Regulars, open it again and add this file.'); }
    if (!response.ok) throw new Error(result.error || 'This PDF could not be read.');
    return result;
  }

  function take(draft, result) {
    const { rows, pages, source } = result;
    if (!Array.isArray(rows) || !rows.length || rows.length > MAX_ROWS || !Array.isArray(pages) || !pages.length
      || rows.some(row => !Array.isArray(row) || row.length !== rows[0].length || row.some(cell => typeof cell !== 'string')))
      throw new Error('The reader returned an incomplete statement. Try downloading a fresh copy.');
    const twin = [...drafts, ...done.values()].find(d => d !== draft && d.name !== draft.name && d.sha === source.sha256);
    if (twin) throw new Error(`it is the same file as ${twin.name}, which is already here, so it was not added again.`);
    let found;
    try { found = readRows(rows); }
    catch (error) {
      if (!(error instanceof StatementError)) throw error;
      throw new Error('its columns are not laid out as Regulars expects. It reads HSBC statements only, so far.');
    }
    draft.pages = pages.map(page => URL.createObjectURL(new Blob([Uint8Array.from(atob(page), c => c.charCodeAt(0))], { type: 'image/png' })));
    Object.assign(draft, { rows, sha: source.sha256, state: 'ready', file: null, first: found.breaks.length + found.problems.length > 0 });
  }

  // Everything is read. Open the first to check, unless the person has already opened one.
  function settled() {
    if (current || !drafts.length) return;
    status(`${drafts.length} ${drafts.length === 1 ? 'statement' : 'statements'} to check.`);
    open(inOrder()[0]);
  }

  // ---- The queue --------------------------------------------------------------------------------

  function describe(draft) {
    if (draft.state !== 'ready') return draft.state === 'reading' ? 'being read' : 'waiting to be read';
    const found = readRows(draft.rows), wrong = found.breaks.length + found.problems.length;
    return `${rowsWord(draft.rows.length - 1)}, ${wrong ? `${wrong} to look at` : found.checks ? 'balance adds up' : 'no running balance to check'}`;
  }
  function draw() {
    $('check').hidden = !drafts.length;
    $('queue').replaceChildren(...inOrder().map(draft => {
      const item = document.createElement('li'), text = document.createElement('span'), buttons = document.createElement('span');
      text.textContent = `${draft.name}: ${describe(draft)}`;
      buttons.className = 'file-buttons';
      if (draft === current) {
        item.setAttribute('aria-current', 'true');
        buttons.append(Object.assign(document.createElement('strong'), { textContent: 'Open below' }));
      } else if (draft.state === 'ready') buttons.append(button('Check', draft, () => open(draft)));
      buttons.append(button('Remove', draft, () => remove(draft)));
      item.append(text, buttons);
      return item;
    }));
    if (!current) { $('review').hidden = true; $('grid').replaceChildren(); $('pages').replaceChildren(); }
    changed();
  }
  function button(label, draft, action) {
    const made = document.createElement('button'), name = document.createElement('span');
    made.type = 'button'; made.className = 'govuk-link k-text-button'; made.textContent = label;
    name.className = 'govuk-visually-hidden'; name.textContent = ` ${draft.name}`;
    made.append(name); made.addEventListener('click', action);
    return made;
  }
  function remove(draft) {
    if (reading?.draft === draft) reading.controller.abort();                // the server ends the reading when the page stops waiting
    drop(draft); release(draft); draw();
    status(`${draft.name} removed.`);
    (drafts.length ? $('check-title') : $('choose-file')).focus();
  }

  // ---- One statement beside its pages --------------------------------------------------------------

  function open(draft) {
    current = draft;
    $('review').hidden = false;
    $('review-title').textContent = `Check ${draft.name}`;
    $('pages').replaceChildren(...draft.pages.map((url, index) => {
      const figure = document.createElement('figure'), caption = document.createElement('figcaption');
      const image = Object.assign(document.createElement('img'), { src: url, alt: `Page ${index + 1} of ${draft.pages.length} of the statement, shown for checking` });
      const link = Object.assign(document.createElement('a'), { className: 'govuk-link small', href: url, target: '_blank', rel: 'noopener', textContent: `Open page ${index + 1} at full size (opens in a new tab)` });
      caption.append(link); figure.append(image, caption);
      return figure;
    }));
    $('pages').scrollTop = $('grid-scroll').scrollTop = 0;
    drawGrid(); draw();
    $('review-title').focus();
  }

  function drawGrid() {
    const { rows } = current, table = $('grid');
    table.replaceChildren();
    const caption = table.createCaption();
    caption.className = 'govuk-visually-hidden'; caption.textContent = 'Rows read from the statement';
    const names = rows[0].map(name => HEADINGS[name] || name), head = table.createTHead().insertRow();
    for (const text of ['Row', ...names]) head.append(Object.assign(document.createElement('th'), { scope: 'col', className: 'govuk-table__header', textContent: text }));
    const body = table.createTBody();
    rows.forEach((row, r) => {
      if (!r) return;                                                        // the column names, which are the reader's own
      const line = body.insertRow();
      const number = Object.assign(document.createElement('th'), { scope: 'row', className: 'govuk-table__header', textContent: String(r + 1) });
      line.append(number);
      row.forEach((value, c) => {
        const cell = line.insertCell(), input = document.createElement('textarea');
        cell.className = `govuk-table__cell ${names[c].toLowerCase().replace(' ', '-')}`;
        input.className = 'govuk-textarea'; input.rows = rows[0][c].startsWith('text ') ? Math.max(1, Math.ceil(value.length / 16)) : 1; input.maxLength = 2000; input.value = value;
        input.setAttribute('aria-label', `Row ${r + 1}, ${names[c].toLowerCase()}`);
        input.setAttribute('aria-describedby', `row-note-${r + 1}`);
        input.addEventListener('input', () => { row[c] = input.value; edited(); });
        cell.append(input);
        if (rows[0][c] === 'text 2') cell.append(Object.assign(document.createElement('span'), { id: `row-note-${r + 1}`, className: 'row-note small' }));
      });
    });
    $('row-number').max = rows.length;
    untick(); mark();
  }

  // The balance is worked out again after every change, so a correction shows straight away whether it adds up.
  function mark() {
    const found = readRows(current.rows);
    const notes = new Map([...found.breaks.map(b => [b.row, `Balance does not add up: expected ${money(b.expected)}`]), ...found.problems.map(p => [p.row, `Has ${p.what}`])]);
    for (const line of $('grid').tBodies[0].rows) {
      const row = line.rowIndex + 1, note = notes.get(row) || '';
      line.classList.toggle('to-check', Boolean(note));
      $(`row-note-${row}`).textContent = note;
    }
    $('balance-hint').textContent = notes.size
      ? `${notes.size === 1 ? 'Row' : 'Rows'} ${[...notes.keys()].sort((a, b) => a - b).join(', ')} ${notes.size === 1 ? 'is' : 'are'} marked. Where a balance does not add up, the mistake can be in that row or any row since the balance before it.`
      : found.checks ? `Every printed running balance adds up (${found.checks} checked). That covers the amounts, not the dates or descriptions, so check every row.`
        : 'This statement has no running balance to check. Check every amount against the pages.';
  }
  function untick() { $('checked').checked = false; $('count').disabled = true; }
  function edited() { current.edited = true; untick(); mark(); draw(); }

  for (const action of ['add', 'remove']) $(`${action}-row`).addEventListener('click', () => {
    const { rows } = current, row = Number($('row-number').value), lowest = action === 'add' ? 1 : 2;
    if (!Number.isInteger(row) || row < lowest || row > rows.length) return status(`Enter a row number from ${lowest} to ${rows.length}.`);
    if (action === 'add' && rows.length >= MAX_ROWS) return status(`A statement can have up to ${MAX_ROWS} rows.`);
    if (action === 'add') rows.splice(row, 0, rows[0].map(() => '')); else rows.splice(row - 1, 1);
    current.edited = true; drawGrid(); draw();
    status(action === 'add' ? `Row ${row + 1} added.` : `Row ${row} removed.`);
  });
  $('checked').addEventListener('change', () => { $('count').disabled = !$('checked').checked; });
  $('count').addEventListener('click', () => {
    const draft = current;
    drop(draft);
    const earlier = done.get(draft.name);
    done.set(draft.name, draft);                                             // before counting, so the file list offers "Check again"
    const problem = count(draft);
    if (problem) {
      earlier ? done.set(draft.name, earlier) : done.delete(draft.name);
      release(draft); refuse(problem);
    } else if (earlier) release(earlier);
    draw();
    const next = inOrder().find(d => d.state === 'ready');
    if (next) open(next); else if (!drafts.length) finished();
    if (!problem) status(`${draft.name} is in the list. ${drafts.length ? `${drafts.length} left to check.` : 'Every statement is checked.'}`);
  });

  return {
    add,
    has: name => done.has(name),
    left: () => drafts.length,
    edited: () => drafts.some(d => d.edited),
    forget(name) { release(done.get(name)); done.delete(name); },
    reopen(name) {
      const draft = done.get(name);
      done.delete(name);
      draft.edited = true;                                                   // the check already made would be lost with the window
      drafts.push(draft); open(draft);
    },
  };
}
