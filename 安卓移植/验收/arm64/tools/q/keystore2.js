(async () => {
  const P = window.Capacitor.Plugins.PagekinPlatform;
  const out = {};
  const sha256hex = async (str) => {
    const d = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(str));
    return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, '0')).join('');
  };
  const errInfo = (e) => ({ message: String((e && e.message) || e), code: e && e.code });
  const cipher = localStorage.getItem('__pk_arm64_cipher');
  out.hasStoredCipher = !!cipher;
  out.storedCipherLen = cipher ? cipher.length : 0;
  try {
    const mk = await P.getOrCreateMasterKey({});
    out.masterKey = { bytes: mk.bytes, created: mk.created, alias: mk.alias, sha256OfBase64: await sha256hex(mk.masterKeyBase64), base64Length: mk.masterKeyBase64.length };
  } catch (e) { out.masterKeyError = errInfo(e); }
  if (cipher) {
    try {
      const t0 = performance.now();
      const dec = await P.decrypt({ b64: cipher });
      out.decryptMs = +(performance.now() - t0).toFixed(2);
      out.decryptedSha256 = await sha256hex(dec.plain);
      out.decryptedChars = dec.plainChars;
      out.decryptedUtf8Bytes = new TextEncoder().encode(dec.plain).length;
      out.roundtripOk = out.decryptedSha256 === localStorage.getItem('__pk_arm64_plain_sha');
      out.plainHead = dec.plain.slice(0, 40);
    } catch (e) { out.decryptError = errInfo(e); }
  }
  try {
    const last = await P.getLastCipher({});
    out.lastCipher = { hasCipher: last.hasCipher, alias: last.alias, keyPresentInKeystore: last.keyPresentInKeystore, pid: last.pid, savedAt: last.savedAt, cipherMatches: last.cipher === cipher };
  } catch (e) { out.lastCipherError = errInfo(e); }
  return out;
})()
