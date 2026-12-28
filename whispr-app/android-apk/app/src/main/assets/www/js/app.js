/**
 * Whispr — Private Messenger for Two
 * Main Application Controller
 */
(function () {
  'use strict';

  const CFG = window.WHISPR_CONFIG || {};
  const AVATARS = ['🦊', '🐼', '🦁', '🦋', '🌙', '⚡', '🌸', '🌊', '🐻', '🦉', '🍀', '🔥'];
  const QUICK_REACTIONS = ['❤️', '😂', '😮', '😢', '🙏', '👍'];
  const EMOJI_CATEGORIES = {
    Smileys: ['😀','😃','😄','😁','😆','🥹','😂','🤣','😊','😇','🙂','😉','😍','🥰','😘','😋','😎','🤩','🥳','😏','😒','😔','😢','😭','😤','🤯','😳','🥺','🤔','🤗','🤭','😴'],
    Love: ['❤️','🧡','💛','💚','💙','💜','🖤','🤍','💕','💞','💓','💗','💖','💘','💝','🫶','💑','🌹','✨','💫','🔥','🌙','⭐','🌈'],
    Gestures: ['👍','👎','👏','🙌','🤝','🙏','✌️','🤞','🤟','🤘','👌','👋','🤙','💪','👀','🎉','🎊','🎁','🎈','💯','✅','⚡','🚀','🎶'],
    Daily: ['☕','🍕','🍔','🍣','🍰','🍓','🎧','📱','💻','📸','✈️','🚗','🏠','🏖️','🌧️','☀️','🛏️','📚','🎮','🎬','⚽','🏀','🐾','🌿']
  };

  // Detect preview query params (used by preview.html 2-phone simulator)
  const urlParams = new URLSearchParams(window.location.search);
  const PREVIEW_SEAT = urlParams.get('previewSeat'); // 'seat1' or 'seat2' or null
  const PREVIEW_ROOM = urlParams.get('room');
  const PREVIEW_NAME = urlParams.get('name');
  const PREVIEW_AVATAR = urlParams.get('avatar');
  const STORAGE_PREFIX = PREVIEW_SEAT ? 'whispr_preview_' + PREVIEW_SEAT + '_' : 'whispr_';

  const state = {
    session: null, // { name, avatar, seat, roomCode, roomId, mode, dbUrl }
    crypto: null,
    transport: null,
    meta: {},
    presence: {},
    rawMessages: {},
    decryptedCache: new Map(), // msgId -> { payloadKey, data }
    messages: [], // sorted decrypted list
    starredIds: new Set(),
    replyTo: null, // { id, author, preview }
    editingMsgId: null,
    activeActionMsgId: null,
    pendingPhotoDataUrl: null,
    typingTimeout: null,
    isTyping: false,
    isRecording: false,
    mediaRecorder: null,
    recChunks: [],
    recStartTs: 0,
    recInterval: null,
    recCancelled: false,
    searchQuery: '',
    searchMatches: [],
    searchIdx: 0,
    unreadBelow: 0,
    isAtBottom: true,
    knownIncomingIds: new Set(),
    initialLoadDone: false,
    deferredInstallPrompt: null,
    activeAudio: null,
    pinBuffer: '',
    pinMode: 'unlock' // 'unlock' | 'set'
  };

  const $ = (id) => document.getElementById(id);

  /* ========================================================================
     Persistence Helpers
     ======================================================================== */
  const memPrefs = Object.create(null);

  function loadPref(key, fallback) {
    try {
      const v = localStorage.getItem(STORAGE_PREFIX + key);
      if (v !== null) return JSON.parse(v);
    } catch (_) {}
    return key in memPrefs ? memPrefs[key] : fallback;
  }

  function savePref(key, value) {
    memPrefs[key] = value;
    try {
      localStorage.setItem(STORAGE_PREFIX + key, JSON.stringify(value));
    } catch (_) {}
  }

  function showToast(text) {
    const existing = document.querySelector('.toast');
    if (existing) existing.remove();
    const el = document.createElement('div');
    el.className = 'toast';
    el.textContent = text;
    document.body.appendChild(el);
    setTimeout(() => {
      if (el.parentNode) el.remove();
    }, 2400);
  }

  function generateRoomCode() {
    const words = ['WHISPR', 'VELA', 'AURA', 'NOVA', 'LUNA', 'ECHO', 'KITH', 'SOLA'];
    const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
    const word = words[Math.floor(Math.random() * words.length)];
    const num = Math.floor(1000 + Math.random() * 9000);
    let tag = '';
    for (let i = 0; i < 3; i++) tag += chars[Math.floor(Math.random() * chars.length)];
    return word + '-' + num + '-' + tag;
  }

  function formatTime(ts) {
    if (!ts) return '';
    const d = new Date(ts);
    return d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  }

  function formatDateLabel(ts) {
    const d = new Date(ts);
    const now = new Date();
    const startOfDay = (dt) => new Date(dt.getFullYear(), dt.getMonth(), dt.getDate()).getTime();
    const diffDays = Math.round((startOfDay(now) - startOfDay(d)) / 86400000);
    if (diffDays === 0) return 'Today';
    if (diffDays === 1) return 'Yesterday';
    return d.toLocaleDateString([], { month: 'short', day: 'numeric', year: d.getFullYear() !== now.getFullYear() ? 'numeric' : undefined });
  }

  function formatLastSeen(ts) {
    if (!ts) return 'offline';
    const d = new Date(ts);
    const now = new Date();
    const startOfDay = (dt) => new Date(dt.getFullYear(), dt.getMonth(), dt.getDate()).getTime();
    const diffDays = Math.round((startOfDay(now) - startOfDay(d)) / 86400000);
    if (diffDays === 0) return 'last seen today at ' + formatTime(ts);
    if (diffDays === 1) return 'last seen yesterday at ' + formatTime(ts);
    return 'last seen ' + d.toLocaleDateString([], { month: 'short', day: 'numeric' }) + ' at ' + formatTime(ts);
  }

  function formatDuration(sec) {
    const s = Math.max(0, Math.floor(sec || 0));
    const m = Math.floor(s / 60);
    const rem = s % 60;
    return m + ':' + String(rem).padStart(2, '0');
  }

  function escapeHtml(str) {
    return String(str || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function encodeBase64Url(obj) {
    const json = JSON.stringify(obj);
    const b64 = btoa(unescape(encodeURIComponent(json)));
    return b64.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  }

  function decodeBase64Url(str) {
    let b64 = str.replace(/-/g, '+').replace(/_/g, '/');
    while (b64.length % 4) b64 += '=';
    const json = decodeURIComponent(escape(atob(b64)));
    return JSON.parse(json);
  }

  /* ========================================================================
     Theme, Wallpaper, PIN Lock & PWA Install
     ======================================================================== */
  function applyAppearance() {
    const theme = loadPref('theme', 'dark');
    const wp = loadPref('wallpaper', 'doodle');
    document.documentElement.setAttribute('data-theme', theme);
    document.documentElement.setAttribute('data-wallpaper', wp);
    if (window.location.hostname && window.location.hostname.endsWith('.netlify.app')) {
      document.documentElement.setAttribute('data-netlify', 'true');
    }

    const metaTheme = document.querySelector('meta[name="theme-color"]');
    if (metaTheme) metaTheme.setAttribute('content', theme === 'dark' ? '#1f2c34' : '#008069');

    $('btnToggleTheme').textContent = theme === 'dark' ? 'Switch to Light' : 'Switch to Dark';
    document.querySelectorAll('.wp-choice').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.wp === wp);
    });

    const soundOn = loadPref('sound', true);
    window.WhisprSounds.enabled = soundOn;
    $('btnToggleSound').textContent = soundOn ? 'On' : 'Off';

    const pin = loadPref('pin', null);
    $('pinStatusSub').textContent = pin ? 'Active — PIN required to open Whispr' : 'Off — tap to protect this device';
    $('btnManagePin').textContent = pin ? 'Remove PIN' : 'Set PIN';

    const notifBtn = $('btnToggleNotif');
    if ('Notification' in window) {
      notifBtn.textContent = Notification.permission === 'granted' ? 'Enabled' : 'Enable';
    } else {
      notifBtn.textContent = 'N/A';
    }
  }

  function openPinLock(mode) {
    state.pinMode = mode;
    state.pinBuffer = '';
    $('pinTitle').textContent = mode === 'set' ? 'Set a 4-Digit PIN' : 'Enter Whispr PIN';
    $('pinSubtitle').textContent = mode === 'set'
      ? 'Choose 4 digits to lock Whispr on this device'
      : 'Unlock your private 2-member chat';
    updatePinDots();
    $('pinScreen').classList.remove('hidden');
  }

  function updatePinDots() {
    const dots = $('pinDots').querySelectorAll('.pin-dot');
    dots.forEach((d, idx) => d.classList.toggle('filled', idx < state.pinBuffer.length));
  }

  function handlePinKey(key) {
    if (key === 'clear') {
      state.pinBuffer = '';
    } else if (key === 'back') {
      state.pinBuffer = state.pinBuffer.slice(0, -1);
    } else if (state.pinBuffer.length < 4) {
      state.pinBuffer += key;
    }
    updatePinDots();

    if (state.pinBuffer.length === 4) {
      if (state.pinMode === 'set') {
        savePref('pin', state.pinBuffer);
        $('pinScreen').classList.add('hidden');
        applyAppearance();
        showToast('App PIN Lock enabled');
      } else {
        const saved = loadPref('pin', null);
        if (state.pinBuffer === saved) {
          $('pinScreen').classList.add('hidden');
        } else {
          showToast('Incorrect PIN');
          state.pinBuffer = '';
          updatePinDots();
        }
      }
    }
  }

  function isRunningStandalone() {
    return (
      window.__WHISPR_ANDROID_APP === true ||
      window.location.hostname === 'appassets.androidplatform.net' ||
      (window.matchMedia && window.matchMedia('(display-mode: standalone)').matches) ||
      window.navigator.standalone === true ||
      document.referrer.indexOf('android-app://') !== -1
    );
  }

  function isIOSDevice() {
    return /iphone|ipad|ipod/i.test(navigator.userAgent || '') ||
      (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  }

  function updatePwaInstallModalContent() {
    const stepsEl = $('pwaManualSteps');
    const installBtn = $('btnPwaModalInstall');

    if (state.deferredInstallPrompt) {
      stepsEl.classList.add('hidden');
      installBtn.classList.remove('hidden');
      installBtn.innerHTML = '<span>📲 Install Whispr Now</span>';
    } else if (isIOSDevice()) {
      stepsEl.classList.remove('hidden');
      stepsEl.innerHTML =
        '<strong>To install on iPhone / iPad:</strong><br>' +
        '1. Tap the <strong>Share</strong> button (<strong>⬆</strong>) in Safari.<br>' +
        '2. Scroll down and tap <strong>Add to Home Screen</strong>.<br>' +
        '3. Tap <strong>Add</strong> in the top-right corner.';
      installBtn.classList.add('hidden');
    } else {
      stepsEl.classList.remove('hidden');
      stepsEl.innerHTML =
        '<strong>Add Whispr to your Home Screen:</strong><br>' +
        '1. Tap your browser menu (<strong>⋮</strong> or <strong>⋯</strong>).<br>' +
        '2. Tap <strong>Install app</strong> or <strong>Add to Home screen</strong>.';
      installBtn.classList.add('hidden');
    }
  }

  function showPwaInstallPrompt() {
    if (PREVIEW_SEAT || isRunningStandalone()) return;
    updatePwaInstallModalContent();
    $('pwaInstallBackdrop').classList.remove('hidden');
  }

  async function triggerNativePwaInstall() {
    if (state.deferredInstallPrompt) {
      const promptEvent = state.deferredInstallPrompt;
      state.deferredInstallPrompt = null;
      promptEvent.prompt();
      const choice = await promptEvent.userChoice;
      $('pwaInstallBackdrop').classList.add('hidden');
      if (choice && choice.outcome === 'accepted') {
        $('installBanner').classList.add('hidden');
        showToast('Installing Whispr to your Home Screen…');
      } else {
        $('installBanner').classList.remove('hidden');
      }
    } else {
      showPwaInstallPrompt();
    }
  }

  function setupPWA() {
    if ('serviceWorker' in navigator && location.protocol.startsWith('http')) {
      navigator.serviceWorker.register('./sw.js').catch(() => {});
    }

    const alreadyInstalled = isRunningStandalone();
    if (alreadyInstalled && $('settingsInstallRow')) {
      $('settingsInstallRow').classList.add('hidden');
    }

    window.addEventListener('beforeinstallprompt', (e) => {
      e.preventDefault();
      state.deferredInstallPrompt = e;
      if (!PREVIEW_SEAT && !isRunningStandalone()) {
        $('installBanner').classList.remove('hidden');
        updatePwaInstallModalContent();
        if (!state._pwaDismissedThisLoad) {
          $('pwaInstallBackdrop').classList.remove('hidden');
        }
      }
    });

    window.addEventListener('appinstalled', () => {
      state.deferredInstallPrompt = null;
      $('pwaInstallBackdrop').classList.add('hidden');
      $('installBanner').classList.add('hidden');
      if ($('settingsInstallRow')) $('settingsInstallRow').classList.add('hidden');
      showToast('Whispr installed on your Home Screen!');
    });

    $('btnInstallPwa').addEventListener('click', triggerNativePwaInstall);
    $('btnPwaModalInstall').addEventListener('click', triggerNativePwaInstall);
    $('btnSettingsInstall').addEventListener('click', () => {
      $('settingsBackdrop').classList.add('hidden');
      triggerNativePwaInstall();
    });

    const dismissForThisLoad = () => {
      state._pwaDismissedThisLoad = true;
      $('pwaInstallBackdrop').classList.add('hidden');
      if (!isRunningStandalone()) {
        $('installBanner').classList.remove('hidden');
      }
    };
    $('btnPwaModalLater').addEventListener('click', dismissForThisLoad);
    $('pwaInstallBackdrop').addEventListener('click', (e) => {
      if (e.target.id === 'pwaInstallBackdrop') dismissForThisLoad();
    });
    $('btnDismissInstall').addEventListener('click', () => {
      $('installBanner').classList.add('hidden');
    });

    // Ask on EVERY load / reload whenever not already installed on Home Screen
    if (!PREVIEW_SEAT && !alreadyInstalled) {
      setTimeout(() => {
        if (!state._pwaDismissedThisLoad && !isRunningStandalone()) {
          showPwaInstallPrompt();
        }
      }, 450);
    }
  }

  /* ========================================================================
     Onboarding UI & Invite Link Parsing
     ======================================================================== */
  let selectedAvatar = AVATARS[0];
  let selectedSeat = 'seat1';
  let selectedMode = CFG.firebaseDatabaseURL ? 'cloud' : 'free';

  function initOnboardingUI() {
    const picker = $('avatarPicker');
    picker.innerHTML = '';
    AVATARS.forEach((emo, i) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'avatar-opt' + (i === 0 ? ' active' : '');
      btn.textContent = emo;
      btn.addEventListener('click', () => {
        selectedAvatar = emo;
        picker.querySelectorAll('.avatar-opt').forEach((b) => b.classList.toggle('active', b === btn));
      });
      picker.appendChild(btn);
    });

    const selectSeat = (seat) => {
      selectedSeat = seat;
      $('seatBtn1').classList.toggle('active', seat === 'seat1');
      $('seatBtn2').classList.toggle('active', seat === 'seat2');
    };
    $('seatBtn1').addEventListener('click', () => selectSeat('seat1'));
    $('seatBtn2').addEventListener('click', () => selectSeat('seat2'));

    const selectMode = (mode) => {
      selectedMode = mode;
      $('modeFreeBtn').classList.toggle('active', mode === 'free');
      $('modeCloudBtn').classList.toggle('active', mode === 'cloud');
      $('cloudConfigBox').classList.toggle('hidden', mode !== 'cloud');
      $('freeModeHint').classList.toggle('hidden', mode !== 'free');
    };
    $('modeFreeBtn').addEventListener('click', () => selectMode('free'));
    $('modeCloudBtn').addEventListener('click', () => selectMode('cloud'));

    $('btnGenCode').addEventListener('click', () => {
      $('inputRoomCode').value = generateRoomCode();
    });

    $('btnShowFirebaseHelp').addEventListener('click', () => $('firebaseHelpBackdrop').classList.remove('hidden'));
    $('btnSettingsHelp').addEventListener('click', () => $('firebaseHelpBackdrop').classList.remove('hidden'));
    $('btnCloseFirebaseHelp').addEventListener('click', () => $('firebaseHelpBackdrop').classList.add('hidden'));
    $('btnGotItHelp').addEventListener('click', () => $('firebaseHelpBackdrop').classList.add('hidden'));

    // Prefill defaults
    $('inputRoomCode').value = CFG.defaultRoomCode || generateRoomCode();
    if (CFG.firebaseDatabaseURL) {
      $('inputDbUrl').value = CFG.firebaseDatabaseURL;
      selectMode('cloud');
    }

    // Check for #join= invite link in URL hash
    if (window.location.hash && window.location.hash.startsWith('#join=')) {
      try {
        const data = decodeBase64Url(window.location.hash.slice(6));
        if (data.roomCode) $('inputRoomCode').value = data.roomCode;
        if (data.partnerSeat === 'seat1' || data.partnerSeat === 'seat2') selectSeat(data.partnerSeat);
        if (data.dbUrl) {
          $('inputDbUrl').value = data.dbUrl;
          selectMode('cloud');
        } else {
          selectMode('free');
        }
        $('inviteBanner').classList.remove('hidden');
        $('inviteBannerText').innerHTML =
          '<strong>' + escapeHtml(data.inviterName || 'Your partner') +
          '</strong> invited you to a private Whispr chat! Enter your name to join.';
      } catch (_) {}
    }

    $('btnStartChat').addEventListener('click', async () => {
      const name = $('inputName').value.trim();
      const roomCode = $('inputRoomCode').value.trim().toUpperCase();
      const dbUrl = $('inputDbUrl').value.trim();

      if (!name) {
        showToast('Please enter your name');
        $('inputName').focus();
        return;
      }
      if (!roomCode || roomCode.length < 3) {
        showToast('Enter a Room Code (at least 3 characters)');
        $('inputRoomCode').focus();
        return;
      }
      if (selectedMode === 'cloud' && !dbUrl) {
        showToast('Paste your free Firebase Database URL');
        $('inputDbUrl').focus();
        return;
      }

      const roomId = await window.WhisprCrypto.deriveRoomId(roomCode);
      const session = {
        name,
        avatar: selectedAvatar,
        seat: selectedSeat,
        roomCode,
        roomId,
        mode: selectedMode,
        dbUrl: selectedMode === 'cloud' ? dbUrl : ''
      };
      savePref('session', session);
      // Clear hash so reload uses saved session cleanly
      if (window.location.hash.startsWith('#join=')) {
        try { history.replaceState(null, '', window.location.pathname + window.location.search); } catch (_) {}
      }
      await startChatSession(session);
    });
  }

  /* ========================================================================
     Chat Session & Real-Time Sync
     ======================================================================== */
  async function startChatSession(session) {
    if (state.transport) {
      state.transport.disconnect();
      state.transport = null;
    }

    state.session = session;
    state.crypto = window.WhisprCrypto.create(session.roomCode);
    state.meta = {};
    state.presence = {};
    state.rawMessages = {};
    state.decryptedCache.clear();
    state.messages = [];
    state.knownIncomingIds.clear();
    state.initialLoadDone = false;
    state.starredIds = new Set(loadPref('starred_' + session.roomId, []));

    $('onboardingScreen').classList.add('hidden');
    $('chatScreen').classList.remove('hidden');
    $('messagesContainer').innerHTML = '';

    updateSettingsPanel();

    state.transport = window.WhisprTransport.create({
      mode: session.mode,
      roomId: session.roomId,
      seat: session.seat,
      crypto: state.crypto,
      databaseInput: session.dbUrl,
      callbacks: {
        onConnectionChange: (status, mode) => updateConnectionChip(status, mode),
        onMeta: (meta) => {
          state.meta = meta || {};
          renderPartnerHeader();
          updateSettingsPanel();
        },
        onPresence: (presence) => {
          state.presence = presence || {};
          renderPartnerHeader();
        },
        onMessages: (rawMsgs) => handleIncomingMessagesMap(rawMsgs || {})
      }
    });

    try {
      await state.transport.connect({
        name: session.name,
        avatar: session.avatar
      });
      renderPartnerHeader();
      updateSettingsPanel();
    } catch (err) {
      showToast(session.mode === 'cloud' ? 'Firebase connection failed — check URL' : 'Connection error — retrying…');
      updateConnectionChip('error', session.mode);
    }
  }

  function updateConnectionChip(status, mode) {
    const chip = $('connectionChip');
    const settingsChip = $('settingsStatusChip');
    if (mode === 'cloud') {
      chip.classList.remove('local');
      chip.textContent = status === 'connected' ? 'Cloud' : status === 'reconnecting' ? 'Syncing…' : 'Offline';
      settingsChip.classList.remove('local');
      settingsChip.textContent = status === 'connected' ? 'Firebase Live' : status;
    } else if (mode === 'free') {
      chip.classList.remove('local');
      chip.textContent = status === 'connected' ? 'Free Live' : status === 'connecting' || status === 'reconnecting' ? 'Connecting…' : 'Offline';
      settingsChip.classList.remove('local');
      settingsChip.textContent = status === 'connected' ? 'Free Global Live' : 'Connecting…';
    } else {
      chip.classList.add('local');
      chip.textContent = 'Simulator';
      settingsChip.classList.add('local');
      settingsChip.textContent = 'Local Simulator';
    }
  }

  function getPartnerSeat() {
    return state.session && state.session.seat === 'seat1' ? 'seat2' : 'seat1';
  }

  function getPartnerInfo() {
    const pSeat = getPartnerSeat();
    const info = state.meta[pSeat];
    return {
      joined: Boolean(info && info.name),
      name: (info && info.name) || (pSeat === 'seat2' ? 'Member 2 (Waiting…)' : 'Member 1 (Waiting…)'),
      avatar: (info && info.avatar) || '💬'
    };
  }

  function renderPartnerHeader() {
    if (!state.session) return;
    const partner = getPartnerInfo();
    const pSeat = getPartnerSeat();
    const pres = state.presence[pSeat] || {};

    $('partnerName').textContent = partner.name;
    const avatarEl = $('partnerAvatar');
    avatarEl.firstElementChild.textContent = partner.avatar;

    const isFresh = pres.online && (!pres.lastSeen || Date.now() - pres.lastSeen < 120000);
    const dot = $('partnerOnlineDot');
    dot.classList.toggle('offline', !isFresh);

    const statusEl = $('partnerStatus');
    const typingBubble = $('typingBubble');

    if (pres.recording && isFresh) {
      statusEl.textContent = 'recording audio…';
      statusEl.classList.add('typing');
      typingBubble.classList.add('hidden');
    } else if (pres.typing && isFresh) {
      statusEl.textContent = 'typing…';
      statusEl.classList.add('typing');
      typingBubble.classList.remove('hidden');
      if (state.isAtBottom) scrollToBottom(true);
    } else if (isFresh) {
      statusEl.textContent = 'online';
      statusEl.classList.remove('typing');
      typingBubble.classList.add('hidden');
    } else if (partner.joined) {
      statusEl.textContent = formatLastSeen(pres.lastSeen);
      statusEl.classList.remove('typing');
      typingBubble.classList.add('hidden');
    } else {
      statusEl.textContent = 'Tap here to share invite link';
      statusEl.classList.remove('typing');
      typingBubble.classList.add('hidden');
    }
  }

  async function handleIncomingMessagesMap(rawMap) {
    state.rawMessages = rawMap;
    const entries = Object.values(rawMap).filter((m) => m && m.id).sort((a, b) => (a.ts || 0) - (b.ts || 0));

    const decrypted = [];
    let hasBrandNewIncoming = false;
    let latestIncomingMsg = null;

    for (const raw of entries) {
      let content = null;
      if (raw.deleted) {
        content = { type: 'deleted', text: '' };
      } else {
        const cacheKey = (raw.payload || '') + '|' + (raw.editedAt || 0);
        const cached = state.decryptedCache.get(raw.id);
        if (cached && cached.key === cacheKey) {
          content = cached.data;
        } else {
          content = await state.crypto.decrypt(raw.payload);
          state.decryptedCache.set(raw.id, { key: cacheKey, data: content });
        }
      }

      const fullMsg = Object.assign({}, raw, { content: content || { type: 'text', text: '' } });
      decrypted.push(fullMsg);

      // Delivery & Read Receipts for partner's messages
      if (raw.sender !== state.session.seat) {
        if (!state.knownIncomingIds.has(raw.id)) {
          state.knownIncomingIds.add(raw.id);
          if (state.initialLoadDone && !raw.deleted) {
            hasBrandNewIncoming = true;
            latestIncomingMsg = fullMsg;
          }
        }
        const shouldMarkRead = !document.hidden;
        if (shouldMarkRead && raw.status !== 'read') {
          state.transport.updateMessage(raw.id, { status: 'read', readAt: Date.now() }).catch(() => {});
        } else if (!shouldMarkRead && raw.status === 'sent') {
          state.transport.updateMessage(raw.id, { status: 'delivered', deliveredAt: Date.now() }).catch(() => {});
        }
      }
    }

    state.messages = decrypted;
    renderMessages();

    if (hasBrandNewIncoming && latestIncomingMsg) {
      if (latestIncomingMsg.content.type === 'nudge') {
        window.WhisprSounds.nudge();
      } else {
        window.WhisprSounds.received();
      }
      if (!state.isAtBottom) {
        state.unreadBelow += 1;
        updateScrollFab();
      } else {
        scrollToBottom(true);
      }
      maybeNotifyDesktop(latestIncomingMsg);
    } else if (!state.initialLoadDone) {
      scrollToBottom(false);
    }

    state.initialLoadDone = true;
  }

  function maybeNotifyDesktop(msg) {
    if (!document.hidden || PREVIEW_SEAT) return;
    if (!('Notification' in window) || Notification.permission !== 'granted') return;
    const partner = getPartnerInfo();
    let body = 'New encrypted message';
    if (msg.content.type === 'text') body = msg.content.text;
    else if (msg.content.type === 'image') body = '📷 Photo' + (msg.content.caption ? ': ' + msg.content.caption : '');
    else if (msg.content.type === 'voice') body = '🎤 Voice message';
    else if (msg.content.type === 'nudge') body = '💓 Sent you a quick ping!';
    try {
      new Notification(partner.name + ' • Whispr', { body, icon: './icons/icon-192.png' });
    } catch (_) {}
  }

  function markVisibleMessagesRead() {
    if (!state.transport || !state.session || document.hidden) return;
    state.messages.forEach((m) => {
      if (m.sender !== state.session.seat && m.status !== 'read') {
        state.transport.updateMessage(m.id, { status: 'read', readAt: Date.now() }).catch(() => {});
      }
    });
  }

  /* ========================================================================
     Rendering Messages
     ======================================================================== */
  function ticksSvg(status) {
    if (status === 'read' || status === 'delivered') {
      return '<span class="ticks ' + (status === 'read' ? 'read' : '') + '">' +
        '<svg viewBox="0 0 18 15" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round">' +
        '<path d="M1.5 8.5 5 12l7.5-8.5"/><path d="M6.5 11.2 9.5 12l7-8.5"/></svg></span>';
    }
    return '<span class="ticks">' +
      '<svg viewBox="0 0 16 15" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round">' +
      '<path d="M3 8.5 6.5 12 14 3.5"/></svg></span>';
  }

  function highlightText(text, query) {
    const safe = escapeHtml(text);
    if (!query) return safe;
    const escQ = query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    return safe.replace(new RegExp('(' + escQ + ')', 'gi'), '<mark>$1</mark>');
  }

  function renderMessages() {
    const container = $('messagesContainer');
    const mySeat = state.session.seat;
    const partner = getPartnerInfo();
    const q = state.searchQuery.trim();
    state.searchMatches = [];

    const frag = document.createDocumentFragment();
    let lastDate = '';
    let lastSender = '';

    state.messages.forEach((msg) => {
      const dateStr = formatDateLabel(msg.ts);
      if (dateStr !== lastDate) {
        const pill = document.createElement('div');
        pill.className = 'date-pill';
        pill.textContent = dateStr;
        frag.appendChild(pill);
        lastDate = dateStr;
        lastSender = '';
      }

      const isOut = msg.sender === mySeat;
      const isNewGroup = msg.sender !== lastSender;
      lastSender = msg.sender;

      const row = document.createElement('div');
      row.className = 'msg-row ' + (isOut ? 'out' : 'in') + (isNewGroup ? ' new-group' : '');
      row.dataset.msgId = msg.id;

      const bubble = document.createElement('div');
      bubble.className = 'msg-bubble';

      // Quick chevron button on hover
      if (!msg.deleted) {
        const menuBtn = document.createElement('button');
        menuBtn.type = 'button';
        menuBtn.className = 'msg-menu-trigger';
        menuBtn.innerHTML = '▾';
        menuBtn.title = 'Message options';
        menuBtn.addEventListener('click', (e) => {
          e.stopPropagation();
          openMessageActions(msg.id);
        });
        bubble.appendChild(menuBtn);
      }

      // Quoted Reply Box
      if (!msg.deleted && msg.content.replyTo) {
        const rep = msg.content.replyTo;
        const repEl = document.createElement('div');
        repEl.className = 'msg-reply-box';
        repEl.innerHTML =
          '<div class="msg-reply-author">' + escapeHtml(rep.author || 'Message') + '</div>' +
          '<div class="msg-reply-text">' + escapeHtml(rep.preview || '') + '</div>';
        repEl.addEventListener('click', (e) => {
          e.stopPropagation();
          jumpToMessage(rep.id);
        });
        bubble.appendChild(repEl);
      }

      // Main Body by Type
      const c = msg.content || {};
      if (msg.deleted || c.type === 'deleted') {
        const del = document.createElement('div');
        del.className = 'msg-text deleted';
        del.textContent = '🚫 This message was deleted';
        bubble.appendChild(del);
      } else if (c.type === 'image') {
        const imgWrap = document.createElement('div');
        imgWrap.className = 'msg-image-wrap';
        const img = document.createElement('img');
        img.src = c.media;
        img.alt = c.caption || 'Shared photo';
        img.loading = 'lazy';
        imgWrap.appendChild(img);
        imgWrap.addEventListener('click', (e) => {
          e.stopPropagation();
          openLightbox(c.media, c.caption || '', (isOut ? 'You' : partner.name) + ' • ' + formatTime(msg.ts));
        });
        bubble.appendChild(imgWrap);

        if (c.caption) {
          const cap = document.createElement('div');
          cap.className = 'msg-text';
          cap.innerHTML = highlightText(c.caption, q);
          bubble.appendChild(cap);
          if (q && c.caption.toLowerCase().includes(q.toLowerCase())) {
            state.searchMatches.push(msg.id);
          }
        }
      } else if (c.type === 'voice') {
        bubble.appendChild(createVoicePlayerElement(msg.id, c.media, c.duration || 0));
      } else if (c.type === 'nudge') {
        const nEl = document.createElement('div');
        nEl.className = 'msg-nudge';
        nEl.innerHTML = '<span class="nudge-emoji">💓</span><div style="font-size:13px;font-weight:600;">' +
          escapeHtml(c.text || 'Thinking of you!') + '</div>';
        bubble.appendChild(nEl);
      } else {
        const txt = document.createElement('div');
        txt.className = 'msg-text';
        txt.innerHTML = highlightText(c.text || '', q);
        bubble.appendChild(txt);
        if (q && (c.text || '').toLowerCase().includes(q.toLowerCase())) {
          state.searchMatches.push(msg.id);
        }
      }

      // Meta (Star, Edited, Time, Ticks)
      const meta = document.createElement('div');
      meta.className = 'msg-meta';
      if (state.starredIds.has(msg.id) && !msg.deleted) {
        meta.innerHTML += '<span class="msg-star">★</span>';
      }
      if (msg.editedAt && !msg.deleted) {
        meta.innerHTML += '<span class="msg-edited">edited</span>';
      }
      meta.innerHTML += '<span>' + formatTime(msg.ts) + '</span>';
      if (isOut && !msg.deleted) {
        meta.innerHTML += ticksSvg(msg.status || 'sent');
      }
      bubble.appendChild(meta);

      // Long-press / double-click / touch swipe-to-reply
      attachMessageGestures(row, bubble, msg);

      row.appendChild(bubble);

      // Reactions Pills
      const reactions = msg.reactions || {};
      const reactVals = Object.values(reactions).filter(Boolean);
      if (reactVals.length > 0 && !msg.deleted) {
        const rWrap = document.createElement('div');
        rWrap.className = 'msg-reactions';
        const counts = {};
        reactVals.forEach((em) => { counts[em] = (counts[em] || 0) + 1; });
        Object.keys(counts).forEach((em) => {
          const pill = document.createElement('button');
          pill.type = 'button';
          pill.className = 'reaction-pill';
          pill.textContent = counts[em] > 1 ? em + ' ' + counts[em] : em;
          pill.addEventListener('click', () => toggleReaction(msg.id, em));
          rWrap.appendChild(pill);
        });
        row.appendChild(rWrap);
      }

      frag.appendChild(row);
    });

    container.innerHTML = '';
    container.appendChild(frag);
    updateSearchCounter();
  }

  function attachMessageGestures(row, bubble, msg) {
    if (msg.deleted) return;
    let pressTimer = null;
    let startX = 0;
    let startY = 0;
    let swiping = false;

    bubble.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      openMessageActions(msg.id);
    });

    bubble.addEventListener('touchstart', (e) => {
      if (e.touches.length !== 1) return;
      startX = e.touches[0].clientX;
      startY = e.touches[0].clientY;
      swiping = false;
      pressTimer = setTimeout(() => {
        openMessageActions(msg.id);
      }, 480);
    }, { passive: true });

    bubble.addEventListener('touchmove', (e) => {
      const dx = e.touches[0].clientX - startX;
      const dy = Math.abs(e.touches[0].clientY - startY);
      if (Math.abs(dx) > 10 || dy > 10) {
        clearTimeout(pressTimer);
      }
      if (dx > 18 && dy < 30) {
        swiping = true;
        row.style.transform = 'translateX(' + Math.min(dx, 64) + 'px)';
      }
    }, { passive: true });

    bubble.addEventListener('touchend', () => {
      clearTimeout(pressTimer);
      if (swiping) {
        const currentTx = parseFloat((row.style.transform || '').replace(/[^0-9.-]/g, '')) || 0;
        row.style.transform = '';
        if (currentTx >= 46) {
          startReply(msg.id);
        }
      }
    });
  }

  function createVoicePlayerElement(msgId, dataUrl, durationSec) {
    const wrap = document.createElement('div');
    wrap.className = 'voice-player';

    const playBtn = document.createElement('button');
    playBtn.type = 'button';
    playBtn.className = 'voice-play-btn';
    playBtn.textContent = '▶';

    const track = document.createElement('div');
    track.className = 'voice-track';

    const barsWrap = document.createElement('div');
    barsWrap.className = 'voice-bars';
    const barCount = 22;
    const bars = [];
    // Deterministic pleasing waveform heights from msgId
    let seed = 0;
    for (let i = 0; i < msgId.length; i++) seed = (seed * 31 + msgId.charCodeAt(i)) % 997;
    for (let i = 0; i < barCount; i++) {
      const bar = document.createElement('span');
      bar.className = 'voice-bar';
      const h = 25 + ((seed * (i + 3) * 17) % 75);
      bar.style.height = h + '%';
      barsWrap.appendChild(bar);
      bars.push(bar);
    }

    const sub = document.createElement('div');
    sub.className = 'voice-sub';
    const timeLabel = document.createElement('span');
    timeLabel.textContent = formatDuration(durationSec);
    const speedBtn = document.createElement('button');
    speedBtn.type = 'button';
    speedBtn.className = 'voice-speed';
    speedBtn.textContent = '1x';
    sub.appendChild(timeLabel);
    sub.appendChild(speedBtn);

    track.appendChild(barsWrap);
    track.appendChild(sub);
    wrap.appendChild(playBtn);
    wrap.appendChild(track);

    let audio = null;
    const speeds = [1, 1.5, 2];
    let speedIdx = 0;

    function updateProgress() {
      if (!audio || !audio.duration || isNaN(audio.duration)) return;
      const pct = audio.currentTime / audio.duration;
      const playedCount = Math.round(pct * barCount);
      bars.forEach((b, idx) => b.classList.toggle('played', idx < playedCount));
      timeLabel.textContent = formatDuration(audio.currentTime);
    }

    playBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      if (!audio) {
        audio = new Audio(dataUrl);
        audio.playbackRate = speeds[speedIdx];
        audio.addEventListener('timeupdate', updateProgress);
        audio.addEventListener('ended', () => {
          playBtn.textContent = '▶';
          bars.forEach((b) => b.classList.remove('played'));
          timeLabel.textContent = formatDuration(durationSec);
          if (state.activeAudio === audio) state.activeAudio = null;
        });
      }
      if (audio.paused) {
        if (state.activeAudio && state.activeAudio !== audio) {
          state.activeAudio.pause();
        }
        state.activeAudio = audio;
        audio.play().then(() => {
          playBtn.textContent = '⏸';
        }).catch(() => showToast('Unable to play audio'));
      } else {
        audio.pause();
        playBtn.textContent = '▶';
      }
    });

    speedBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      speedIdx = (speedIdx + 1) % speeds.length;
      speedBtn.textContent = speeds[speedIdx] + 'x';
      if (audio) audio.playbackRate = speeds[speedIdx];
    });

    barsWrap.addEventListener('click', (e) => {
      e.stopPropagation();
      if (!audio || !audio.duration) return;
      const rect = barsWrap.getBoundingClientRect();
      const ratio = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
      audio.currentTime = ratio * audio.duration;
      updateProgress();
    });

    return wrap;
  }

  function jumpToMessage(msgId) {
    const el = document.querySelector('.msg-row[data-msg-id="' + msgId + '"]');
    if (!el) return;
    el.scrollIntoView({ behavior: 'smooth', block: 'center' });
    el.classList.add('highlight');
    setTimeout(() => el.classList.remove('highlight'), 1400);
  }

  /* ========================================================================
     Sending Messages, Photos, Voice Notes & Actions
     ======================================================================== */
  async function sendPayload(payloadObj) {
    if (!state.transport || !state.session) return;
    if (state.replyTo && !payloadObj.replyTo) {
      payloadObj.replyTo = state.replyTo;
    }
    const encrypted = await state.crypto.encrypt(payloadObj);
    const id = 'm_' + Date.now() + '_' + Math.random().toString(36).slice(2, 7);
    const msg = {
      id,
      sender: state.session.seat,
      ts: Date.now(),
      enc: true,
      payload: encrypted,
      status: 'sent',
      deleted: false
    };
    clearReplyOrEdit();
    setTypingState(false);
    await state.transport.sendMessage(msg);
    window.WhisprSounds.sent();
    scrollToBottom(true);
  }

  async function handleSendText() {
    const input = $('msgInput');
    const text = input.value.trim();
    if (!text) return;

    if (state.editingMsgId) {
      const msg = state.messages.find((m) => m.id === state.editingMsgId);
      if (msg) {
        const updatedContent = Object.assign({}, msg.content, { text });
        const encrypted = await state.crypto.encrypt(updatedContent);
        await state.transport.updateMessage(msg.id, {
          payload: encrypted,
          editedAt: Date.now()
        });
        showToast('Message edited');
      }
      input.value = '';
      autoResizeInput();
      clearReplyOrEdit();
      return;
    }

    input.value = '';
    autoResizeInput();
    await sendPayload({ type: 'text', text });
  }

  function getMessagePreviewText(msg) {
    const c = msg.content || {};
    if (c.type === 'image') return '📷 ' + (c.caption || 'Photo');
    if (c.type === 'voice') return '🎤 Voice message (' + formatDuration(c.duration) + ')';
    if (c.type === 'nudge') return '💓 Quick ping';
    return c.text || '';
  }

  function startReply(msgId) {
    const msg = state.messages.find((m) => m.id === msgId);
    if (!msg || msg.deleted) return;
    const isOut = msg.sender === state.session.seat;
    const author = isOut ? 'You' : getPartnerInfo().name;
    state.editingMsgId = null;
    state.replyTo = {
      id: msg.id,
      author,
      preview: getMessagePreviewText(msg).slice(0, 90)
    };
    $('replyBannerTitle').textContent = 'Replying to ' + author;
    $('replyBannerText').textContent = state.replyTo.preview;
    $('replyBanner').classList.remove('hidden');
    $('msgInput').focus();
  }

  function startEdit(msgId) {
    const msg = state.messages.find((m) => m.id === msgId);
    if (!msg || msg.deleted || msg.content.type !== 'text') return;
    state.replyTo = null;
    state.editingMsgId = msg.id;
    $('replyBannerTitle').textContent = 'Editing message';
    $('replyBannerText').textContent = msg.content.text;
    $('replyBanner').classList.remove('hidden');
    $('msgInput').value = msg.content.text;
    autoResizeInput();
    $('msgInput').focus();
  }

  function clearReplyOrEdit() {
    state.replyTo = null;
    state.editingMsgId = null;
    $('replyBanner').classList.add('hidden');
  }

  function openMessageActions(msgId) {
    const msg = state.messages.find((m) => m.id === msgId);
    if (!msg || msg.deleted) return;
    state.activeActionMsgId = msgId;

    const mySeat = state.session.seat;
    const myReact = (msg.reactions || {})[mySeat];

    const qr = $('quickReacts');
    qr.innerHTML = '';
    QUICK_REACTIONS.forEach((em) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'quick-react-btn';
      btn.textContent = em;
      if (myReact === em) btn.style.background = 'var(--accent-soft)';
      btn.addEventListener('click', () => {
        toggleReaction(msgId, em);
        closeMessageActions();
      });
      qr.appendChild(btn);
    });

    const list = $('msgActionList');
    list.innerHTML = '';
    const isOut = msg.sender === mySeat;
    const isStarred = state.starredIds.has(msgId);

    const actions = [
      { label: '↩️  Reply', fn: () => startReply(msgId) }
    ];
    if (msg.content.type === 'text' || msg.content.caption) {
      actions.push({
        label: '📋  Copy Text',
        fn: () => {
          const txt = msg.content.text || msg.content.caption || '';
          navigator.clipboard && navigator.clipboard.writeText(txt).catch(() => {});
          showToast('Copied to clipboard');
        }
      });
    }
    actions.push({
      label: isStarred ? '☆  Remove Star' : '⭐  Star Message',
      fn: () => {
        if (isStarred) state.starredIds.delete(msgId);
        else state.starredIds.add(msgId);
        savePref('starred_' + state.session.roomId, Array.from(state.starredIds));
        renderMessages();
        showToast(isStarred ? 'Removed from Starred' : 'Message starred');
      }
    });
    if (isOut && msg.content.type === 'text') {
      actions.push({ label: '✏️  Edit Message', fn: () => startEdit(msgId) });
    }
    if (isOut) {
      actions.push({
        label: '🗑️  Delete for Everyone',
        danger: true,
        fn: async () => {
          await state.transport.updateMessage(msgId, {
            deleted: true,
            payload: '',
            reactions: null
          });
          showToast('Message deleted');
        }
      });
    }

    actions.forEach((act) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'action-item' + (act.danger ? ' danger' : '');
      btn.textContent = act.label;
      btn.addEventListener('click', () => {
        closeMessageActions();
        act.fn();
      });
      list.appendChild(btn);
    });

    $('msgActionBackdrop').classList.remove('hidden');
  }

  function closeMessageActions() {
    $('msgActionBackdrop').classList.add('hidden');
    state.activeActionMsgId = null;
  }

  async function toggleReaction(msgId, emoji) {
    const msg = state.messages.find((m) => m.id === msgId);
    if (!msg || !state.transport) return;
    const current = (msg.reactions || {})[state.session.seat];
    await state.transport.setReaction(msgId, state.session.seat, current === emoji ? null : emoji);
  }

  /* ========================================================================
     Photo Compression & Lightbox
     ======================================================================== */
  function compressImageFile(file) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onerror = reject;
      reader.onload = () => {
        const img = new Image();
        img.onerror = reject;
        img.onload = () => {
          const maxDim = CFG.maxImageDimension || 960;
          let { width, height } = img;
          if (width > maxDim || height > maxDim) {
            if (width > height) {
              height = Math.round((height * maxDim) / width);
              width = maxDim;
            } else {
              width = Math.round((width * maxDim) / height);
              height = maxDim;
            }
          }
          const canvas = document.createElement('canvas');
          canvas.width = width;
          canvas.height = height;
          const ctx = canvas.getContext('2d');
          ctx.drawImage(img, 0, 0, width, height);
          resolve(canvas.toDataURL('image/jpeg', CFG.imageQuality || 0.72));
        };
        img.src = reader.result;
      };
      reader.readAsDataURL(file);
    });
  }

  function openLightbox(src, caption, meta) {
    $('lightboxImg').src = src;
    $('lightboxDownload').href = src;
    $('lightboxMeta').textContent = meta || 'Photo';
    const capEl = $('lightboxCaption');
    if (caption) {
      capEl.textContent = caption;
      capEl.classList.remove('hidden');
    } else {
      capEl.classList.add('hidden');
    }
    $('lightbox').classList.remove('hidden');
  }

  /* ========================================================================
     Voice Recording (MediaRecorder API)
     ======================================================================== */
  async function startVoiceRecording() {
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      showToast('Microphone requires HTTPS or browser permission');
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const mimeType = MediaRecorder.isTypeSupported('audio/webm;codecs=opus')
        ? 'audio/webm;codecs=opus'
        : MediaRecorder.isTypeSupported('audio/mp4')
          ? 'audio/mp4'
          : '';
      state.mediaRecorder = mimeType ? new MediaRecorder(stream, { mimeType }) : new MediaRecorder(stream);
      state.recChunks = [];
      state.recCancelled = false;
      state.isRecording = true;
      state.recStartTs = Date.now();

      state.mediaRecorder.ondataavailable = (e) => {
        if (e.data && e.data.size > 0) state.recChunks.push(e.data);
      };

      state.mediaRecorder.onstop = async () => {
        stream.getTracks().forEach((t) => t.stop());
        clearInterval(state.recInterval);
        const dur = Math.max(1, Math.round((Date.now() - state.recStartTs) / 1000));
        resetRecordingUI();
        if (state.transport) state.transport.setPresence({ recording: false }).catch(() => {});

        if (state.recCancelled || state.recChunks.length === 0) return;

        const blob = new Blob(state.recChunks, { type: state.mediaRecorder.mimeType || 'audio/webm' });
        const reader = new FileReader();
        reader.onloadend = async () => {
          await sendPayload({
            type: 'voice',
            media: reader.result,
            duration: dur
          });
        };
        reader.readAsDataURL(blob);
      };

      state.mediaRecorder.start();
      $('composerPill').classList.add('hidden');
      $('recordingBar').classList.remove('hidden');
      $('btnSendOrMic').classList.add('recording');
      $('iconMic').classList.add('hidden');
      $('iconSend').classList.remove('hidden');
      $('recTimer').textContent = '0:00';

      if (state.transport) state.transport.setPresence({ recording: true, typing: false }).catch(() => {});

      state.recInterval = setInterval(() => {
        const elapsed = Math.floor((Date.now() - state.recStartTs) / 1000);
        $('recTimer').textContent = formatDuration(elapsed);
        if (elapsed >= (CFG.maxVoiceSeconds || 60)) {
          stopVoiceRecording(false);
        }
      }, 300);
    } catch (_) {
      showToast('Microphone access denied');
    }
  }

  function stopVoiceRecording(cancel) {
    if (!state.isRecording || !state.mediaRecorder) return;
    state.recCancelled = Boolean(cancel);
    state.isRecording = false;
    try {
      if (state.mediaRecorder.state !== 'inactive') {
        state.mediaRecorder.stop();
      }
    } catch (_) {
      resetRecordingUI();
    }
  }

  function resetRecordingUI() {
    state.isRecording = false;
    $('recordingBar').classList.add('hidden');
    $('composerPill').classList.remove('hidden');
    $('btnSendOrMic').classList.remove('recording');
    updateSendMicButton();
  }

  /* ========================================================================
     Composer, Typing Presence, Emoji Picker & Search
     ======================================================================== */
  function setTypingState(isTyping) {
    if (!state.transport || state.isTyping === isTyping) return;
    state.isTyping = isTyping;
    state.transport.setPresence({ typing: isTyping }).catch(() => {});
  }

  function updateSendMicButton() {
    if (state.isRecording) return;
    const hasText = $('msgInput').value.trim().length > 0;
    $('iconMic').classList.toggle('hidden', hasText);
    $('iconSend').classList.toggle('hidden', !hasText);
    $('btnSendOrMic').setAttribute('aria-label', hasText ? 'Send message' : 'Record voice message');
  }

  function autoResizeInput() {
    const el = $('msgInput');
    el.style.height = 'auto';
    el.style.height = Math.min(el.scrollHeight, 120) + 'px';
    updateSendMicButton();
  }

  function initEmojiDrawer() {
    const tabs = $('emojiTabs');
    const grid = $('emojiGrid');
    const cats = Object.keys(EMOJI_CATEGORIES);

    function renderCat(catName) {
      tabs.querySelectorAll('.emoji-tab').forEach((t) => t.classList.toggle('active', t.dataset.cat === catName));
      grid.innerHTML = '';
      EMOJI_CATEGORIES[catName].forEach((em) => {
        const b = document.createElement('button');
        b.type = 'button';
        b.className = 'emoji-item';
        b.textContent = em;
        b.addEventListener('click', () => {
          const inp = $('msgInput');
          inp.value += em;
          autoResizeInput();
          inp.focus();
        });
        grid.appendChild(b);
      });
    }

    cats.forEach((c) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'emoji-tab';
      btn.dataset.cat = c;
      btn.textContent = c;
      btn.addEventListener('click', () => renderCat(c));
      tabs.appendChild(btn);
    });
    renderCat(cats[0]);
  }

  function updateSearchCounter() {
    const count = state.searchMatches.length;
    if (!state.searchQuery.trim()) {
      $('searchCount').textContent = '0/0';
      return;
    }
    if (count === 0) {
      $('searchCount').textContent = '0/0';
      return;
    }
    if (state.searchIdx >= count) state.searchIdx = 0;
    $('searchCount').textContent = (state.searchIdx + 1) + '/' + count;
  }

  function scrollToBottom(smooth) {
    const body = $('chatBody');
    body.scrollTo({ top: body.scrollHeight, behavior: smooth ? 'smooth' : 'auto' });
    state.unreadBelow = 0;
    state.isAtBottom = true;
    updateScrollFab();
  }

  function updateScrollFab() {
    $('btnScrollBottom').classList.toggle('hidden', state.isAtBottom);
    const badge = $('unreadBadge');
    if (state.unreadBelow > 0) {
      badge.textContent = state.unreadBelow;
      badge.classList.remove('hidden');
    } else {
      badge.classList.add('hidden');
    }
  }

  /* ========================================================================
     Settings Panel, Invite Link & Starred Messages
     ======================================================================== */
  function buildInviteLink() {
    const s = state.session;
    const payload = {
      roomCode: s.roomCode,
      inviterName: s.name,
      partnerSeat: getPartnerSeat(),
      dbUrl: s.mode === 'cloud' ? s.dbUrl : ''
    };
    const base = window.location.href.split('#')[0].split('?')[0];
    return base + '#join=' + encodeBase64Url(payload);
  }

  function updateSettingsPanel() {
    if (!state.session) return;
    const s = state.session;
    const m1 = state.meta.seat1 ? state.meta.seat1.avatar + ' ' + state.meta.seat1.name : 'Member 1 (Empty)';
    const m2 = state.meta.seat2 ? state.meta.seat2.avatar + ' ' + state.meta.seat2.name : 'Member 2 (Empty)';
    $('settingsMembersLine').textContent = m1 + '  •  ' + m2;
    $('settingsModeLine').textContent = s.mode === 'cloud'
      ? 'Private Firebase Realtime DB'
      : s.mode === 'free'
        ? 'Free Global Sync (Zero Setup • E2EE)'
        : 'Local 2-Phone Simulator';
    $('settingsRoomCode').textContent = s.roomCode;
    $('settingsDbUrl').value = s.dbUrl || '';
  }

  function openStarredSheet() {
    const list = $('starredList');
    const partner = getPartnerInfo();
    const starred = state.messages.filter((m) => state.starredIds.has(m.id) && !m.deleted);
    if (starred.length === 0) {
      list.innerHTML = '<p class="helper-note" style="text-align:center;padding:24px 0;">No starred messages yet. Long-press any message to star it.</p>';
    } else {
      list.innerHTML = '';
      starred.forEach((m) => {
        const item = document.createElement('div');
        item.className = 'starred-item';
        const author = m.sender === state.session.seat ? 'You' : partner.name;
        item.innerHTML =
          '<div class="starred-meta"><span>' + escapeHtml(author) + '</span><span>' + formatDateLabel(m.ts) + ' ' + formatTime(m.ts) + '</span></div>' +
          '<div style="font-size:14px;">' + escapeHtml(getMessagePreviewText(m)) + '</div>';
        item.addEventListener('click', () => {
          $('starredBackdrop').classList.add('hidden');
          $('settingsBackdrop').classList.add('hidden');
          jumpToMessage(m.id);
        });
        list.appendChild(item);
      });
    }
    $('starredBackdrop').classList.remove('hidden');
  }

  /* ========================================================================
     Bind All Event Listeners
     ======================================================================== */
  function bindEvents() {
    // PIN keypad
    $('pinKeypad').addEventListener('click', (e) => {
      const btn = e.target.closest('.pin-key');
      if (btn) handlePinKey(btn.dataset.key);
    });

    // Composer input
    const msgInput = $('msgInput');
    msgInput.addEventListener('input', () => {
      autoResizeInput();
      setTypingState(msgInput.value.trim().length > 0);
      clearTimeout(state.typingTimeout);
      state.typingTimeout = setTimeout(() => setTypingState(false), 2200);
    });

    msgInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && !e.shiftKey) {
        e.preventDefault();
        handleSendText();
      }
    });

    $('btnSendOrMic').addEventListener('click', () => {
      if (state.isRecording) {
        stopVoiceRecording(false);
      } else if ($('msgInput').value.trim().length > 0) {
        handleSendText();
      } else {
        startVoiceRecording();
      }
    });

    $('btnCancelRec').addEventListener('click', () => stopVoiceRecording(true));
    $('btnCancelReply').addEventListener('click', clearReplyOrEdit);

    // Emoji drawer
    $('btnEmoji').addEventListener('click', () => {
      $('emojiDrawer').classList.toggle('hidden');
    });

    // Photo sharing
    $('btnPhoto').addEventListener('click', () => $('photoFileInput').click());
    $('photoFileInput').addEventListener('change', async (e) => {
      const file = e.target.files && e.target.files[0];
      e.target.value = '';
      if (!file) return;
      try {
        const dataUrl = await compressImageFile(file);
        state.pendingPhotoDataUrl = dataUrl;
        $('photoPreviewImg').src = dataUrl;
        $('photoCaptionInput').value = '';
        $('photoPreviewBackdrop').classList.remove('hidden');
      } catch (_) {
        showToast('Could not read that image');
      }
    });

    $('btnClosePhotoPreview').addEventListener('click', () => {
      state.pendingPhotoDataUrl = null;
      $('photoPreviewBackdrop').classList.add('hidden');
    });

    $('btnConfirmSendPhoto').addEventListener('click', async () => {
      if (!state.pendingPhotoDataUrl) return;
      const dataUrl = state.pendingPhotoDataUrl;
      const caption = $('photoCaptionInput').value.trim();
      state.pendingPhotoDataUrl = null;
      $('photoPreviewBackdrop').classList.add('hidden');
      await sendPayload({ type: 'image', media: dataUrl, caption });
    });

    // Quick Ping / Heartbeat Nudge
    $('btnSendNudge').addEventListener('click', async () => {
      await sendPayload({ type: 'nudge', text: state.session.name + ' sent a quick ping!' });
      window.WhisprSounds.nudge();
    });

    // Search
    $('btnToggleSearch').addEventListener('click', () => {
      const bar = $('searchBar');
      const willShow = bar.classList.contains('hidden');
      bar.classList.toggle('hidden');
      if (willShow) {
        $('searchInput').focus();
      } else {
        state.searchQuery = '';
        $('searchInput').value = '';
        renderMessages();
      }
    });
    $('btnCloseSearch').addEventListener('click', () => {
      $('searchBar').classList.add('hidden');
      state.searchQuery = '';
      $('searchInput').value = '';
      renderMessages();
    });
    $('searchInput').addEventListener('input', (e) => {
      state.searchQuery = e.target.value;
      state.searchIdx = 0;
      renderMessages();
      if (state.searchMatches.length > 0) jumpToMessage(state.searchMatches[0]);
    });
    $('btnSearchNext').addEventListener('click', () => {
      if (state.searchMatches.length === 0) return;
      state.searchIdx = (state.searchIdx + 1) % state.searchMatches.length;
      updateSearchCounter();
      jumpToMessage(state.searchMatches[state.searchIdx]);
    });
    $('btnSearchPrev').addEventListener('click', () => {
      if (state.searchMatches.length === 0) return;
      state.searchIdx = (state.searchIdx - 1 + state.searchMatches.length) % state.searchMatches.length;
      updateSearchCounter();
      jumpToMessage(state.searchMatches[state.searchIdx]);
    });

    // Chat scroll tracking
    const chatBody = $('chatBody');
    chatBody.addEventListener('scroll', () => {
      const distFromBottom = chatBody.scrollHeight - chatBody.scrollTop - chatBody.clientHeight;
      state.isAtBottom = distFromBottom < 80;
      if (state.isAtBottom) state.unreadBelow = 0;
      updateScrollFab();
    });
    $('btnScrollBottom').addEventListener('click', () => scrollToBottom(true));

    // Settings sheet
    const openSettings = () => {
      updateSettingsPanel();
      $('settingsBackdrop').classList.remove('hidden');
    };
    $('btnOpenSettings').addEventListener('click', openSettings);
    $('btnOpenMenu').addEventListener('click', openSettings);
    $('btnCloseSettings').addEventListener('click', () => $('settingsBackdrop').classList.add('hidden'));

    // Copy invite & room code
    $('btnCopyInvite').addEventListener('click', () => {
      const link = buildInviteLink();
      if (navigator.clipboard) {
        navigator.clipboard.writeText(link).then(() => showToast('Invite link copied! Share with your partner'));
      } else {
        prompt('Copy invite link for your partner:', link);
      }
    });
    $('btnCopyCode').addEventListener('click', () => {
      const code = state.session.roomCode;
      if (navigator.clipboard) {
        navigator.clipboard.writeText(code).then(() => showToast('Room Code copied: ' + code));
      } else {
        prompt('Copy Room Code:', code);
      }
    });

    // Connect / Switch between Zero-Setup Free Global and optional Firebase
    $('btnSaveCloud').addEventListener('click', async () => {
      const dbUrl = $('settingsDbUrl').value.trim();
      if (!dbUrl) {
        const updated = Object.assign({}, state.session, { mode: 'free', dbUrl: '' });
        savePref('session', updated);
        $('settingsBackdrop').classList.add('hidden');
        await startChatSession(updated);
        showToast('Switched to Free Global Sync (zero setup)');
        return;
      }
      const updated = Object.assign({}, state.session, { mode: 'cloud', dbUrl });
      savePref('session', updated);
      $('settingsBackdrop').classList.add('hidden');
      await startChatSession(updated);
      showToast('Connected to Firebase Cloud!');
    });

    // Theme & Wallpaper
    $('btnToggleTheme').addEventListener('click', () => {
      const cur = loadPref('theme', 'dark');
      savePref('theme', cur === 'dark' ? 'light' : 'dark');
      applyAppearance();
    });
    $('wallpaperGrid').addEventListener('click', (e) => {
      const btn = e.target.closest('.wp-choice');
      if (!btn) return;
      savePref('wallpaper', btn.dataset.wp);
      applyAppearance();
    });

    // Sound, Notifications, PIN, Starred
    $('btnToggleSound').addEventListener('click', () => {
      const cur = loadPref('sound', true);
      savePref('sound', !cur);
      applyAppearance();
    });
    $('btnToggleNotif').addEventListener('click', async () => {
      if (!('Notification' in window)) {
        showToast('Notifications not supported in this browser');
        return;
      }
      const perm = await Notification.requestPermission();
      applyAppearance();
      showToast(perm === 'granted' ? 'Notifications enabled' : 'Notification permission declined');
    });
    $('btnManagePin').addEventListener('click', () => {
      const existing = loadPref('pin', null);
      if (existing) {
        savePref('pin', null);
        applyAppearance();
        showToast('App PIN removed');
      } else {
        $('settingsBackdrop').classList.add('hidden');
        openPinLock('set');
      }
    });
    $('btnViewStarred').addEventListener('click', openStarredSheet);
    $('btnCloseStarred').addEventListener('click', () => $('starredBackdrop').classList.add('hidden'));

    // Leave Room & Clear Chat
    $('btnLeaveRoom').addEventListener('click', () => {
      $('settingsBackdrop').classList.add('hidden');
      if (state.transport) {
        state.transport.disconnect();
        state.transport = null;
      }
      $('inputName').value = state.session.name;
      $('inputRoomCode').value = state.session.roomCode;
      $('inputDbUrl').value = state.session.dbUrl || '';
      $('chatScreen').classList.add('hidden');
      $('onboardingScreen').classList.remove('hidden');
    });

    $('btnClearChat').addEventListener('click', async () => {
      if (!confirm('Clear all messages in this room for both members?')) return;
      await state.transport.clearChat();
      $('settingsBackdrop').classList.add('hidden');
      showToast('Chat cleared');
    });

    // Lightbox & Backdrops click-outside to close
    $('btnCloseLightbox').addEventListener('click', () => $('lightbox').classList.add('hidden'));
    ['msgActionBackdrop', 'settingsBackdrop', 'starredBackdrop', 'photoPreviewBackdrop', 'firebaseHelpBackdrop'].forEach((id) => {
      $(id).addEventListener('click', (e) => {
        if (e.target.id === id) $(id).classList.add('hidden');
      });
    });

    // Visibility / Online presence updates
    document.addEventListener('visibilitychange', () => {
      if (!state.transport) return;
      if (document.hidden) {
        state.transport.setPresence({ online: false, typing: false }).catch(() => {});
      } else {
        state.transport.setPresence({ online: true }).catch(() => {});
        markVisibleMessagesRead();
      }
    });

    window.addEventListener('beforeunload', () => {
      if (state.transport) state.transport.disconnect();
    });
  }

  /* ========================================================================
     Bootstrap
     ======================================================================== */
  async function boot() {
    applyAppearance();
    setupPWA();
    initOnboardingUI();
    initEmojiDrawer();
    bindEvents();

    // Auto-launch when loaded inside preview.html 2-phone simulator
    if (PREVIEW_SEAT && PREVIEW_ROOM) {
      const roomId = await window.WhisprCrypto.deriveRoomId(PREVIEW_ROOM);
      await startChatSession({
        name: PREVIEW_NAME || (PREVIEW_SEAT === 'seat1' ? 'Alex' : 'Maya'),
        avatar: PREVIEW_AVATAR || (PREVIEW_SEAT === 'seat1' ? '🦊' : '🌸'),
        seat: PREVIEW_SEAT,
        roomCode: PREVIEW_ROOM,
        roomId,
        mode: 'local',
        dbUrl: ''
      });
      return;
    }

    // Check saved PIN lock (unless coming from a fresh invite link)
    const savedSession = loadPref('session', null);
    const hasInviteHash = window.location.hash && window.location.hash.startsWith('#join=');

    if (savedSession && !hasInviteHash) {
      if (loadPref('pin', null)) {
        openPinLock('unlock');
      }
      await startChatSession(savedSession);
    }
  }

  boot();
})();
