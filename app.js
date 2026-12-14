(() => {
  'use strict';

  const UNITS = [
    { id: 'asyut', name: 'Asyut', type: 'union' },
    { id: 'fatah', name: 'Fatah', type: 'union' },
    { id: 'fikra', name: 'Fikra', type: 'union' },
    { id: 'itqan', name: 'Itqan', type: 'union' },
    { id: 'abrar', name: 'Abrar', type: 'union' },
    { id: 'usra', name: 'Usra', type: 'union' },
    { id: 'suhba', name: 'Suhba', type: 'union' },
    { id: 'civil', name: 'Department of Civil', type: 'department' },
    { id: 'hadith', name: 'Department of Hadith', type: 'department' }
  ];

  const UNION_IDS = UNITS.filter(u => u.type === 'union').map(u => u.id);
  const DEPT_IDS = UNITS.filter(u => u.type === 'department').map(u => u.id);
  const CATS = ['Programme', 'Publication', 'Achievement', 'Bonus'];
  const MAX_FILES = 5;
  const MAX_BYTES = 50 * 1048576;

  const $ = sel => document.querySelector(sel);
  const $$ = sel => Array.from(document.querySelectorAll(sel));

  function el(tag, attrs = {}, ...children) {
    const node = document.createElement(tag);
    for (const key in attrs) {
      const val = attrs[key];
      if (val === undefined || val === null || val === false) continue;
      if (key === 'class') {
        node.className = val;
      } else if (key === 'style' && typeof val === 'string') {
        node.style.cssText = val;
      } else if (key.startsWith('on') && typeof val === 'function') {
        node.addEventListener(key.slice(2).toLowerCase(), val);
      } else if (key === 'checked') {
        node.checked = Boolean(val);
      } else if (key === 'disabled') {
        node.disabled = Boolean(val);
      } else {
        node.setAttribute(key, val === true ? '' : String(val));
      }
    }
    children.flat(Infinity).forEach(child => {
      if (child === null || child === undefined || child === false) return;
      node.append(child instanceof Node ? child : document.createTextNode(String(child)));
    });
    return node;
  }

  const state = {
    sb: null,
    localMode: false,
    bootPromise: null,
    bootError: '',
    me: null,
    db: null,
    connected: false,
    pollTimer: null,
    subs: [],
    profiles: {},
    accounts: {},
    reviews: {},
    leaderboardRows: null,
    settings: { open: true, start: '', end: '', maintenance: false, maintenanceMsg: '' },
    route: '',
    adminSubMode: 'all',
    queue: [],
    editing: null,
    openGroups: new Set(),
    forcePwChange: false,
    logoUrlPending: null
  };

  /* ==========================================================================
     FORMATTERS & HELPERS
     ========================================================================== */
  const unitObj = id => UNITS.find(u => u.id === id) || { id, name: id, type: 'union' };
  const unitName = id => unitObj(id).name;
  const unitTypeLabel = id => (unitObj(id).type === 'department' ? 'Department' : 'Union');
  const shortId = id => 'RPT-' + String(id || '').slice(0, 8).toUpperCase();
  const mailFor = username => username + '@cau-portal.app';
  const safeUrl = url =>
    typeof url === 'string' &&
    (url.startsWith('https://') ||
      url.startsWith('/_blob/') ||
      (state.localMode && (url.startsWith('data:') || url.startsWith('blob:'))));
  const usernameOf = id => (state.accounts[id] ? state.accounts[id].username : id);

  function fmtDateTime(val) {
    if (!val) return '–';
    const d = new Date(val);
    if (Number.isNaN(d.getTime())) return String(val);
    return d.toLocaleString(undefined, {
      year: 'numeric',
      month: 'short',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit'
    });
  }

  function fmtDate(val) {
    if (!val) return '–';
    const d = new Date(val);
    if (Number.isNaN(d.getTime())) return String(val);
    return d.toLocaleDateString(undefined, {
      year: 'numeric',
      month: 'short',
      day: '2-digit'
    });
  }

  function reviewOf(subId) {
    return state.reviews[subId] || {};
  }

  function statusOf(sub) {
    const st = reviewOf(sub.id).status;
    return st === 'approved' || st === 'rejected' ? st : 'pending';
  }

  function statusLabel(st) {
    if (st === 'approved') return 'Approved';
    if (st === 'rejected') return 'Disapproved';
    return 'Pending';
  }

  function marksOf(sub) {
    if (statusOf(sub) !== 'approved') return 0;
    return Number(reviewOf(sub.id).marks) || 0;
  }

  function statusBadge(st) {
    const cls = st === 'approved' ? 'badge-approved' : st === 'rejected' ? 'badge-rejected' : 'badge-pending';
    return el('span', { class: 'badge ' + cls }, statusLabel(st));
  }

  function setAlert(node, text, kind = '') {
    if (!node) return;
    node.textContent = text || '';
    node.className = 'alert' + (kind ? ' alert-' + kind : '');
  }

  function windowState() {
    const now = Date.now();
    const s = state.settings;
    if (s.maintenance) {
      return { open: false, kind: 'scheduled', text: 'Maintenance Active (Auditing)' };
    }
    if (!s.open) {
      return { open: false, kind: 'closed', text: 'Submissions Closed' };
    }
    if (s.start && now < new Date(s.start).getTime()) {
      return { open: false, kind: 'scheduled', text: 'Opens ' + fmtDateTime(s.start) };
    }
    if (s.end && now > new Date(s.end).getTime()) {
      return { open: false, kind: 'closed', text: 'Deadline Passed (' + fmtDateTime(s.end) + ')' };
    }
    return {
      open: true,
      kind: 'open',
      text: s.end ? 'Open until ' + fmtDateTime(s.end) : 'Submissions Open'
    };
  }

  function applyMaintenanceGate() {
    if (!state.me) return;
    const paused = Boolean(state.settings.maintenance);
    if (!state.me.admin && paused) {
      $('#app-shell').hidden = true;
      $('#maintenance-view').hidden = false;
      $('#maint-view-msg').textContent =
        (state.settings.maintenanceMsg || '').trim() ||
        'Assessment auditing is currently underway. Final results and standings will be announced shortly.';
    } else {
      $('#maintenance-view').hidden = true;
      $('#app-shell').hidden = false;
    }

    ['#a-dash-maint-btn', '#a-sub-maint-btn', '#lb-maint-btn'].forEach(sel => {
      const btn = $(sel);
      if (!btn) return;
      btn.textContent = paused ? 'Resume Live Site' : 'Pause for Maintenance';
      btn.className = paused ? 'btn btn-danger-outline btn-pill' : 'btn btn-secondary btn-pill';
    });
  }

  function updatePeriodIndicators() {
    const ws = windowState();
    const pill = $('#period-pill');
    const pillText = $('#period-pill-text');
    if (pill && pillText) {
      pill.className = 'status-pill ' + ws.kind;
      pillText.textContent = ws.text;
    }

    const uDesc = $('#u-period-desc');
    if (uDesc) {
      uDesc.textContent = ws.open
        ? 'Submission period is active (' + ws.text + '). You may submit reports for assessment.'
        : 'Submission period is currently closed (' + ws.text + '). Existing reports remain visible.';
    }

    const closedBanner = $('#sub-closed-banner');
    const submitBtn = $('#f-submit-btn');
    if (closedBanner && submitBtn) {
      const blocked = !ws.open;
      closedBanner.hidden = !blocked;
      submitBtn.disabled = blocked;
    }

    const cardBadge = $('#period-card-badge');
    const cardText = $('#period-card-text');
    if (cardBadge && cardText) {
      cardBadge.className = 'status-pill ' + ws.kind;
      cardText.textContent = ws.text;
    }

    const setWin = $('#set-window-status');
    if (setWin) setWin.textContent = ws.text;

    applyMaintenanceGate();
  }

  async function toggleMaintenanceMode() {
    if (!state.me || !state.me.admin || !state.db) return;
    const nextMaint = !Boolean(state.settings.maintenance);
    const nextSettings = {
      ...state.settings,
      maintenance: nextMaint
    };
    try {
      await state.db.doc('settings/window').set(nextSettings);
    } catch (err) {
      setAlert($('#global-alert'), 'Could not update maintenance mode (' + (err.message || err.code || 'error') + ').', 'error');
    }
  }

  function fillMaintenanceSettings() {
    const on = $('#set-maint-on');
    const msg = $('#set-maint-msg');
    if (on) on.checked = Boolean(state.settings.maintenance);
    if (msg) msg.value = state.settings.maintenanceMsg || '';
  }

  /* ==========================================================================
     PASSWORD TOGGLE CONTROLS
     ========================================================================== */
  document.addEventListener('click', e => {
    const btn = e.target.closest('[data-toggle-pw]');
    if (!btn) return;
    const input = document.getElementById(btn.getAttribute('data-toggle-pw'));
    if (!input) return;
    const show = input.type === 'password';
    input.type = show ? 'text' : 'password';
    btn.textContent = show ? 'Hide' : 'Show';
  });

  /* ==========================================================================
     LOCAL STORAGE FALLBACK (WHEN SUPABASE ENV IS NOT CONFIGURED)
     ========================================================================== */
  const LOCAL_DB_KEY = 'ahsas_cau_local_db_v3';
  const LOCAL_SESSION_KEY = 'ahsas_cau_local_session_v1';

  try {
    localStorage.removeItem('ahsas_cau_local_db_v1');
    localStorage.removeItem('ahsas_cau_local_db_v2');
  } catch (_) {}

  function defaultLocalStore() {
    const accounts = {
      admin: { id: 'admin', union_key: 'admin', role: 'admin', username: 'cau', password: 'cau2123' }
    };
    UNITS.forEach(u => {
      accounts[u.id] = { id: u.id, union_key: u.id, role: 'union', username: u.id, password: u.id + '@123' };
    });
    return {
      submissions: {},
      profiles: {},
      reviews: {},
      settings: { window: { open: true, start: '', end: '', maintenance: false, maintenanceMsg: '' } },
      accounts
    };
  }

  function readLocalStore() {
    try {
      const raw = localStorage.getItem(LOCAL_DB_KEY);
      if (!raw) {
        const init = defaultLocalStore();
        localStorage.setItem(LOCAL_DB_KEY, JSON.stringify(init));
        return init;
      }
      const parsed = JSON.parse(raw);
      return { ...defaultLocalStore(), ...parsed };
    } catch (_) {
      return defaultLocalStore();
    }
  }

  function writeLocalStore(store) {
    try {
      localStorage.setItem(LOCAL_DB_KEY, JSON.stringify(store));
    } catch (_) {}
  }

  function makeLocalDb() {
    const listeners = [];
    const notify = () => {
      const store = readLocalStore();
      listeners.forEach(l => {
        const colObj = store[l.col] || {};
        if (l.id) {
          const row = colObj[l.id];
          l.cb({ exists: Boolean(row), data: () => row });
        } else {
          l.cb({ docs: Object.entries(colObj).map(([id, data]) => ({ id, data: () => data })) });
        }
      });
    };

    const subscribe = (col, id) => cb => {
      const l = { col, id, cb };
      listeners.push(l);
      const store = readLocalStore();
      const colObj = store[col] || {};
      if (id) {
        const row = colObj[id];
        cb({ exists: Boolean(row), data: () => row });
      } else {
        cb({ docs: Object.entries(colObj).map(([k, v]) => ({ id: k, data: () => v })) });
      }
    };

    return {
      doc: path => {
        const [col, id] = path.split('/');
        return {
          onSnapshot: subscribe(col, id),
          set: async data => {
            const store = readLocalStore();
            store[col] = store[col] || {};
            store[col][id] = data;
            writeLocalStore(store);
            notify();
          },
          update: async patch => {
            const store = readLocalStore();
            store[col] = store[col] || {};
            store[col][id] = { ...(store[col][id] || {}), ...patch };
            writeLocalStore(store);
            notify();
          },
          delete: async () => {
            const store = readLocalStore();
            if (store[col]) delete store[col][id];
            writeLocalStore(store);
            notify();
          }
        };
      },
      collection: col => ({
        onSnapshot: subscribe(col),
        add: async data => {
          const store = readLocalStore();
          store[col] = store[col] || {};
          const id = crypto.randomUUID();
          store[col][id] = data;
          writeLocalStore(store);
          notify();
        }
      }),
      refreshNow: notify
    };
  }

  function localApiAccount(payload) {
    const store = readLocalStore();
    const accts = store.accounts;
    if (payload.action === 'self') {
      const mine = accts[state.me.id];
      if (!mine || mine.password !== payload.current) throw new Error('Current password is wrong.');
      const nu = String(payload.username || '').toLowerCase();
      if (!/^[a-z0-9._-]{3,30}$/.test(nu)) throw new Error('Username must be 3–30 characters.');
      if (Object.values(accts).some(a => a.union_key !== state.me.id && a.username === nu)) {
        throw new Error('That username is already taken.');
      }
      mine.username = nu;
      if (payload.password) mine.password = payload.password;
      writeLocalStore(store);
      return { ok: true };
    }
    if (!state.me.admin) throw new Error('Admin only.');
    const target = accts[payload.union];
    if (!target) throw new Error('Unknown union.');
    if (payload.action === 'admin-set') {
      target.password = payload.password;
      writeLocalStore(store);
      return { ok: true };
    }
    if (payload.action === 'reset') {
      target.username = target.union_key;
      target.password = target.union_key + '@123';
      writeLocalStore(store);
      return { ok: true };
    }
    throw new Error('Unknown action.');
  }

  function enterLocalAccount(acct) {
    state.me = {
      id: acct.union_key,
      username: acct.username,
      name: acct.role === 'admin' ? 'Administrator' : unitName(acct.union_key),
      admin: acct.role === 'admin'
    };
    state.forcePwChange = false;
    try {
      sessionStorage.setItem(LOCAL_SESSION_KEY, acct.union_key);
    } catch (_) {}
    enterApp();
  }

  /* ==========================================================================
     SUPABASE BOOT, AUTHENTICATION & API
     ========================================================================== */
  async function apiPost(path, payload) {
    if (state.localMode) {
      if (path === 'account') return localApiAccount(payload || {});
      return { ok: true };
    }
    let { data: { session } } = await state.sb.auth.getSession();
    if (!session) throw new Error('Session expired. Please sign in again.');
    const send = token =>
      fetch('/api/' + path, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: 'Bearer ' + token
        },
        body: JSON.stringify(payload || {})
      });
    let res = await send(session.access_token);
    if (res.status === 401) {
      const refreshed = await state.sb.auth.refreshSession();
      session = refreshed.data && refreshed.data.session;
      if (session) res = await send(session.access_token);
    }
    const json = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(json.error || 'Request failed.');
    return json;
  }

  async function apiGet(path) {
    const { data: { session } } = await state.sb.auth.getSession();
    if (!session) throw new Error('Session expired.');
    const res = await fetch('/api/' + path, {
      method: 'GET',
      headers: { Authorization: 'Bearer ' + session.access_token }
    });
    const json = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(json.error || 'Request failed.');
    return json;
  }

  async function loadMembers() {
    if (state.localMode) {
      state.accounts = readLocalStore().accounts;
      return;
    }
    const { data } = await state.sb.from('members').select('*');
    state.accounts = {};
    (data || []).forEach(row => {
      state.accounts[row.union_key] = row;
    });
  }

  async function loadLeaderboard() {
    if (state.localMode) {
      state.leaderboardRows = null;
      if (state.route === 'leaderboard') renderLeaderboard();
      return;
    }
    if (!state.sb) return;
    if (state.me && state.me.admin) {
      state.leaderboardRows = null;
      return;
    }
    try {
      const res = await apiGet('leaderboard');
      if (Array.isArray(res.rows)) {
        state.leaderboardRows = res.rows;
        if (state.route === 'leaderboard') renderLeaderboard();
        return;
      }
    } catch (_) {
      // Fallback to RPC if API route is unavailable
    }
    try {
      const { data, error } = await state.sb.rpc('get_leaderboard');
      if (!error && Array.isArray(data)) {
        state.leaderboardRows = data.map(r => ({
          id: r.union_key,
          approved: Number(r.approved_count) || 0,
          marks: Number(r.total_marks) || 0
        }));
        if (state.route === 'leaderboard') renderLeaderboard();
      }
    } catch (_) {
      // Ignore if neither is present
    }
  }

  async function afterAuth(enteredPassword) {
    const { data: { session } } = await state.sb.auth.getSession();
    if (!session) return false;

    const { data: member, error } = await state.sb
      .from('members')
      .select('*')
      .eq('id', session.user.id)
      .single();

    if (error || !member) {
      await state.sb.auth.signOut();
      throw new Error('This account does not have portal access.');
    }

    state.me = {
      id: member.union_key,
      username: member.username,
      name: member.role === 'admin' ? 'Administrator' : unitName(member.union_key),
      admin: member.role === 'admin'
    };

    state.forcePwChange = false;

    enterApp();
    return true;
  }

  function enableLocalMode() {
    state.localMode = true;
    try {
      const savedKey = sessionStorage.getItem(LOCAL_SESSION_KEY);
      if (savedKey) {
        const acct = readLocalStore().accounts[savedKey];
        if (acct) enterLocalAccount(acct);
      }
    } catch (_) {}
  }

  function boot() {
    state.bootPromise = (async () => {
      try {
        const res = await fetch('/api/config');
        const cfg = await res.json();
        if (!cfg.url || !cfg.anon) {
          enableLocalMode();
          return;
        }
        state.sb = window.supabase.createClient(cfg.url, cfg.anon);
        await afterAuth(null);
      } catch (_) {
        enableLocalMode();
      }
    })();
  }

  $('#login-form').addEventListener('submit', async e => {
    e.preventDefault();
    const u = $('#login-user').value.trim().toLowerCase();
    const p = $('#login-pass').value;
    const btn = $('#login-submit');
    const err = $('#login-err');
    setAlert(err, '');

    if (!u || !p) {
      setAlert(err, 'Enter both username and password.', 'error');
      return;
    }

    btn.disabled = true;
    btn.textContent = 'Signing in…';
    try {
      await state.bootPromise;
      if (state.localMode) {
        const accts = Object.values(readLocalStore().accounts);
        const match = accts.find(a => a.username === u && a.password === p);
        if (!match) {
          throw new Error('Invalid username or password.');
        }
        enterLocalAccount(match);
        return;
      }
      if (!state.sb) {
        throw new Error(state.bootError || 'Database connection is unavailable.');
      }
      const { error } = await state.sb.auth.signInWithPassword({
        email: mailFor(u),
        password: p
      });
      if (error) {
        throw new Error('Invalid username or password.');
      }
      await afterAuth(p);
    } catch (ex) {
      setAlert(err, ex.message || 'Sign in failed.', 'error');
    } finally {
      btn.disabled = false;
      btn.textContent = 'Sign In';
    }
  });

  async function doLogout() {
    if (state.pollTimer) clearInterval(state.pollTimer);
    state.connected = false;
    try {
      sessionStorage.removeItem(LOCAL_SESSION_KEY);
    } catch (_) {}
    try {
      if (state.sb) await state.sb.auth.signOut();
    } catch (_) {}
    location.reload();
  }

  $('#logout-btn').addEventListener('click', doLogout);

  /* ==========================================================================
     DATA SYNC LAYER (PRESERVING SUPABASE DOCS SCHEMA)
     ========================================================================== */
  function makeDb() {
    const listeners = [];

    const pull = async listener => {
      let query = state.sb.from('docs').select('id,data').eq('col', listener.col);
      if (listener.id) query = query.eq('id', listener.id);
      const { data, error } = await query;
      if (error) {
        if (listener.err) listener.err({ code: error.code, message: error.message });
        return;
      }
      if (listener.id) {
        const row = data && data[0];
        listener.cb({ exists: Boolean(row), data: () => row && row.data });
      } else {
        listener.cb({ docs: (data || []).map(r => ({ id: r.id, data: () => r.data })) });
      }
    };

    const pullAll = () => {
      listeners.forEach(pull);
      loadLeaderboard();
    };

    if (state.pollTimer) clearInterval(state.pollTimer);
    state.pollTimer = setInterval(pullAll, 7000);

    const subscribe = (col, id) => (cb, err) => {
      const listener = { col, id, cb, err };
      listeners.push(listener);
      pull(listener);
    };

    const checkResult = res => {
      if (res.error) throw res.error;
      pullAll();
    };

    const ownerKey = () => (state.me.admin ? null : state.me.id);

    const doc = path => {
      const [col, id] = path.split('/');
      return {
        onSnapshot: subscribe(col, id),
        set: async data => checkResult(await state.sb.from('docs').upsert({ col, id, data, owner: ownerKey() })),
        update: async patch => {
          const cur = await state.sb.from('docs').select('data').eq('col', col).eq('id', id).single();
          if (cur.error) throw cur.error;
          checkResult(
            await state.sb
              .from('docs')
              .update({ data: { ...(cur.data.data || {}), ...patch } })
              .eq('col', col)
              .eq('id', id)
          );
        },
        delete: async () => checkResult(await state.sb.from('docs').delete().eq('col', col).eq('id', id))
      };
    };

    const collection = col => ({
      onSnapshot: subscribe(col),
      add: async data =>
        checkResult(await state.sb.from('docs').insert({ col, id: crypto.randomUUID(), data, owner: ownerKey() }))
    });

    return { doc, collection, refreshNow: pullAll };
  }

  async function uploadProofFile(file, prefix = '') {
    if (state.localMode) {
      const url = await new Promise((resolve, reject) => {
        if (file.size <= 1500000) {
          const reader = new FileReader();
          reader.onload = () => resolve(String(reader.result || ''));
          reader.onerror = () => reject(new Error('Could not read file.'));
          reader.readAsDataURL(file);
        } else {
          resolve(URL.createObjectURL(file));
        }
      });
      return { name: file.name, type: file.type || '', url, size: file.size };
    }
    const safeName = file.name.replace(/[^\w.\-]/g, '_');
    const path = `${state.me.id}/${prefix}${crypto.randomUUID()}-${safeName}`;
    const { error } = await state.sb.storage.from('proofs').upload(path, file, {
      contentType: file.type || undefined
    });
    if (error) throw error;
    return {
      name: file.name,
      type: file.type || '',
      url: state.sb.storage.from('proofs').getPublicUrl(path).data.publicUrl,
      size: file.size
    };
  }

  async function connectData() {
    if (state.connected || (!state.sb && !state.localMode)) return;
    state.connected = true;
    state.db = state.localMode ? makeLocalDb() : makeDb();

    await loadMembers();
    $('#acct-username').textContent = '@' + usernameOf(state.me.id);

    const onErr = err => {
      setAlert($('#global-alert'), 'Data sync warning (' + (err.code || err.message || 'error') + ').', 'warning');
    };

    state.db.collection('submissions').onSnapshot(snap => {
      state.subs = snap.docs.map(d => ({ id: d.id, ...d.data() }));
      renderCurrentRoute();
    }, onErr);

    state.db.collection('profiles').onSnapshot(snap => {
      state.profiles = {};
      snap.docs.forEach(d => {
        state.profiles[d.id] = d.data();
      });
      if (state.route === 'u-profile') fillProfileForm();
      if (['a-units', 'a-all', 'a-unions', 'a-depts', 'a-eval'].includes(state.route)) renderCurrentRoute();
    }, onErr);

    state.db.collection('reviews').onSnapshot(snap => {
      state.reviews = {};
      snap.docs.forEach(d => {
        state.reviews[d.id] = d.data();
      });
      renderCurrentRoute();
    }, onErr);

    state.db.doc('settings/window').onSnapshot(snap => {
      if (snap.exists) {
        state.settings = { ...state.settings, ...snap.data() };
      }
      updatePeriodIndicators();
      if (state.route === 'a-period' && !$('#view-a-period').contains(document.activeElement)) {
        fillPeriodForm();
      }
      renderCurrentRoute();
    }, onErr);

    loadLeaderboard();
  }

  /* ==========================================================================
     TOP NAVIGATION, DROPDOWNS & ROUTING
     ========================================================================== */
  const UNION_TOP_NAV = [
    { id: 'u-workspace', label: 'Workspace' },
    { id: 'u-submissions', label: 'My Submissions' },
    { id: 'u-profile', label: 'Profile' }
  ];

  const ADMIN_SUB_ROUTES = [
    { id: 'a-all', label: 'All Submissions' },
    { id: 'a-unions', label: 'Union Submissions' },
    { id: 'a-depts', label: 'Department Submissions' },
    { id: 'a-eval', label: 'Evaluation & Marks', badge: () => state.subs.filter(s => statusOf(s) === 'pending').length || null }
  ];

  const ADMIN_MGMT_ROUTES = [
    { id: 'a-units', label: 'Union & Department Management' },
    { id: 'a-accounts', label: 'Account Management' },
    { id: 'a-period', label: 'Submission Period' },
    { id: 'a-excel', label: 'Excel Reports' },
    { id: 'a-settings', label: 'Settings' }
  ];

  const ALL_ADMIN_MOBILE = [
    { id: 'a-dashboard', label: 'Dashboard' },
    ...ADMIN_SUB_ROUTES,
    { id: 'leaderboard', label: 'Leaderboard' },
    { id: 'a-analytics', label: 'Analytics' },
    ...ADMIN_MGMT_ROUTES
  ];

  function closeAllMenus() {
    $$('[data-nav-dropdown]').forEach(menu => {
      menu.hidden = true;
    });
    const acctMenu = $('#acct-menu');
    if (acctMenu) acctMenu.hidden = true;
  }

  function closeMobileDrawer() {
    const d = $('#mobile-drawer');
    if (d) d.hidden = true;
  }

  document.addEventListener('click', e => {
    if (!e.target.closest('.dropdown')) {
      closeAllMenus();
    }
  });

  $('#acct-menu-btn').addEventListener('click', e => {
    e.stopPropagation();
    const menu = $('#acct-menu');
    const wasHidden = menu.hidden;
    closeAllMenus();
    menu.hidden = !wasHidden;
  });

  $('#mobile-toggle').addEventListener('click', () => {
    const d = $('#mobile-drawer');
    d.hidden = !d.hidden;
  });

  $('#brand-home').addEventListener('click', () => {
    if (state.me) navigate(state.me.admin ? 'a-dashboard' : 'u-workspace');
  });
  $('#brand-home').addEventListener('keydown', e => {
    if ((e.key === 'Enter' || e.key === ' ') && state.me) {
      e.preventDefault();
      navigate(state.me.admin ? 'a-dashboard' : 'u-workspace');
    }
  });
  $('#nav-primary-cta').addEventListener('click', () => startNewSubmission());

  function makeNavDropdown(label, items, activeIds) {
    const isActive = activeIds.includes(state.route);
    const pendingTotal = items.reduce((sum, it) => sum + (typeof it.badge === 'function' ? Number(it.badge() || 0) : 0), 0);
    const menu = el(
      'div',
      { class: 'dropdown-menu dropdown-menu-left', 'data-nav-dropdown': '1', hidden: true },
      items.map(item => {
        const count = typeof item.badge === 'function' ? item.badge() : null;
        return el(
          'button',
          {
            type: 'button',
            class: 'dropdown-item' + (state.route === item.id ? ' active' : ''),
            onclick: () => {
              closeAllMenus();
              navigate(item.id);
            }
          },
          el('span', {}, item.label),
          count ? el('span', { class: 'nav-count' }, String(count)) : null
        );
      })
    );

    const trigger = el(
      'button',
      {
        type: 'button',
        class: 'nav-link' + (isActive ? ' active' : ''),
        onclick: e => {
          e.stopPropagation();
          const wasHidden = menu.hidden;
          closeAllMenus();
          menu.hidden = !wasHidden;
        }
      },
      el('span', {}, label),
      pendingTotal ? el('span', { class: 'nav-count' }, String(pendingTotal)) : null,
      el('span', { style: 'font-size:10px;opacity:0.7' }, '▾')
    );

    return el('div', { class: 'dropdown' }, trigger, menu);
  }

  function buildTopNav() {
    const links = $('#topnav-links');
    const mobileList = $('#mobile-nav-list');
    const cta = $('#nav-primary-cta');

    if (!state.me.admin) {
      cta.hidden = false;
      links.replaceChildren(
        ...UNION_TOP_NAV.map(item =>
          el(
            'button',
            {
              type: 'button',
              class: 'nav-link' + (state.route === item.id ? ' active' : ''),
              onclick: () => navigate(item.id)
            },
            item.label
          )
        )
      );
      mobileList.replaceChildren(
        ...UNION_TOP_NAV.map(item =>
          el(
            'button',
            {
              type: 'button',
              class: 'nav-link' + (state.route === item.id ? ' active' : ''),
              onclick: () => navigate(item.id)
            },
            item.label
          )
        ),
        el(
          'button',
          {
            type: 'button',
            class: 'btn btn-pill',
            style: 'margin-top: 8px;',
            onclick: () => startNewSubmission()
          },
          'Submit Report'
        )
      );
      return;
    }

    cta.hidden = true;
    links.replaceChildren(
      el(
        'button',
        {
          type: 'button',
          class: 'nav-link' + (state.route === 'a-dashboard' ? ' active' : ''),
          onclick: () => navigate('a-dashboard')
        },
        'Dashboard'
      ),
      makeNavDropdown('Submissions', ADMIN_SUB_ROUTES, ['a-all', 'a-unions', 'a-depts', 'a-eval']),
      el(
        'button',
        {
          type: 'button',
          class: 'nav-link' + (state.route === 'leaderboard' ? ' active' : ''),
          onclick: () => navigate('leaderboard')
        },
        'Leaderboard'
      ),
      el(
        'button',
        {
          type: 'button',
          class: 'nav-link' + (state.route === 'a-analytics' ? ' active' : ''),
          onclick: () => navigate('a-analytics')
        },
        'Analytics'
      ),
      makeNavDropdown('Administration', ADMIN_MGMT_ROUTES, ['a-units', 'a-accounts', 'a-period', 'a-excel', 'a-settings'])
    );

    mobileList.replaceChildren(
      ...ALL_ADMIN_MOBILE.map(item => {
        const count = typeof item.badge === 'function' ? item.badge() : null;
        return el(
          'button',
          {
            type: 'button',
            class: 'nav-link' + (state.route === item.id ? ' active' : ''),
            onclick: () => navigate(item.id)
          },
          el('span', {}, item.label),
          count ? el('span', { class: 'nav-count' }, String(count)) : null
        );
      })
    );
  }

  function navigate(routeId) {
    if (state.me && !state.me.admin && (routeId === 'leaderboard' || routeId.startsWith('a-'))) {
      routeId = 'u-workspace';
    }
    const prevRoute = state.route;
    state.route = routeId;
    closeAllMenus();
    closeMobileDrawer();

    let viewId = routeId;
    if (['a-all', 'a-unions', 'a-depts', 'a-eval'].includes(routeId)) {
      state.adminSubMode = routeId.replace('a-', '');
      viewId = 'a-submissions';
      if (routeId === 'a-eval' && prevRoute !== 'a-eval') {
        $('#af-status').value = 'pending';
      } else if (routeId !== 'a-eval' && prevRoute === 'a-eval') {
        $('#af-status').value = '';
      }
      populateAdminUnitFilter();
    }

    $$('.app-view').forEach(sec => {
      sec.hidden = sec.id !== 'view-' + viewId;
    });

    buildTopNav();

    if (routeId === 'u-profile') fillProfileForm();
    if (routeId === 'a-period') fillPeriodForm();
    if (routeId === 'a-settings') fillMaintenanceSettings();
    if (routeId === 'leaderboard') loadLeaderboard();

    renderCurrentRoute();
    window.scrollTo({ top: 0, behavior: 'auto' });
  }

  function enterApp() {
    $('#login-view').hidden = true;
    $('#app-shell').hidden = false;

    $('#acct-name').textContent = state.me.name;
    $('#acct-username').textContent = '@' + (state.me.username || state.me.id);
    $('#acct-btn-label').textContent = state.me.admin ? 'Admin' : state.me.name;

    initStaticControls();
    connectData();
    updatePeriodIndicators();
    navigate(state.me.admin ? 'a-dashboard' : 'u-workspace');

    if (state.forcePwChange) {
      openPasswordModal(true);
    }
  }

  let controlsInitialized = false;
  function initStaticControls() {
    if (controlsInitialized) return;
    controlsInitialized = true;

    // Categories in forms & filters
    const catSelects = ['#f-cat', '#u-filter-cat', '#af-cat', '#xl-cat'];
    catSelects.forEach(sel => {
      const node = $(sel);
      if (!node) return;
      const keepFirst = sel !== '#f-cat' && sel !== '#xl-cat';
      if (!keepFirst) node.replaceChildren();
      CATS.forEach(c => node.append(el('option', { value: c }, c)));
    });

    // Excel union & department selects
    const xlUnion = $('#xl-union');
    UNITS.filter(u => u.type === 'union').forEach(u => xlUnion.append(el('option', { value: u.id }, u.name)));
    const xlDept = $('#xl-dept');
    UNITS.filter(u => u.type === 'department').forEach(u => xlDept.append(el('option', { value: u.id }, u.name)));

    // Default activity date
    $('#f-date').value = new Date().toISOString().slice(0, 10);

    populateAdminUnitFilter();
  }

  function populateAdminUnitFilter() {
    const sel = $('#af-unit');
    if (!sel) return;
    const prev = sel.value;
    let pool = UNITS;
    if (state.adminSubMode === 'unions') pool = UNITS.filter(u => u.type === 'union');
    if (state.adminSubMode === 'depts') pool = UNITS.filter(u => u.type === 'department');
    sel.replaceChildren(
      el('option', { value: '' }, state.adminSubMode === 'depts' ? 'All Departments' : state.adminSubMode === 'unions' ? 'All Unions' : 'All Unions & Departments'),
      ...pool.map(u => el('option', { value: u.id }, u.name))
    );
    if (pool.some(u => u.id === prev)) sel.value = prev;
  }

  function renderCurrentRoute() {
    if (!state.me) return;
    updatePeriodIndicators();
    buildTopNav();

    switch (state.route) {
      case 'u-workspace':
        renderUnionWorkspace();
        break;
      case 'u-submissions':
        renderUnionSubmissions();
        break;
      case 'u-profile':
        break;
      case 'leaderboard':
        renderLeaderboard();
        break;
      case 'a-dashboard':
        renderAdminDashboard();
        break;
      case 'a-all':
      case 'a-unions':
      case 'a-depts':
      case 'a-eval':
        renderAdminSubmissions();
        break;
      case 'a-analytics':
        renderAdminAnalytics();
        break;
      case 'a-units':
        renderAdminUnits();
        break;
      case 'a-accounts':
        renderAdminAccounts();
        break;
      case 'a-settings':
        $('#set-db-status').textContent = state.localMode
          ? 'Local Preview Mode (Browser Storage)'
          : state.connected
          ? 'Connected (Supabase)'
          : 'Connecting…';
        if (!$('#view-a-settings').contains(document.activeElement)) {
          fillMaintenanceSettings();
        }
        break;
      default:
        break;
    }
  }

  /* ==========================================================================
     UNION: WORKSPACE
     ========================================================================== */
  function renderUnionWorkspace() {
    $('#u-welcome').textContent = 'Welcome back, ' + state.me.name;

    const mine = state.subs
      .filter(s => s.union === state.me.id)
      .sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));

    const approved = mine.filter(s => statusOf(s) === 'approved');
    const pending = mine.filter(s => statusOf(s) === 'pending');
    const totalMarks = approved.reduce((sum, s) => sum + marksOf(s), 0);

    $('#u-stats').replaceChildren(
      statCard('Total Submissions', mine.length, 'navy'),
      statCard('Approved', approved.length, 'approved'),
      statCard('Pending', pending.length, 'pending'),
      statCard('Total Marks', totalMarks, 'navy')
    );

    const recent = mine.slice(0, 6);
    const tbody = $('#u-recent-body');
    if (!recent.length) {
      tbody.replaceChildren(
        el('tr', {}, el('td', { colspan: 6, class: 'empty-state' }, 'No reports submitted yet. Click "Submit Report" to get started.'))
      );
      return;
    }

    tbody.replaceChildren(
      ...recent.map(s => {
        const st = statusOf(s);
        return el(
          'tr',
          {},
          el('td', { class: 'td-strong' }, s.title || 'Untitled'),
          el('td', {}, el('span', { class: 'badge badge-cat' }, s.category || '–')),
          el('td', { class: 'td-muted' }, fmtDate(s.createdAt)),
          el('td', {}, statusBadge(st)),
          el('td', { class: 'td-strong' }, st === 'approved' ? String(marksOf(s)) : '–'),
          el('td', {}, el('button', { type: 'button', class: 'btn btn-secondary btn-sm', onclick: () => openReportModal(s) }, 'View'))
        );
      })
    );
  }

  function statCard(label, value, tone = '') {
    return el(
      'div',
      { class: 'summary-cell' + (tone ? ' ' + tone : '') },
      el('div', { class: 'summary-label' }, label),
      el('div', { class: 'summary-value' }, String(value))
    );
  }

  $('#u-goto-submit').addEventListener('click', () => startNewSubmission());
  $('#u-goto-all').addEventListener('click', () => navigate('u-submissions'));
  $('#u-sub-new-btn').addEventListener('click', () => startNewSubmission());

  /* ==========================================================================
     UNION: SUBMIT / EDIT REPORT FORM
     ========================================================================== */
  function startNewSubmission(prefill = null) {
    state.editing = null;
    state.queue = [];
    $('#sub-form-title').textContent = prefill ? 'Resubmit Report' : 'Submit Report';
    $('#sub-form-subtitle').textContent = 'Submit an activity, publication, achievement, or bonus report for assessment.';
    $('#f-submit-btn').textContent = 'Submit Report';
    $('#f-cat').value = prefill ? prefill.category : CATS[0];
    $('#f-subcat').value = prefill ? prefill.sub || '' : '';
    $('#f-title').value = prefill ? prefill.title || '' : '';
    $('#f-date').value = prefill ? prefill.date || new Date().toISOString().slice(0, 10) : new Date().toISOString().slice(0, 10);
    $('#f-desc').value = prefill ? prefill.desc || '' : '';
    $('#f-link').value = prefill ? prefill.link || '' : '';
    $('#f-details').value = prefill ? prefill.details || '' : '';
    setAlert($('#sub-form-msg'), '');
    renderFileQueue();
    navigate('u-submit');
  }

  function startEditSubmission(sub) {
    state.editing = { id: sub.id, files: [...(sub.files || [])] };
    state.queue = [];
    $('#sub-form-title').textContent = 'Edit Submission (' + shortId(sub.id) + ')';
    $('#sub-form-subtitle').textContent = 'Update your pending report before administrator evaluation.';
    $('#f-submit-btn').textContent = 'Save Changes';
    $('#f-cat').value = sub.category || CATS[0];
    $('#f-subcat').value = sub.sub || '';
    $('#f-title').value = sub.title || '';
    $('#f-date').value = sub.date || new Date().toISOString().slice(0, 10);
    $('#f-desc').value = sub.desc || '';
    $('#f-link').value = sub.link || '';
    $('#f-details').value = sub.details || '';
    setAlert($('#sub-form-msg'), '');
    renderFileQueue();
    navigate('u-submit');
  }

  function renderFileQueue() {
    const list = $('#f-file-list');
    const savedNodes = state.editing
      ? state.editing.files.map((f, idx) =>
          el(
            'div',
            { class: 'file-item' },
            el('span', { class: 'file-item-name' }, f.name),
            el('span', { class: 'file-item-meta' }, 'Uploaded'),
            el('button', {
              type: 'button',
              class: 'file-remove',
              title: 'Remove file',
              onclick: () => {
                state.editing.files.splice(idx, 1);
                renderFileQueue();
              }
            }, '×')
          )
        )
      : [];

    const queuedNodes = state.queue.map((item, idx) =>
      el(
        'div',
        { class: 'file-item' },
        el('span', { class: 'file-item-name' }, item.file.name),
        el('span', { class: 'file-item-meta' }, (item.file.size / 1024).toFixed(1) + ' KB' + (item.status ? ' · ' + item.status : '')),
        el('button', {
          type: 'button',
          class: 'file-remove',
          title: 'Remove file',
          onclick: () => {
            state.queue.splice(idx, 1);
            renderFileQueue();
          }
        }, '×')
      )
    );

    list.replaceChildren(...savedNodes, ...queuedNodes);
  }

  function addFilesToQueue(files) {
    const msgEl = $('#sub-form-msg');
    setAlert(msgEl, '');
    const savedCount = state.editing ? state.editing.files.length : 0;

    for (const file of files) {
      if (state.queue.length + savedCount >= MAX_FILES) {
        setAlert(msgEl, 'Maximum of ' + MAX_FILES + ' supporting files per report.', 'error');
        break;
      }
      if (file.size > MAX_BYTES) {
        setAlert(msgEl, file.name + ' exceeds the 50 MB file size limit.', 'error');
        continue;
      }
      state.queue.push({ file, status: '' });
    }
    renderFileQueue();
  }

  const dropzone = $('#f-dropzone');
  const fileInput = $('#f-file-input');
  dropzone.addEventListener('click', () => fileInput.click());
  fileInput.addEventListener('change', e => {
    addFilesToQueue(Array.from(e.target.files || []));
    fileInput.value = '';
  });
  dropzone.addEventListener('dragover', e => {
    e.preventDefault();
    dropzone.classList.add('over');
  });
  dropzone.addEventListener('dragleave', () => dropzone.classList.remove('over'));
  dropzone.addEventListener('drop', e => {
    e.preventDefault();
    dropzone.classList.remove('over');
    addFilesToQueue(Array.from(e.dataTransfer.files || []));
  });

  $('#f-cancel-btn').addEventListener('click', () => {
    state.editing = null;
    state.queue = [];
    navigate('u-submissions');
  });

  $('#sub-form').addEventListener('submit', async e => {
    e.preventDefault();
    const msgEl = $('#sub-form-msg');
    const btn = $('#f-submit-btn');
    setAlert(msgEl, '');

    if (!state.db) {
      setAlert(msgEl, 'Database is not connected.', 'error');
      return;
    }
    if (!windowState().open) {
      setAlert(msgEl, 'Submissions are currently closed by the administrator.', 'error');
      return;
    }

    const category = $('#f-cat').value;
    const sub = $('#f-subcat').value.trim();
    const title = $('#f-title').value.trim();
    const date = $('#f-date').value;
    const desc = $('#f-desc').value.trim();
    const link = $('#f-link').value.trim();
    const details = $('#f-details').value.trim();

    if (!CATS.includes(category)) {
      setAlert(msgEl, 'Select a valid assessment category.', 'error');
      return;
    }
    if (!sub || !title || !date || !desc) {
      setAlert(msgEl, 'Please fill in Subcategory / Campaign Name, Report Title, Activity Date, and Description.', 'error');
      return;
    }
    if (link && !link.startsWith('https://')) {
      setAlert(msgEl, 'External Proof Link must begin with https://', 'error');
      return;
    }

    const isPhoto = f =>
      Boolean(f && ((f.type && String(f.type).startsWith('image/')) || /\.(png|jpe?g|webp|gif|bmp|heic|heif|avif)$/i.test(f.name || f.url || '')));
    const existingPhotos = (state.editing ? state.editing.files : []).filter(isPhoto).length;
    const queuedPhotos = state.queue.filter(item => isPhoto(item.file)).length;
    if (existingPhotos + queuedPhotos < 1) {
      setAlert(msgEl, 'Photo upload is compulsory. Please attach at least one photo (JPG, PNG, WEBP) before submitting.', 'error');
      return;
    }

    btn.disabled = true;
    btn.textContent = 'Saving…';

    try {
      const uploadedFiles = [];
      for (const item of state.queue) {
        item.status = 'Uploading…';
        renderFileQueue();
        const uploaded = await uploadProofFile(item.file);
        uploadedFiles.push(uploaded);
        item.status = 'Uploaded';
        renderFileQueue();
      }

      const payload = { title, category, sub, date, desc, link, details };
      if (state.editing) {
        await state.db.doc('submissions/' + state.editing.id).update({
          ...payload,
          files: [...state.editing.files, ...uploadedFiles],
          editedAt: Date.now()
        });
        state.editing = null;
        state.queue = [];
        setAlert($('#u-sub-msg'), 'Submission updated successfully.', 'success');
        navigate('u-submissions');
      } else {
        await state.db.collection('submissions').add({
          union: state.me.id,
          ...payload,
          files: uploadedFiles,
          createdAt: Date.now()
        });
        state.queue = [];
        setAlert($('#u-sub-msg'), 'Report submitted successfully.', 'success');
        navigate('u-submissions');
      }
    } catch (err) {
      setAlert(msgEl, 'Could not save report: ' + (err.message || err.code || 'Unknown error'), 'error');
    } finally {
      btn.disabled = !windowState().open;
      btn.textContent = state.editing ? 'Save Changes' : 'Submit Report';
    }
  });

  /* ==========================================================================
     UNION: MY SUBMISSIONS
     ========================================================================== */
  ['#u-search', '#u-filter-cat', '#u-filter-status'].forEach(sel => {
    $(sel).addEventListener('input', renderUnionSubmissions);
    $(sel).addEventListener('change', renderUnionSubmissions);
  });

  function renderUnionSubmissions() {
    const q = $('#u-search').value.trim().toLowerCase();
    const cat = $('#u-filter-cat').value;
    const stFilter = $('#u-filter-status').value;

    const list = state.subs
      .filter(s => s.union === state.me.id)
      .filter(s => {
        if (cat && s.category !== cat) return false;
        if (stFilter && statusOf(s) !== stFilter) return false;
        if (q) {
          const hay = [shortId(s.id), s.title, s.category, s.sub].join(' ').toLowerCase();
          if (!hay.includes(q)) return false;
        }
        return true;
      })
      .sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));

    const tbody = $('#u-sub-body');
    if (!list.length) {
      tbody.replaceChildren(
        el('tr', {}, el('td', { colspan: 8, class: 'empty-state' }, 'No matching submissions found.'))
      );
      return;
    }

    const canSubmit = windowState().open;

    tbody.replaceChildren(
      ...list.map(s => {
        const st = statusOf(s);
        const actions = [
          el('button', { type: 'button', class: 'btn btn-secondary btn-sm', onclick: () => openReportModal(s) }, 'View')
        ];

        if (st === 'pending' && canSubmit) {
          actions.push(
            el('button', { type: 'button', class: 'btn btn-secondary btn-sm', onclick: () => startEditSubmission(s) }, 'Edit')
          );
          actions.push(
            el('button', {
              type: 'button',
              class: 'btn btn-danger-outline btn-sm',
              onclick: e => handleDeleteClick(e.currentTarget, s)
            }, 'Delete')
          );
        } else if (st === 'rejected' && canSubmit) {
          actions.push(
            el('button', { type: 'button', class: 'btn btn-outline-navy btn-sm', onclick: () => startNewSubmission(s) }, 'Resubmit')
          );
        }

        return el(
          'tr',
          {},
          el('td', { class: 'td-mono' }, shortId(s.id)),
          el('td', { class: 'td-strong' }, s.title || 'Untitled'),
          el('td', {}, el('span', { class: 'badge badge-cat' }, s.category || '–')),
          el('td', {}, s.sub || '–'),
          el('td', { class: 'td-muted' }, fmtDate(s.createdAt)),
          el('td', {}, statusBadge(st)),
          el('td', { class: 'td-strong' }, st === 'approved' ? String(marksOf(s)) : '–'),
          el('td', {}, el('div', { class: 'btn-row' }, ...actions))
        );
      })
    );
  }

  async function handleDeleteClick(btn, sub) {
    if (!btn.dataset.confirm) {
      btn.dataset.confirm = '1';
      btn.textContent = 'Confirm?';
      setTimeout(() => {
        if (btn.isConnected) {
          btn.dataset.confirm = '';
          btn.textContent = 'Delete';
        }
      }, 4000);
      return;
    }
    try {
      await state.db.doc('submissions/' + sub.id).delete();
      setAlert($('#u-sub-msg'), 'Submission deleted.', 'success');
    } catch (err) {
      setAlert($('#u-sub-msg'), 'Could not delete submission (' + (err.message || err.code || 'error') + ').', 'error');
    }
  }

  /* ==========================================================================
     UNION: PROFILE MANAGEMENT
     ========================================================================== */
  function renderLogoPreview(url, nameStr) {
    const box = $('#pf-logo-preview');
    if (safeUrl(url)) {
      box.replaceChildren(el('img', { src: url, alt: nameStr + ' logo' }));
    } else {
      box.textContent = (nameStr || 'A').slice(0, 2).toUpperCase();
    }
  }

  function fillProfileForm() {
    if (!state.me || state.me.admin) return;
    const prof = state.profiles[state.me.id] || {};
    state.logoUrlPending = prof.logo || '';
    $('#pf-union-name').value = state.me.name;
    $('#pf-desc').value = prof.ab || '';
    $('#pf-pres').value = prof.pres || '';
    $('#pf-sec').value = prof.sec || '';
    $('#pf-contact').value = prof.contact || '';
    $('#pf-email').value = prof.em || '';
    $('#pf-phone').value = prof.ph || '';
    renderLogoPreview(state.logoUrlPending, state.me.name);
    setAlert($('#pf-msg'), '');
  }

  $('#pf-logo-btn').addEventListener('click', () => $('#pf-logo-file').click());
  $('#pf-logo-clear').addEventListener('click', () => {
    state.logoUrlPending = '';
    renderLogoPreview('', state.me ? state.me.name : 'A');
  });
  $('#pf-logo-file').addEventListener('change', async e => {
    const file = e.target.files && e.target.files[0];
    e.target.value = '';
    if (!file) return;
    if (file.size > 5 * 1048576) {
      setAlert($('#pf-msg'), 'Logo image must be under 5 MB.', 'error');
      return;
    }
    setAlert($('#pf-msg'), 'Uploading logo…');
    try {
      const uploaded = await uploadProofFile(file, 'logo-');
      state.logoUrlPending = uploaded.url;
      renderLogoPreview(state.logoUrlPending, state.me.name);
      setAlert($('#pf-msg'), 'Logo uploaded. Click "Save Profile" to apply.', 'success');
    } catch (err) {
      setAlert($('#pf-msg'), 'Logo upload failed: ' + (err.message || 'error'), 'error');
    }
  });

  $('#profile-form').addEventListener('submit', async e => {
    e.preventDefault();
    const msgEl = $('#pf-msg');
    if (!state.db) return setAlert(msgEl, 'Database is not connected.', 'error');

    const payload = {
      logo: state.logoUrlPending || '',
      ab: $('#pf-desc').value.trim(),
      pres: $('#pf-pres').value.trim(),
      sec: $('#pf-sec').value.trim(),
      contact: $('#pf-contact').value.trim(),
      em: $('#pf-email').value.trim(),
      ph: $('#pf-phone').value.trim(),
      updatedAt: Date.now()
    };

    try {
      await state.db.doc('profiles/' + state.me.id).set(payload);
      setAlert(msgEl, 'Profile saved successfully.', 'success');
    } catch (err) {
      setAlert(msgEl, 'Could not save profile (' + (err.message || err.code || 'error') + ').', 'error');
    }
  });

  /* ==========================================================================
     SHARED: LEADERBOARD
     ========================================================================== */
  function computeLeaderboardMap() {
    const map = {};
    UNITS.forEach(u => {
      map[u.id] = { id: u.id, name: u.name, approved: 0, marks: 0 };
    });

    if (state.me && !state.me.admin && Array.isArray(state.leaderboardRows)) {
      state.leaderboardRows.forEach(r => {
        if (map[r.id]) {
          map[r.id].approved = Number(r.approved) || 0;
          map[r.id].marks = Number(r.marks) || 0;
        }
      });
      return map;
    }

    state.subs.forEach(s => {
      if (!map[s.union]) return;
      if (statusOf(s) === 'approved') {
        map[s.union].approved += 1;
        map[s.union].marks += marksOf(s);
      }
    });
    return map;
  }

  function renderLeaderboardTable(tbody, ids, map) {
    const rows = ids
      .map(id => map[id])
      .sort((a, b) => b.marks - a.marks || b.approved - a.approved || a.name.localeCompare(b.name));

    tbody.replaceChildren(
      ...rows.map((r, idx) =>
        el(
          'tr',
          {},
          el('td', { class: 'td-strong' }, '#' + (idx + 1)),
          el('td', { class: 'td-strong' }, r.name),
          el('td', {}, String(r.approved)),
          el('td', { class: 'td-strong' }, String(r.marks))
        )
      )
    );
  }

  function renderLeaderboard() {
    const map = computeLeaderboardMap();
    renderLeaderboardTable($('#lb-unions-body'), UNION_IDS, map);
    renderLeaderboardTable($('#lb-depts-body'), DEPT_IDS, map);
  }

  /* ==========================================================================
     ADMIN: DASHBOARD
     ========================================================================== */
  $('#a-dash-review-btn').addEventListener('click', () => {
    $('#af-status').value = 'pending';
    navigate('a-eval');
  });
  $('#a-dash-period-btn').addEventListener('click', () => navigate('a-period'));
  $('#a-dash-all-btn').addEventListener('click', () => {
    $('#af-status').value = '';
    navigate('a-all');
  });

  function renderAdminDashboard() {
    const total = state.subs.length;
    const pending = state.subs.filter(s => statusOf(s) === 'pending').length;
    const approvedSubs = state.subs.filter(s => statusOf(s) === 'approved');
    const rejected = state.subs.filter(s => statusOf(s) === 'rejected').length;
    const totalMarks = approvedSubs.reduce((sum, s) => sum + marksOf(s), 0);

    $('#a-stats').replaceChildren(
      statCard('Total Submissions', total, 'navy'),
      statCard('Pending Review', pending, 'pending'),
      statCard('Approved', approvedSubs.length, 'approved'),
      statCard('Disapproved', rejected, 'disapproved'),
      statCard('Total Marks Awarded', totalMarks, 'navy')
    );

    const recent = [...state.subs].sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0)).slice(0, 8);
    const tbody = $('#a-recent-body');
    if (!recent.length) {
      tbody.replaceChildren(el('tr', {}, el('td', { colspan: 8, class: 'empty-state' }, 'No submissions recorded yet.')));
    } else {
      tbody.replaceChildren(
        ...recent.map(s => {
          const st = statusOf(s);
          return el(
            'tr',
            {},
            el('td', { class: 'td-mono' }, shortId(s.id)),
            el('td', { class: 'td-strong' }, unitName(s.union)),
            el('td', {}, s.title || 'Untitled'),
            el('td', {}, el('span', { class: 'badge badge-cat' }, s.category || '–')),
            el('td', { class: 'td-muted' }, fmtDate(s.createdAt)),
            el('td', {}, statusBadge(st)),
            el('td', { class: 'td-strong' }, st === 'approved' ? String(marksOf(s)) : '–'),
            el('td', {}, el('button', { type: 'button', class: 'btn btn-secondary btn-sm', onclick: () => openReportModal(s) }, 'Evaluate'))
          );
        })
      );
    }

    $('#a-union-overview').replaceChildren(
      ...UNITS.map(u => {
        const list = state.subs.filter(s => s.union === u.id);
        const pts = list.reduce((sum, s) => sum + marksOf(s), 0);
        return el(
          'tr',
          {},
          el('td', { class: 'td-strong' }, u.name),
          el('td', {}, String(list.length)),
          el('td', { class: 'td-strong' }, String(pts))
        );
      })
    );

    $('#a-cat-overview').replaceChildren(
      ...CATS.map(cat => {
        const list = state.subs.filter(s => s.category === cat);
        const pts = list.reduce((sum, s) => sum + marksOf(s), 0);
        return el(
          'tr',
          {},
          el('td', { class: 'td-strong' }, cat),
          el('td', {}, String(list.length)),
          el('td', { class: 'td-strong' }, String(pts))
        );
      })
    );
  }

  /* ==========================================================================
     ADMIN: SUBMISSION MANAGEMENT & EVALUATION QUEUE
     ========================================================================== */
  ['#af-unit', '#af-cat', '#af-subcat', '#af-status', '#af-date-from', '#af-date-to', '#af-grouped'].forEach(sel => {
    $(sel).addEventListener('input', renderAdminSubmissions);
    $(sel).addEventListener('change', renderAdminSubmissions);
  });

  $('#af-clear').addEventListener('click', () => {
    $('#af-unit').value = '';
    $('#af-cat').value = '';
    $('#af-subcat').value = '';
    $('#af-status').value = '';
    $('#af-date-from').value = '';
    $('#af-date-to').value = '';
    renderAdminSubmissions();
  });

  function renderAdminSubmissions() {
    const mode = state.adminSubMode;
    const headings = {
      all: ['All Submissions', 'Review and filter all reports submitted by unions and departments.'],
      unions: ['Union Submissions', 'Submissions grouped across the 7 student unions.'],
      depts: ['Department Submissions', 'Submissions grouped across Department of Civil and Department of Hadith.'],
      eval: ['Evaluation & Marks', 'Inspect individual submissions, award marks, add remarks, and record approval decisions.']
    };
    const [h, d] = headings[mode] || headings.all;
    $('#a-sub-heading').textContent = h;
    $('#a-sub-desc').textContent = d;

    $('#a-sub-tabs').replaceChildren(
      ...ADMIN_SUB_ROUTES.map(item =>
        el(
          'button',
          {
            type: 'button',
            class: 'subnav-pill' + (state.route === item.id ? ' active' : ''),
            onclick: () => navigate(item.id)
          },
          item.label
        )
      )
    );

    const unitFilter = $('#af-unit').value;
    const catFilter = $('#af-cat').value;
    const subFilter = $('#af-subcat').value.trim().toLowerCase();
    const stFilter = $('#af-status').value;
    const dateFrom = $('#af-date-from').value;
    const dateTo = $('#af-date-to').value;
    const grouped = $('#af-grouped').checked;

    const allowedUnits =
      mode === 'unions'
        ? UNITS.filter(u => u.type === 'union')
        : mode === 'depts'
        ? UNITS.filter(u => u.type === 'department')
        : UNITS;
    const allowedIds = new Set(allowedUnits.map(u => u.id));

    const filtered = state.subs
      .filter(s => allowedIds.has(s.union))
      .filter(s => {
        if (unitFilter && s.union !== unitFilter) return false;
        if (catFilter && s.category !== catFilter) return false;
        if (subFilter && !(s.sub || '').toLowerCase().includes(subFilter)) return false;
        if (stFilter && statusOf(s) !== stFilter) return false;
        if (dateFrom && (s.date || '') < dateFrom) return false;
        if (dateTo && (s.date || '') > dateTo) return false;
        return true;
      })
      .sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));

    const container = $('#a-sub-container');

    if (!grouped) {
      container.replaceChildren(
        el(
          'div',
          { class: 'table-wrap' },
          buildAdminSubmissionTable(filtered, true)
        )
      );
      return;
    }

    const visibleUnits = allowedUnits.filter(u => !unitFilter || u.id === unitFilter);
    container.replaceChildren(
      ...visibleUnits.map(u => {
        const allForUnit = state.subs.filter(s => s.union === u.id);
        const unitRows = filtered.filter(s => s.union === u.id);
        const pendCount = allForUnit.filter(s => statusOf(s) === 'pending').length;
        const appCount = allForUnit.filter(s => statusOf(s) === 'approved').length;
        const rejCount = allForUnit.filter(s => statusOf(s) === 'rejected').length;

        const det = el(
          'details',
          { class: 'group-card' },
          el(
            'summary',
            {},
            el('div', {}, el('strong', {}, u.name), ' ', el('span', { class: 'td-muted' }, '(' + unitTypeLabel(u.id) + ')')),
            el('div', { class: 'td-muted' }, `${unitRows.length} shown · ${allForUnit.length} total · ${pendCount} pending · ${appCount} approved · ${rejCount} disapproved`)
          ),
          el('div', { class: 'group-body' }, el('div', { class: 'table-wrap' }, buildAdminSubmissionTable(unitRows, false)))
        );

        if (state.openGroups.has(u.id) || unitFilter) det.open = true;
        det.addEventListener('toggle', () => {
          if (det.open) state.openGroups.add(u.id);
          else state.openGroups.delete(u.id);
        });
        return det;
      })
    );
  }

  function buildAdminSubmissionTable(rows, showUnit) {
    const cols = [
      'Report ID',
      ...(showUnit ? ['Union / Department'] : []),
      'Report Title',
      'Category',
      'Subcategory',
      'Activity Date',
      'Status',
      'Marks',
      'Action'
    ];

    if (!rows.length) {
      return el(
        'table',
        {},
        el('thead', {}, el('tr', {}, ...cols.map(c => el('th', {}, c)))),
        el('tbody', {}, el('tr', {}, el('td', { colspan: cols.length, class: 'empty-state' }, 'No submissions match the selected filters.')))
      );
    }

    return el(
      'table',
      {},
      el('thead', {}, el('tr', {}, ...cols.map(c => el('th', {}, c)))),
      el(
        'tbody',
        {},
        ...rows.map(s => {
          const st = statusOf(s);
          return el(
            'tr',
            {},
            el('td', { class: 'td-mono' }, shortId(s.id)),
            showUnit ? el('td', { class: 'td-strong' }, unitName(s.union)) : null,
            el('td', { class: 'td-strong' }, s.title || 'Untitled'),
            el('td', {}, el('span', { class: 'badge badge-cat' }, s.category || '–')),
            el('td', {}, s.sub || '–'),
            el('td', { class: 'td-muted' }, s.date || '–'),
            el('td', {}, statusBadge(st)),
            el('td', { class: 'td-strong' }, st === 'approved' ? String(marksOf(s)) : '–'),
            el('td', {}, el('button', { type: 'button', class: 'btn btn-secondary btn-sm', onclick: () => openReportModal(s) }, 'Review'))
          );
        })
      )
    );
  }

  /* ==========================================================================
     MODAL: REPORT DETAILS & ADMIN EVALUATION (WITH AUDIT LOG)
     ========================================================================== */
  function closeReportModal() {
    $('#report-modal').hidden = true;
    $('#rm-body').replaceChildren();
  }
  $('#rm-close').addEventListener('click', closeReportModal);
  $('#report-modal').addEventListener('click', e => {
    if (e.target === $('#report-modal')) closeReportModal();
  });

  function openReportModal(sub) {
    const rev = reviewOf(sub.id);
    const st = statusOf(sub);
    const isAdmin = Boolean(state.me && state.me.admin);

    $('#rm-title').textContent = (isAdmin ? 'Evaluate Report · ' : 'Report Details · ') + shortId(sub.id);

    const files = (sub.files || []).filter(f => safeUrl(f.url));
    const docsNode = files.length || safeUrl(sub.link)
      ? el(
          'div',
          { class: 'file-list' },
          ...files.map(f =>
            el(
              'div',
              { class: 'file-item' },
              el('a', { href: f.url, target: '_blank', rel: 'noopener', class: 'file-item-name' }, f.name),
              el('span', { class: 'file-item-meta' }, f.size ? (f.size / 1024).toFixed(1) + ' KB' : 'Document')
            )
          ),
          safeUrl(sub.link)
            ? el(
                'div',
                { class: 'file-item' },
                el('a', { href: sub.link, target: '_blank', rel: 'noopener', class: 'file-item-name' }, sub.link),
                el('span', { class: 'file-item-meta' }, 'External Link')
              )
            : null
        )
      : el('div', { class: 'td-muted' }, 'No supporting documents attached.');

    const remarkText = rev.remarks || rev.reason || '';
    const history = Array.isArray(rev.history) ? rev.history : [];

    const content = [
      el(
        'div',
        { class: 'detail-grid' },
        detailItem('Union / Department', unitName(sub.union)),
        detailItem('Report ID', shortId(sub.id)),
        detailItem('Assessment Category', sub.category || '–'),
        detailItem('Subcategory / Campaign', sub.sub || '–'),
        detailItem('Activity Date', sub.date || '–'),
        detailItem('Submission Timestamp', fmtDateTime(sub.createdAt)),
        detailItem('Current Status', statusBadge(st)),
        detailItem('Awarded Marks', st === 'approved' ? String(marksOf(sub)) : '–')
      ),
      el('div', { class: 'detail-section' }, el('h4', {}, 'Report Title'), el('div', { class: 'td-strong' }, sub.title || 'Untitled')),
      el('div', { class: 'detail-section' }, el('h4', {}, 'Description'), el('div', { class: 'detail-text-box' }, sub.desc || '–')),
      sub.details
        ? el('div', { class: 'detail-section' }, el('h4', {}, 'Additional Details'), el('div', { class: 'detail-text-box' }, sub.details))
        : null,
      el('div', { class: 'detail-section' }, el('h4', {}, 'Supporting Documents'), docsNode),
      remarkText
        ? el(
            'div',
            { class: 'detail-section' },
            el('h4', {}, st === 'rejected' ? 'Rejection Reason / Admin Remarks' : 'Admin Remarks'),
            el('div', { class: 'detail-text-box' }, remarkText)
          )
        : null
    ];

    if (isAdmin) {
      const marksInput = el('input', {
        type: 'number',
        min: '0',
        step: 'any',
        placeholder: 'Enter marks',
        value: rev.marks !== undefined && rev.marks !== null ? String(rev.marks) : ''
      });
      const remarksInput = el('textarea', {
        placeholder: 'Enter approval remarks (optional) or rejection reason (mandatory to disapprove)...',
        style: 'min-height: 82px;',
        value: remarkText
      });
      remarksInput.value = remarkText;
      const evalMsg = el('div', { class: 'alert' });

      const saveEval = async nextStatus => {
        setAlert(evalMsg, '');
        const remarksVal = remarksInput.value.trim();
        let marksVal = 0;

        if (nextStatus === 'approved') {
          marksVal = parseFloat(marksInput.value);
          if (Number.isNaN(marksVal) || marksVal < 0) {
            setAlert(evalMsg, 'Enter valid marks (0 or greater) before approving.', 'error');
            return;
          }
        } else if (nextStatus === 'rejected') {
          if (!remarksVal) {
            setAlert(evalMsg, 'A rejection reason is mandatory when disapproving a report.', 'error');
            return;
          }
          marksVal = 0;
        }

        const now = Date.now();
        const entry = {
          status: nextStatus,
          marks: marksVal,
          remarks: remarksVal,
          at: now,
          by: state.me.name || 'Administrator'
        };
        const prevHist = Array.isArray(reviewOf(sub.id).history) ? reviewOf(sub.id).history : [];
        const record = {
          status: nextStatus,
          marks: marksVal,
          remarks: remarksVal,
          reason: nextStatus === 'rejected' ? remarksVal : '',
          reviewedAt: now,
          reviewedBy: state.me.name || 'Administrator',
          history: [entry, ...prevHist]
        };

        try {
          await state.db.doc('reviews/' + sub.id).set(record);
          closeReportModal();
        } catch (err) {
          setAlert(evalMsg, 'Could not save evaluation (' + (err.message || err.code || 'error') + ').', 'error');
        }
      };

      content.push(
        el(
          'div',
          { class: 'eval-panel' },
          el('h4', { style: 'margin-bottom: 12px;' }, 'Administrator Evaluation'),
          el(
            'div',
            { class: 'grid-2' },
            el('div', { class: 'field' }, el('label', {}, 'Marks (for Approval)'), marksInput),
            el('div', { class: 'field' }, el('label', {}, 'Current Decision'), el('div', { style: 'padding-top: 6px;' }, statusBadge(st)))
          ),
          el('div', { class: 'field' }, el('label', {}, 'Remarks / Rejection Reason'), remarksInput),
          evalMsg,
          el(
            'div',
            { class: 'btn-row', style: 'margin-top: 12px;' },
            el('button', { type: 'button', class: 'btn btn-success', onclick: () => saveEval('approved') }, st === 'approved' ? 'Update Approval & Marks' : 'Approve & Save Marks'),
            el('button', { type: 'button', class: 'btn btn-danger', onclick: () => saveEval('rejected') }, 'Disapprove'),
            st !== 'pending'
              ? el('button', { type: 'button', class: 'btn btn-secondary', onclick: () => saveEval('pending') }, 'Reset to Pending')
              : null
          )
        )
      );
    }

    if (history.length) {
      content.push(
        el(
          'div',
          { class: 'detail-section', style: 'margin-top: 18px;' },
          el('h4', {}, 'Evaluation History & Audit Log'),
          el(
            'div',
            { class: 'audit-list' },
            ...history.map(h =>
              el(
                'div',
                { class: 'audit-item' },
                el(
                  'div',
                  { class: 'audit-top' },
                  el('span', {}, `${statusLabel(h.status)}${h.status === 'approved' ? ' · ' + h.marks + ' marks' : ''} · by ${h.by || 'Administrator'}`),
                  el('span', { class: 'td-muted' }, fmtDateTime(h.at))
                ),
                h.remarks ? el('div', { class: 'td-muted' }, h.remarks) : null
              )
            )
          )
        )
      );
    }

    $('#rm-body').replaceChildren(...content);
    $('#report-modal').hidden = false;
  }

  function detailItem(label, val) {
    return el('div', { class: 'detail-item' }, el('label', {}, label), el('div', {}, val));
  }

  /* ==========================================================================
     ADMIN: ANALYTICS
     ========================================================================== */
  function renderAdminAnalytics() {
    $('#a-analytics-units').replaceChildren(
      ...UNITS.map(u => {
        const list = state.subs.filter(s => s.union === u.id);
        const app = list.filter(s => statusOf(s) === 'approved');
        const pend = list.filter(s => statusOf(s) === 'pending');
        const rej = list.filter(s => statusOf(s) === 'rejected');
        const pts = app.reduce((sum, s) => sum + marksOf(s), 0);
        return el(
          'tr',
          {},
          el('td', { class: 'td-strong' }, u.name),
          el('td', { class: 'td-muted' }, u.type === 'department' ? 'Department' : 'Union'),
          el('td', {}, String(list.length)),
          el('td', {}, String(app.length)),
          el('td', {}, String(pend.length)),
          el('td', {}, String(rej.length)),
          el('td', { class: 'td-strong' }, String(pts))
        );
      })
    );

    $('#a-analytics-cats').replaceChildren(
      ...CATS.map(cat => {
        const list = state.subs.filter(s => s.category === cat);
        const app = list.filter(s => statusOf(s) === 'approved');
        const pend = list.filter(s => statusOf(s) === 'pending');
        const rej = list.filter(s => statusOf(s) === 'rejected');
        const pts = app.reduce((sum, s) => sum + marksOf(s), 0);
        return el(
          'tr',
          {},
          el('td', { class: 'td-strong' }, cat),
          el('td', {}, String(list.length)),
          el('td', {}, String(app.length)),
          el('td', {}, String(pend.length)),
          el('td', {}, String(rej.length)),
          el('td', { class: 'td-strong' }, String(pts))
        );
      })
    );
  }

  /* ==========================================================================
     ADMIN: UNION & DEPARTMENT MANAGEMENT
     ========================================================================== */
  function renderAdminUnits() {
    $('#a-units-body').replaceChildren(
      ...UNITS.map(u => {
        const p = state.profiles[u.id] || {};
        const list = state.subs.filter(s => s.union === u.id);
        const pts = list.reduce((sum, s) => sum + marksOf(s), 0);
        const contactStr = [p.em, p.ph].filter(Boolean).join(' · ') || '–';
        return el(
          'tr',
          {},
          el('td', { class: 'td-strong' }, u.name),
          el('td', { class: 'td-muted' }, u.type === 'department' ? 'Department' : 'Union'),
          el('td', {}, p.pres || '–'),
          el('td', {}, p.contact || p.sec || '–'),
          el('td', { class: 'td-muted' }, contactStr),
          el('td', {}, String(list.length)),
          el('td', { class: 'td-strong' }, String(pts)),
          el('td', {}, el('button', { type: 'button', class: 'btn btn-secondary btn-sm', onclick: () => openUnitProfileModal(u) }, 'View Profile'))
        );
      })
    );
  }

  $('#um-close').addEventListener('click', () => {
    $('#unit-modal').hidden = true;
  });
  $('#unit-modal').addEventListener('click', e => {
    if (e.target === $('#unit-modal')) $('#unit-modal').hidden = true;
  });

  function openUnitProfileModal(u) {
    const p = state.profiles[u.id] || {};
    $('#um-title').textContent = u.name;
    const logoBox = el('div', { class: 'profile-logo-preview' });
    if (safeUrl(p.logo)) {
      logoBox.append(el('img', { src: p.logo, alt: u.name }));
    } else {
      logoBox.textContent = u.name.slice(0, 2).toUpperCase();
    }

    $('#um-body').replaceChildren(
      el(
        'div',
        { class: 'logo-upload-row', style: 'margin-bottom: 18px;' },
        logoBox,
        el(
          'div',
          {},
          el('div', { class: 'td-strong', style: 'font-size: 16px;' }, u.name),
          el('div', { class: 'td-muted' }, `${unitTypeLabel(u.id)} · Username: @${usernameOf(u.id)}`)
        )
      ),
      el(
        'div',
        { class: 'detail-grid' },
        detailItem('President / Head Name', p.pres || '–'),
        detailItem('Secretary Name', p.sec || '–'),
        detailItem('Contact Person', p.contact || '–'),
        detailItem('Email', p.em || '–'),
        detailItem('Phone Number', p.ph || '–'),
        detailItem('Last Updated', p.updatedAt ? fmtDateTime(p.updatedAt) : 'Not updated')
      ),
      el('div', { class: 'detail-section' }, el('h4', {}, 'Description'), el('div', { class: 'detail-text-box' }, p.ab || 'No profile description added yet.'))
    );
    $('#unit-modal').hidden = false;
  }

  /* ==========================================================================
     ADMIN: ACCOUNT MANAGEMENT
     ========================================================================== */
  function renderAdminAccounts() {
    const msgEl = $('#a-acct-msg');
    $('#a-accounts-body').replaceChildren(
      ...UNITS.map(u => {
        const curUser = usernameOf(u.id);
        const pwInput = el('input', {
          type: 'password',
          placeholder: 'New password (min 6 chars)',
          autocomplete: 'new-password',
          style: 'min-width: 170px;'
        });

        const setBtn = el(
          'button',
          {
            type: 'button',
            class: 'btn btn-secondary btn-sm',
            onclick: async () => {
              const val = pwInput.value;
              if (val.length < 6) {
                setAlert(msgEl, 'Password must be at least 6 characters.', 'error');
                return;
              }
              setBtn.disabled = true;
              try {
                await apiPost('account', { action: 'admin-set', union: u.id, password: val });
                pwInput.value = '';
                setAlert(msgEl, `Password updated for ${u.name}.`, 'success');
              } catch (err) {
                setAlert(msgEl, err.message || 'Could not update password.', 'error');
              } finally {
                setBtn.disabled = false;
              }
            }
          },
          'Set Password'
        );

        const resetBtn = el(
          'button',
          {
            type: 'button',
            class: 'btn btn-danger-outline btn-sm',
            onclick: async () => {
              resetBtn.disabled = true;
              try {
                await apiPost('account', { action: 'reset', union: u.id });
                await loadMembers();
                renderAdminAccounts();
                setAlert(msgEl, `${u.name} reset to default (${u.id} / ${u.id}@123). Password change will be required on next login.`, 'success');
              } catch (err) {
                setAlert(msgEl, err.message || 'Could not reset account.', 'error');
              } finally {
                resetBtn.disabled = false;
              }
            }
          },
          'Reset to Default'
        );

        return el(
          'tr',
          {},
          el('td', { class: 'td-strong' }, u.name),
          el('td', { class: 'td-mono' }, curUser + (curUser !== u.id ? ' (custom)' : '')),
          el('td', { class: 'td-mono' }, u.id),
          el('td', {}, el('div', { class: 'btn-row' }, pwInput, setBtn)),
          el('td', {}, resetBtn)
        );
      })
    );
  }

  /* ==========================================================================
     ADMIN: SUBMISSION PERIOD MANAGEMENT
     ========================================================================== */
  function fillPeriodForm() {
    $('#p-open').checked = Boolean(state.settings.open);
    $('#p-start').value = state.settings.start || '';
    $('#p-end').value = state.settings.end || '';
    updatePeriodIndicators();
  }

  function toLocalInputValue(dateObj) {
    const pad = n => String(n).padStart(2, '0');
    return (
      dateObj.getFullYear() +
      '-' +
      pad(dateObj.getMonth() + 1) +
      '-' +
      pad(dateObj.getDate()) +
      'T' +
      pad(dateObj.getHours()) +
      ':' +
      pad(dateObj.getMinutes())
    );
  }

  $$('[data-extend-days]').forEach(btn => {
    btn.addEventListener('click', () => {
      const days = Number(btn.getAttribute('data-extend-days')) || 1;
      const curEnd = $('#p-end').value ? new Date($('#p-end').value) : new Date();
      const base = curEnd.getTime() > Date.now() ? curEnd : new Date();
      base.setDate(base.getDate() + days);
      $('#p-end').value = toLocalInputValue(base);
      $('#p-open').checked = true;
    });
  });

  $('#p-clear-dates').addEventListener('click', () => {
    $('#p-start').value = '';
    $('#p-end').value = '';
  });

  async function savePeriodSettings(openVal, startVal, endVal) {
    const msgEl = $('#p-msg');
    if (!state.db) return setAlert(msgEl, 'Database is not connected.', 'error');
    if (startVal && endVal && new Date(startVal) >= new Date(endVal)) {
      return setAlert(msgEl, 'Closing date & time must be after opening date & time.', 'error');
    }
    try {
      await state.db.doc('settings/window').set({
        ...state.settings,
        open: openVal,
        start: startVal,
        end: endVal
      });
      setAlert(msgEl, 'Submission period saved.', 'success');
    } catch (err) {
      setAlert(msgEl, 'Could not save period (' + (err.message || err.code || 'error') + ').', 'error');
    }
  }

  $('#maint-logout').addEventListener('click', doLogout);
  $('#a-dash-maint-btn').addEventListener('click', toggleMaintenanceMode);
  $('#a-sub-maint-btn').addEventListener('click', toggleMaintenanceMode);
  $('#lb-maint-btn').addEventListener('click', toggleMaintenanceMode);
  $('#set-maint-save').addEventListener('click', async () => {
    const msgEl = $('#set-maint-alert');
    if (!state.db) return setAlert(msgEl, 'Database is not connected.', 'error');
    try {
      await state.db.doc('settings/window').set({
        ...state.settings,
        maintenance: $('#set-maint-on').checked,
        maintenanceMsg: $('#set-maint-msg').value.trim()
      });
      setAlert(msgEl, $('#set-maint-on').checked ? 'Site paused for maintenance.' : 'Maintenance mode disabled; site is live.', 'success');
    } catch (err) {
      setAlert(msgEl, 'Could not save maintenance settings (' + (err.message || err.code || 'error') + ').', 'error');
    }
  });

  $('#period-form').addEventListener('submit', e => {
    e.preventDefault();
    savePeriodSettings($('#p-open').checked, $('#p-start').value, $('#p-end').value);
  });

  $('#p-toggle-btn').addEventListener('click', () => {
    const nextOpen = !$('#p-open').checked;
    $('#p-open').checked = nextOpen;
    savePeriodSettings(nextOpen, $('#p-start').value, $('#p-end').value);
  });

  /* ==========================================================================
     ADMIN: EXCEL REPORTS
     ========================================================================== */
  function exportExcelRows(rows, filename, sheetName = 'Submissions', includePerUnitSheets = false) {
    const msgEl = $('#xl-msg');
    if (!window.XLSX) {
      setAlert(msgEl, 'Excel export library failed to load.', 'error');
      return;
    }
    if (!rows.length) {
      setAlert(msgEl, 'No matching submissions to export.', 'warning');
      return;
    }

    const toSheetRow = s => {
      const st = statusOf(s);
      const rev = reviewOf(s.id);
      return {
        'Report ID': shortId(s.id),
        'Union / Department': unitName(s.union),
        'Unit Type': unitTypeLabel(s.union),
        'Report Title': s.title || '',
        'Category': s.category || '',
        'Subcategory': s.sub || '',
        'Activity Date': s.date || '',
        'Submission Date': fmtDateTime(s.createdAt),
        'Description': s.desc || '',
        'Additional Details': s.details || '',
        'Supporting Documents': (s.files || []).map(f => `${f.name} (${f.url})`).join('\n'),
        'External Proof Link': s.link || '',
        'Status': statusLabel(st),
        'Marks': st === 'approved' ? marksOf(s) : '',
        'Admin Remarks': rev.remarks || rev.reason || '',
        'Reviewed At': rev.reviewedAt ? fmtDateTime(rev.reviewedAt) : ''
      };
    };

    const sorted = [...rows].sort((a, b) => unitName(a.union).localeCompare(unitName(b.union)) || (a.createdAt || 0) - (b.createdAt || 0));
    const wb = window.XLSX.utils.book_new();

    const addFormattedSheet = (sheetRows, title) => {
      const ws = window.XLSX.utils.json_to_sheet(sheetRows.map(toSheetRow));
      ws['!cols'] = [
        { wch: 14 },
        { wch: 22 },
        { wch: 13 },
        { wch: 30 },
        { wch: 15 },
        { wch: 22 },
        { wch: 14 },
        { wch: 22 },
        { wch: 40 },
        { wch: 24 },
        { wch: 36 },
        { wch: 28 },
        { wch: 14 },
        { wch: 10 },
        { wch: 32 },
        { wch: 22 }
      ];
      window.XLSX.utils.book_append_sheet(wb, ws, title.replace(/[\\\/?*\[\]:]/g, '').slice(0, 31));
    };

    addFormattedSheet(sorted, sheetName);

    if (includePerUnitSheets) {
      UNITS.forEach(u => {
        const unitRows = sorted.filter(s => s.union === u.id);
        if (unitRows.length) addFormattedSheet(unitRows, u.name);
      });
    }

    window.XLSX.writeFile(wb, filename);
    setAlert(msgEl, `Downloaded ${filename} (${sorted.length} records).`, 'success');
  }

  $$('[data-xl-type]').forEach(btn => {
    btn.addEventListener('click', () => {
      const kind = btn.getAttribute('data-xl-type');
      const stamp = new Date().toISOString().slice(0, 10);
      if (kind === 'all') {
        exportExcelRows(state.subs, `AHSAS_CAU_All_Submissions_${stamp}.xlsx`, 'All Submissions', true);
      } else {
        const filtered = state.subs.filter(s => statusOf(s) === kind);
        exportExcelRows(filtered, `AHSAS_CAU_${kind}_Submissions_${stamp}.xlsx`, statusLabel(kind));
      }
    });
  });

  $('#xl-cat-btn').addEventListener('click', () => {
    const cat = $('#xl-cat').value;
    const stamp = new Date().toISOString().slice(0, 10);
    exportExcelRows(state.subs.filter(s => s.category === cat), `AHSAS_CAU_${cat}_${stamp}.xlsx`, cat);
  });

  $('#xl-union-btn').addEventListener('click', () => {
    const id = $('#xl-union').value;
    const stamp = new Date().toISOString().slice(0, 10);
    exportExcelRows(state.subs.filter(s => s.union === id), `AHSAS_CAU_${id}_${stamp}.xlsx`, unitName(id));
  });

  $('#xl-dept-btn').addEventListener('click', () => {
    const id = $('#xl-dept').value;
    const stamp = new Date().toISOString().slice(0, 10);
    exportExcelRows(state.subs.filter(s => s.union === id), `AHSAS_CAU_${id}_${stamp}.xlsx`, unitName(id));
  });

  /* ==========================================================================
     CHANGE PASSWORD / ACCOUNT CREDENTIALS MODAL
     ========================================================================== */
  function openPasswordModal(mandatory = false) {
    state.forcePwChange = Boolean(mandatory);
    $('#pwm-title').textContent = mandatory ? 'Password Change Required' : 'Account & Password Settings';
    $('#pwm-force-notice').hidden = !mandatory;
    $('#pwm-close').hidden = mandatory;
    $('#pw-cancel').textContent = mandatory ? 'Logout' : 'Cancel';
    $('#pw-new-hint').textContent = mandatory
      ? 'Minimum 6 characters. Must differ from your default password.'
      : 'Minimum 6 characters (leave blank to keep current password).';

    $('#pw-username').value = usernameOf(state.me.id);
    $('#pw-current').value = '';
    $('#pw-new').value = '';
    $('#pw-confirm').value = '';
    setAlert($('#pw-msg'), '');
    $('#pw-modal').hidden = false;
  }

  function closePasswordModal() {
    if (state.forcePwChange) return;
    $('#pw-modal').hidden = true;
  }

  $('#open-pw-modal').addEventListener('click', () => openPasswordModal(false));
  $('#a-open-pw-btn').addEventListener('click', () => openPasswordModal(false));
  $('#pwm-close').addEventListener('click', closePasswordModal);
  $('#pw-cancel').addEventListener('click', () => {
    if (state.forcePwChange) {
      doLogout();
    } else {
      closePasswordModal();
    }
  });
  $('#pw-modal').addEventListener('click', e => {
    if (e.target === $('#pw-modal')) closePasswordModal();
  });

  $('#pw-form').addEventListener('submit', async e => {
    e.preventDefault();
    const msgEl = $('#pw-msg');
    setAlert(msgEl, '');

    const username = $('#pw-username').value.trim().toLowerCase();
    const current = $('#pw-current').value;
    const nextPw = $('#pw-new').value;
    const confirmPw = $('#pw-confirm').value;

    if (!current) {
      return setAlert(msgEl, 'Enter your current password.', 'error');
    }
    if (!/^[a-z0-9._-]{3,30}$/.test(username)) {
      return setAlert(msgEl, 'Username must be 3–30 characters using lowercase letters, numbers, . _ or -.', 'error');
    }
    if (state.forcePwChange && !nextPw) {
      return setAlert(msgEl, 'Please enter a new password.', 'error');
    }
    if (nextPw && nextPw.length < 6) {
      return setAlert(msgEl, 'New password must be at least 6 characters.', 'error');
    }
    if (nextPw !== confirmPw) {
      return setAlert(msgEl, 'New password and confirmation do not match.', 'error');
    }

    const submitBtn = $('#pw-form button[type="submit"]');
    if (submitBtn) {
      submitBtn.disabled = true;
      submitBtn.textContent = 'Saving…';
    }
    try {
      await apiPost('account', {
        action: 'self',
        current,
        username,
        password: nextPw
      });
      if (!state.localMode) {
        const { error: reAuthErr } = await state.sb.auth.signInWithPassword({
          email: mailFor(username),
          password: nextPw || current
        });
        if (reAuthErr) throw new Error('Credentials updated. Please sign in again.');
      }
      await loadMembers();
      state.me.username = username;
      $('#acct-username').textContent = '@' + username;
      state.forcePwChange = false;
      $('#pwm-close').hidden = false;
      $('#pw-cancel').textContent = 'Cancel';
      setAlert(msgEl, 'Credentials updated successfully.', 'success');
      setTimeout(() => {
        $('#pw-modal').hidden = true;
      }, 900);
    } catch (err) {
      setAlert(msgEl, err.message || 'Could not update credentials.', 'error');
    } finally {
      if (submitBtn) {
        submitBtn.disabled = false;
        submitBtn.textContent = 'Save Changes';
      }
    }
  });

  boot();
})();
