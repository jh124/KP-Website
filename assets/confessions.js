const $ = selector => document.querySelector(selector);
const grid = $('#comparison-columns');
const topicTrigger = $('#topic');
const topicBrowser = $('#topic-browser');
const topicList = $('#topic-list');
const search = $('#reader-search');
const picker = $('#confession-picker');
const pager = $('#mobile-pager');
const RESULTS = $('.reader-results');
const PREFS = 'kp-confessions:reading';
const LAST = 'kp-confessions:last';
let data, state, docs, topics, cards = [], choices = [], marks = [];
let fontSize = 17, view = 'columns', activeMobile = 0, activeMatch = -1;
let searchTimer, scrollFrame, noticeTimer, lastHash;
let topicButtons = [];
const normalize = text => text.toLocaleLowerCase().normalize('NFKD').replace(/\p{Diacritic}/gu, '').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

function stored(key) { try { return JSON.parse(localStorage.getItem(key)); } catch { return null; } }
function remember(key, value) { try { localStorage.setItem(key, JSON.stringify(value)); } catch { /* Reading still works with storage disabled. */ } }
function plain(html) {
  const template = document.createElement('template');
  template.innerHTML = html.replace(/<br\s*\/?>/gi, '\n').replace(/<\/(?:td|th)>/gi, '$&\t').replace(/<\/(?:p|div|tr|h[1-6])>/gi, '$&\n');
  return template.content.textContent.trim().replace(/\n{3,}/g, '\n\n');
}
function queryTerms(value) {
  return [...value.matchAll(/"([^"]+)"|(\S+)/g)].map(match => normalize(match[1] || match[2])).filter(Boolean);
}
function findTopics(query) {
  const terms = queryTerms(query);
  const found = data.topics.filter(topic => terms.every(term => topic.search.includes(term)));
  if (!terms.length) return found;
  const phrase = normalize(query.replaceAll('"', ''));
  const rank = topic => {
    const title = normalize(topic.title);
    if (title === phrase) return 5;
    if (title.includes(phrase)) return 4;
    if (terms.every(term => title.includes(term))) return 3;
    const labels = normalize(`${topic.title} ${topic.aliases.join(' ')}`);
    if (terms.every(term => labels.includes(term))) return 2;
    return topic.search.includes(phrase) ? 1 : 0;
  };
  const ranks = new Map(found.map(topic => [topic, rank(topic)]));
  return found.sort((a, b) => ranks.get(b) - ranks.get(a));
}
function readState() {
  const params = new URLSearchParams(location.hash.slice(1));
  const saved = stored(LAST);
  const raw = params.get('topic') || saved?.topic || 'chief-end-and-comfort';
  const id = topics.has(raw) ? raw : Object.hasOwn(data.legacyTopics, raw) ? data.legacyTopics[raw] : 'chief-end-and-comfort';
  const savedColumns = !params.has('topic') && Array.isArray(saved?.cols) ? saved.cols : null;
  const automatic = params.has('compare') ? history.state?.automatic === true : !savedColumns || !!saved.automatic;
  const selected = params.has('compare') ? params.get('compare').split(',')
    : savedColumns || availableColumns(topics.get(id), ['hc', 'wlc', 'wsc']);
  const cols = [...new Set(selected.filter(key => docs.has(key)))].slice(0, 4);
  return { topic: id, cols, automatic, query: params.get('q') || '' };
}
function comparisonUrl() {
  const url = new URL(location.href);
  const params = new URLSearchParams({ topic: state.topic, compare: state.cols.join(',') });
  if (state.query) params.set('q', state.query);
  url.hash = params.toString();
  return url;
}
function saveState(push = true) {
  const url = comparisonUrl();
  if (url.hash !== location.hash || history.state?.automatic !== state.automatic) {
    const method = push && url.hash !== location.hash ? 'pushState' : 'replaceState';
    history[method]({ automatic: state.automatic }, '', url);
  }
  lastHash = location.hash;
  remember(LAST, { topic: state.topic, cols: state.cols, automatic: state.automatic });
  $('#action-status').textContent = '';
}
function preferences() {
  document.body.classList.toggle('is-stacked', view === 'stacked');
  document.body.style.setProperty('--reader-size', fontSize + 'px');
  $('#font-size').value = fontSize + 'px';
  $('#smaller-text').disabled = fontSize <= 15;
  $('#larger-text').disabled = fontSize >= 23;
  $('#columns-view').setAttribute('aria-pressed', String(view === 'columns'));
  $('#stacked-view').setAttribute('aria-pressed', String(view === 'stacked'));
  remember(PREFS, { fontSize, view });
  syncMobile();
}
function showDialog(dialog) {
  if (!dialog.open) dialog.showModal();
}
for (const dialog of document.querySelectorAll('.comparison-page dialog')) {
  dialog.querySelectorAll('.close, .done').forEach(control => control.addEventListener('click', () => dialog.close()));
  dialog.addEventListener('click', event => {
    if (event.target !== dialog) return;
    const rect = dialog.getBoundingClientRect();
    if (event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom) dialog.close();
  });
}
function openPicker() {
  showDialog(picker);
  picker.querySelector('[aria-pressed="true"], .confession-choice:not(:disabled)')?.scrollIntoView({ block: 'nearest' });
}
function openTopicBrowser(browse = false) {
  if (!data) return;
  clearTimeout(searchTimer);
  search.value = browse ? '' : state.query;
  renderSearchResults();
  search.autofocus = !browse;
  showDialog(topicBrowser);
  if (browse) {
    const current = topicButtons.find(item => item.id === state.topic)?.button;
    current?.focus({ preventScroll: true });
    current?.scrollIntoView({ block: 'center' });
  } else {
    search.focus();
    search.select();
  }
}
function buildTopicBrowser() {
  topicList.replaceChildren(); topicButtons = [];
  for (const groupName of data.groups) {
    const section = document.createElement('section');
    const heading = document.createElement('h3'); heading.textContent = groupName;
    const list = document.createElement('ul');
    for (const topic of data.topics.filter(item => item.group === groupName)) {
      const row = document.createElement('li');
      const item = button(topic.title, 'dropdown-option topic-option', () => setTopic(topic.id));
      item.dataset.topic = topic.id;
      row.append(item); list.append(row); topicButtons.push({ id: topic.id, button: item });
    }
    section.append(heading, list); topicList.append(section);
  }
}
function updateTopicBrowser() {
  for (const item of topicButtons) item.button.setAttribute('aria-current', String(item.id === state.topic));
}
function resultHit(topic, query) {
  const terms = queryTerms(query);
  const refs = Object.values(topic.cells).flat();
  const exact = refs.filter(key => terms.every(term => data.passages[key].search.includes(term)));
  const phrase = normalize(query);
  const phrases = exact.filter(key => data.passages[key].search.includes(phrase));
  const selected = key => state.cols.includes(data.passages[key].document);
  return phrases.find(selected) || phrases[0] || exact.find(selected) || exact[0] ||
    refs.find(key => terms.some(term => normalize(data.passages[key].plain).includes(term))) || null;
}
function excerptPreview(passage, query) {
  const text = passage.plain.replace(/\s+/g, ' ');
  const terms = query.replaceAll('"', '').split(/\s+/).filter(term => term.length > 1);
  const positions = terms.map(term => text.toLowerCase().indexOf(term.toLowerCase())).filter(index => index >= 0);
  const phrase = text.toLowerCase().indexOf(query.replaceAll('"', '').toLowerCase());
  const first = positions.length ? Math.min(...positions) : 0;
  let start = Math.max(0, (phrase >= 0 ? phrase : first) - 65);
  if (start) { const space = text.indexOf(' ', start); if (space >= 0) start = space + 1; }
  const end = Math.min(text.length, start + 220);
  return (start ? '…' : '') + text.slice(start, end) + (end < text.length ? '…' : '');
}
// Match citations as a whole so, for example, WCF 1.1 does not find WCF 1.10.
function citedPassages(query) {
  const match = query.trim().match(/^([a-z0-9]+)[. ]+(?:(?:q|ch|art)\.?\s*)?(\d+(?:\.\d+)*)\.?$/i);
  if (!match) return null;
  const code = match[1].toLowerCase();
  const doc = data.documents.find(item => item.id === code || item.abbreviation.toLowerCase() === code);
  if (!doc) return null;
  const ref = doc.id + '.' + match[2];
  return new Set(Object.keys(data.passages).filter(key => key === ref || key.startsWith(ref + '.')));
}
function openSearchResult(topic, ref, query) {
  topicBrowser.close();
  state.query = query;
  state.topic = topic.id;
  const doc = ref ? data.passages[ref].document : null;
  if (state.automatic) state.cols = availableColumns(topic, state.cols);
  if (doc && !state.cols.includes(doc)) {
    if (state.cols.length < 4) state.cols.push(doc);
    else {
      const unused = state.cols.findIndex(key => !topic.cells[key]);
      state.cols[unused >= 0 ? unused : state.cols.length - 1] = doc;
    }
  }
  saveState(); render();
  requestAnimationFrame(() => {
    const target = ref && [...grid.querySelectorAll('.source-passage')].find(node => node.dataset.reference === ref);
    if (!target) { goToHeading(); return; }
    showCard(cards.findIndex(card => card.section.contains(target)));
    target.tabIndex = -1;
    target.focus({ preventScroll: true });
    const firstInRow = target === target.closest('.confession-column').querySelector('.source-passage') &&
      target.closest('.confession-column').offsetTop === grid.firstElementChild.offsetTop;
    if (firstInRow && !smallScreen.matches && innerHeight >= 570) {
      $('#reader-toolbar').scrollIntoView({ block: 'start', behavior: 'instant' });
    } else target.scrollIntoView({ block: 'start', inline: 'nearest', behavior: 'instant' });
  });
}
function renderSearchResults() {
  const query = search.value.trim();
  const container = $('#search-results-list');
  const status = $('#search-status');
  container.replaceChildren();
  topicList.hidden = !!query;
  $('#no-results').hidden = true;
  container.hidden = true;
  if (!query) {
    status.textContent = data.topics.length + ' topics';
    topicList.scrollTop = 0;
    return;
  }
  const citations = citedPassages(query);
  const matches = citations
    ? data.topics.filter(topic => Object.values(topic.cells).flat().some(key => citations.has(key)))
    : findTopics(query);
  status.textContent = matches.length + (matches.length === 1 ? ' matching topic' : ' matching topics');
  $('#no-results').hidden = !!matches.length;
  container.hidden = !matches.length;
  const list = document.createElement('ul');
  for (const topic of matches) {
    const ref = citations ? Object.values(topic.cells).flat().find(key => citations.has(key)) : resultHit(topic, query);
    const passage = ref ? data.passages[ref] : null;
    const row = document.createElement('li');
    const item = button('', 'search-result', () => openSearchResult(topic, ref, query));
    const title = document.createElement('span'); title.className = 'search-result-title'; title.textContent = topic.title;
    const source = document.createElement('span'); source.className = 'search-result-source';
    item.append(title, source);
    if (passage) {
      source.textContent = docs.get(passage.document).shortName + ' · ' + passage.ref + ' · Reader p. ' + passage.page;
      const snippet = document.createElement('span'); snippet.className = 'search-result-preview';
      const excerpt = excerptPreview(passage, query);
      const term = query.replaceAll('"', '');
      const offset = excerpt.toLowerCase().indexOf(term.toLowerCase());
      if (offset >= 0 && term.length > 1 && !citations) {
        const emphasis = document.createElement('strong');
        emphasis.textContent = excerpt.slice(offset, offset + term.length);
        snippet.append(excerpt.slice(0, offset), emphasis, excerpt.slice(offset + term.length));
      } else snippet.textContent = excerpt;
      item.append(snippet);
    } else {
      source.textContent = topic.group;
    }
    item.dataset.topic = topic.id; if (ref) item.dataset.reference = ref;
    row.append(item); list.append(row);
  }
  container.append(list);
  container.scrollTop = 0;
}
function listKeys(event, container) {
  const buttons = [...container.querySelectorAll('button:not([hidden]):enabled')];
  let index = buttons.indexOf(document.activeElement);
  if (event.key === 'Home') index = 0;
  else if (event.key === 'End') index = buttons.length-1;
  else if (event.key === 'ArrowDown') index = Math.min(buttons.length-1, index+1);
  else if (event.key === 'ArrowUp') index = Math.max(0, index-1);
  else return;
  if (!buttons[index]) return;
  event.preventDefault(); buttons[index].focus({ preventScroll: true });
  buttons[index].scrollIntoView({ block: 'nearest' });
}
function setTopic(id) {
  if (!topics.has(id)) return;
  if (topicBrowser.open) topicBrowser.close();
  state.topic = id;
  if (state.automatic) state.cols = availableColumns(topics.get(id), state.cols);
  state.query = '';
  activeMobile = 0;
  saveState(); render(); goToHeading();
}
// Follow the topic until the reader makes a manual selection or opens a comparison link.
function availableColumns(topic, preferred) {
  const available = Object.keys(topic.cells);
  const order = [...preferred, 'wcf', 'bc', 'hc', 'shc', ...available];
  return [...new Set(order.filter(key => available.includes(key)))].slice(0, 4);
}
function compareAvailable() {
  state.automatic = true;
  state.cols = availableColumns(topics.get(state.topic), state.cols);
  saveState(); render();
}
function buildChoices() {
  const group = $('#confession-choices');
  group.replaceChildren();
  choices = data.documents.map(doc => {
    const button = document.createElement('button');
    button.type = 'button'; button.className = 'dropdown-option confession-choice';
    const name = document.createElement('span'); name.textContent = doc.name.replace(/\s*\(\d{4}\)$/, '');
    const detail = document.createElement('small');
    button.append(name, detail);
    button.addEventListener('click', () => {
      state.automatic = false;
      if (state.cols.includes(doc.id)) state.cols = state.cols.filter(id => id !== doc.id);
      else if (state.cols.length < 4) state.cols.push(doc.id);
      saveState(); render();
    });
    group.append(button);
    return { button, detail, doc };
  });
}
function updateChoices(topic) {
  for (const { button, detail, doc } of choices) {
    const on = state.cols.includes(doc.id);
    const available = Object.hasOwn(topic.cells, doc.id);
    button.setAttribute('aria-pressed', String(on));
    button.hidden = !on && !available;
    button.disabled = !on && (!available || state.cols.length === 4);
    const year = doc.name.match(/\d{4}/)?.[0] || '';
    detail.textContent = year + (available ? ` · ${topic.cells[doc.id].length} ${topic.cells[doc.id].length === 1 ? 'passage' : 'passages'}` : ' · no passage on this topic');
    button.title = !available ? 'No passage is assigned to this topic' : !on && state.cols.length === 4 ? 'Remove a confession to add another' : doc.name;
  }
}
function button(label, className, action) {
  const result = document.createElement('button');
  result.type = 'button'; result.textContent = label; result.className = className;
  result.addEventListener('click', action);
  return result;
}
async function copyText(value, success, fallback = false) {
  try {
    await navigator.clipboard.writeText(value);
    clearTimeout(noticeTimer);
    $('#action-status').textContent = success;
    noticeTimer = setTimeout(() => { $('#action-status').textContent = ''; }, 2400);
  } catch {
    if (fallback) {
      showDialog($('#share-fallback'));
      $('#share-url').value = value; $('#share-url').focus(); $('#share-url').select();
    } else $('#action-status').textContent = 'Select the passage text to copy it.';
  }
}
function citationReferences(passages) {
  const refs = [...new Set(passages.map(passage => passage.ref))];
  const ranges = [];
  for (let i = 0; i < refs.length; i++) {
    const start = refs[i].match(/^(.*?)(\d+)$/);
    if (!start) { ranges.push(refs[i]); continue; }
    let end = Number(start[2]);
    while (i + 1 < refs.length) {
      const next = refs[i + 1].match(/^(.*?)(\d+)$/);
      if (!next || next[1] !== start[1] || Number(next[2]) !== end + 1) break;
      end++; i++;
    }
    ranges.push(`${start[1]}${start[2]}${end > Number(start[2]) ? '–' + end : ''}`);
  }
  return ranges.join('; ');
}
function copyExcerpt(doc, topic) {
  const passages = (topic.cells[doc.id] || []).map(key => data.passages[key]);
  const text = passages.map(passage => plain(passage.html)).join('\n\n');
  const name = doc.name.replace(/\s*\(\d{4}\)$/, '');
  copyText(`${text}\n\n— ${name}, ${citationReferences(passages)}`, `${doc.shortName} passages copied.`);
}
const changeDialog = $('#change-confession');
let changeSlot;
function changeConfession(slot) {
  changeSlot = slot;
  const topic = topics.get(state.topic);
  const current = state.cols[slot];
  $('#move-left').disabled = slot === 0;
  $('#move-right').disabled = slot === state.cols.length - 1;
  const list = $('#replacements');
  list.replaceChildren();
  for (const doc of data.documents) {
    const selected = current === doc.id;
    const available = Object.hasOwn(topic.cells, doc.id);
    if (!selected && !available) continue;
    const item = button(doc.name, 'dropdown-option', () => {
      if (selected) return changeDialog.close();
      state.cols[slot] = doc.id;
      finishChange(slot);
    });
    item.dataset.confession = doc.id;
    item.setAttribute('aria-current', String(selected));
    item.disabled = !selected && state.cols.includes(doc.id);
    if (!available || item.disabled) {
      const detail = document.createElement('small');
      detail.textContent = !available ? 'No passage on this topic' : 'Already selected';
      item.append(detail);
    }
    list.append(item);
  }
  showDialog(changeDialog);
  list.querySelector('[aria-current="true"]').scrollIntoView({ block: 'nearest' });
}
function finishChange(index) {
  state.automatic = false;
  changeDialog.close();
  saveState(); render();
  const target = Math.max(0, Math.min(index, cards.length - 1));
  showCard(target);
  (document.getElementById('confession-' + target) || $('#choose-confessions')).focus({ preventScroll: true });
}
function moveColumn(delta) {
  const target = changeSlot + delta;
  [state.cols[changeSlot], state.cols[target]] = [state.cols[target], state.cols[changeSlot]];
  finishChange(target);
}
$('#move-left').addEventListener('click', () => moveColumn(-1));
$('#move-right').addEventListener('click', () => moveColumn(1));
$('#remove-confession').addEventListener('click', () => {
  state.cols.splice(changeSlot, 1);
  finishChange(changeSlot);
});
const copyIcon = '<svg class="icon" aria-hidden="true" viewBox="0 0 24 24"><rect x="8" y="8" width="12" height="13" rx="2"/><path d="M15 5V4a1 1 0 0 0-1-1H5a2 2 0 0 0-2 2v9a1 1 0 0 0 1 1h1"/></svg>';
const bodyObserver = new ResizeObserver(() => syncMobile());
const headerObserver = new ResizeObserver(entries => {
  for (const { target } of entries) target.parentElement.style.setProperty('--confession-header-height', `${Math.ceil(target.getBoundingClientRect().height)}px`);
  syncMobile();
});
function renderColumns(topic) {
  const activeDocument = cards[activeMobile]?.doc.id;
  bodyObserver.disconnect(); headerObserver.disconnect();
  grid.replaceChildren(); cards = [];
  grid.style.setProperty('--column-count', Math.max(1, state.cols.length));
  grid.dataset.count = state.cols.length;
  state.cols.forEach((key, slot) => {
    const doc = docs.get(key);
    const section = document.createElement('section');
    section.className = 'confession-column'; section.setAttribute('aria-label', doc.name);
    const header = document.createElement('div'); header.className = 'confession-heading';
    const refs = topic.cells[key] || [];
    const title = document.createElement('h3');
    const select = button(doc.name.replace(/\s*\(\d{4}\)$/, ''), 'confession-name', () => changeConfession(slot));
    select.id = 'confession-' + slot;
    select.title = 'Change, move or remove this confession';
    select.setAttribute('aria-haspopup', 'dialog');
    select.setAttribute('aria-label', doc.name + ', change or move');
    title.append(select);
    const tools = document.createElement('div'); tools.className = 'column-tools';
    const count = document.createElement('span');
    const year = doc.name.match(/\d{4}/)?.[0];
    count.textContent = year + '  ·  ' + refs.length + (refs.length === 1 ? ' passage' : ' passages');
    const copy = button('', 'copy-excerpt', () => copyExcerpt(doc, topic));
    copy.innerHTML = copyIcon + 'Copy text';
    copy.setAttribute('aria-label', 'Copy text from ' + doc.shortName + ' with citation');
    copy.title = 'Copy with citation';
    copy.disabled = !refs.length;
    tools.append(count, copy); header.append(title, tools);
    const text = document.createElement('div'); text.className = 'confession-text';
    if (!refs.length) {
      const message = document.createElement('div'); message.className = 'not-covered';
      const p = document.createElement('p'); p.textContent = 'No passage from this confession is assigned to this topic.';
      message.append(p, button('Change confession', 'plain-action', () => changeConfession(slot))); text.append(message);
    } else {
      let chapter = '';
      for (const ref of refs) {
        const passage = data.passages[ref];
        if (passage.chapterHeading && passage.chapterHeading !== chapter) {
          const heading = document.createElement('h3'); heading.className = 'passage-chapter';
          heading.textContent = passage.chapterHeading; text.append(heading);
        }
        chapter = passage.chapterHeading;
        const block = document.createElement('section'); block.className = 'source-passage'; block.dataset.reference = ref;
        const meta = document.createElement('div'); meta.className = 'passage-meta';
        const source = document.createElement('a');
        source.href = new URL(`../downloads/reformed-confessions-reader.pdf?v=${data.source.pdfSha256.slice(0,12)}#page=${passage.page}`, import.meta.url).href;
        source.textContent = passage.ref + ' · Reader p. ' + passage.page; source.target = '_blank'; source.rel = 'noopener';
        source.setAttribute('aria-label', `${doc.shortName}, ${passage.ref}, in the Reader on page ${passage.page}`);
        const body = document.createElement('div'); body.className = 'passage-body';
        // The build verifies every HTML fragment against the corrected source edition.
        body.innerHTML = passage.html;
        source.append($('#reference-icon').content.cloneNode(true));
        meta.append(source); block.append(body, meta); text.append(block);
      }
    }
    section.append(header, text); grid.append(section); cards.push({ section, text, header, doc }); bodyObserver.observe(text); headerObserver.observe(header);
  });
  activeMobile = Math.max(0, cards.findIndex(card => card.doc.id === activeDocument));
  showCard(activeMobile);
}
function highlight() {
  marks = []; activeMatch = -1;
  const words = [...new Set(state.query.replaceAll('"', '').split(/\s+/).filter(word => word.length >= 2))];
  if (!words.length || citedPassages(state.query)) { $('#next-match').hidden = true; return; }
  const pattern = words.map(word => word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).sort((a, b) => b.length - a.length).join('|');
  const regex = new RegExp(pattern, 'giu');
  for (const body of grid.querySelectorAll('.passage-body')) {
    const walker = document.createTreeWalker(body, NodeFilter.SHOW_TEXT); const nodes = [];
    while (walker.nextNode()) nodes.push(walker.currentNode);
    for (const node of nodes) {
      const matches = [...node.textContent.matchAll(regex)];
      if (!matches.length) continue;
      const fragment = document.createDocumentFragment(); let end = 0;
      for (const match of matches) {
        fragment.append(node.textContent.slice(end, match.index));
        const mark = document.createElement('mark'); mark.className = 'reader-match'; mark.textContent = match[0];
        fragment.append(mark); marks.push(mark); end = match.index + match[0].length;
      }
      fragment.append(node.textContent.slice(end)); node.replaceWith(fragment);
    }
  }
  $('#next-match').hidden = !marks.length;
  $('#next-match').textContent = marks.length ? `Next match (${marks.length})` : 'Next match';
}
function renderPager() {
  pager.replaceChildren();
  state.cols.forEach((key, index) => {
    const doc = docs.get(key);
    const item = button(doc.abbreviation, 'pager-button', () => {
      activeMobile = index;
      if (view === 'stacked') cards[index].section.scrollIntoView({ block: 'start', behavior: 'instant' });
      else {
        showCard(index);
        if (grid.getBoundingClientRect().top < 44) grid.scrollIntoView({ block: 'start', behavior: 'instant' });
      }
      syncMobile();
    });
    item.setAttribute('aria-label', `Read ${doc.name}`); pager.append(item);
  });
  pager.hidden = state.cols.length < 2;
  syncMobile();
}
const smallScreen = matchMedia('(max-width: 680px)');
function showCard(index) {
  if (!cards[index] || !smallScreen.matches || view !== 'columns') return;
  grid.scrollLeft = cards[index].section.offsetLeft - grid.offsetLeft;
  syncMobile();
}
function syncMobile() {
  if (cards.length && smallScreen.matches && view === 'columns') {
    let nearest = 0, distance = Infinity;
    cards.forEach(({ section }, index) => {
      const delta = Math.abs(section.offsetLeft - grid.offsetLeft - grid.scrollLeft);
      if (delta < distance) { distance = delta; nearest = index; }
    });
    activeMobile = nearest;
    grid.style.height = cards[nearest].section.offsetHeight + 'px';
  } else {
    grid.style.height = '';
    if (smallScreen.matches && view === 'stacked' && cards.length) {
      activeMobile = Math.max(0, cards.findLastIndex(card => card.section.getBoundingClientRect().top <= 90));
    }
  }
  [...pager.children].forEach((item, index) => item.setAttribute('aria-current', String(index === activeMobile)));
}
function goToHeading() {
  const toolbar = $('#reader-toolbar');
  if (toolbar.getBoundingClientRect().top < 0) toolbar.scrollIntoView({ block: 'start', behavior: 'instant' });
  topicTrigger.focus({ preventScroll: true });
}
function render() {
  const topic = topics.get(state.topic);
  RESULTS.hidden = false;
  updateTopicBrowser();
  const index = data.topics.indexOf(topic);
  for (const [step, jump, destination] of [
    ['#previous-topic', '#back-topic', data.topics[index-1]],
    ['#next-topic', '#forward-topic', data.topics[index+1]]
  ]) {
    $(step).disabled = !destination;
    $(step).title = destination?.title || '';
    $(jump).hidden = !destination;
    $(jump).querySelector('strong').textContent = destination?.title || '';
  }
  $('#topic-group').textContent = topic.group;
  $('#topic-index').textContent = (index + 1) + ' of ' + data.topics.length;
  $('#topic-title').textContent = topic.title;
  const available = Object.keys(topic.cells).length;
  const count = state.cols.length;
  const missing = state.cols.filter(key => !topic.cells[key]).length;
  $('#coverage').hidden = !missing;
  $('#coverage span').textContent = missing === 1 ? 'One selected text has no passage here.' : missing + ' selected texts have no passage here.';
  $('#selection-status').textContent = count === 4 && (available > count || missing)
    ? '4 of 4 selected. Deselect a text to add another.'
    : count + ' of 4 selected · ' + available + ' available for this topic';
  $('#selection-count').textContent = count;
  $('#search-tools').hidden = !state.query;
  $('#show-search-results').textContent = 'Results for “' + state.query + '”';
  grid.hidden = !count;
  $('#empty-comparison').hidden = !!count;
  $('#clear-confessions').disabled = !count;
  $('#compare-available').hidden = state.automatic;
  $('#picker-mode').textContent = state.automatic
    ? 'Texts follow the topic. Select your own to keep them as you browse.'
    : 'Your selections stay in place as you browse topics.';
  updateChoices(topic);
  renderColumns(topic); highlight(); renderPager();
  requestAnimationFrame(syncMobile);
}
function locationChanged() {
  if (!data || location.hash === lastHash || location.hash === '#main') return;
  document.querySelector('dialog[open]')?.close();
  const initial = !location.hash && history.state?.initialComparison;
  lastHash = location.hash;
  state = initial ? { ...initial, cols: [...initial.cols] } : readState();
  activeMobile = 0;
  render();
}
search.addEventListener('input', () => {
  clearTimeout(searchTimer);
  searchTimer = setTimeout(renderSearchResults, 110);
});
$('#open-search').addEventListener('click', () => openTopicBrowser());
$('#show-search-results').addEventListener('click', () => openTopicBrowser());
$('#clear-search').addEventListener('click', () => {
  state.query = ''; saveState(false); render(); topicTrigger.focus({ preventScroll: true });
});
$('#reset-query').addEventListener('click', () => {
  search.value = ''; renderSearchResults(); search.focus();
});
topicTrigger.addEventListener('click', () => openTopicBrowser(true));
topicTrigger.addEventListener('keydown', event => {
  if (event.key === 'ArrowDown' || event.key === 'ArrowUp') { event.preventDefault(); openTopicBrowser(true); }
});
for (const list of [topicList, $('#search-results-list'), $('#confession-choices'), $('#replacements')]) {
  list.addEventListener('keydown', event => listKeys(event, list));
}
search.addEventListener('keydown', event => {
  if (event.isComposing || (event.key !== 'Enter' && event.key !== 'ArrowDown')) return;
  event.preventDefault(); clearTimeout(searchTimer); renderSearchResults();
  const first = topicBrowser.querySelector('.dialog-list:not([hidden]) button');
  if (event.key === 'Enter' && search.value.trim()) first?.click();
  else first?.focus();
});
for (const [controls, step] of [['#previous-topic, #back-topic', -1], ['#next-topic, #forward-topic', 1]]) {
  for (const control of document.querySelectorAll(controls)) {
    control.addEventListener('click', () => setTopic(data.topics[data.topics.indexOf(topics.get(state.topic)) + step]?.id));
  }
}
$('#choose-confessions').addEventListener('click', openPicker);
$('#open-options').addEventListener('click', () => showDialog($('#reading-options')));
$('#use-available').addEventListener('click', compareAvailable);
$('#compare-available').addEventListener('click', compareAvailable);
$('#fill-empty').addEventListener('click', compareAvailable);
$('#clear-confessions').addEventListener('click', () => { state.automatic = false; state.cols = []; saveState(); render(); });
$('#copy-comparison').addEventListener('click', () => copyText(comparisonUrl().href, 'Comparison link copied.', true));
$('#smaller-text').addEventListener('click', () => { fontSize = Math.max(15, fontSize-1); preferences(); });
$('#larger-text').addEventListener('click', () => { fontSize = Math.min(23, fontSize+1); preferences(); });
$('#columns-view').addEventListener('click', () => { view = 'columns'; preferences(); renderPager(); });
$('#stacked-view').addEventListener('click', () => { view = 'stacked'; preferences(); renderPager(); });
$('#print-comparison').addEventListener('click', () => { $('#reading-options').close(); window.print(); });
$('#next-match').addEventListener('click', () => {
  if (!marks.length) return;
  marks[activeMatch]?.classList.remove('current-match'); activeMatch = (activeMatch+1) % marks.length;
  const mark = marks[activeMatch]; mark.classList.add('current-match');
  const index = cards.findIndex(card => card.section.contains(mark));
  showCard(index);
  mark.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'instant' });
  $('#next-match').textContent = `Next match (${activeMatch+1}/${marks.length})`;
});
grid.addEventListener('scroll', () => {
  if (!scrollFrame) scrollFrame = requestAnimationFrame(() => { scrollFrame = null; syncMobile(); });
}, { passive: true });
window.addEventListener('scroll', () => {
  if (smallScreen.matches && view === 'stacked' && !scrollFrame) {
    scrollFrame = requestAnimationFrame(() => { scrollFrame = null; syncMobile(); });
  }
}, { passive: true });
window.addEventListener('resize', syncMobile);
window.addEventListener('popstate', locationChanged);
window.addEventListener('hashchange', locationChanged);
document.addEventListener('keydown', event => {
  if (event.key === '/' && data && !event.ctrlKey && !event.metaKey && !event.altKey &&
      !document.querySelector('dialog[open]') && !event.target.matches('input, textarea, select')) {
    event.preventDefault(); openTopicBrowser();
  }
});

async function loadReader() {
  $('#load-error').hidden = true;
  $('#reader-loading').hidden = false;
  try {
    const response = await fetch(new URL('../data/confessions-v2.json', import.meta.url), { cache: 'no-cache' });
    if (!response.ok) throw new Error(`Reader request failed (${response.status})`);
    const result = await response.json();
    if (result.version !== 2 || result.documents?.length !== 11 || !result.topics?.length) throw new Error('Invalid Reader data');
    data = result; docs = new Map(data.documents.map(doc => [doc.id, doc]));
    for (const [key, p] of Object.entries(data.passages)) {
      const doc = docs.get(p.document);
      p.plain = plain(p.html);
      p.search = normalize(`${doc.name} ${doc.abbreviation} ${key} ${key.replace('.', '')} ${p.ref} ${p.heading} ${p.chapterHeading} ${p.plain}`);
    }
    for (const topic of data.topics) topic.search = normalize(`${topic.title} ${topic.group} ${topic.aliases.join(' ')} ${Object.values(topic.cells).flat().map(key => data.passages[key].search).join(' ')}`);
    topics = new Map(data.topics.map(topic => [topic.id, topic]));
    state = readState(); lastHash = location.hash;
    const reading = stored(PREFS);
    if (reading) { fontSize = Math.max(15, Math.min(23, Number(reading.fontSize) || 17)); view = reading.view === 'stacked' ? 'stacked' : 'columns'; }
    buildChoices(); buildTopicBrowser(); preferences();
    $('#reader-loading').hidden = true;
    // Make Back return to this comparison even when the first visit had no fragment.
    if (!location.hash) history.replaceState({ initialComparison: state }, '', location.href);
    render();
    for (const control of document.querySelectorAll('#reader-toolbar button')) control.disabled = false;
  } catch (error) {
    console.error('Unable to load the comparison Reader:', error);
    $('#reader-loading').hidden = true;
    $('#load-error').hidden = false;
  }
}
$('#retry-reader').addEventListener('click', loadReader);
loadReader();
