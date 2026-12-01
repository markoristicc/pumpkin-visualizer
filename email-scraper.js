// Built-in zero-dependency IMAP over TLS scraper for Visualizer 8 ("NIC VISUALIZER").
// Polls INBOX for emails whose subject contains "NIC VISUALIZER", extracts attached/inline
// images (1 character per image), and stores state on disk so characters persist across modes/restarts.
const tls = require('tls');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

function decodeMimeWords(str) {
  if (!str) return '';
  return str.replace(/=\?([^?]+)\?([bBqQ])\?([^?]*)\?=/g, (_, charset, enc, text) => {
    try {
      if (enc.toUpperCase() === 'B') return Buffer.from(text, 'base64').toString('utf8');
      const qp = text.replace(/_/g, ' ').replace(/=([0-9A-Fa-f]{2})/g, (__, h) => String.fromCharCode(parseInt(h, 16)));
      return Buffer.from(qp, 'binary').toString('utf8');
    } catch { return text; }
  });
}

function decodeQuotedPrintable(str) {
  const cleaned = str.replace(/=\r?\n/g, '');
  const bytes = [];
  for (let i = 0; i < cleaned.length; i++) {
    if (cleaned[i] === '=' && /^[0-9A-Fa-f]{2}$/.test(cleaned.slice(i + 1, i + 3))) {
      bytes.push(parseInt(cleaned.slice(i + 1, i + 3), 16));
      i += 2;
    } else {
      bytes.push(cleaned.charCodeAt(i) & 0xff);
    }
  }
  return Buffer.from(bytes);
}

function parseHeaders(headerStr) {
  const unfolded = headerStr.replace(/\r?\n[ \t]+/g, ' ');
  const headers = {};
  for (const line of unfolded.split(/\r?\n/)) {
    const idx = line.indexOf(':');
    if (idx > 0) headers[line.slice(0, idx).trim().toLowerCase()] = line.slice(idx + 1).trim();
  }
  return headers;
}

function extractImagesFromMime(rawBuf, out = []) {
  const rawStr = rawBuf.toString('latin1');
  const sepMatch = rawStr.match(/\r?\n\r?\n/);
  if (!sepMatch) return out;
  const headerPart = rawStr.slice(0, sepMatch.index);
  const bodyOffset = sepMatch.index + sepMatch[0].length;
  const bodyBuf = rawBuf.slice(bodyOffset);
  const headers = parseHeaders(headerPart);
  const ct = headers['content-type'] || 'text/plain';
  const ctLower = ct.toLowerCase();

  if (ctLower.startsWith('multipart/')) {
    const bMatch = ct.match(/boundary=(?:"([^"]+)"|([^;\s]+))/i);
    if (!bMatch) return out;
    const boundary = '--' + (bMatch[1] || bMatch[2]);
    const bodyLatin = bodyBuf.toString('latin1');
    const parts = bodyLatin.split(boundary);
    for (let i = 1; i < parts.length; i++) {
      let p = parts[i];
      if (p.startsWith('--')) break; // closing boundary
      p = p.replace(/^\r?\n/, '').replace(/\r?\n$/, '');
      if (p.length > 0) extractImagesFromMime(Buffer.from(p, 'latin1'), out);
    }
  } else if (ctLower.startsWith('image/')) {
    const sub = ctLower.split(';')[0].split('/')[1]?.trim() || 'png';
    const extMap = { jpeg: '.jpg', jpg: '.jpg', png: '.png', gif: '.gif', webp: '.webp', bmp: '.bmp' };
    const ext = extMap[sub] || '.png';
    const cte = (headers['content-transfer-encoding'] || '').toLowerCase();
    let imgBuf;
    if (cte.includes('base64')) {
      imgBuf = Buffer.from(bodyBuf.toString('latin1').replace(/\s+/g, ''), 'base64');
    } else if (cte.includes('quoted-printable')) {
      imgBuf = decodeQuotedPrintable(bodyBuf.toString('latin1'));
    } else {
      imgBuf = bodyBuf;
    }
    if (imgBuf && imgBuf.length > 128) out.push({ buf: imgBuf, ext });
  }
  return out;
}

function imapQuote(s) {
  return '"' + String(s || '').replace(/\\/g, '\\\\').replace(/"/g, '\\"') + '"';
}

function fetchImapSubjectImages({ host, port = 993, user, pass, subject = 'NIC VISUALIZER', seenUids = new Set() }) {
  return new Promise((resolve, reject) => {
    const socket = tls.connect({ host, port, servername: host, rejectUnauthorized: true });
    let buf = Buffer.alloc(0);
    let waiter = null;
    let closed = false;
    const timer = setTimeout(() => {
      if (!closed) { closed = true; socket.destroy(); reject(new Error('IMAP timeout')); }
    }, 20000);

    const checkBuf = () => {
      if (!waiter) return;
      const s = buf.toString('latin1');
      if (waiter.greeting) {
        const idx = s.indexOf('\r\n');
        if (idx !== -1) {
          const line = s.slice(0, idx);
          buf = buf.slice(idx + 2);
          const w = waiter; waiter = null;
          w.resolve(Buffer.from(line, 'latin1'));
        }
        return;
      }
      const re = new RegExp(`(?:^|\\r\\n)${waiter.tag} (OK|NO|BAD) [^\\r\\n]*\\r\\n`);
      const m = re.exec(s);
      if (m) {
        const endIdx = m.index + m[0].length;
        const chunk = buf.slice(0, endIdx);
        buf = buf.slice(endIdx);
        const status = m[1];
        const w = waiter; waiter = null;
        if (status === 'OK') w.resolve(chunk);
        else w.reject(new Error(`IMAP ${w.tag} ${status}`));
      }
    };

    socket.on('data', d => { buf = Buffer.concat([buf, d]); checkBuf(); });
    socket.on('error', err => { clearTimeout(timer); closed = true; if (waiter) waiter.reject(err); else reject(err); });
    socket.on('close', () => { clearTimeout(timer); closed = true; if (waiter) waiter.reject(new Error('Connection closed')); });

    const waitGreeting = () => new Promise((res, rej) => { waiter = { greeting: true, resolve: res, reject: rej }; checkBuf(); });
    let seq = 1;
    const sendCmd = (cmd) => new Promise((res, rej) => {
      const tag = 'A' + (seq++);
      waiter = { tag, resolve: res, reject: rej };
      socket.write(`${tag} ${cmd}\r\n`);
      checkBuf();
    });

    (async () => {
      try {
        await waitGreeting();
        await sendCmd(`LOGIN ${imapQuote(user)} ${imapQuote(pass)}`);
        await sendCmd('SELECT INBOX');
        const searchRes = (await sendCmd(`UID SEARCH SUBJECT ${imapQuote(subject)}`)).toString('latin1');
        const uids = [];
        for (const line of searchRes.split(/\r?\n/)) {
          if (line.startsWith('* SEARCH')) {
            for (const tok of line.slice(8).trim().split(/\s+/)) {
              if (/^\d+$/.test(tok) && !seenUids.has(tok)) uids.push(tok);
            }
          }
        }
        const results = [];
        for (const uid of uids.slice(-25)) {
          const fetchBuf = await sendCmd(`UID FETCH ${uid} (BODY.PEEK[])`);
          const fetchStr = fetchBuf.toString('latin1');
          const litMatch = fetchStr.match(/\{(\d+)\}\r\n/);
          if (!litMatch) continue;
          const byteLen = parseInt(litMatch[1], 10);
          const start = litMatch.index + litMatch[0].length;
          const msgBuf = fetchBuf.slice(start, start + byteLen);
          // Verify decoded Subject contains NIC VISUALIZER (case-insensitive)
          const hEnd = msgBuf.toString('latin1').indexOf('\r\n\r\n');
          const hdrs = hEnd > 0 ? parseHeaders(msgBuf.slice(0, hEnd).toString('latin1')) : {};
          const subj = decodeMimeWords(hdrs['subject'] || '');
          if (!subj.toLowerCase().includes(subject.toLowerCase())) continue;
          const from = decodeMimeWords(hdrs['from'] || '');
          const imgs = extractImagesFromMime(msgBuf);
          results.push({ uid, from, subj, imgs });
        }
        try { await sendCmd('LOGOUT'); } catch {}
        clearTimeout(timer);
        socket.end();
        resolve(results);
      } catch (err) {
        clearTimeout(timer);
        try { socket.destroy(); } catch {}
        reject(err);
      }
    })();
  });
}

function createPartyScraper({ inboxDir, stateFile, configFile }) {
  if (!fs.existsSync(inboxDir)) fs.mkdirSync(inboxDir, { recursive: true });

  const loadJson = (p, fallback) => {
    try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch { return fallback; }
  };
  const saveJson = (p, obj) => {
    try {
      fs.mkdirSync(path.dirname(p), { recursive: true });
      fs.writeFileSync(p, JSON.stringify(obj, null, 2));
    } catch (e) { console.error('party save error:', e); }
  };

  // State: members = [{ id, file, from, ts }], seenUids = [...], ignoredFiles = [...]
  const state = Object.assign({ members: [], seenUids: [], ignoredFiles: [] }, loadJson(stateFile, {}));
  // Drop any member whose file no longer exists on disk
  state.members = state.members.filter(m => fs.existsSync(path.join(inboxDir, m.file)));

  const getConfig = () => {
    const saved = loadJson(configFile, {});
    return {
      host: saved.host || process.env.IMAP_HOST || 'imap.gmail.com',
      port: Number(saved.port || process.env.IMAP_PORT || 993),
      user: saved.user || process.env.IMAP_USER || '',
      pass: saved.pass || process.env.IMAP_PASS || '',
    };
  };

  let status = 'idle';
  let lastError = '';
  let polling = false;

  const syncLocalDroppedFiles = () => {
    const exts = new Set(['.png', '.jpg', '.jpeg', '.webp', '.gif', '.bmp']);
    const knownFiles = new Set(state.members.map(m => m.file));
    const ignored = new Set(state.ignoredFiles || []);
    let changed = false;
    for (const f of fs.readdirSync(inboxDir).sort()) {
      if (f.startsWith('.') || !exts.has(path.extname(f).toLowerCase())) continue;
      if (knownFiles.has(f) || ignored.has(f)) continue;
      const id = 'local_' + crypto.createHash('md5').update(f).digest('hex').slice(0, 10);
      state.members.push({ id, file: f, from: 'local', ts: Date.now() });
      changed = true;
    }
    if (changed) saveJson(stateFile, state);
  };

  const pollOnce = async () => {
    syncLocalDroppedFiles();
    const cfg = getConfig();
    if (!cfg.user || !cfg.pass) {
      status = 'awaiting email credentials';
      return;
    }
    if (polling) return;
    polling = true;
    try {
      const seenSet = new Set(state.seenUids.map(String));
      const emails = await fetchImapSubjectImages({
        host: cfg.host, port: cfg.port, user: cfg.user, pass: cfg.pass,
        subject: 'NIC VISUALIZER', seenUids: seenSet,
      });
      let changed = false;
      for (const em of emails) {
        state.seenUids.push(String(em.uid));
        em.imgs.forEach((im, idx) => {
          const id = `uid_${em.uid}_${idx}`;
          const file = `${id}${im.ext}`;
          fs.writeFileSync(path.join(inboxDir, file), im.buf);
          state.members.push({ id, file, from: em.from || '', ts: Date.now() });
        });
        changed = true;
      }
      if (changed) saveJson(stateFile, state);
      status = 'connected · watching INBOX';
      lastError = '';
    } catch (e) {
      status = 'IMAP error';
      lastError = e.message || String(e);
    } finally {
      polling = false;
    }
  };

  const timer = setInterval(pollOnce, 7000);
  setTimeout(pollOnce, 800);

  return {
    getState: () => {
      syncLocalDroppedFiles();
      const cfg = getConfig();
      return {
        members: state.members.map(m => ({ id: m.id, url: 'assets/party-inbox/' + encodeURIComponent(m.file), from: m.from })),
        status,
        lastError,
        configured: !!(cfg.user && cfg.pass),
        host: cfg.host,
        user: cfg.user,
      };
    },
    saveConfig: (cfg) => {
      const cur = loadJson(configFile, {});
      const next = {
        host: (cfg.host ?? cur.host ?? 'imap.gmail.com').trim(),
        port: Number(cfg.port || cur.port || 993),
        user: (cfg.user ?? cur.user ?? '').trim(),
        pass: cfg.pass !== undefined && cfg.pass !== '' ? cfg.pass : (cur.pass || ''),
      };
      saveJson(configFile, next);
      pollOnce();
      return { ok: true };
    },
    popLast: () => {
      const last = state.members.pop();
      if (last) {
        state.ignoredFiles = state.ignoredFiles || [];
        state.ignoredFiles.push(last.file);
        try { fs.unlinkSync(path.join(inboxDir, last.file)); } catch {}
        saveJson(stateFile, state);
      }
      return { removed: last ? last.id : null, count: state.members.length };
    },
    wipeAll: () => {
      state.ignoredFiles = state.ignoredFiles || [];
      for (const m of state.members) {
        state.ignoredFiles.push(m.file);
        try { fs.unlinkSync(path.join(inboxDir, m.file)); } catch {}
      }
      state.members = [];
      saveJson(stateFile, state);
      return { count: 0 };
    },
    stop: () => clearInterval(timer),
  };
}

module.exports = { createPartyScraper };
