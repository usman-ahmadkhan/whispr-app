/**
 * Whispr Transport Layer
 * Supports two seamless real-time sync modes:
 *   1. Free Cloud Sync (Firebase Realtime Database — Spark Free Plan, no credit card)
 *   2. Instant Local Sync (BroadcastChannel + localStorage + postMessage for 2-phone preview)
 */
(function (global) {
  'use strict';

  const FIREBASE_VERSION = '10.12.2';
  const MQTT_CDNS = [
    'https://unpkg.com/mqtt@5.10.1/dist/mqtt.min.js',
    'https://cdn.jsdelivr.net/npm/mqtt@5.10.1/dist/mqtt.min.js'
  ];
  const FREE_RELAYS = [
    'wss://broker.emqx.io:8084/mqtt',
    'wss://broker.hivemq.com:8884/mqtt'
  ];
  let firebaseLoadPromise = null;
  let mqttLoadPromise = null;

  function ensureMqttSDK() {
    if (global.mqtt && typeof global.mqtt.connect === 'function') {
      return Promise.resolve(global.mqtt);
    }
    if (!mqttLoadPromise) {
      mqttLoadPromise = loadScript(MQTT_CDNS[0])
        .catch(() => loadScript(MQTT_CDNS[1]))
        .then(() => {
          if (!global.mqtt || typeof global.mqtt.connect !== 'function') {
            throw new Error('MQTT library loaded but unavailable.');
          }
          return global.mqtt;
        })
        .catch((err) => {
          mqttLoadPromise = null;
          throw err;
        });
    }
    return mqttLoadPromise;
  }

  function loadScript(src) {
    return new Promise((resolve, reject) => {
      const existing = document.querySelector('script[src="' + src + '"]');
      if (existing) {
        if (existing.dataset.loaded === 'true') return resolve();
        existing.addEventListener('load', () => resolve());
        existing.addEventListener('error', () => reject(new Error('Failed to load ' + src)));
        return;
      }
      const s = document.createElement('script');
      s.src = src;
      s.async = true;
      s.onload = () => {
        s.dataset.loaded = 'true';
        resolve();
      };
      s.onerror = () => reject(new Error('Failed to load ' + src));
      document.head.appendChild(s);
    });
  }

  function ensureFirebaseSDK() {
    if (global.firebase && global.firebase.database) {
      return Promise.resolve(global.firebase);
    }
    if (!firebaseLoadPromise) {
      const base = 'https://www.gstatic.com/firebasejs/' + FIREBASE_VERSION + '/';
      firebaseLoadPromise = loadScript(base + 'firebase-app-compat.js')
        .then(() => loadScript(base + 'firebase-database-compat.js'))
        .then(() => {
          if (!global.firebase || !global.firebase.database) {
            throw new Error('Firebase SDK loaded but database module unavailable.');
          }
          return global.firebase;
        })
        .catch((err) => {
          firebaseLoadPromise = null;
          throw err;
        });
    }
    return firebaseLoadPromise;
  }

  function parseFirebaseConfig(input) {
    const raw = String(input || '').trim();
    if (!raw) return null;

    // Allow pasting full Firebase config JSON or JS object snippet
    if (raw.startsWith('{')) {
      try {
        const cleaned = raw
          .replace(/([{,]\s*)(\w+)\s*:/g, '$1"$2":')
          .replace(/'/g, '"')
          .replace(/,\s*}/g, '}');
        const parsed = JSON.parse(cleaned);
        if (parsed.databaseURL) return parsed;
        if (parsed.projectId) {
          parsed.databaseURL = 'https://' + parsed.projectId + '-default-rtdb.firebaseio.com';
          return parsed;
        }
      } catch (_) {
        const urlMatch = raw.match(/https:\/\/[a-zA-Z0-9.-]+(?:firebaseio\.com|firebasedatabase\.app)\/?/);
        if (urlMatch) {
          return { databaseURL: urlMatch[0].replace(/\/$/, '') };
        }
      }
    }

    // Plain Database URL
    let url = raw.replace(/\/+$/, '');
    if (!/^https?:\/\//i.test(url)) {
      url = 'https://' + url;
    }
    return { databaseURL: url };
  }

  /* ========================================================================
     1. Instant Local Sync Transport (Zero setup, works offline & in preview)
     ======================================================================== */
  class LocalTransport {
    constructor({ roomId, seat, callbacks }) {
      this.mode = 'local';
      this.roomId = roomId;
      this.seat = seat;
      this.partnerSeat = seat === 'seat1' ? 'seat2' : 'seat1';
      this.cb = callbacks || {};
      this.storageKey = 'whispr_room_' + roomId;
      this.memState = { meta: {}, presence: {}, messages: {} };
      this.channel = null;
      this.destroyed = false;
      this._onStorage = this._handleStorage.bind(this);
      this._onWindowMsg = this._handleWindowMessage.bind(this);
      this._heartbeatTimer = null;
    }

    _readState() {
      try {
        const raw = localStorage.getItem(this.storageKey);
        if (raw) {
          const parsed = JSON.parse(raw);
          this.memState = {
            meta: Object.assign({}, this.memState.meta, parsed.meta || {}),
            presence: Object.assign({}, this.memState.presence, parsed.presence || {}),
            messages: Object.assign({}, this.memState.messages, parsed.messages || {}),
            clearedAt: parsed.clearedAt || this.memState.clearedAt
          };
          return this.memState;
        }
      } catch (_) {}
      return this.memState;
    }

    _writeState(state) {
      this.memState = state;
      try {
        localStorage.setItem(this.storageKey, JSON.stringify(state));
      } catch (err) {
        // If quota exceeded due to media, trim oldest messages in storage only
        try {
          const copy = JSON.parse(JSON.stringify(state));
          const ids = Object.keys(copy.messages || {}).sort(
            (a, b) => (copy.messages[a].ts || 0) - (copy.messages[b].ts || 0)
          );
          while (ids.length > 10) {
            delete copy.messages[ids.shift()];
            try {
              localStorage.setItem(this.storageKey, JSON.stringify(copy));
              break;
            } catch (_) {}
          }
        } catch (_) {}
      }
    }

    _broadcast(type, data) {
      const packet = {
        __whispr: true,
        roomId: this.roomId,
        fromSeat: this.seat,
        type,
        data,
        ts: Date.now()
      };
      if (this.channel) {
        try {
          this.channel.postMessage(packet);
        } catch (_) {}
      }
      if (global.parent && global.parent !== global) {
        try {
          global.parent.postMessage(packet, '*');
        } catch (_) {}
      }
    }

    _emitSnapshot(state) {
      if (this.destroyed) return;
      if (this.cb.onMeta) this.cb.onMeta(state.meta || {});
      if (this.cb.onPresence) this.cb.onPresence(state.presence || {});
      if (this.cb.onMessages) this.cb.onMessages(state.messages || {});
    }

    _handleStorage(e) {
      if (e.key === this.storageKey && !this.destroyed) {
        this._emitSnapshot(this._readState());
      }
    }

    _handleWindowMessage(e) {
      const msg = e.data;
      if (!msg || !msg.__whispr || msg.roomId !== this.roomId) return;
      if (msg.fromSeat === this.seat) return;
      const state = this._readState();

      if (msg.type === 'hello' && msg.data) {
        if (msg.data.meta) state.meta[msg.fromSeat] = msg.data.meta;
        if (msg.data.presence) state.presence[msg.fromSeat] = msg.data.presence;
        this._writeState(state);
        this._emitSnapshot(state);
        // Reply with our own profile & presence so partner sees us immediately
        this._broadcast('hello_ack', {
          meta: state.meta[this.seat],
          presence: state.presence[this.seat]
        });
      } else if (msg.type === 'hello_ack' && msg.data) {
        if (msg.data.meta) state.meta[msg.fromSeat] = msg.data.meta;
        if (msg.data.presence) state.presence[msg.fromSeat] = msg.data.presence;
        this._writeState(state);
        this._emitSnapshot(state);
      } else if (msg.type === 'meta' && msg.data) {
        state.meta[msg.fromSeat] = msg.data;
        this._writeState(state);
        this._emitSnapshot(state);
      } else if (msg.type === 'presence' && msg.data) {
        state.presence[msg.fromSeat] = msg.data;
        this._writeState(state);
        this._emitSnapshot(state);
      } else if (msg.type === 'msg_upsert' && msg.data && msg.data.id) {
        const prev = state.messages[msg.data.id] || {};
        state.messages[msg.data.id] = Object.assign({}, prev, msg.data);
        this._writeState(state);
        this._emitSnapshot(state);
      } else if (msg.type === 'msg_reaction' && msg.data && msg.data.id) {
        if (state.messages[msg.data.id]) {
          const reactions = Object.assign({}, state.messages[msg.data.id].reactions || {});
          if (msg.data.emoji) reactions[msg.data.seat] = msg.data.emoji;
          else delete reactions[msg.data.seat];
          state.messages[msg.data.id].reactions = reactions;
          this._writeState(state);
          this._emitSnapshot(state);
        }
      } else if (msg.type === 'clear') {
        state.messages = {};
        state.clearedAt = msg.ts;
        this._writeState(state);
        this._emitSnapshot(state);
      } else {
        this._emitSnapshot(state);
      }
    }

    async connect(profile) {
      if (typeof BroadcastChannel !== 'undefined') {
        try {
          this.channel = new BroadcastChannel('whispr_' + this.roomId);
          this.channel.onmessage = (e) => this._handleWindowMessage({ data: e.data });
        } catch (_) {
          this.channel = null;
        }
      }
      global.addEventListener('storage', this._onStorage);
      global.addEventListener('message', this._onWindowMsg);

      const state = this._readState();
      state.meta[this.seat] = Object.assign({}, profile, { updatedAt: Date.now() });
      state.presence[this.seat] = {
        online: true,
        typing: false,
        recording: false,
        lastSeen: Date.now()
      };
      this._writeState(state);
      this._broadcast('hello', {
        meta: state.meta[this.seat],
        presence: state.presence[this.seat]
      });
      this._emitSnapshot(state);

      if (this.cb.onConnectionChange) this.cb.onConnectionChange('connected', 'local');

      // Heartbeat for online status
      this._heartbeatTimer = setInterval(() => {
        if (this.destroyed) return;
        const st = this._readState();
        if (st.presence[this.seat]) {
          st.presence[this.seat].lastSeen = Date.now();
          st.presence[this.seat].online = !document.hidden;
          this._writeState(st);
        }
      }, 8000);
    }

    async setProfile(profile) {
      const state = this._readState();
      state.meta[this.seat] = Object.assign({}, state.meta[this.seat], profile, { updatedAt: Date.now() });
      this._writeState(state);
      this._broadcast('meta', state.meta[this.seat]);
      this._emitSnapshot(state);
    }

    async setPresence(patch) {
      const state = this._readState();
      state.presence[this.seat] = Object.assign(
        { online: true, typing: false, recording: false, lastSeen: Date.now() },
        state.presence[this.seat],
        patch,
        { lastSeen: Date.now() }
      );
      this._writeState(state);
      this._broadcast('presence', state.presence[this.seat]);
      this._emitSnapshot(state);
    }

    async sendMessage(msg) {
      const state = this._readState();
      state.messages[msg.id] = msg;
      this._writeState(state);
      this._broadcast('msg_upsert', msg);
      this._emitSnapshot(state);
    }

    async updateMessage(msgId, patch) {
      const state = this._readState();
      if (!state.messages[msgId]) return;
      state.messages[msgId] = Object.assign({}, state.messages[msgId], patch);
      this._writeState(state);
      this._broadcast('msg_upsert', state.messages[msgId]);
      this._emitSnapshot(state);
    }

    async setReaction(msgId, seat, emoji) {
      const state = this._readState();
      if (!state.messages[msgId]) return;
      const reactions = Object.assign({}, state.messages[msgId].reactions || {});
      if (emoji) {
        reactions[seat] = emoji;
      } else {
        delete reactions[seat];
      }
      state.messages[msgId].reactions = reactions;
      this._writeState(state);
      this._broadcast('msg_reaction', { id: msgId, seat, emoji });
      this._emitSnapshot(state);
    }

    async clearChat() {
      const state = this._readState();
      state.messages = {};
      state.clearedAt = Date.now();
      this._writeState(state);
      this._broadcast('clear', null);
      this._emitSnapshot(state);
    }

    disconnect() {
      this.destroyed = true;
      if (this._heartbeatTimer) clearInterval(this._heartbeatTimer);
      try {
        const state = this._readState();
        state.presence[this.seat] = {
          online: false,
          typing: false,
          recording: false,
          lastSeen: Date.now()
        };
        this._writeState(state);
        this._broadcast('presence', state.presence[this.seat]);
      } catch (_) {}
      global.removeEventListener('storage', this._onStorage);
      global.removeEventListener('message', this._onWindowMsg);
      if (this.channel) {
        try {
          this.channel.close();
        } catch (_) {}
      }
    }
  }

  /* ========================================================================
     2. Free Cloud Transport (Firebase Realtime Database — Spark Free Plan)
     ======================================================================== */
  class FirebaseTransport {
    constructor({ roomId, seat, databaseInput, callbacks }) {
      this.mode = 'cloud';
      this.roomId = roomId;
      this.seat = seat;
      this.partnerSeat = seat === 'seat1' ? 'seat2' : 'seat1';
      this.databaseInput = databaseInput;
      this.cb = callbacks || {};
      this.app = null;
      this.db = null;
      this.refs = [];
      this.destroyed = false;
    }

    async connect(profile) {
      if (this.cb.onConnectionChange) this.cb.onConnectionChange('connecting', 'cloud');
      const config = parseFirebaseConfig(this.databaseInput);
      if (!config || !config.databaseURL) {
        throw new Error('Invalid Firebase Database URL.');
      }

      const fb = await ensureFirebaseSDK();
      const appName = 'whispr_' + this.roomId + '_' + this.seat + '_' + Date.now();
      this.app = fb.initializeApp(config, appName);
      this.db = this.app.database();

      const basePath = 'whispr_rooms/' + this.roomId;
      const metaRef = this.db.ref(basePath + '/meta');
      const presenceRef = this.db.ref(basePath + '/presence');
      const myPresenceRef = this.db.ref(basePath + '/presence/' + this.seat);
      const messagesRef = this.db.ref(basePath + '/messages');
      const connRef = this.db.ref('.info/connected');

      // Save my profile in seat slot
      await this.db.ref(basePath + '/meta/' + this.seat).set(
        Object.assign({}, profile, { updatedAt: fb.database.ServerValue.TIMESTAMP })
      );

      // Presence with native Firebase onDisconnect()
      const connCb = (snap) => {
        if (this.destroyed) return;
        const connected = snap.val() === true;
        if (connected) {
          myPresenceRef.onDisconnect().update({
            online: false,
            typing: false,
            recording: false,
            lastSeen: fb.database.ServerValue.TIMESTAMP
          });
          myPresenceRef.update({
            online: !document.hidden,
            typing: false,
            recording: false,
            lastSeen: fb.database.ServerValue.TIMESTAMP
          });
          if (this.cb.onConnectionChange) this.cb.onConnectionChange('connected', 'cloud');
        } else {
          if (this.cb.onConnectionChange) this.cb.onConnectionChange('reconnecting', 'cloud');
        }
      };
      connRef.on('value', connCb);
      this.refs.push([connRef, 'value', connCb]);

      const metaCb = (snap) => {
        if (!this.destroyed && this.cb.onMeta) this.cb.onMeta(snap.val() || {});
      };
      metaRef.on('value', metaCb);
      this.refs.push([metaRef, 'value', metaCb]);

      const presCb = (snap) => {
        if (!this.destroyed && this.cb.onPresence) this.cb.onPresence(snap.val() || {});
      };
      presenceRef.on('value', presCb);
      this.refs.push([presenceRef, 'value', presCb]);

      const msgCb = (snap) => {
        if (!this.destroyed && this.cb.onMessages) this.cb.onMessages(snap.val() || {});
      };
      messagesRef.limitToLast(250).on('value', msgCb);
      this.refs.push([messagesRef, 'value', msgCb]);

      this._basePath = basePath;
      this._fb = fb;
    }

    async setProfile(profile) {
      if (!this.db) return;
      await this.db.ref(this._basePath + '/meta/' + this.seat).update(
        Object.assign({}, profile, { updatedAt: this._fb.database.ServerValue.TIMESTAMP })
      );
    }

    async setPresence(patch) {
      if (!this.db) return;
      await this.db.ref(this._basePath + '/presence/' + this.seat).update(
        Object.assign({}, patch, { lastSeen: this._fb.database.ServerValue.TIMESTAMP })
      );
    }

    async sendMessage(msg) {
      if (!this.db) return;
      await this.db.ref(this._basePath + '/messages/' + msg.id).set(msg);
    }

    async updateMessage(msgId, patch) {
      if (!this.db) return;
      await this.db.ref(this._basePath + '/messages/' + msgId).update(patch);
    }

    async setReaction(msgId, seat, emoji) {
      if (!this.db) return;
      const ref = this.db.ref(this._basePath + '/messages/' + msgId + '/reactions/' + seat);
      if (emoji) {
        await ref.set(emoji);
      } else {
        await ref.remove();
      }
    }

    async clearChat() {
      if (!this.db) return;
      await this.db.ref(this._basePath + '/messages').remove();
    }

    disconnect() {
      this.destroyed = true;
      try {
        if (this.db && this._basePath) {
          this.db.ref(this._basePath + '/presence/' + this.seat).update({
            online: false,
            typing: false,
            recording: false,
            lastSeen: Date.now()
          });
        }
      } catch (_) {}
      for (const [ref, ev, fn] of this.refs) {
        try {
          ref.off(ev, fn);
        } catch (_) {}
      }
      this.refs = [];
      if (this.app) {
        this.app.delete().catch(() => {});
        this.app = null;
      }
    }
  }

  /* ========================================================================
     3. Zero-Setup Free Global Relay (Encrypted MQTT over WSS — No Account!)
        Uses public free WSS brokers with full AES-256-GCM E2EE + local history
     ======================================================================== */
  class FreeRelayTransport {
    constructor({ roomId, seat, crypto, callbacks }) {
      this.mode = 'free';
      this.roomId = roomId;
      this.seat = seat;
      this.partnerSeat = seat === 'seat1' ? 'seat2' : 'seat1';
      this.crypto = crypto;
      this.cb = callbacks || {};
      this.storageKey = 'whispr_relay_' + roomId + '_' + seat;
      this.baseTopic = 'whispr/e2ee/v1/' + roomId;
      this.memState = { meta: {}, presence: {}, messages: {} };
      this.client = null;
      this.destroyed = false;
      this._brokerIdx = 0;
      this._failoverTimer = null;
      this._heartbeatTimer = null;
      this._profile = null;
    }

    _readState() {
      try {
        const raw = localStorage.getItem(this.storageKey);
        if (raw) {
          const parsed = JSON.parse(raw);
          this.memState = {
            meta: Object.assign({}, this.memState.meta, parsed.meta || {}),
            presence: Object.assign({}, this.memState.presence, parsed.presence || {}),
            messages: Object.assign({}, this.memState.messages, parsed.messages || {}),
            clearedAt: parsed.clearedAt || this.memState.clearedAt
          };
          return this.memState;
        }
      } catch (_) {}
      return this.memState;
    }

    _writeState(state) {
      this.memState = state;
      try {
        localStorage.setItem(this.storageKey, JSON.stringify(state));
      } catch (_) {
        try {
          const copy = JSON.parse(JSON.stringify(state));
          const ids = Object.keys(copy.messages || {}).sort(
            (a, b) => (copy.messages[a].ts || 0) - (copy.messages[b].ts || 0)
          );
          while (ids.length > 15) {
            delete copy.messages[ids.shift()];
            try {
              localStorage.setItem(this.storageKey, JSON.stringify(copy));
              break;
            } catch (_) {}
          }
        } catch (_) {}
      }
    }

    _emitSnapshot(state) {
      if (this.destroyed) return;
      if (this.cb.onMeta) this.cb.onMeta(state.meta || {});
      if (this.cb.onPresence) this.cb.onPresence(state.presence || {});
      if (this.cb.onMessages) this.cb.onMessages(state.messages || {});
    }

    async _publishEncrypted(subTopic, obj, retain) {
      if (!this.client || !this.client.connected || this.destroyed) return;
      const cipher = await this.crypto.encrypt(obj);
      this.client.publish(this.baseTopic + '/' + subTopic, cipher, {
        qos: 1,
        retain: Boolean(retain)
      });
    }

    async _syncRetainedOutbox() {
      const state = this._readState();
      // Keep last 15 undelivered own messages in retained outbox so offline partner gets them on open
      const pending = Object.values(state.messages || {})
        .filter((m) => m && m.sender === this.seat && m.status === 'sent' && !m.deleted)
        .sort((a, b) => (a.ts || 0) - (b.ts || 0))
        .slice(-15);
      // Cap total size safely for retained packet
      const trimmed = [];
      let approxBytes = 0;
      for (let i = pending.length - 1; i >= 0; i--) {
        const len = (pending[i].payload || '').length + 120;
        if (approxBytes + len > 180000) break;
        approxBytes += len;
        trimmed.unshift(pending[i]);
      }
      await this._publishEncrypted('outbox/' + this.seat, { items: trimmed, ts: Date.now() }, true);
    }

    async _connectBroker(brokerUrl) {
      const mqttLib = await ensureMqttSDK();
      if (this.destroyed) return;

      const offlineWillCipher = await this.crypto.encrypt({
        online: false,
        typing: false,
        recording: false,
        lastSeen: Date.now()
      });

      const clientId = 'whispr_' + this.seat + '_' + Math.random().toString(16).slice(2, 10);
      const client = mqttLib.connect(brokerUrl, {
        clientId,
        clean: true,
        keepalive: 30,
        reconnectPeriod: 3000,
        connectTimeout: 8000,
        will: {
          topic: this.baseTopic + '/presence/' + this.seat,
          payload: offlineWillCipher,
          qos: 1,
          retain: true
        }
      });
      this.client = client;

      clearTimeout(this._failoverTimer);
      this._failoverTimer = setTimeout(() => {
        if (!this.destroyed && this.client === client && !client.connected && this._brokerIdx + 1 < FREE_RELAYS.length) {
          this._brokerIdx += 1;
          try { client.end(true); } catch (_) {}
          this._connectBroker(FREE_RELAYS[this._brokerIdx]);
        }
      }, 7000);

      client.on('connect', async () => {
        if (this.destroyed || this.client !== client) return;
        clearTimeout(this._failoverTimer);
        if (this.cb.onConnectionChange) this.cb.onConnectionChange('connected', 'free');

        const p = this.partnerSeat;
        client.subscribe([
          this.baseTopic + '/meta/' + p,
          this.baseTopic + '/presence/' + p,
          this.baseTopic + '/outbox/' + p,
          this.baseTopic + '/events/' + p
        ], { qos: 1 });

        const state = this._readState();
        await this._publishEncrypted('meta/' + this.seat, state.meta[this.seat] || this._profile, true);
        await this._publishEncrypted('presence/' + this.seat, {
          online: !document.hidden,
          typing: false,
          recording: false,
          lastSeen: Date.now()
        }, true);
        await this._syncRetainedOutbox();
        // Ask online partner for any recent messages we might be missing
        const knownIds = Object.keys(state.messages || {}).slice(-60);
        await this._publishEncrypted('events/' + this.seat, {
          type: 'sync_req',
          knownIds
        }, false);
      });

      client.on('reconnect', () => {
        if (!this.destroyed && this.client === client && this.cb.onConnectionChange) {
          this.cb.onConnectionChange('reconnecting', 'free');
        }
      });

      client.on('offline', () => {
        if (!this.destroyed && this.client === client && this.cb.onConnectionChange) {
          this.cb.onConnectionChange('reconnecting', 'free');
        }
      });

      client.on('message', async (topic, payloadBuf) => {
        if (this.destroyed || this.client !== client) return;
        const cipherStr = payloadBuf ? payloadBuf.toString() : '';
        if (!cipherStr) return;
        const data = await this.crypto.decrypt(cipherStr);
        if (!data || typeof data !== 'object') return;

        const state = this._readState();
        const rel = topic.slice(this.baseTopic.length + 1);

        if (rel === 'meta/' + this.partnerSeat) {
          state.meta[this.partnerSeat] = data;
          this._writeState(state);
          this._emitSnapshot(state);
        } else if (rel === 'presence/' + this.partnerSeat) {
          state.presence[this.partnerSeat] = data;
          this._writeState(state);
          this._emitSnapshot(state);
        } else if (rel === 'outbox/' + this.partnerSeat && Array.isArray(data.items)) {
          let changed = false;
          data.items.forEach((m) => {
            if (!m || !m.id) return;
            if (state.clearedAt && m.ts && m.ts <= state.clearedAt) return;
            const existing = state.messages[m.id];
            if (!existing) {
              state.messages[m.id] = m;
              changed = true;
            }
          });
          if (changed) {
            this._writeState(state);
            this._emitSnapshot(state);
          }
        } else if (rel === 'events/' + this.partnerSeat) {
          await this._handlePartnerEvent(data, state);
        }
      });
    }

    async _handlePartnerEvent(ev, state) {
      if (ev.type === 'msg_upsert' && ev.msg && ev.msg.id) {
        const prev = state.messages[ev.msg.id] || {};
        state.messages[ev.msg.id] = Object.assign({}, prev, ev.msg);
        this._writeState(state);
        this._emitSnapshot(state);
        if (ev.msg.sender === this.seat && (ev.msg.status === 'read' || ev.msg.status === 'delivered')) {
          this._syncRetainedOutbox().catch(() => {});
        }
      } else if (ev.type === 'msg_patch' && ev.id && ev.patch) {
        if (state.messages[ev.id]) {
          state.messages[ev.id] = Object.assign({}, state.messages[ev.id], ev.patch);
          this._writeState(state);
          this._emitSnapshot(state);
          if (state.messages[ev.id].sender === this.seat && (ev.patch.status === 'read' || ev.patch.status === 'delivered')) {
            this._syncRetainedOutbox().catch(() => {});
          }
        }
      } else if (ev.type === 'msg_reaction' && ev.id) {
        if (state.messages[ev.id]) {
          const reactions = Object.assign({}, state.messages[ev.id].reactions || {});
          if (ev.emoji) reactions[ev.seat] = ev.emoji;
          else delete reactions[ev.seat];
          state.messages[ev.id].reactions = reactions;
          this._writeState(state);
          this._emitSnapshot(state);
        }
      } else if (ev.type === 'clear') {
        state.messages = {};
        state.clearedAt = ev.ts || Date.now();
        this._writeState(state);
        this._emitSnapshot(state);
        this._syncRetainedOutbox().catch(() => {});
      } else if (ev.type === 'sync_req') {
        const known = new Set(Array.isArray(ev.knownIds) ? ev.knownIds : []);
        const missing = Object.values(state.messages || {})
          .filter((m) => m && m.id && !known.has(m.id))
          .sort((a, b) => (a.ts || 0) - (b.ts || 0))
          .slice(-25);
        if (missing.length > 0) {
          for (const m of missing) {
            await this._publishEncrypted('events/' + this.seat, { type: 'msg_upsert', msg: m }, false);
          }
        }
      }
    }

    async connect(profile) {
      this._profile = Object.assign({}, profile, { updatedAt: Date.now() });
      const state = this._readState();
      state.meta[this.seat] = this._profile;
      state.presence[this.seat] = {
        online: true,
        typing: false,
        recording: false,
        lastSeen: Date.now()
      };
      this._writeState(state);
      this._emitSnapshot(state);

      if (this.cb.onConnectionChange) this.cb.onConnectionChange('connecting', 'free');
      await this._connectBroker(FREE_RELAYS[0]);

      this._heartbeatTimer = setInterval(() => {
        if (this.destroyed || !this.client || !this.client.connected) return;
        if (!document.hidden) {
          this._publishEncrypted('presence/' + this.seat, {
            online: true,
            typing: Boolean((this.memState.presence[this.seat] || {}).typing),
            recording: Boolean((this.memState.presence[this.seat] || {}).recording),
            lastSeen: Date.now()
          }, true).catch(() => {});
        }
      }, 25000);
    }

    async setProfile(profile) {
      const state = this._readState();
      state.meta[this.seat] = Object.assign({}, state.meta[this.seat], profile, { updatedAt: Date.now() });
      this._writeState(state);
      this._emitSnapshot(state);
      await this._publishEncrypted('meta/' + this.seat, state.meta[this.seat], true);
    }

    async setPresence(patch) {
      const state = this._readState();
      state.presence[this.seat] = Object.assign(
        { online: true, typing: false, recording: false, lastSeen: Date.now() },
        state.presence[this.seat],
        patch,
        { lastSeen: Date.now() }
      );
      this._writeState(state);
      this._emitSnapshot(state);
      await this._publishEncrypted('presence/' + this.seat, state.presence[this.seat], true);
    }

    async sendMessage(msg) {
      const state = this._readState();
      state.messages[msg.id] = msg;
      this._writeState(state);
      this._emitSnapshot(state);
      await this._publishEncrypted('events/' + this.seat, { type: 'msg_upsert', msg }, false);
      await this._syncRetainedOutbox();
    }

    async updateMessage(msgId, patch) {
      const state = this._readState();
      if (!state.messages[msgId]) return;
      state.messages[msgId] = Object.assign({}, state.messages[msgId], patch);
      this._writeState(state);
      this._emitSnapshot(state);
      await this._publishEncrypted('events/' + this.seat, { type: 'msg_patch', id: msgId, patch }, false);
      if (state.messages[msgId].sender === this.seat) {
        await this._syncRetainedOutbox();
      }
    }

    async setReaction(msgId, seat, emoji) {
      const state = this._readState();
      if (!state.messages[msgId]) return;
      const reactions = Object.assign({}, state.messages[msgId].reactions || {});
      if (emoji) reactions[seat] = emoji;
      else delete reactions[seat];
      state.messages[msgId].reactions = reactions;
      this._writeState(state);
      this._emitSnapshot(state);
      await this._publishEncrypted('events/' + this.seat, { type: 'msg_reaction', id: msgId, seat, emoji }, false);
    }

    async clearChat() {
      const state = this._readState();
      const ts = Date.now();
      state.messages = {};
      state.clearedAt = ts;
      this._writeState(state);
      this._emitSnapshot(state);
      await this._publishEncrypted('events/' + this.seat, { type: 'clear', ts }, false);
      await this._syncRetainedOutbox();
    }

    disconnect() {
      this.destroyed = true;
      clearTimeout(this._failoverTimer);
      clearInterval(this._heartbeatTimer);
      if (this.client) {
        try {
          if (this.client.connected) {
            this.crypto.encrypt({
              online: false,
              typing: false,
              recording: false,
              lastSeen: Date.now()
            }).then((cipher) => {
              try {
                this.client.publish(this.baseTopic + '/presence/' + this.seat, cipher, { qos: 0, retain: true });
                this.client.end(true);
              } catch (_) {}
            }).catch(() => {});
          } else {
            this.client.end(true);
          }
        } catch (_) {}
        this.client = null;
      }
    }
  }

  global.WhisprTransport = {
    create(opts) {
      if (opts.mode === 'cloud' && opts.databaseInput) {
        return new FirebaseTransport(opts);
      }
      if (opts.mode === 'free') {
        return new FreeRelayTransport(opts);
      }
      return new LocalTransport(opts);
    },
    parseFirebaseConfig
  };
})(window);
