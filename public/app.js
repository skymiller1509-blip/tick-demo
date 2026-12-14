// Tick web app: plain JavaScript, no framework.
// The server holds the session and pays; this page only shows state and sends clicks.

const $ = (id) => document.getElementById(id);
const params = new URLSearchParams(location.search);
const sessionId = params.get('s');
const role = params.get('as') === 'expert' ? 'expert' : 'client';
let config;
let joined = false;
let videoShown = false;

async function api(path, body) {
  const res = await fetch(path, body ? {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  } : undefined);
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || 'Request failed');
  return data;
}

function show(view) {
  for (const el of document.querySelectorAll('main > section')) el.hidden = el.id !== `view-${view}`;
}

const mmss = (seconds) => {
  const m = String(Math.floor(seconds / 60)).padStart(2, '0');
  const s = String(seconds % 60).padStart(2, '0');
  return `${m}:${s}`;
};
const shortHash = (h) => (h ? `${h.slice(0, 10)}…${h.slice(-6)}` : '');

async function start() {
  config = await api('/api/config');
  const banner = $('mode-banner');
  banner.hidden = false;
  banner.className = `mode-banner ${config.mode}`;
  banner.textContent = config.mode === 'mock'
    ? 'MOCK MODE: no Fiber node connected. Payments, hashes and balances are simulated.'
    : `LIVE: paying over Fiber testnet (${config.payMode === 'keysend' ? 'keysend' : 'one invoice per tick'})`;
  for (const el of document.querySelectorAll('.tick-s')) el.textContent = config.tickSeconds;

  if (!sessionId) return setupCreate();
  const session = await api(`/api/sessions/${sessionId}`).catch(() => null);
  if (!session) return setupCreate('That call link is not valid or has expired.');
  if (session.status === 'ended') return renderReceipt(session);
  setupLobby(session);
}

// 1-2. Expert creates a call
function setupCreate(message) {
  show('create');
  const form = $('create-form');
  const rateInput = form.elements.ratePerMinuteCkb;
  const hint = () => {
    const rate = Number(rateInput.value) || 0;
    $('rate-hint').textContent = `= ${(rate / 60 * config.tickSeconds).toFixed(4)} CKB every ${config.tickSeconds} s, ${(rate * 60).toFixed(2)} CKB per hour`;
  };
  rateInput.addEventListener('input', hint);
  hint();
  if (message) showError('create-error', message);

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    try {
      const session = await api('/api/sessions', Object.fromEntries(new FormData(form)));
      const base = `${location.origin}/?s=${session.id}`;
      $('client-link').value = base;
      $('expert-link').value = `${base}&as=expert`;
      $('open-expert').href = `${base}&as=expert`;
      show('links');
    } catch (err) {
      showError('create-error', err.message);
    }
  });
  for (const button of document.querySelectorAll('[data-copy]')) {
    button.addEventListener('click', async () => {
      await navigator.clipboard.writeText($(button.dataset.copy).value);
      button.textContent = 'Copied';
      setTimeout(() => { button.textContent = 'Copy'; }, 1500);
    });
  }
}

// 3. Lobby, then join
function setupLobby(session) {
  show('lobby');
  $('lobby-role').textContent = role === 'expert' ? 'You are the expert' : `Call with ${session.expertName}`;
  $('lobby-topic').textContent = session.topic;
  $('lobby-rate').textContent = session.ratePerMinute;
  $('join-btn').textContent = role === 'expert' ? 'Join call' : 'Join and start paying';
  $('join-btn').addEventListener('click', async () => {
    try {
      const updated = await api(`/api/sessions/${sessionId}/join`, { role });
      joined = true;
      show('call');
      setupCall();
      render(updated);
      poll();
    } catch (err) {
      showError('join-error', err.message);
    }
  });
}

// 4. The call
function setupCall() {
  $('hangup-btn').addEventListener('click', async () => {
    $('hangup-btn').disabled = true;
    $('hangup-btn').textContent = 'Settling last seconds…';
    render(await api(`/api/sessions/${sessionId}/hangup`, { role }));
  });
  $('resume-btn').addEventListener('click', async () => render(await api(`/api/sessions/${sessionId}/resume`, {})));
  if (config.mode === 'mock') {
    $('fail-btn').hidden = false;
    $('fail-btn').addEventListener('click', () => api('/api/mock/fail-next', {}));
  }
}

function showVideo(session) {
  if (videoShown) return;
  videoShown = true;
  const box = $('video');
  if (!config.videoDomain) {
    box.innerHTML = '<div class="placeholder"><div class="avatar">E</div><div class="avatar">C</div><p>Video placeholder (VIDEO_DOMAIN is empty)</p></div>';
    return;
  }
  const name = encodeURIComponent(JSON.stringify(role === 'expert' ? session.expertName : 'Client'));
  const room = `https://${config.videoDomain}/Tick-${session.id}`;
  const frame = document.createElement('iframe');
  frame.src = `${room}#userInfo.displayName=${name}&config.prejoinConfig.enabled=false`;
  frame.allow = 'camera; microphone; fullscreen; display-capture';
  box.append(frame);
  const open = document.createElement('a');
  open.href = room;
  open.target = '_blank';
  open.rel = 'noopener';
  open.className = 'open-tab';
  open.textContent = 'Video not loading? Open it in a new tab';
  box.append(open);
}

const STATUS = {
  waiting: ['Waiting', 'Meter starts when both of you are here'],
  live: ['Live', 'Paying by the second'],
  paused: ['Paused', 'No payments are going out'],
  ending: ['Ending', 'Paying for the last seconds'],
  ended: ['Ended', ''],
};

function render(session) {
  if (session.status === 'ended') return renderReceipt(session);
  showVideo(session);
  const [label, sub] = STATUS[session.status];
  const pill = $('status-pill');
  pill.textContent = label;
  pill.className = `pill ${session.status}`;
  const other = role === 'expert' ? session.joined.client : session.joined.expert;
  $('call-with').textContent = session.status === 'waiting' && !other
    ? `Waiting for the ${role === 'expert' ? 'client' : 'expert'} to join`
    : sub;
  $('clock').textContent = mmss(session.seconds);
  $('paid').textContent = session.paid;
  $('rate').textContent = session.ratePerMinute;
  $('balance').textContent = session.balance ? session.balance.client : '–';

  const notice = $('notice');
  notice.hidden = !session.notice;
  if (session.notice) {
    notice.className = `notice ${session.notice.type}`;
    notice.textContent = session.notice.text;
  }
  $('resume-btn').hidden = session.status !== 'paused';
  renderLedger($('ledger'), session.payments.slice(-6).reverse());
}

function renderLedger(list, payments, fullHash = false) {
  if (!payments.length) return;
  list.replaceChildren(...payments.map((p) => {
    const li = document.createElement('li');
    li.innerHTML = '<span class="amt"></span><span class="secs muted"></span><code></code>';
    li.querySelector('.amt').textContent = `${p.amount} CKB`;
    li.querySelector('.secs').textContent = `at ${mmss(p.seconds)}`;
    li.querySelector('code').textContent = fullHash ? p.hash : shortHash(p.hash);
    li.querySelector('code').title = p.hash;
    return li;
  }));
}

function renderReceipt(session) {
  show('receipt');
  $('r-topic').textContent = session.topic;
  $('r-expert').textContent = session.expertName;
  $('r-time').textContent = mmss(session.seconds);
  $('r-rate').textContent = `${session.ratePerMinute} CKB / min`;
  $('r-paid').textContent = `${session.paid} CKB`;
  $('r-count').textContent = config.mode === 'mock'
    ? `${session.payments.length} (simulated)`
    : `${session.payments.length} over Fiber`;
  $('r-ended').textContent = `${session.endedBy === 'expert' ? 'Expert' : 'Client'} ${session.endReason}`;
  const unpaid = $('r-unpaid');
  unpaid.hidden = session.unpaid === '0.0000';
  unpaid.textContent = `Unpaid: ${session.unpaid} CKB. ${session.notice ? session.notice.text : ''}`;
  renderLedger($('r-ledger'), session.payments, true);
}

async function poll() {
  while (joined) {
    await new Promise((resolve) => setTimeout(resolve, 1000));
    try {
      const session = await api(`/api/sessions/${sessionId}?as=${role}`);
      render(session);
      if (session.status === 'ended') joined = false;
    } catch {
      // keep polling; a brief network blip should not end the call
    }
  }
}

function showError(id, message) {
  const el = $(id);
  el.hidden = false;
  el.textContent = message;
}

start().catch((err) => {
  document.body.insertAdjacentHTML('beforeend', '<p class="error fatal"></p>');
  document.querySelector('.fatal').textContent = `Tick could not start: ${err.message}`;
});
