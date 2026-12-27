/* send.js — signs a request to the Sheet. Used by the app and by the service worker, so both send alike.
   The key itself is never sent. */
'use strict';
const _bytes = s => new TextEncoder().encode(s), _toHex = b => Array.from(new Uint8Array(b)).map(v => v.toString(16).padStart(2, '0')).join('');
async function _hmac(key, msg) { const k = await crypto.subtle.importKey('raw', _bytes(key), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']); return _toHex(await crypto.subtle.sign('HMAC', k, _bytes(msg))); }
async function signed(key, body, ts) {
  const nonce = _toHex(crypto.getRandomValues(new Uint8Array(16))), payload = JSON.stringify(body);
  return JSON.stringify({ v: 2, kid: _toHex(await crypto.subtle.digest('SHA-256', _bytes(key))).slice(0, 12), ts, nonce, payload, sig: await _hmac(key, `v2:${ts}:${nonce}:${payload}`) });
}
