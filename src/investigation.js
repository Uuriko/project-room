const byId = id => document.getElementById(id);
const room = new URLSearchParams(location.search).get('room');
const validId = value => typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(value);
const roomSlot = 'project-room.investigation.' + room;
const form = byId('finding');
let project, endpoint, slot, nextCursor, busy = false;
const status = message => { byId('status').textContent = message; };
const read = () => JSON.parse(localStorage.getItem(slot) || 'null');
const save = value => localStorage.setItem(slot, JSON.stringify(value));
const key = () => btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(32))))
  .replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');

const pendingConfirmation = 'Confirmation was lost. Your finding may already be recorded. Retry the saved submission in this browser to check.';
const unavailableConfirmation = 'Your earlier finding may already be recorded. Its private receipt is unavailable. Keep the saved submission in this browser and do not file it again.';

function unavailable(pending) {
  byId('findings').replaceChildren();
  byId('history').hidden = true;
  form.hidden = true;
  status(pending ? unavailableConfirmation : 'The private receipt is no longer available.');
}

async function json(path, body) {
  const response = await fetch(path, { method: body ? 'POST' : 'GET', credentials: 'omit', cache: 'no-store', redirect: 'error',
    ...(body && { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }) });
  if (!response.ok) {
    const payload = await response.json().catch(() => ({}));
    throw Object.assign(new Error(payload.error?.message || 'The project could not complete this request.'),
      { status: response.status, code: payload.error?.code });
  }
  return response.json();
}
function element(tag, text) {
  const node = document.createElement(tag);
  node.textContent = text;
  return node;
}
function link(label, rawUrl) {
  if (typeof rawUrl !== 'string' || !rawUrl) return null;
  let url;
  try { url = new URL(rawUrl, location.origin); } catch { return null; }
  if (url.username || url.password || (url.protocol !== 'https:' && url.origin !== location.origin)) return null;
  const a = element('a', label);
  a.href = url.href;
  a.target = '_blank';
  a.rel = 'noopener noreferrer';
  return a;
}
function showReceipt(receipt) {
  const article = document.createElement('article');
  const finding = receipt.finding;
  article.append(element('h3', finding.criterion), element('p', finding.observation), element('p', finding.nextAction));
  const source = link('View cited evidence', finding.sourceUrl);
  if (source) article.append(source);
  if (receipt.review) {
    const kinds = { question: 'Reviewer question', propose_task: 'Reviewer task proposal', close: 'Reviewer closed the investigation' };
    article.append(element('h4', kinds[receipt.review.kind] || 'Reviewer reply'), element('blockquote', receipt.review.message));
  }
  article.append(element('aside', 'Recorded ' + new Date(receipt.recordedAt).toLocaleString()));
  byId('findings').append(article);
}
let displayedRequestId;
function restorePending(pending) {
  displayedRequestId = pending?.requestId;
  form.querySelector('fieldset').disabled = Boolean(pending);
  byId('send').textContent = pending ? 'Retry saved submission' : 'Submit finding';
  if (!pending) return;
  byId('criterion').value = pending.criterion;
  byId('source').value = pending.sourceUrl;
  byId('observation').value = pending.observation;
  byId('proposal').value = pending.nextAction;
}
async function refresh(older = false) {
  const saved = read();
  if (!saved?.investigationKey) return;
  const page = await json(endpoint + '/status', { investigationKey: saved.investigationKey, ...(older && { after: nextCursor }) });
  if (!older) {
    byId('findings').replaceChildren();
    const closed = page.findings[0]?.review?.kind === 'close';
    form.hidden = closed;
    byId('form-title').textContent = 'Add a follow-up';
    status(closed ? 'The reviewer closed this investigation.' : 'Your finding is recorded.');
  }
  for (const receipt of page.findings) showReceipt(receipt);
  byId('history').hidden = false;
  nextCursor = page.nextCursor;
  byId('older').hidden = !nextCursor;
}
async function submit() {
  const saved = read() || { investigationKey: key() };
  // Another tab may have settled or replaced the request shown on this button.
  if (displayedRequestId !== saved.pending?.requestId) {
    if (saved.pending) {
      restorePending(saved.pending);
      status(pendingConfirmation);
    } else {
      form.reset();
      restorePending(null);
      if (saved.recorded) await refresh();
      else status('The saved submission changed. Check the current offer before filing.');
    }
    return;
  }
  if (!saved.pending) {
    saved.pending = { requestId: crypto.randomUUID(), expectedTermsVersion: project.version, expectedRevision: project.revision,
      criterion: byId('criterion').value, sourceUrl: byId('source').value.trim(),
      observation: byId('observation').value.trim(), nextAction: byId('proposal').value.trim() };
    save(saved);
  }
  restorePending(saved.pending);
  status('Sending your finding…');
  try {
    await json(endpoint, { ...saved.pending, investigationKey: saved.investigationKey });
  } catch (error) {
    if (error.status === 422 || error.code === 'stale_project_offer') {
      delete saved.pending;
      save(saved);
      restorePending(null);
      status(error.message + (error.code === 'stale_project_offer' ? ' Reload to read the current criteria.' : ''));
    } else if (error.code === 'investigation_closed') {
      delete saved.pending;
      save(saved);
      await refresh();
    } else if (error.status === 429) status('The filing limit was reached. Your submission is saved for a later retry.');
    else if (error.status === 404) unavailable(true);
    else status(pendingConfirmation);
    return;
  }
  delete saved.pending;
  saved.recorded = true;
  save(saved);
  form.reset();
  restorePending(null);
  status('Your finding is recorded.');
  await refresh();
}
async function run(action) {
  if (busy) return;
  busy = true;
  const buttons = [byId('send'), byId('older'), byId('refresh')];
  buttons.forEach(button => { button.disabled = true; });
  try { await action(); }
  catch (error) {
    if (error.status === 404) unavailable(Boolean(read()?.pending));
    else status('Could not read your private receipt. Reload this page to retry in this browser.');
  }
  finally { busy = false; buttons.forEach(button => { button.disabled = false; }); }
}
form.addEventListener('submit', event => {
  event.preventDefault();
  void run(() => navigator.locks ? navigator.locks.request(slot, submit) : submit());
});
byId('refresh').addEventListener('click', () => run(refresh));
byId('older').addEventListener('click', () => run(() => refresh(true)));

async function open() {
  if (!validId(room)) { status('Open the investigation link from a published project brief.'); return; }
  const previous = localStorage.getItem(roomSlot);
  const pickup = await json('/api/public-work/tasks?' + new URLSearchParams({ roomId: room, view: 'pickup' }));
  const action = pickup.nextAction;
  const available = action?.openInvestigation || action?.submitFinding ? action.project?.id : null;
  let offerId = validId(previous) ? previous : available;
  if (!validId(offerId)) { status('This project has no open investigation destination.'); return; }
  const publicOfferPath = id => '/api/project-offers/' + encodeURIComponent(id);
  try { project = await json(publicOfferPath(offerId)); }
  catch (error) {
    if (error.status !== 404) throw error;
    const prior = JSON.parse(localStorage.getItem(roomSlot + '/' + offerId) || 'null');
    if (!validId(available) || available === offerId) {
      unavailable(Boolean(prior?.pending));
      return;
    }
    if (prior?.pending) byId('previous-status').textContent = unavailableConfirmation;
    offerId = available;
    project = await json(publicOfferPath(offerId));
  }
  const offerPath = publicOfferPath(offerId);
  if (project.kind !== 'project' || project.reward?.kind !== 'unpaid' ||
      (project.submissionUrl && project.submissionUrl !== location.origin + offerPath + '/discoveries')) {
    status('This project does not accept findings here.'); return;
  }
  endpoint = offerPath + '/investigations';
  slot = roomSlot + '/' + offerId;
  localStorage.setItem(roomSlot, offerId);
  byId('title').textContent = project.title;
  byId('summary').textContent = project.summary;
  const evidenceLead = action?.project?.id === offerId ? action.evidenceLead : null;
  const links = [['Published project', offerPath], ['Repository', project.repositoryUrl], ['Public task', evidenceLead?.taskPath],
    ['Public receipt', evidenceLead?.receiptPath], ['Submitted artifact', evidenceLead?.artifactPath]];
  for (const [label, href] of links) {
    const a = link(label, href);
    if (a) byId('evidence').append(a);
  }
  for (const criterion of project.acceptanceCriteria) byId('criterion').append(new Option(criterion, criterion));
  const saved = read();
  form.hidden = false;
  status('');
  if (saved?.investigationKey) {
    try { await refresh(); } catch (error) { if (!(error.status === 404 && !saved.recorded)) throw error; }
    if (saved.pending) { restorePending(saved.pending); status(pendingConfirmation); }
  }
}
open().catch(() => status('Could not open this project. Check the link and allow site storage, then reload.'));
