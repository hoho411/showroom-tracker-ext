(() => {
  'use strict';

  const MAX_FEED_ITEMS = 250;
  const TOWER_POINT_THRESHOLD = 10000;
  const EVENT_MULTIPLIER = 2.5;
  const PING_INTERVAL_MS = 60000;
  const STAGE_POLL_INTERVAL_MS = 5000;
  const STORAGE_KEY = 'sr_tracker_prefs_v1';

  const state = {
    roomUrlKey: null,
    roomId: null,
    roomName: '',
    liveId: null,
    isLive: false,
    status: 'connecting', // connecting | live | offline | error
    statusText: '初始化中...',
    ws: null,
    pingTimer: null,
    stagePollTimer: null,
    stageRefreshDebounce: null,
    reconnectTimer: null,
    reconnectAttempts: 0,
    destroyed: false,

    // Preferences
    activeTab: 'ranking', // ranking | feed
    minPointFilter: 'paid', // all | paid | 500 | 10000
    useEventMultiplier: false,
    primaryDisplay: 'g', // g | official
    minimized: false,

    // Data
    giftCatalog: new Map(), // gift_id -> { id, name, point, free, isTower }
    users: new Map(),       // user_id -> { userId, name, events, lastAt }
    stageList: [],          // [{ rank, userId, name, point, hasOfficialPoint }]
    stageSource: '',        // 'stage_user_list' | 'summary_ranking' | ''
    stageUpdatedAt: 0,
    feed: [],               // [{ id, createdAt, userId, userName, giftId, giftName, count, unitPoint, baseTotal, isTower, free }]
    seenKeys: new Set(),
    renderScheduled: false,
  };

  let ui = null;

  function loadPrefs() {
    try {
      if (typeof chrome !== 'undefined' && chrome.storage && chrome.storage.local) {
        chrome.storage.local.get(STORAGE_KEY, (res) => {
          const prefs = res && res[STORAGE_KEY];
          if (prefs) {
            if (prefs.minPointFilter) state.minPointFilter = prefs.minPointFilter;
            if (typeof prefs.useEventMultiplier === 'boolean') state.useEventMultiplier = prefs.useEventMultiplier;
            if (prefs.primaryDisplay === 'g' || prefs.primaryDisplay === 'official') state.primaryDisplay = prefs.primaryDisplay;
            if (typeof prefs.minimized === 'boolean') state.minimized = prefs.minimized;
            if (prefs.activeTab === 'ranking' || prefs.activeTab === 'feed') state.activeTab = prefs.activeTab;
          }
          syncPrefsToUI();
          scheduleRender();
        });
      }
    } catch (_) {
      // Ignore storage errors
    }
  }

  function savePrefs() {
    try {
      if (typeof chrome !== 'undefined' && chrome.storage && chrome.storage.local) {
        chrome.storage.local.set({
          [STORAGE_KEY]: {
            minPointFilter: state.minPointFilter,
            useEventMultiplier: state.useEventMultiplier,
            primaryDisplay: state.primaryDisplay,
            minimized: state.minimized,
            activeTab: state.activeTab,
          },
        });
      }
    } catch (_) {
      // Ignore storage errors
    }
  }

  function getRoomUrlKey() {
    const match = window.location.pathname.match(/^\/r\/([^/?#]+)/);
    return match ? decodeURIComponent(match[1]) : null;
  }

  function escapeHtml(str) {
    return String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function formatNumber(n) {
    const num = Math.round(Number(n) || 0);
    return num.toLocaleString('en-US');
  }

  function formatTime(unixSec) {
    const d = new Date((unixSec || Math.floor(Date.now() / 1000)) * 1000);
    const pad = (v) => String(v).padStart(2, '0');
    return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
  }

  function isTowerGift(name, point) {
    if (point >= TOWER_POINT_THRESHOLD) return true;
    const lower = String(name || '').toLowerCase();
    return lower.includes('タワー') || lower.includes('tower');
  }

  function matchesFilter(unitPoint, free, isTower) {
    switch (state.minPointFilter) {
      case 'all':
        return true;
      case 'paid':
        return !free && unitPoint > 0;
      case '500':
        return !free && unitPoint >= 500;
      case '10000':
        return isTower || unitPoint >= TOWER_POINT_THRESHOLD;
      default:
        return true;
    }
  }

  function getMultiplier(free) {
    if (free) return 1;
    return state.useEventMultiplier ? EVENT_MULTIPLIER : 1;
  }

  function createUI() {
    if (document.getElementById('sr-tracker-panel')) return;

    const toggle = document.createElement('button');
    toggle.id = 'sr-tracker-toggle';
    toggle.className = 'sr-hidden';
    toggle.innerHTML = `<span class="sr-dot connecting" id="sr-toggle-dot"></span><span>掉塔統計</span>`;

    const panel = document.createElement('div');
    panel.id = 'sr-tracker-panel';
    panel.innerHTML = `
      <div class="sr-header" id="sr-drag-handle">
        <div class="sr-title-wrap">
          <span class="sr-dot connecting" id="sr-status-dot"></span>
          <span class="sr-title" id="sr-room-title">SHOWROOM 掉塔統計</span>
        </div>
        <div class="sr-header-actions">
          <button class="sr-icon-btn" id="sr-btn-reconnect" title="重新連線 / 同步">↻</button>
          <button class="sr-icon-btn" id="sr-btn-minimize" title="縮小面板">−</button>
        </div>
      </div>
      <div class="sr-status-bar">
        <span id="sr-status-text">連線中...</span>
        <span id="sr-catalog-text">禮物表 0 項</span>
      </div>
      <div class="sr-summary">
        <div class="sr-stat">
          <div class="sr-stat-label" id="sr-total-label">累計總分 (G)</div>
          <div class="sr-stat-value gold" id="sr-stat-total">0</div>
        </div>
        <div class="sr-stat">
          <div class="sr-stat-label">本場塔數</div>
          <div class="sr-stat-value" id="sr-stat-towers">0</div>
        </div>
        <div class="sr-stat">
          <div class="sr-stat-label">送禮人數</div>
          <div class="sr-stat-value" id="sr-stat-users">0</div>
        </div>
      </div>
      <div class="sr-controls">
        <select class="sr-select" id="sr-filter-select" title="篩選禮物門檻">
          <option value="all">全部禮物</option>
          <option value="paid" selected>僅付費 (&gt;0G)</option>
          <option value="500">≥ 500G</option>
          <option value="10000">僅塔 / ≥ 10,000G</option>
        </select>
        <button class="sr-chip-btn active" id="sr-btn-display" title="切換主數字顯示：已抓 G 數 / 官方 pt">主顯 G</button>
        <button class="sr-chip-btn" id="sr-btn-mult" title="切換活動貢獻 2.5 倍加成估算">2.5x</button>
      </div>
      <div class="sr-tabs">
        <button class="sr-tab active" data-tab="ranking">壇上即時 (1-15)</button>
        <button class="sr-tab" data-tab="feed">即時掉塔流水</button>
      </div>
      <div class="sr-body" id="sr-body"></div>
      <div class="sr-footer">
        <button class="sr-footer-btn" id="sr-btn-export">匯出 CSV</button>
        <button class="sr-footer-btn danger" id="sr-btn-reset">清空統計</button>
      </div>
    `;

    document.body.appendChild(toggle);
    document.body.appendChild(panel);

    ui = {
      toggle,
      toggleDot: toggle.querySelector('#sr-toggle-dot'),
      panel,
      dragHandle: panel.querySelector('#sr-drag-handle'),
      statusDot: panel.querySelector('#sr-status-dot'),
      roomTitle: panel.querySelector('#sr-room-title'),
      statusText: panel.querySelector('#sr-status-text'),
      catalogText: panel.querySelector('#sr-catalog-text'),
      totalLabel: panel.querySelector('#sr-total-label'),
      statTotal: panel.querySelector('#sr-stat-total'),
      statTowers: panel.querySelector('#sr-stat-towers'),
      statUsers: panel.querySelector('#sr-stat-users'),
      filterSelect: panel.querySelector('#sr-filter-select'),
      btnDisplay: panel.querySelector('#sr-btn-display'),
      btnMult: panel.querySelector('#sr-btn-mult'),
      tabs: Array.from(panel.querySelectorAll('.sr-tab')),
      body: panel.querySelector('#sr-body'),
      btnReconnect: panel.querySelector('#sr-btn-reconnect'),
      btnMinimize: panel.querySelector('#sr-btn-minimize'),
      btnExport: panel.querySelector('#sr-btn-export'),
      btnReset: panel.querySelector('#sr-btn-reset'),
    };

    toggle.addEventListener('click', () => {
      state.minimized = false;
      savePrefs();
      syncPrefsToUI();
    });

    ui.btnMinimize.addEventListener('click', () => {
      state.minimized = true;
      savePrefs();
      syncPrefsToUI();
    });

    ui.btnReconnect.addEventListener('click', () => {
      reconnectNow();
    });

    ui.filterSelect.addEventListener('change', (e) => {
      state.minPointFilter = e.target.value;
      savePrefs();
      scheduleRender();
    });

    ui.btnDisplay.addEventListener('click', () => {
      state.primaryDisplay = state.primaryDisplay === 'g' ? 'official' : 'g';
      savePrefs();
      syncPrefsToUI();
      scheduleRender();
    });

    ui.btnMult.addEventListener('click', () => {
      state.useEventMultiplier = !state.useEventMultiplier;
      savePrefs();
      syncPrefsToUI();
      scheduleRender();
    });

    ui.tabs.forEach((tab) => {
      tab.addEventListener('click', () => {
        state.activeTab = tab.dataset.tab;
        savePrefs();
        syncPrefsToUI();
        scheduleRender();
      });
    });

    ui.btnExport.addEventListener('click', exportCSV);

    ui.btnReset.addEventListener('click', () => {
      if (state.feed.length === 0 && state.users.size === 0) return;
      if (window.confirm('確定要清空本場已累計的送禮／掉塔統計資料嗎？')) {
        state.users.clear();
        state.feed = [];
        state.seenKeys.clear();
        scheduleRender();
      }
    });

    setupDrag(ui.dragHandle, ui.panel);
    syncPrefsToUI();
  }

  function setupDrag(handle, panel) {
    let dragging = false;
    let startX = 0;
    let startY = 0;
    let origLeft = 0;
    let origTop = 0;

    handle.addEventListener('mousedown', (e) => {
      if (e.target.closest('button')) return;
      dragging = true;
      const rect = panel.getBoundingClientRect();
      startX = e.clientX;
      startY = e.clientY;
      origLeft = rect.left;
      origTop = rect.top;
      panel.style.right = 'auto';
      panel.style.left = `${origLeft}px`;
      panel.style.top = `${origTop}px`;
      e.preventDefault();
    });

    window.addEventListener('mousemove', (e) => {
      if (!dragging) return;
      const dx = e.clientX - startX;
      const dy = e.clientY - startY;
      const maxLeft = Math.max(0, window.innerWidth - panel.offsetWidth);
      const maxTop = Math.max(0, window.innerHeight - 60);
      panel.style.left = `${Math.min(Math.max(0, origLeft + dx), maxLeft)}px`;
      panel.style.top = `${Math.min(Math.max(0, origTop + dy), maxTop)}px`;
    });

    window.addEventListener('mouseup', () => {
      dragging = false;
    });
  }

  function syncPrefsToUI() {
    if (!ui) return;
    ui.panel.classList.toggle('sr-hidden', state.minimized);
    ui.toggle.classList.toggle('sr-hidden', !state.minimized);
    ui.filterSelect.value = state.minPointFilter;
    if (ui.btnDisplay) {
      const isG = state.primaryDisplay === 'g';
      ui.btnDisplay.textContent = isG ? '主顯 G' : '主顯 pt';
      ui.btnDisplay.classList.toggle('active', isG);
    }
    ui.btnMult.classList.toggle('active', state.useEventMultiplier);
    ui.totalLabel.textContent = state.useEventMultiplier ? '累計總分 (2.5x pt)' : '累計總分 (G)';
    ui.tabs.forEach((tab) => {
      tab.classList.toggle('active', tab.dataset.tab === state.activeTab);
    });
  }

  function setStatus(status, text) {
    state.status = status;
    state.statusText = text;
    if (!ui) return;
    ui.statusDot.className = `sr-dot ${status}`;
    ui.toggleDot.className = `sr-dot ${status}`;
    ui.statusText.textContent = text;
  }

  async function fetchJson(url) {
    const res = await fetch(url, { credentials: 'include' });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return res.json();
  }

  async function loadGiftCatalog(roomId) {
    try {
      const data = await fetchJson(`/api/live/gift_list?room_id=${encodeURIComponent(roomId)}`);
      const groups = [
        ...(Array.isArray(data.normal) ? data.normal : []),
        ...(Array.isArray(data.enquete) ? data.enquete : []),
        ...(data.gift_list && Array.isArray(data.gift_list.normal) ? data.gift_list.normal : []),
        ...(data.gift_list && Array.isArray(data.gift_list.enquete) ? data.gift_list.enquete : []),
      ];

      state.giftCatalog.clear();
      for (const item of groups) {
        if (!item || item.gift_id == null) continue;
        const id = Number(item.gift_id);
        const name = item.gift_name || `Gift #${id}`;
        const point = Number(item.point) || 0;
        const free = Boolean(item.free) || point === 0;
        state.giftCatalog.set(id, {
          id,
          name,
          point,
          free,
          isTower: isTowerGift(name, point),
        });
      }

      if (ui) {
        ui.catalogText.textContent = `禮物表 ${state.giftCatalog.size} 項`;
      }
    } catch (err) {
      console.warn('[SR Tracker] 無法載入禮物表:', err);
      if (ui) {
        ui.catalogText.textContent = '禮物表載入失敗';
      }
    }
  }

  function recordGiftEvent({ userId, userName, giftId, count, createdAt, gt }) {
    const uid = String(userId || 'unknown');
    const gid = Number(giftId);
    const num = Math.max(1, Number(count) || 1);
    const ts = Number(createdAt) || Math.floor(Date.now() / 1000);

    const dedupKey = `${uid}_${gid}_${num}_${ts}`;
    if (state.seenKeys.has(dedupKey)) return;
    state.seenKeys.add(dedupKey);
    if (state.seenKeys.size > 5000) {
      const oldest = state.seenKeys.values().next().value;
      state.seenKeys.delete(oldest);
    }

    const meta = state.giftCatalog.get(gid) || {
      id: gid,
      name: `禮物 #${gid}`,
      point: 0,
      free: Number(gt) === 2,
      isTower: false,
    };

    const unitPoint = meta.point;
    const baseTotal = unitPoint * num;
    const isTower = meta.isTower || unitPoint >= TOWER_POINT_THRESHOLD;

    const event = {
      id: dedupKey,
      createdAt: ts,
      userId: uid,
      userName: userName || `User ${uid}`,
      giftId: gid,
      giftName: meta.name,
      count: num,
      unitPoint,
      baseTotal,
      isTower,
      free: meta.free,
    };

    // Update feed (newest first)
    state.feed.unshift(event);
    if (state.feed.length > MAX_FEED_ITEMS) {
      state.feed.length = MAX_FEED_ITEMS;
    }

    // Update user aggregate
    let user = state.users.get(uid);
    if (!user) {
      user = {
        userId: uid,
        name: event.userName,
        events: [],
        lastAt: ts,
      };
      state.users.set(uid, user);
    } else if (event.userName && !event.userName.startsWith('User ')) {
      user.name = event.userName;
    }
    user.lastAt = Math.max(user.lastAt, ts);
    user.events.push({
      giftName: meta.name,
      count: num,
      unitPoint,
      baseTotal,
      free: meta.free,
      isTower,
    });

    scheduleStageRefresh();
    scheduleRender();
  }

  function normalizeStageEntry(item, fallbackRank) {
    if (!item) return null;
    const u = item.user || item;
    const userId = String(u.user_id ?? item.user_id ?? '');
    const name = u.name || item.name || (userId ? `User ${userId}` : '未知用戶');
    const rank = Number(item.order_no ?? item.order ?? item.rank ?? fallbackRank) || fallbackRank;
    const rawPoint = item.point ?? u.point;
    const hasOfficialPoint = rawPoint !== undefined && rawPoint !== null && rawPoint !== '';
    const point = hasOfficialPoint ? Number(rawPoint) || 0 : 0;
    return {
      rank,
      userId,
      name,
      point,
      hasOfficialPoint,
    };
  }

  async function fetchStageRanking(roomId) {
    if (!roomId) return;
    try {
      const data = await fetchJson(`/api/live/stage_user_list?room_id=${encodeURIComponent(roomId)}`);
      const rawList = Array.isArray(data.stage_user_list) ? data.stage_user_list : [];
      if (rawList.length > 0) {
        state.stageList = rawList
          .map((item, idx) => normalizeStageEntry(item, idx + 1))
          .filter(Boolean)
          .sort((a, b) => a.rank - b.rank);
        state.stageSource = 'stage_user_list';
        state.stageUpdatedAt = Math.floor(Date.now() / 1000);
        scheduleRender();
        return;
      }
    } catch (err) {
      console.warn('[SR Tracker] 無法讀取 stage_user_list:', err);
    }

    // Fallback to summary_ranking if stage_user_list is empty
    try {
      const data = await fetchJson(`/api/live/summary_ranking?room_id=${encodeURIComponent(roomId)}`);
      const rawList = Array.isArray(data.ranking) ? data.ranking : [];
      if (rawList.length > 0) {
        state.stageList = rawList
          .map((item, idx) => normalizeStageEntry(item, idx + 1))
          .filter(Boolean)
          .sort((a, b) => a.rank - b.rank);
        state.stageSource = 'summary_ranking';
        state.stageUpdatedAt = Math.floor(Date.now() / 1000);
        scheduleRender();
      }
    } catch (err) {
      console.warn('[SR Tracker] 無法讀取 summary_ranking:', err);
    }
  }

  function startStagePolling(roomId) {
    stopStagePolling();
    fetchStageRanking(roomId);
    state.stagePollTimer = setInterval(() => {
      if (!state.destroyed && state.roomId) {
        fetchStageRanking(state.roomId);
      }
    }, STAGE_POLL_INTERVAL_MS);
  }

  function stopStagePolling() {
    if (state.stagePollTimer) {
      clearInterval(state.stagePollTimer);
      state.stagePollTimer = null;
    }
    if (state.stageRefreshDebounce) {
      clearTimeout(state.stageRefreshDebounce);
      state.stageRefreshDebounce = null;
    }
  }

  function scheduleStageRefresh() {
    if (!state.roomId || state.stageRefreshDebounce) return;
    state.stageRefreshDebounce = setTimeout(() => {
      state.stageRefreshDebounce = null;
      if (!state.destroyed && state.roomId) {
        fetchStageRanking(state.roomId);
      }
    }, 1500);
  }

  async function backfillGiftLog(roomId) {
    try {
      const data = await fetchJson(`/api/live/gift_log?room_id=${encodeURIComponent(roomId)}`);
      const logs = Array.isArray(data.gift_log) ? data.gift_log : [];
      // Reverse so oldest inserted first, keeping newest on top of feed
      for (let i = logs.length - 1; i >= 0; i--) {
        const item = logs[i];
        if (!item) continue;
        recordGiftEvent({
          userId: item.user_id,
          userName: item.name,
          giftId: item.gift_id,
          count: item.num,
          createdAt: item.created_at,
          gt: item.gt,
        });
      }
    } catch (err) {
      console.warn('[SR Tracker] 無法讀取 gift_log 補漏:', err);
    }
  }

  function closeWebSocket() {
    if (state.pingTimer) {
      clearInterval(state.pingTimer);
      state.pingTimer = null;
    }
    if (state.reconnectTimer) {
      clearTimeout(state.reconnectTimer);
      state.reconnectTimer = null;
    }
    if (state.ws) {
      try {
        state.ws.onclose = null;
        state.ws.close();
      } catch (_) {
        // Ignore
      }
      state.ws = null;
    }
  }

  function parseWsMessage(raw) {
    if (typeof raw !== 'string') return;
    if (!raw.startsWith('MSG')) return;
    const jsonStart = raw.indexOf('{');
    if (jsonStart === -1) return;

    let payload;
    try {
      payload = JSON.parse(raw.slice(jsonStart));
    } catch (_) {
      return;
    }

    // SHOWROOM bcsvr gift message: t === 2 (or has g + n without comment text)
    const msgType = String(payload.t ?? '');
    const isGift = msgType === '2' || (payload.g != null && payload.n != null && payload.cm == null);
    if (!isGift) return;

    recordGiftEvent({
      userId: payload.u,
      userName: payload.ac,
      giftId: payload.g,
      count: payload.n,
      createdAt: payload.created_at,
      gt: payload.gt,
    });
  }

  function connectWebSocket(bcsvrHost, bcsvrKey) {
    closeWebSocket();
    const url = `wss://${bcsvrHost}/`;
    setStatus('connecting', '連線 WebSocket 中...');

    let ws;
    try {
      ws = new WebSocket(url);
    } catch (err) {
      setStatus('error', 'WebSocket 建立失敗');
      scheduleReconnect();
      return;
    }

    state.ws = ws;

    ws.addEventListener('open', () => {
      state.reconnectAttempts = 0;
      ws.send(`SUB\t${bcsvrKey}`);
      setStatus('live', '即時監聽中 (LIVE)');
      state.pingTimer = setInterval(() => {
        if (ws.readyState === WebSocket.OPEN) {
          ws.send('PING\tshowroom');
        }
      }, PING_INTERVAL_MS);
    });

    ws.addEventListener('message', (event) => {
      parseWsMessage(event.data);
    });

    ws.addEventListener('error', () => {
      setStatus('error', '連線異常，準備重連...');
    });

    ws.addEventListener('close', () => {
      if (state.destroyed) return;
      if (state.pingTimer) {
        clearInterval(state.pingTimer);
        state.pingTimer = null;
      }
      setStatus('connecting', '連線中斷，等待重連...');
      scheduleReconnect();
    });
  }

  function scheduleReconnect() {
    if (state.destroyed || state.reconnectTimer) return;
    const delay = Math.min(30000, 2000 * Math.pow(1.5, state.reconnectAttempts));
    state.reconnectAttempts += 1;
    state.reconnectTimer = setTimeout(() => {
      state.reconnectTimer = null;
      initRoomSession();
    }, delay);
  }

  function reconnectNow() {
    state.reconnectAttempts = 0;
    closeWebSocket();
    initRoomSession();
  }

  async function initRoomSession() {
    const slug = getRoomUrlKey();
    if (!slug) return;
    state.roomUrlKey = slug;

    setStatus('connecting', '讀取房間資訊...');

    try {
      const statusData = await fetchJson(`/api/room/status?room_url_key=${encodeURIComponent(slug)}`);
      const roomId = statusData.room_id;
      if (!roomId) {
        setStatus('error', '找不到 room_id');
        return;
      }

      state.roomId = roomId;
      state.roomName = statusData.room_name || slug;
      state.isLive = Boolean(statusData.is_live);

      if (ui) {
        ui.roomTitle.textContent = state.roomName;
      }

      await loadGiftCatalog(roomId);
      startStagePolling(roomId);
      await backfillGiftLog(roomId);

      const liveInfo = await fetchJson(`/api/live/live_info?room_id=${encodeURIComponent(roomId)}`);
      state.liveId = liveInfo.live_id || null;

      if (liveInfo.bcsvr_host && liveInfo.bcsvr_key && (state.isLive || Number(liveInfo.live_status) === 2)) {
        connectWebSocket(liveInfo.bcsvr_host, liveInfo.bcsvr_key);
      } else {
        closeWebSocket();
        setStatus('offline', '目前未開播（可按 ↻ 重試）');
      }
    } catch (err) {
      console.warn('[SR Tracker] 初始化失敗:', err);
      setStatus('error', 'API 讀取失敗，稍後重試');
      scheduleReconnect();
    }
  }

  function computeFilteredStats() {
    let totalScore = 0;
    let totalTowers = 0;
    const rankings = [];

    for (const user of state.users.values()) {
      let score = 0;
      let towers = 0;
      let count = 0;
      const giftMap = new Map();

      for (const ev of user.events) {
        if (!matchesFilter(ev.unitPoint, ev.free, ev.isTower)) continue;
        const mult = getMultiplier(ev.free);
        score += ev.baseTotal * mult;
        count += ev.count;
        if (ev.isTower) towers += ev.count;
        giftMap.set(ev.giftName, (giftMap.get(ev.giftName) || 0) + ev.count);
      }

      if (count === 0) continue;

      totalScore += score;
      totalTowers += towers;

      // Pick top 2 gifts for quick summary
      const topGifts = Array.from(giftMap.entries())
        .sort((a, b) => b[1] - a[1])
        .slice(0, 2)
        .map(([name, c]) => `${name}×${c}`)
        .join('、');

      rankings.push({
        userId: user.userId,
        name: user.name,
        score,
        towers,
        count,
        topGifts,
        lastAt: user.lastAt,
      });
    }

    rankings.sort((a, b) => b.score - a.score || b.towers - a.towers || b.lastAt - a.lastAt);
    return { totalScore, totalTowers, rankings };
  }

  function scheduleRender() {
    if (state.renderScheduled) return;
    state.renderScheduled = true;
    requestAnimationFrame(() => {
      state.renderScheduled = false;
      render();
    });
  }

  function render() {
    if (!ui) return;
    const { totalScore, totalTowers, rankings } = computeFilteredStats();

    ui.statTotal.textContent = formatNumber(totalScore);
    ui.statTowers.textContent = formatNumber(totalTowers);
    ui.statUsers.textContent = formatNumber(rankings.length);

    if (state.activeTab === 'ranking') {
      // Build lookup map of tracked live gift/tower stats by userId
      const trackedById = new Map();
      for (const r of rankings) {
        trackedById.set(r.userId, r);
      }

      // Prefer official SHOWROOM stage_user_list so names & 1-15 order match the live podium
      if (state.stageList.length > 0) {
        const top15 = state.stageList.slice(0, 15);
        const unitLabel = state.useEventMultiplier ? 'pt' : 'G';
        const rowsHtml = top15
          .map((entry) => {
            const rank = entry.rank;
            const topClass = rank <= 3 ? `top${rank}` : '';
            const tracked = trackedById.get(entry.userId);
            const towerCount = tracked ? tracked.towers : 0;
            const towerBadge = towerCount > 0 ? `<span class="sr-tower-badge">🗼×${towerCount}</span>` : '';
            const metaText = tracked && tracked.topGifts ? tracked.topGifts : (state.stageSource === 'stage_user_list' ? '官方壇上即時順位' : '官方累計順位');
            const trackedText = tracked ? `${formatNumber(tracked.score)}` : '—';
            const officialText = entry.hasOfficialPoint ? `${formatNumber(entry.point)}` : '—';

            let mainScore;
            let subScore;
            if (state.primaryDisplay === 'g') {
              mainScore = tracked ? `${trackedText} ${unitLabel}` : (entry.hasOfficialPoint ? `${officialText} pt` : `0 ${unitLabel}`);
              subScore = tracked
                ? (entry.hasOfficialPoint ? `官方 ${officialText} pt · ${tracked.count}件` : `${tracked.count}件`)
                : (entry.hasOfficialPoint ? '未抓到新禮物' : '尚未抓到禮物');
            } else {
              mainScore = entry.hasOfficialPoint ? `${officialText} pt` : (tracked ? `${trackedText} ${unitLabel}` : '—');
              subScore = entry.hasOfficialPoint
                ? (tracked ? `已抓 ${trackedText} ${unitLabel}` : '官方 pt')
                : (tracked ? `${unitLabel} · ${tracked.count}件` : '官方排名');
            }

            return `
              <div class="sr-rank-row ${topClass}">
                <div class="sr-rank-num">${rank}</div>
                <div class="sr-user-info">
                  <div class="sr-user-name">${escapeHtml(entry.name)}${towerBadge}</div>
                  <div class="sr-user-meta">${escapeHtml(metaText)}</div>
                </div>
                <div class="sr-score">
                  <div class="sr-score-main">${mainScore}</div>
                  <div class="sr-score-sub">${subScore}</div>
                </div>
              </div>
            `;
          })
          .join('');

        const sourceLabel = state.stageSource === 'stage_user_list' ? '官方壇上即時名單' : '官方累計排名';
        const timeStr = state.stageUpdatedAt ? ` · 更新於 ${formatTime(state.stageUpdatedAt)}` : '';
        ui.body.innerHTML = rowsHtml + `<div class="sr-more-note">${sourceLabel}（1–15 名）${timeStr}</div>`;
        return;
      }

      if (rankings.length === 0) {
        ui.body.innerHTML = `<div class="sr-empty">目前尚未取得壇上排名或送禮紀錄。<br>開播中會自動同步官方 1–15 名與即時掉塔。</div>`;
        return;
      }

      const top15 = rankings.slice(0, 15);
      const unitLabel = state.useEventMultiplier ? 'pt' : 'G';
      const rowsHtml = top15
        .map((r, idx) => {
          const rank = idx + 1;
          const topClass = rank <= 3 ? `top${rank}` : '';
          const towerBadge = r.towers > 0 ? `<span class="sr-tower-badge">🗼×${r.towers}</span>` : '';
          return `
            <div class="sr-rank-row ${topClass}">
              <div class="sr-rank-num">${rank}</div>
              <div class="sr-user-info">
                <div class="sr-user-name">${escapeHtml(r.name)}${towerBadge}</div>
                <div class="sr-user-meta">${escapeHtml(r.topGifts || `共 ${r.count} 件`)}</div>
              </div>
              <div class="sr-score">
                <div class="sr-score-main">${formatNumber(r.score)}</div>
                <div class="sr-score-sub">${unitLabel} · ${r.count}件</div>
              </div>
            </div>
          `;
        })
        .join('');

      const moreNote =
        rankings.length > 15
          ? `<div class="sr-more-note">僅顯示第 1–15 名（共 ${rankings.length} 人，匯出 CSV 可檢視全部）</div>`
          : '';
      ui.body.innerHTML = rowsHtml + moreNote;
    } else {
      const filteredFeed = state.feed.filter((ev) => matchesFilter(ev.unitPoint, ev.free, ev.isTower));
      if (filteredFeed.length === 0) {
        ui.body.innerHTML = `<div class="sr-empty">目前沒有符合篩選條件的掉塔／送禮紀錄。</div>`;
        return;
      }

      const unitLabel = state.useEventMultiplier ? 'pt' : 'G';
      ui.body.innerHTML = filteredFeed
        .map((ev) => {
          const mult = getMultiplier(ev.free);
          const pts = ev.baseTotal * mult;
          return `
            <div class="sr-feed-row ${ev.isTower ? 'is-tower' : ''}">
              <div class="sr-feed-left">
                <div class="sr-feed-top">
                  <span class="sr-feed-time">${formatTime(ev.createdAt)}</span>
                  <span class="sr-feed-name">${escapeHtml(ev.userName)}</span>
                </div>
                <div class="sr-feed-gift">${ev.isTower ? '🗼 ' : ''}${escapeHtml(ev.giftName)} × ${ev.count}</div>
              </div>
              <div class="sr-feed-right">+${formatNumber(pts)} ${unitLabel}</div>
            </div>
          `;
        })
        .join('');
    }
  }

  function csvCell(v) {
    const s = String(v ?? '');
    if (s.includes(',') || s.includes('"') || s.includes('\n')) {
      return `"${s.replace(/"/g, '""')}"`;
    }
    return s;
  }

  function exportCSV() {
    const { rankings } = computeFilteredStats();
    const lines = [
      ['排名', '用戶ID', '用戶名稱', '塔數', '送禮件數', state.useEventMultiplier ? '累計分數(2.5x pt)' : '累計分數(G)', '主要禮物'].map(csvCell).join(','),
    ];
    rankings.forEach((r, idx) => {
      lines.push([idx + 1, r.userId, r.name, r.towers, r.count, Math.round(r.score), r.topGifts].map(csvCell).join(','));
    });

    const blob = new Blob(['\uFEFF' + lines.join('\r\n')], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    const stamp = new Date().toISOString().replace(/[:T]/g, '-').slice(0, 19);
    a.href = url;
    a.download = `showroom-${state.roomUrlKey || 'room'}-ranking-${stamp}.csv`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  }

  function start() {
    if (!getRoomUrlKey()) return;
    createUI();
    loadPrefs();
    initRoomSession();

    // Handle SPA URL changes if user switches rooms without full reload
    let lastPath = window.location.pathname;
    setInterval(() => {
      if (window.location.pathname !== lastPath) {
        lastPath = window.location.pathname;
        const newSlug = getRoomUrlKey();
        if (newSlug && newSlug !== state.roomUrlKey) {
          stopStagePolling();
          state.users.clear();
          state.stageList = [];
          state.stageSource = '';
          state.stageUpdatedAt = 0;
          state.feed = [];
          state.seenKeys.clear();
          reconnectNow();
        }
      }
    }, 1500);
  }

  start();
})();
