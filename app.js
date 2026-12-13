/* AI 비서실 대시보드
 * - Google 로그인 게이트: 세션 토큰은 sessionStorage에만 보관, 401이면 로그아웃
 * - 탭 2개: 비서실 지시(1회 질문, 25초 폴링) · 에이전트 채팅방(1회 질문/자동 회의, 28초 동기화)
 * - 3인 구분: 나(노랑 #FEE500) · 피클(민트) · 메타 뮤즈(연보라)
 * - 2턴 이후 중계문은 가운데 한 줄 배지로 접는다.
 */
(() => {
  'use strict';

  const CONFIG = window.AI_OFFICE_CONFIG || {};
  const SESSION_KEY = 'aiOffice.session';
  const ROOM_MODE_KEY = 'aiOffice.roomMode';
  const ROOM_TURNS_KEY = 'aiOffice.roomTurns';
  const OFFICE_TARGET_KEY = 'aiOffice.officeTarget';

  const WHO = {
    me: { label: '나', avatar: '나', cls: 'me' },
    muse: { label: '메타 뮤즈', avatar: '✨', cls: 'muse' },
    pickle: { label: '피클', avatar: '🥒', cls: 'pickle' },
  };

  const state = {
    session: null,
    items: [],
    activeTab: 'office',
    roomMode: 'single',
    roomTurns: 4,
    officeTarget: 'web',
    lastSync: null,
    timer: null,
    busy: false,
    ackedInFlight: new Set(),
  };

  const $ = (id) => document.getElementById(id);

  /* ------------------------------------------------------------ helpers */
  function isPlaceholder(value) {
    return !value || /YOUR_|your-relay|example\.com/i.test(String(value));
  }
  const configReady = !isPlaceholder(CONFIG.GOOGLE_CLIENT_ID) && !isPlaceholder(CONFIG.RELAY_URL);

  function relayUrl(path) {
    return String(CONFIG.RELAY_URL).replace(/\/+$/, '') + path;
  }

  function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  }

  function clock(iso) {
    if (!iso) return '';
    const date = new Date(iso);
    if (Number.isNaN(date.getTime())) return '';
    return date.toLocaleTimeString('ko-KR', { hour: '2-digit', minute: '2-digit', hour12: false });
  }

  function hhmmss(date) {
    return date.toLocaleTimeString('ko-KR', { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false });
  }

  let toastTimer = null;
  function toast(message) {
    const box = $('toast');
    box.textContent = message;
    box.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { box.hidden = true; }, 4200);
  }

  /* ------------------------------------------------------------ session */
  function readSession() {
    try {
      const saved = JSON.parse(sessionStorage.getItem(SESSION_KEY) || 'null');
      if (saved && saved.token && saved.expires_at * 1000 > Date.now() + 15000) return saved;
    } catch (error) { /* 손상된 값은 버린다 */ }
    return null;
  }

  function writeSession(session) {
    sessionStorage.setItem(SESSION_KEY, JSON.stringify(session));
    state.session = session;
  }

  function clearSession() {
    sessionStorage.removeItem(SESSION_KEY);
    state.session = null;
  }

  function updateWho() {
    $('userEmail').textContent = state.session ? state.session.email : '';
  }

  function showGateMessage(message) {
    const box = $('gateMessage');
    box.textContent = message || '';
    box.hidden = !message;
  }

  function requireLogin(message) {
    clearInterval(state.timer);
    state.timer = null;
    state.session = null;
    $('app').hidden = true;
    $('gate').hidden = false;
    showGateMessage(message);
  }

  /* ------------------------------------------------------------ api */
  async function api(path, options = {}) {
    const { method = 'GET', body, auth = true, handle401 = true } = options;
    const headers = { 'Content-Type': 'application/json' };
    if (auth && state.session) headers.Authorization = `Bearer ${state.session.token}`;

    let response;
    try {
      response = await fetch(relayUrl(path), {
        method,
        headers,
        body: body === undefined ? undefined : JSON.stringify(body),
      });
    } catch (error) {
      const network = new Error('릴레이에 연결하지 못했어요. Render가 잠들었다면 첫 요청에 30초쯤 걸릴 수 있어요.');
      network.status = 0;
      throw network;
    }

    if (response.status === 401) {
      if (handle401) {
        clearSession();
        requireLogin('세션이 만료됐어요. 다시 로그인해 주세요.');
      }
      const unauthorized = new Error('unauthorized');
      unauthorized.status = 401;
      throw unauthorized;
    }

    if (response.status === 429) {
      const retry = response.headers.get('Retry-After') || '60';
      toast(`요청이 너무 잦았어요. ${retry}초 뒤에 다시 시도해 주세요.`);
      const limited = new Error('rate_limited');
      limited.status = 429;
      throw limited;
    }

    let data = null;
    try { data = await response.json(); } catch (error) { data = null; }

    if (!response.ok) {
      let message = `요청을 처리하지 못했어요 (${response.status})`;
      if (response.status === 422) message = '입력이 올바르지 않아요. 내용을 확인해 주세요.';
      else if (data && typeof data.detail === 'string') message = data.detail;
      const failure = new Error(message);
      failure.status = response.status;
      throw failure;
    }
    return data || {};
  }

  /* ------------------------------------------------------------ rendering */
  function whoOf(source) {
    return source === 'pickle' ? WHO.pickle : WHO.muse;
  }

  function extractInstruction(message) {
    const marker = '# 지시\n';
    const index = String(message || '').indexOf(marker);
    if (index === -1) return String(message || '');
    return String(message).slice(index + marker.length).split('\n\n#')[0].trim();
  }

  function messageEl(who, text, meta, pending = false) {
    const wrap = el('div', `msg ${who.cls}`);
    const avatar = el('div', 'avatar', who.avatar);
    const body = el('div', 'body');
    body.appendChild(el('div', 'name', who.label));

    const bubble = el('div', 'bubble');
    if (pending) {
      bubble.classList.add('pending-bubble');
      bubble.appendChild(document.createTextNode('답변을 기다려요'));
      const dots = el('span', 'dots');
      dots.innerHTML = '<i></i><i></i><i></i>';
      bubble.appendChild(dots);
    } else {
      bubble.textContent = text;
    }

    body.appendChild(bubble);
    if (meta) body.appendChild(el('div', 'meta', meta));
    wrap.append(avatar, body);
    return wrap;
  }

  function answerEl(item) {
    const who = whoOf(item.source);
    if (item.status === 'pending') {
      return messageEl(who, '', '', true);
    }
    const meta = item.replied_at ? `${clock(item.replied_at)}${item.acked ? ' · 읽음' : ''}` : '';
    return messageEl(who, item.reply || '', meta);
  }

  function relayBadge(text) {
    return el('div', 'relay-badge', text);
  }

  function groupItems(items) {
    const groups = [];
    const index = new Map();
    for (const item of items) {
      const key = item.meeting_id || `single:${item.id}`;
      if (!index.has(key)) {
        const group = { key, meeting_id: item.meeting_id, topic: item.topic, items: [] };
        index.set(key, group);
        groups.push(group);
      }
      index.get(key).items.push(item);
    }
    groups.forEach((group) => {
      group.items.sort((a, b) => (a.turn_index || 1) - (b.turn_index || 1) || String(a.created_at).localeCompare(String(b.created_at)));
      group.created_at = group.items[0] ? group.items[0].created_at : '';
    });
    groups.sort((a, b) => String(a.created_at).localeCompare(String(b.created_at)));
    return groups;
  }

  function renderGroup(group) {
    const thread = el('div', 'thread');
    const rows = group.items;

    if (group.meeting_id) {
      const maxTurns = Math.max(1, ...rows.map((row) => row.max_turns || 1));
      const doneCount = rows.filter((row) => row.status === 'done').length;

      const head = el('div', 'thread-head');
      const first = rows.find((row) => (row.turn_index || 1) === 1) || rows[0];
      const instruction = first ? extractInstruction(first.message) || group.topic || '자동 회의' : '자동 회의';
      const title = group.topic && group.topic !== instruction ? group.topic : `자동 회의 · ${maxTurns}턴`;
      head.appendChild(el('span', 'thread-title', `🎤 ${title}`));
      head.appendChild(el('span', 'thread-progress', `${doneCount}/${maxTurns}`));
      thread.appendChild(head);

      if (first) {
        thread.appendChild(messageEl(WHO.me, instruction, `자동 회의 시작 · ${clock(first.created_at)}`));
      }

      rows.forEach((row) => {
        const turn = row.turn_index || 1;
        if (turn > 1) {
          thread.appendChild(relayBadge(`🔄 회의 ${turn}/${row.max_turns || maxTurns} · ${whoOf(row.source).label}에게 전달 중`));
        }
        thread.appendChild(answerEl(row));
      });
      return thread;
    }

    rows.forEach((row) => {
      thread.appendChild(messageEl(WHO.me, row.message, clock(row.created_at)));
      thread.appendChild(answerEl(row));
    });
    return thread;
  }

  function emptyState(mode) {
    const text = mode === 'office'
      ? '아직 보낸 지시가 없어요.\n아래에서 대상을 고르고 첫 지시를 보내 보세요.'
      : '아직 대화가 없어요.\n1회 질문으로 바로 묻거나, 자동 회의를 켜서 4·6·8턴 회의를 열어 보세요.';
    const box = el('div', 'empty');
    box.style.whiteSpace = 'pre-line';
    box.textContent = text;
    return box;
  }

  function renderTimeline(container, items, mode) {
    container.textContent = '';
    const groups = groupItems(items);
    if (!groups.length) {
      container.appendChild(emptyState(mode));
      return;
    }
    groups.slice(-30).forEach((group) => container.appendChild(renderGroup(group)));
    container.scrollTop = container.scrollHeight;
  }

  function renderAll() {
    renderTimeline($('officeTimeline'), state.items.filter((item) => !item.meeting_id), 'office');
    renderTimeline($('roomTimeline'), state.items, 'room');
    const stamp = state.lastSync ? `마지막 동기화 ${hhmmss(state.lastSync)}` : '아직 동기화 전';
    $('officeSync').textContent = `${stamp} · 25초마다 자동 확인`;
    $('roomSync').textContent = `${stamp} · 28초마다 동기화`;
  }

  function ackShown(items) {
    const ids = items
      .filter((item) => item.status === 'done' && !item.acked && !state.ackedInFlight.has(item.id))
      .map((item) => item.id);
    if (!ids.length) return;
    ids.forEach((id) => state.ackedInFlight.add(id));
    api('/api/muse-chat/replies-ack', { method: 'POST', body: { ids } })
      .then(() => {
        items.forEach((item) => { if (ids.includes(item.id)) item.acked = true; });
      })
      .catch(() => { /* 다음 동기화에서 다시 시도한다 */ })
      .finally(() => ids.forEach((id) => state.ackedInFlight.delete(id)));
  }

  /* ------------------------------------------------------------ feed */
  async function refreshFeed(options = {}) {
    if (!state.session) return;
    const { silent = false } = options;
    try {
      const data = await api('/api/agent-chat/feed?limit=100');
      state.items = Array.isArray(data.items) ? data.items : [];
      state.lastSync = new Date();
      renderAll();
      ackShown(state.items);
    } catch (error) {
      if (error.status === 401) return;
      if (!silent) toast(error.message);
    }
  }

  function schedulePoll() {
    clearInterval(state.timer);
    const interval = state.activeTab === 'office' ? 25000 : 28000;
    state.timer = setInterval(() => {
      if (!document.hidden && state.session) refreshFeed({ silent: true });
    }, interval);
  }

  /* ------------------------------------------------------------ controls */
  function setTab(tab) {
    state.activeTab = tab;
    const office = tab === 'office';
    $('tabBtnOffice').classList.toggle('active', office);
    $('tabBtnOffice').setAttribute('aria-selected', String(office));
    $('tabBtnRoom').classList.toggle('active', !office);
    $('tabBtnRoom').setAttribute('aria-selected', String(!office));
    $('panelOffice').hidden = !office;
    $('panelRoom').hidden = office;
    schedulePoll();
    refreshFeed({ silent: true });
  }

  function setRoomMode(mode) {
    state.roomMode = mode;
    sessionStorage.setItem(ROOM_MODE_KEY, mode);
    document.querySelectorAll('#modeSeg .seg-btn').forEach((button) => {
      const active = button.dataset.mode === mode;
      button.classList.toggle('active', active);
      button.setAttribute('aria-selected', String(active));
    });
    const meeting = mode === 'meeting';
    $('turnPills').hidden = !meeting;
    const input = $('roomInput');
    const send = $('roomSend');
    const hint = $('roomModeHint');
    const bar = $('panelRoom').querySelector('.modebar');
    if (bar) bar.dataset.mode = mode;
    if (meeting) {
      input.placeholder = '자동 회의 지시를 적어 주세요';
      send.textContent = '회의 시작';
      send.classList.add('meeting');
      hint.textContent = `메타 뮤즈(기획) → 피클(실행) 순서로 ${state.roomTurns}턴 회의해요.`;
    } else {
      input.placeholder = '1회 질문을 적어 주세요';
      send.textContent = '보내기';
      send.classList.remove('meeting');
      hint.textContent = '뮤즈가 바로 답해요.';
    }
  }

  function setRoomTurns(turns) {
    state.roomTurns = Number(turns) || 4;
    sessionStorage.setItem(ROOM_TURNS_KEY, String(state.roomTurns));
    document.querySelectorAll('#turnPills .pill').forEach((button) => {
      button.classList.toggle('active', Number(button.dataset.turns) === state.roomTurns);
    });
    setRoomMode(state.roomMode);
  }

  function setOfficeTarget(target) {
    state.officeTarget = target === 'pickle' ? 'pickle' : 'web';
    sessionStorage.setItem(OFFICE_TARGET_KEY, state.officeTarget);
    document.querySelectorAll('.target').forEach((button) => {
      const active = button.dataset.target === state.officeTarget;
      button.classList.toggle('active', active);
      button.setAttribute('aria-checked', String(active));
    });
  }

  /* ------------------------------------------------------------ sending */
  async function sendOffice(event) {
    event.preventDefault();
    const input = $('officeInput');
    const button = $('officeSend');
    const message = input.value.trim();
    if (!message || state.busy) return;
    state.busy = true;
    button.disabled = true;
    try {
      await api('/api/muse-chat/send', {
        method: 'POST',
        body: { message, source: state.officeTarget, meeting_turns: 1 },
      });
      input.value = '';
      await refreshFeed({ silent: true });
    } catch (error) {
      if (error.status !== 401) toast(error.message);
    } finally {
      state.busy = false;
      button.disabled = false;
      input.focus();
    }
  }

  async function sendRoom(event) {
    event.preventDefault();
    const input = $('roomInput');
    const button = $('roomSend');
    const message = input.value.trim();
    if (!message || state.busy) return;
    const meeting = state.roomMode === 'meeting';
    state.busy = true;
    button.disabled = true;
    try {
      await api('/api/muse-chat/send', {
        method: 'POST',
        body: meeting
          ? { message, meeting_turns: state.roomTurns }
          : { message, source: 'web', meeting_turns: 1 },
      });
      input.value = '';
      await refreshFeed({ silent: true });
    } catch (error) {
      if (error.status !== 401) toast(error.message);
    } finally {
      state.busy = false;
      button.disabled = false;
      input.focus();
    }
  }

  /* ------------------------------------------------------------ google login */
  function onCredential(response) {
    api('/api/auth/google', {
      method: 'POST',
      body: { credential: response.credential },
      auth: false,
      handle401: false,
    })
      .then((data) => {
        writeSession({ token: data.token, email: data.email, expires_at: data.expires_at });
        showGateMessage('');
        showApp();
      })
      .catch((error) => {
        const message = error.status === 403
          ? '허용된 이메일이 아니에요. Render의 ALLOWED_EMAILS를 확인해 주세요.'
          : `로그인하지 못했어요: ${error.message}`;
        showGateMessage(message);
      });
  }

  function initGoogle() {
    if (!window.google || !window.google.accounts || !window.google.accounts.id) {
      setTimeout(initGoogle, 400);
      return;
    }
    window.google.accounts.id.initialize({
      client_id: CONFIG.GOOGLE_CLIENT_ID,
      callback: onCredential,
      auto_select: false,
      cancel_on_tap_outside: true,
    });
    const button = $('gsiButton');
    button.textContent = '';
    window.google.accounts.id.renderButton(button, {
      type: 'standard',
      theme: 'outline',
      size: 'large',
      shape: 'pill',
      text: 'signin_with',
      logo_alignment: 'left',
      locale: 'ko',
      width: 300,
    });
  }

  /* ------------------------------------------------------------ boot */
  function showApp() {
    $('setup').hidden = true;
    $('gate').hidden = true;
    $('app').hidden = false;
    updateWho();
    setOfficeTarget(state.officeTarget);
    setRoomTurns(state.roomTurns);
    setTab('office');
    schedulePoll();
    refreshFeed({ silent: true });
  }

  function wireEvents() {
    $('tabBtnOffice').addEventListener('click', () => setTab('office'));
    $('tabBtnRoom').addEventListener('click', () => setTab('room'));

    document.querySelectorAll('#modeSeg .seg-btn').forEach((button) => {
      button.addEventListener('click', () => setRoomMode(button.dataset.mode));
    });
    document.querySelectorAll('#turnPills .pill').forEach((button) => {
      button.addEventListener('click', () => setRoomTurns(button.dataset.turns));
    });
    document.querySelectorAll('.target').forEach((button) => {
      button.addEventListener('click', () => setOfficeTarget(button.dataset.target));
    });

    $('officeForm').addEventListener('submit', sendOffice);
    $('roomForm').addEventListener('submit', sendRoom);

    $('logoutBtn').addEventListener('click', () => {
      clearSession();
      requireLogin('');
    });

    ['officeInput', 'roomInput'].forEach((id) => {
      $(id).addEventListener('keydown', (event) => {
        if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
          event.preventDefault();
          $(id === 'officeInput' ? 'officeForm' : 'roomForm').requestSubmit();
        }
      });
    });

    document.addEventListener('visibilitychange', () => {
      if (!document.hidden && state.session) refreshFeed({ silent: true });
    });
  }

  function boot() {
    if (!configReady) {
      $('setup').hidden = false;
      return;
    }
    state.roomMode = sessionStorage.getItem(ROOM_MODE_KEY) === 'meeting' ? 'meeting' : 'single';
    const savedTurns = Number(sessionStorage.getItem(ROOM_TURNS_KEY) || 4);
    state.roomTurns = [4, 6, 8].includes(savedTurns) ? savedTurns : 4;
    state.officeTarget = sessionStorage.getItem(OFFICE_TARGET_KEY) === 'pickle' ? 'pickle' : 'web';

    wireEvents();
    initGoogle();

    state.session = readSession();
    if (state.session) showApp();
    else requireLogin('');
  }

  document.addEventListener('DOMContentLoaded', boot);
})();
