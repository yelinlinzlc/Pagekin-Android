(async () => {
  const P = window.Capacitor.Plugins.PagekinPlatform;
  const out = {};
  const sha256hex = async (str) => {
    const d = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(str));
    return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, '0')).join('');
  };
  const errInfo = (e) => ({ message: String((e && e.message) || e), code: e && e.code, errorMessage: e && e.errorMessage });
  try {
    const mk = await P.getOrCreateMasterKey({});
    out.masterKey = {
      bytes: mk.bytes,
      created: mk.created,
      alias: mk.alias,
      // 只记录指纹，不落盘主密钥本身
      sha256OfBase64: await sha256hex(mk.masterKeyBase64),
      base64Length: mk.masterKeyBase64.length,
    };
  } catch (e) { out.masterKeyError = errInfo(e); }

  const plain = '书童 Pagekin arm64 真机 Keystore 复验：中文 + emoji 🖋️📖✨ + 生僻字 𠮷𠀀 + 引号"反斜杠\\ 制表\t 换行\n' + '长文本'.repeat(200) + ' · nonce-' + Date.now();
  out.plainChars = plain.length;
  out.plainUtf8Bytes = new TextEncoder().encode(plain).length;
  out.plainSha256 = await sha256hex(plain);
  try {
    const t0 = performance.now();
    const enc = await P.encrypt({ plain });
    out.encryptMs = +(performance.now() - t0).toFixed(2);
    out.enc = { alias: enc.alias, keyAlgorithm: enc.keyAlgorithm, ivLength: enc.ivLength, ciphertextLength: enc.ciphertextLength, tagLength: enc.tagLength, plainUtf8Bytes: enc.plainUtf8Bytes, plainChars: enc.plainChars, combinedBytes: enc.combinedBytes, cipherLength: enc.cipher.length };
    const enc2 = await P.encrypt({ plain });
    out.randomizedIv = enc2.cipher !== enc.cipher;
    const t1 = performance.now();
    const dec = await P.decrypt({ b64: enc.cipher });
    out.decryptMs = +(performance.now() - t1).toFixed(2);
    out.roundtripOk = dec.plain === plain;
    out.decryptedSha256 = await sha256hex(dec.plain);
    out.decryptedChars = dec.plainChars;
    // 篡改密文：改最后一个字符
    const tampered = enc.cipher.slice(0, -2) + (enc.cipher.slice(-2) === 'AA' ? 'BB' : 'AA');
    try { await P.decrypt({ b64: tampered }); out.tamper = { rejected: false }; } catch (e) { out.tamper = { rejected: true, ...errInfo(e) }; }
    try { await P.decrypt({ b64: '!!!not-base64!!!' }); out.invalidBase64 = { rejected: false }; } catch (e) { out.invalidBase64 = { rejected: true, ...errInfo(e) }; }
    try { await P.decrypt({ b64: 'AAAA' }); out.tooShort = { rejected: false }; } catch (e) { out.tooShort = { rejected: true, ...errInfo(e) }; }
    localStorage.setItem('__pk_arm64_cipher', enc.cipher);
    localStorage.setItem('__pk_arm64_plain_sha', out.plainSha256);
    localStorage.setItem('__pk_arm64_plain_len', String(plain.length));
    out.cipher = enc.cipher;
  } catch (e) { out.encryptError = errInfo(e); }

  try {
    const last = await P.getLastCipher({});
    out.lastCipher = { hasCipher: last.hasCipher, alias: last.alias, keyPresentInKeystore: last.keyPresentInKeystore, pid: last.pid, savedAt: last.savedAt, cipherMatches: last.cipher === out.cipher };
  } catch (e) { out.lastCipherError = errInfo(e); }

  try {
    const text = '宿主 safeStorage 往返测试 🖋️ ' + '书童'.repeat(50);
    const k = await window.aiNovelAPI.invoke('host:keystore-roundtrip', text);
    out.hostKeystoreRoundtrip = k;
  } catch (e) { out.hostKeystoreRoundtripError = errInfo(e); }
  return out;
})()
