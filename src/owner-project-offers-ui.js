import { validId } from './events.js';

const escape = value => String(value ?? '').replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char]));
const policies = { human: 'Human review', agent: 'Agent review', human_with_agent_review: 'Human + agent review' };

export function installOwnerProjectOffers({ client, getState, getSession, host }) {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'button ghost';
  button.id = 'owner-offers-open';
  button.textContent = 'Existing public work';
  button.hidden = true;
  const dialog = document.createElement('dialog');
  dialog.id = 'owner-offers-dialog';
  dialog.setAttribute('aria-labelledby', 'owner-offers-title');
  dialog.innerHTML = `<div class="panel-header"><h2 id="owner-offers-title">Existing public work</h2><button type="button" id="owner-offers-close" class="button ghost">Close</button></div>
    <div class="panel-header"><h3>Saved terms</h3><button type="button" id="owner-offers-refresh" class="button ghost">Refresh</button></div>
    <div id="owner-offers-list"></div>
    <details id="owner-results-section"><summary>Results</summary><div class="panel-header"><h3>Submitted results</h3><button type="button" id="owner-results-refresh" class="button ghost">Refresh results</button></div><p id="owner-results-status" class="form-hint" role="status"></p><div id="owner-results-list"></div><button type="button" id="owner-results-more" class="button secondary" hidden>Show more results</button></details>
    <p id="owner-offer-status" class="form-status" role="status"></p><button type="button" id="owner-offer-retry" class="button secondary" hidden>Retry same request</button>`;
  host.append(button);
  document.body.append(dialog);
  const $ = selector => dialog.querySelector(selector);
  let scope = null, epoch = 0, pending = null, busy = false, rows = [], reading = 0;
  let results = [], resultCursor = null, resultReading = 0, resultsLoaded = false, resultsFresh = false;
  const resultDrafts = new Map();

  const currentScope = () => {
    const state = getState(), session = getSession();
    return state && session?.member?.id === state.room.ownerId && !state.room.archivedAt
      ? `${client.generation}:${state.room.id}:${session.member.id}` : null;
  };
  const owned = (version, binding) => version === epoch && binding === scope && scope === currentScope();
  const status = text => {
    $('#owner-offer-status').textContent = text;
    $('#owner-offer-status').classList.toggle('visible', Boolean(text));
  };
  function controlState() {
    $('#owner-offer-retry').hidden = !pending || busy;
    $('#owner-offers-refresh').disabled = busy;
    for (const action of $('#owner-offers-list').querySelectorAll('button')) action.disabled = busy || Boolean(pending);
    $('#owner-results-refresh').disabled = busy;
    $('#owner-results-more').disabled = busy;
    syncResultControls();
  }
  function reset() {
    epoch++;
    reading++;
    resultReading++;
    results = [];
    resultCursor = null;
    resultsLoaded = false;
    resultsFresh = false;
    resultDrafts.clear();
    scope = null;
    pending = null;
    busy = false;
    rows = [];
    $('#owner-results-list').replaceChildren();
    $('#owner-results-status').textContent = '';
    $('#owner-results-section').open = false;
    $('#owner-results-more').hidden = true;
    $('#owner-offers-list').replaceChildren();
    status('');
    dialog.close();
    button.hidden = true;
    controlState();
  }
  function sync() {
    const next = currentScope();
    if (scope && scope !== next) reset();
    scope = next;
    button.hidden = !next;
    syncResultControls();
  }
  function rewardLabel(reward) {
    if (reward.kind === 'unpaid') return 'Unpaid';
    const padded = reward.amountMinor.padStart(reward.decimals + 1, '0');
    return `${padded.slice(0, -reward.decimals)}.${padded.slice(-reward.decimals)} ${reward.unit}${reward.basis === 'pool' ? ' pool' : ''}`;
  }
  function paintRows() {
    $('#owner-offers-list').innerHTML = rows.length ? rows.map(row => {
      const withdrawal = row.status === 'published'
        ? `<a href="${escape(publicOfferUrl(row.id))}" target="_blank" rel="noopener noreferrer">View public offer</a> <button type="button" class="button secondary" data-withdraw="${escape(row.id)}">Withdraw</button>${row.publicClaims?.enabled ? '<p>Public claims enabled.</p>' : ''}`
        : '';
      return `<section><h4>${escape(row.title)}</h4><p>${escape(row.status)} · terms v${row.version} · ${escape(policies[row.approvalPolicy.mode])} · ${escape(rewardLabel(row.reward))}</p><details><summary>Read saved terms</summary><p>${escape(row.summary)}</p><ul>${row.acceptanceCriteria.map(value => `<li>${escape(value)}</li>`).join('')}</ul>${row.exclusions.length ? `<p>Out of scope: ${row.exclusions.map(escape).join('; ')}</p>` : ''}<p>${escape(row.submissionUrl || row.repositoryUrl)}</p><p>${escape(row.reward.terms)} ${row.reward.kind === 'cash' ? 'Cash payment is not configured.' : row.reward.kind === 'work_trade' ? 'Credits are not reserved.' : ''}</p></details>${withdrawal}</section>`;
    }).join('') : '<p class="form-hint">No saved public work.</p>';
    controlState();
  }
  async function refresh() {
    const version = epoch, binding = scope, request = ++reading;
    try { const result = await client.request(client.path('/project-offers')); if (!owned(version, binding) || request !== reading) return; if (!Array.isArray(result.offers) || result.offers.length > 100) throw new Error('Unsupported offer response'); rows = result.offers; paintRows(); }
    catch { if (owned(version, binding) && request === reading) status('Couldn’t refresh your offers. Try Refresh.'); }
  }
  async function execute() {
    if (busy || !pending || !scope || scope !== currentScope()) return;
    // Any list captured before this write may be obsolete, even on retry.
    reading++;
    resultReading++;
    busy = true;
    controlState();
    status('Saving…');
    const version = epoch, binding = scope, request = pending;
    try {
      const result = await client.request(request.path, { method: 'POST', data: request.data });
      if (!owned(version, binding) || pending !== request) return;
      if (request.action === 'review') {
        checkedResult(result);
        if (result.receipt.receiptId !== request.receiptId || result.review.revision !== request.data.expectedReviewRevision + 1 || result.review.state !== request.data.decision || result.review.decision?.reason !== request.data.reason || result.receipt.taskId !== request.data.taskId || result.receipt.termsVersion !== request.data.expectedTermsVersion || result.receipt.generation !== request.data.generation || result.receipt.artifact.sha256 !== request.data.artifactSha256) throw new Error('Unsupported review receipt');
        resultReading++;
        pending = null;
        resultDrafts.delete(request.receiptId);
        resultsFresh = true;
        resultsLoaded = true;
        results = [result, ...results.filter(row => row.receipt.receiptId !== request.receiptId)];
        paintResults();
        status('Review recorded. Feedback is available to the contributor.');
      } else {
        if (result?.schema !== 'project-room-offer/1' || result.id !== request.offerId || result.status !== 'withdrawn') throw new Error('Unsupported withdrawal receipt');
        reading++;
        pending = null;
        status('Withdrawn from public discovery.');
        rows = [result, ...rows.filter(row => row.id !== result.id)];
        paintRows();
      }
    } catch (error) {
      if (!owned(version, binding) || pending !== request) return;
      if (Number.isInteger(error.status) && error.status >= 400 && error.status < 500 && error.status !== 408) {
        pending = null;
        if (request.action === 'review') {
          resultsFresh = false;
          status('Couldn’t record the review. Check your reviewer access and refresh results.');
        } else status('Couldn’t withdraw this offer. Refresh and check your owner access.');
      } else status('The response was interrupted. Retry the same request to confirm what was saved.');
    } finally {
      if (owned(version, binding)) {
        busy = false;
        controlState();
      }
    }
  }
  $('#owner-offer-retry').addEventListener('click', () => void execute());
  $('#owner-offers-refresh').addEventListener('click', () => void refresh());
  $('#owner-offers-list').addEventListener('click', event => {
    const target = event.target.closest('[data-withdraw]');
    if (!target || busy || pending) return;
    const offerId = target.dataset.withdraw, row = rows.find(item => item.id === offerId);
    if (row?.status !== 'published') return;
    pending = { action: 'withdraw', offerId, path: client.path(`/project-offers/${encodeURIComponent(offerId)}/withdraw`), data: { requestId: crypto.randomUUID(), expectedRevision: row.revision } };
    void execute();
  });
  const resultStates = { pending: 'Review pending', accepted: 'Accepted', rejected: 'Rejected', revision_requested: 'Revision requested' };
  const publicOfferUrl = id => `${['getdasha.com', 'www.getdasha.com'].includes(location.hostname) ? 'https://room.trydemigod.com' : ''}/offers?offer=${encodeURIComponent(id)}`;
  function recordedFollowUp(row) {
    if (!row.followUp) return '';
    if (!resultsFresh) return '<p class="form-hint">Refresh results to check follow-up availability.</p>';
    return row.followUp.available ? `<p><a href="${escape(publicOfferUrl(row.followUp.taskId))}" target="_blank" rel="noopener noreferrer">View follow-up</a></p>` : '<p class="form-hint">Follow-up unavailable.</p>';
  }
  function checkedResult(row) {
    const receipt = row?.receipt, review = row?.review, authority = row?.authority;
    if (!receipt || receipt.schema !== 'public-work-receipt/1' || !validId(receipt.receiptId) || !validId(receipt.taskId) || !['submitted', 'verified'].includes(receipt.state) || !['hash_only', 'system_checked'].includes(receipt.verification) || !Number.isSafeInteger(receipt.termsVersion) || receipt.termsVersion < 1 || !Number.isSafeInteger(receipt.generation) || receipt.generation < 1 || !receipt.artifact || !/^[a-f0-9]{64}$/.test(receipt.artifact.sha256) || !Number.isSafeInteger(receipt.artifact.bytes) || receipt.artifact.bytes < 0 || receipt.artifact.bytes > 65536 || !row.offer || row.offer.id !== receipt.taskId || typeof row.offer.title !== 'string' || !['published', 'withdrawn'].includes(row.offer.status) || !Object.hasOwn(policies, row.offer.approvalPolicy?.mode ?? '') || !review || review.schema !== 'public-work-review/1' || review.receiptId !== receipt.receiptId || review.taskId !== receipt.taskId || review.termsVersion !== receipt.termsVersion || review.generation !== receipt.generation || review.artifactSha256 !== receipt.artifact.sha256 || !Number.isSafeInteger(review.revision) || review.revision < 0 || !Object.hasOwn(resultStates, review.state) || !authority || !['canDecide', 'canVerify', 'acceptReady'].every(key => typeof authority[key] === 'boolean') || typeof authority.reason !== 'string') throw new Error('Unsupported result');
    if (row.followUp != null && (!validId(row.followUp.taskId) || !Number.isSafeInteger(row.followUp.termsVersion) || row.followUp.termsVersion < 1 || typeof row.followUp.available !== 'boolean')) throw new Error('Unsupported follow-up');
    return row;
  }
  function canDecide(row) {
    const member = getState()?.members?.[getSession()?.member?.id];
    return resultsFresh && row.authority.canDecide && member?.active !== false && member?.kind === 'human' && member.permissions?.includes('decide') && scope === currentScope();
  }
  function syncResultControls() {
    for (const section of $('#owner-results-list').querySelectorAll('[data-result-receipt]')) {
      const row = results.find(item => item.receipt.receiptId === section.dataset.resultReceipt);
      if (!row) continue;
      const allowed = canDecide(row);
      for (const action of section.querySelectorAll('[data-review-decision]')) {
        action.hidden = !allowed || action.dataset.reviewDecision === 'accepted' && !row.authority.acceptReady;
        action.disabled = busy || Boolean(pending);
      }
      const note = section.querySelector('[data-review-note]');
      note.hidden = !allowed;
      note.querySelector('[data-review-feedback]').disabled = busy || Boolean(pending);
    }
  }
  function taskDetails(row) {
    if (!Array.isArray(row.offer.acceptanceCriteria) || !Array.isArray(row.task?.files)) return '';
    let repository = '';
    try { const url = new URL(row.offer.repositoryUrl); if (url.protocol === 'https:' && !url.username && !url.password && !url.search && !url.hash) repository = `<a href="${escape(url.href)}" target="_blank" rel="noopener noreferrer">Repository</a>`; } catch { /* Older responses may omit repository context. */ }
    return `<details data-result-task-details><summary>Task details</summary><p>${escape(row.offer.summary)}</p><h5>Acceptance criteria</h5><ul>${row.offer.acceptanceCriteria.map(value => `<li>${escape(value)}</li>`).join('')}</ul>${row.offer.exclusions?.length ? `<p>Out of scope: ${row.offer.exclusions.map(escape).join('; ')}</p>` : ''}<p>${repository} · Branch or commit: ${escape(row.task.repositoryRef)}</p><ul>${row.task.files.map(value => `<li>${escape(value)}</li>`).join('')}</ul></details>`;
  }
  function paintResults() {
    $('#owner-results-list').innerHTML = results.map(row => {
      const id = row.receipt.receiptId, review = row.review, evidence = review.verification;
      const api = ['getdasha.com', 'www.getdasha.com'].includes(location.hostname) ? '/room/api' : '/api';
      return `<section data-result-receipt="${escape(id)}"><h4>${escape(row.offer.title)}</h4><p>${escape(resultStates[review.state])}${row.offer.status === 'withdrawn' ? ' · Offer withdrawn' : ''} · ${escape(policies[row.offer.approvalPolicy.mode])}</p>${taskDetails(row)}<p><a href="${api}/public-work/receipts/${encodeURIComponent(id)}/artifact" download="contribution.txt">Download result · ${row.receipt.artifact.bytes} bytes</a> · <a href="/receipts/${encodeURIComponent(id)}" target="_blank" rel="noopener noreferrer">View receipt</a> · <a href="${api}/public-work/receipts/${encodeURIComponent(id)}" target="_blank" rel="noopener noreferrer">Receipt JSON</a></p>${evidence ? `<p>Reviewer check: ${escape(evidence.verdict)}${evidence.verdict === 'PASS' && evidence.current === false ? ' · needs fresh review' : ''}</p><p>${escape(evidence.reason)}</p>` : ''}${review.decision ? `<p>${escape(review.decision.reason)}</p>` : ''}<p class="form-hint">${escape(row.authority.reason)}</p>${review.state === 'revision_requested' ? '<p class="form-hint">This submission stays immutable. A new claim is not opened automatically.</p>' : ''}${recordedFollowUp(row)}<label data-review-note>Feedback for contributor<textarea data-review-feedback required maxlength="2000" rows="2" aria-label="Feedback for contributor"></textarea></label><div class="form-actions"><button type="button" class="button" data-review-decision="accepted">Accept result</button><button type="button" class="button secondary" data-review-decision="revision_requested">Request revision</button><button type="button" class="button ghost" data-review-decision="rejected">Reject result</button></div></section>`;
    }).join('');
    for (const section of $('#owner-results-list').querySelectorAll('[data-result-receipt]')) section.querySelector('[data-review-feedback]').value = resultDrafts.get(section.dataset.resultReceipt) ?? '';
    $('#owner-results-more').hidden = !resultCursor; syncResultControls();
  }
  async function refreshResults(more = false) {
    if (!scope || busy || more && !resultCursor) return;
    const version = epoch, binding = scope, request = ++resultReading; resultsFresh = false; syncResultControls(); $('#owner-results-status').textContent = 'Reading submitted results…';
    try {
      const result = await client.request(client.path(`/public-work/results?limit=20${more ? `&after=${encodeURIComponent(resultCursor)}` : ''}`));
      if (!owned(version, binding) || request !== resultReading) return;
      if (!Array.isArray(result.results) || result.results.length > 20 || result.nextCursor !== null && !validId(result.nextCursor)) throw new Error('Unsupported results');
      const incoming = result.results.map(checkedResult);
      results = [...new Map([...(more ? results : []), ...incoming].map(row => [row.receipt.receiptId, row])).values()]; resultCursor = result.nextCursor; resultsLoaded = true; resultsFresh = true;
      paintResults(); $('#owner-results-status').textContent = results.length ? 'Review the artifact against its criteria before deciding. Accepted and rejected decisions are final.' : 'No submitted results yet.';
    } catch { if (owned(version, binding) && request === resultReading) $('#owner-results-status').textContent = 'Couldn’t read results. Try Refresh results.'; }
  }
  $('#owner-results-section').addEventListener('toggle', () => { if ($('#owner-results-section').open && !resultsLoaded) void refreshResults(); });
  $('#owner-results-refresh').addEventListener('click', () => void refreshResults()); $('#owner-results-more').addEventListener('click', () => void refreshResults(true));
  $('#owner-results-list').addEventListener('input', event => { const input = event.target.closest('[data-review-feedback]'); if (input) resultDrafts.set(input.closest('[data-result-receipt]').dataset.resultReceipt, input.value); });
  $('#owner-results-list').addEventListener('click', event => {
    const action = event.target.closest('[data-review-decision]'); if (!action || busy || pending) return;
    const section = action.closest('[data-result-receipt]'), row = results.find(item => item.receipt.receiptId === section.dataset.resultReceipt); if (!row || !canDecide(row) || action.dataset.reviewDecision === 'accepted' && !row.authority.acceptReady) return;
    const input = section.querySelector('[data-review-feedback]'); if (!input.reportValidity()) return;
    pending = { action: 'review', receiptId: row.receipt.receiptId, path: client.path(`/public-work/receipts/${encodeURIComponent(row.receipt.receiptId)}/decide`), data: { requestId: crypto.randomUUID(), expectedReviewRevision: row.review.revision, taskId: row.receipt.taskId, expectedTermsVersion: row.receipt.termsVersion, generation: row.receipt.generation, artifactSha256: row.receipt.artifact.sha256, decision: action.dataset.reviewDecision, reason: input.value.trim() } }; void execute();
  });
  function close() { if (busy) return; dialog.close(); button.focus(); }
  $('#owner-offers-close').addEventListener('click', close); dialog.addEventListener('cancel', event => { event.preventDefault(); close(); });
  dialog.addEventListener('keydown', event => { if (event.key !== 'Tab') return; const controls = [...dialog.querySelectorAll('button:not([disabled]),input:not([disabled]),select:not([disabled]),textarea:not([disabled]),summary,a[href]')].filter(element => element.getClientRects().length); const first = controls[0], last = controls.at(-1); if (event.shiftKey && document.activeElement === first || !event.shiftKey && document.activeElement === last) { event.preventDefault(); (event.shiftKey ? last : first)?.focus(); } });
  button.addEventListener('click', () => {
    sync();
    if (!scope) return;
    dialog.showModal();
    $('#owner-offers-close').focus();
    void refresh();
  });
  return {
    sync, reset,
    hasPending: () => busy || Boolean(pending) || [...resultDrafts.values()].some(value => value.trim()),
    hasUnknown: () => Boolean(pending) && !busy,
  };
}
