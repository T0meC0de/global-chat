const express = require('express');
const http = require('http');
const fs = require('fs');
const crypto = require('crypto');
const { Server } = require('socket.io');

const app = express();
const server = http.createServer(app);
const io = new Server(server, { maxHttpBufferSize: 1e4 });

app.disable('x-powered-by');
app.use(express.static('public'));

const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || '';
const DATA_FILE = process.env.DATA_FILE || '';
const MAX_RESERVED = 2000;

const history = [];
const users = new Map();
const mutedNames = new Set();
const bannedWords = new Set();
const reserved = new Map();
const adminTokens = new Set();

function hashToken(t) {
  return crypto.createHash('sha256').update(String(t)).digest('hex');
}

const MISSPELLINGS = ['admn', 'adnin', 'admim', 'admun', 'amdin', 'adimn', 'adnim', 'admian'];

function badName(name) {
  const leet = { '0': 'o', '1': 'i', '3': 'e', '4': 'a', '5': 's', '7': 't' };
  const plain = String(name).toLowerCase()
    .replace(/[013457]/g, c => leet[c])
    .replace(/l/g, 'i')
    .replace(/[^a-z]/g, '')
    .replace(/rn/g, 'm')
    .replace(/(.)\1+/g, '$1');
  if (plain.includes('admin') || MISSPELLINGS.some(w => plain.includes(w))) return true;
  return /system|mod/i.test(name);
}

function disp(u) {
  return u.admin ? u.name + ' (Admin)' : u.name;
}

function same(a, b) {
  const ha = crypto.createHash('sha256').update(String(a)).digest();
  const hb = crypto.createHash('sha256').update(String(b)).digest();
  return crypto.timingSafeEqual(ha, hb);
}

function load() {
  if (!DATA_FILE) return;
  try {
    const data = JSON.parse(fs.readFileSync(DATA_FILE, 'utf8'));
    (data.names || []).forEach(n => reserved.set(n.key, { name: n.name, hash: n.hash }));
    (data.admins || []).forEach(h => adminTokens.add(h));
  } catch (e) {}
}

function save() {
  if (!DATA_FILE) return;
  try {
    const data = {
      names: [...reserved.entries()].map(([key, v]) => ({ key, name: v.name, hash: v.hash })),
      admins: [...adminTokens]
    };
    fs.writeFileSync(DATA_FILE, JSON.stringify(data));
  } catch (e) {}
}

load();

function cleanText(text) {
  let out = text;
  for (const w of bannedWords) {
    const safe = w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    out = out.replace(new RegExp('(^|[^\\p{L}\\p{N}_])' + safe + '(?=$|[^\\p{L}\\p{N}_])', 'giu'), '$1***');
  }
  return out;
}

function sys(text) { io.emit('sys', text); }

function findSocketByName(name) {
  for (const [id, u] of users) {
    if (u.name.toLowerCase() === name.toLowerCase()) return id;
  }
  return null;
}

io.on('connection', (socket) => {
  let me = null;
  let lastMsg = 0;
  let adminTries = 0;

  socket.on('join', (name, token, cb) => {
    if (typeof cb !== 'function') return;
    if (me) return cb({ ok: false, error: 'Already joined.' });
    token = String(token || '');
    if (token.length < 16 || token.length > 128)
      return cb({ ok: false, error: 'Missing device key. Reload the page.' });
    const h = hashToken(token);

    name = String(name || '').trim();
    if (!/^[A-Za-z0-9_ -]{2,20}$/.test(name))
      return cb({ ok: false, error: 'Use 2-20 letters, numbers, spaces, _ or -' });
    if (badName(name))
      return cb({ ok: false, error: 'That name is not allowed.' });

    const key = name.toLowerCase();
    const owner = reserved.get(key);
    if (owner && owner.hash !== h)
      return cb({ ok: false, error: 'That name is reserved by someone else. Pick another.' });

    const online = findSocketByName(name);
    if (online) {
      const other = users.get(online);
      if (other.hash === h) {
        io.to(online).emit('replaced');
        io.sockets.sockets.get(online)?.disconnect(true);
      } else {
        return cb({ ok: false, error: 'Name already taken.' });
      }
    }

    if (!owner) {
      if (reserved.size >= MAX_RESERVED)
        return cb({ ok: false, error: 'The server is full of reserved names. Try again later.' });
      reserved.set(key, { name, hash: h });
      save();
    }

    const isAdmin = adminTokens.has(h);
    me = { name: owner ? owner.name : name, admin: isAdmin, hash: h };
    users.set(socket.id, me);
    cb({ ok: true, history, name: disp(me), admin: isAdmin });
    sys(`${disp(me)} joined`);
  });

  socket.on('release', (name, token, cb) => {
    const done = typeof cb === 'function' ? cb : () => {};
    token = String(token || '');
    if (token.length < 16 || token.length > 128) return done({ ok: false });
    const key = String(name || '').trim().toLowerCase();
    const owner = reserved.get(key);
    if (owner && owner.hash === hashToken(token)) {
      reserved.delete(key);
      save();
      return done({ ok: true });
    }
    done({ ok: false });
  });

  socket.on('msg', (text) => {
    if (!me) return;
    const now = Date.now();
    if (now - lastMsg < 700) return;
    lastMsg = now;
    text = String(text || '').trim().slice(0, 300);
    if (!text) return;

    if (text.startsWith('/')) {
      const [cmd, ...rest] = text.split(' ');
      const arg = rest.join(' ').trim();

      if (cmd === '/admin') {
        if (adminTries >= 5) return socket.emit('sys', 'Too many tries.');
        adminTries++;
        if (ADMIN_PASSWORD && same(arg, ADMIN_PASSWORD)) {
          me.admin = true;
          adminTokens.add(me.hash);
          save();
          socket.emit('admin-ok', disp(me));
          socket.emit('sys', 'You are now the admin on this device. Type /help');
        } else {
          socket.emit('sys', 'Wrong password.');
        }
        return;
      }

      if (cmd === '/help') {
        return socket.emit('sys', me.admin
          ? 'Admin commands: /kick <name>, /mute <name>, /unmute <name>, /clear, /say <message>, /banword <word>, /unbanword <word>, /words, /users, /names, /delname <name>, /revokeadmin | Only on your screen: /hide <word>, /unhide <word>, /hidden | Type the real name, word or message in place of the <...> part, without the < >.'
          : 'Just type to chat!');
      }

      if (!me.admin) return socket.emit('sys', 'Unknown command.');

      if (cmd === '/kick') {
        const id = findSocketByName(arg);
        if (!id || id === socket.id) return socket.emit('sys', 'User not found.');
        io.to(id).emit('kicked');
        io.sockets.sockets.get(id)?.disconnect(true);
        return sys(`${arg} was kicked`);
      }
      if (cmd === '/mute') { mutedNames.add(arg.toLowerCase()); return socket.emit('sys', `Muted ${arg}`); }
      if (cmd === '/unmute') { mutedNames.delete(arg.toLowerCase()); return socket.emit('sys', `Unmuted ${arg}`); }
      if (cmd === '/clear') { history.length = 0; return io.emit('clear'); }
      if (cmd === '/say') {
        if (!arg) return socket.emit('sys', 'Usage: /say <message>. Example: /say Server restarts at 5pm');
        return io.emit('announce', arg);
      }
      if (cmd === '/banword') { if (arg) bannedWords.add(arg.toLowerCase()); return socket.emit('sys', `Banned for everyone: ${arg}`); }
      if (cmd === '/unbanword') { bannedWords.delete(arg.toLowerCase()); return socket.emit('sys', `Unbanned: ${arg}`); }
      if (cmd === '/words') return socket.emit('sys', 'Banned words: ' + ([...bannedWords].join(', ') || 'none'));
      if (cmd === '/users') return socket.emit('sys', 'Online: ' + [...users.values()].map(u => disp(u)).join(', '));
      if (cmd === '/names') {
        const list = [...reserved.values()].map(v => v.name);
        return socket.emit('sys', `Reserved names (${list.length}): ` + (list.join(', ') || 'none'));
      }
      if (cmd === '/delname') {
        const key = arg.toLowerCase();
        if (!key || !reserved.has(key)) return socket.emit('sys', 'That name is not reserved.');
        reserved.delete(key);
        save();
        const id = findSocketByName(arg);
        if (id && id !== socket.id) {
          io.to(id).emit('kicked');
          io.sockets.sockets.get(id)?.disconnect(true);
        }
        return socket.emit('sys', `Deleted the name ${arg}. Anyone can use it now.`);
      }
      if (cmd === '/revokeadmin') {
        adminTokens.clear();
        save();
        for (const [id, u] of users) {
          if (u.admin) {
            io.to(id).emit('sys', 'Admin access was revoked on all devices. Reload and use /admin again.');
            io.sockets.sockets.get(id)?.disconnect(true);
          }
        }
        return;
      }
      return socket.emit('sys', 'Unknown command.');
    }

    if (!me.admin && mutedNames.has(me.name.toLowerCase()))
      return socket.emit('sys', 'You are muted.');

    const msg = { name: disp(me), text: cleanText(text), admin: me.admin, t: now };
    history.push(msg);
    if (history.length > 50) history.shift();
    io.emit('msg', msg);
  });

  socket.on('disconnect', () => {
    if (me) { users.delete(socket.id); sys(`${disp(me)} left`); }
  });
});

server.listen(process.env.PORT || 3000);
