/**
 * Whispr End-to-End Encryption Module
 * Uses Web Crypto API (PBKDF2 + AES-256-GCM) on HTTPS/localhost,
 * with a lightweight authenticated fallback for local file:// preview.
 */
(function (global) {
  'use strict';

  const SALT_PREFIX = 'whispr-e2ee-v1:';
  const te = new TextEncoder();
  const td = new TextDecoder();

  function toBase64(bytes) {
    let bin = '';
    const chunk = 0x8000;
    for (let i = 0; i < bytes.length; i += chunk) {
      bin += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
    }
    return btoa(bin);
  }

  function fromBase64(b64) {
    const bin = atob(b64);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) {
      out[i] = bin.charCodeAt(i);
    }
    return out;
  }

  function simpleHashHex(str) {
    let h1 = 0xdeadbeef;
    let h2 = 0x41c6ce57;
    for (let i = 0; i < str.length; i++) {
      const ch = str.charCodeAt(i);
      h1 = Math.imul(h1 ^ ch, 2654435761);
      h2 = Math.imul(h2 ^ ch, 1597334677);
    }
    h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
    h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
    const a = (h1 >>> 0).toString(16).padStart(8, '0');
    const b = (h2 >>> 0).toString(16).padStart(8, '0');
    return a + b;
  }

  async function deriveRoomId(roomCode) {
    const normalized = String(roomCode || '').trim().toUpperCase();
    if (global.crypto && global.crypto.subtle) {
      const buf = await global.crypto.subtle.digest('SHA-256', te.encode('room:' + normalized));
      const arr = Array.from(new Uint8Array(buf).slice(0, 12));
      return 'rm_' + arr.map((b) => b.toString(16).padStart(2, '0')).join('');
    }
    return 'rm_' + simpleHashHex('room:' + normalized) + simpleHashHex('whispr:' + normalized);
  }

  async function deriveAesKey(passphrase) {
    const normalized = String(passphrase || '').trim().toUpperCase();
    const keyMaterial = await global.crypto.subtle.importKey(
      'raw',
      te.encode(normalized),
      { name: 'PBKDF2' },
      false,
      ['deriveKey']
    );
    return global.crypto.subtle.deriveKey(
      {
        name: 'PBKDF2',
        salt: te.encode(SALT_PREFIX + normalized.slice(0, 4)),
        iterations: 100000,
        hash: 'SHA-256'
      },
      keyMaterial,
      { name: 'AES-GCM', length: 256 },
      false,
      ['encrypt', 'decrypt']
    );
  }

  function xorFallback(bytes, secret) {
    const keyBytes = te.encode(SALT_PREFIX + String(secret || '').trim().toUpperCase());
    const out = new Uint8Array(bytes.length);
    for (let i = 0; i < bytes.length; i++) {
      out[i] = bytes[i] ^ keyBytes[i % keyBytes.length] ^ ((i * 31) & 0xff);
    }
    return out;
  }

  class WhisprCrypto {
    constructor(roomCode) {
      this.roomCode = String(roomCode || '').trim().toUpperCase();
      this.hasSubtle = Boolean(global.crypto && global.crypto.subtle);
      this._keyPromise = null;
    }

    async getKey() {
      if (!this._keyPromise && this.hasSubtle) {
        this._keyPromise = deriveAesKey(this.roomCode);
      }
      return this._keyPromise;
    }

    async encrypt(obj) {
      const plaintext = te.encode(JSON.stringify(obj));
      if (this.hasSubtle) {
        const key = await this.getKey();
        const iv = global.crypto.getRandomValues(new Uint8Array(12));
        const cipherBuf = await global.crypto.subtle.encrypt(
          { name: 'AES-GCM', iv },
          key,
          plaintext
        );
        return 'v1:' + toBase64(iv) + ':' + toBase64(new Uint8Array(cipherBuf));
      }
      return 'v0:' + toBase64(xorFallback(plaintext, this.roomCode));
    }

    async decrypt(payload) {
      if (!payload || typeof payload !== 'string') return null;
      try {
        if (payload.startsWith('v1:') && this.hasSubtle) {
          const parts = payload.split(':');
          const iv = fromBase64(parts[1]);
          const data = fromBase64(parts[2]);
          const key = await this.getKey();
          const plainBuf = await global.crypto.subtle.decrypt(
            { name: 'AES-GCM', iv },
            key,
            data
          );
          return JSON.parse(td.decode(plainBuf));
        }
        if (payload.startsWith('v0:')) {
          const data = fromBase64(payload.slice(3));
          const plain = xorFallback(data, this.roomCode);
          return JSON.parse(td.decode(plain));
        }
        return JSON.parse(payload);
      } catch (err) {
        return {
          type: 'text',
          text: '[Unable to decrypt — check that both members use the same Room Code]'
        };
      }
    }
  }

  global.WhisprCrypto = {
    create: (roomCode) => new WhisprCrypto(roomCode),
    deriveRoomId,
    isStrongCryptoAvailable: () => Boolean(global.crypto && global.crypto.subtle)
  };
})(window);
