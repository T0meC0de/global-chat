const express = require('express');
const http = require('http');
const crypto = require('crypto');
const { Server } = require('socket.io');

const app = express();
const server = http.createServer(app);
const io = new Server(server, { maxHttpBufferSize: 1e4 });

app.disable('x-powered-by');
app.use(express.static('public'));

const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || '';
const history = [];            // last 50 messages, memory only
const users = new Map();       // socket.id -> { name, admin }
const mutedNames = new Set();  // lowercase names
const bannedWords = new Set(); // words blocked for everyone

function same(a, b) {
  const ha = crypto.createHash('sha256').update(String(a)).digest();
  const hb = crypto.createHash('sha256').update(String(b)).digest();
  return crypto.timingSafeEqual(ha, hb);
}

function cleanText(text) {
  let out = text;
  for (const w of bannedWords) {
    const safe = w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    out = out.replace(new RegExp(safe, 'gi'), '***');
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

  socket.on('join', (name, cb) => {
    if (typeof cb !== 'function') return;
    name = String(name || '').trim();
    if (!/^[A-Za-z0-9_ -]{2,20}$/.test(name))
      return cb({ ok: false, error: 'Use 2-20 letters, numbers, spaces, _ or -' });
    if (/admin|system|mod/i.test(name))
      return cb({ ok: false, error: 'That name is not allowed.' });
    if ([...users.values()].some(u => u.name.toLowerCase() === name.toLowerCase()))
      return cb({ ok: false, error: 'Name already taken.' });
    me = { name, admin: false };
    users.set(socket.id, me);
    cb({ ok: true, history });
    sys(`${me.name} joined`);
  });

  socket.on('msg', (text) => {
    if (!me) return;
    const now = Date.now();
    if (now - lastMsg < 700) return;
    lastMsg = now;
    text = String(text || '').trim().slice(0, 300);
    if (!text) return;

    // ---------- COMMANDS ----------
    if (text.startsWith('/')) {
      const [cmd, ...rest] = text.split(' ');
      const arg = rest.join(' ').trim();

      if (cmd === '/admin') {
        if (adminTries >= 5) return socket.emit('sys', 'Too many tries.');
        adminTries++;
        if (ADMIN_PASSWORD && same(arg, ADMIN_PASSWORD)) {
          me.admin = true;
          me.name = 'Admin';
          socket.emit('admin-ok');
          socket.emit('sys', 'You are now the admin. Type /help');
        } else {
          socket.emit('sys', 'Wrong password.');
        }
        return;
      }

      if (cmd === '/help') {
        return socket.emit('sys', me.admin
          ? 'Admin: /kick name, /mute name, /unmute name, /clear, /say text, /banword word, /unbanword word, /words, /users | Only you: /hide word, /unhide word, /hidden'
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
      if (cmd === '/say') return io.emit('announce', arg);
      if (cmd === '/banword') { if (arg) bannedWords.add(arg.toLowerCase()); return socket.emit('sys', `Banned for everyone: ${arg}`); }
      if (cmd === '/unbanword') { bannedWords.delete(arg.toLowerCase()); return socket.emit('sys', `Unbanned: ${arg}`); }
      if (cmd === '/words') return socket.emit('sys', 'Banned words: ' + ([...bannedWords].join(', ') || 'none'));
      if (cmd === '/users') return socket.emit('sys', 'Online: ' + [...users.values()].map(u => u.name).join(', '));
      return socket.emit('sys', 'Unknown command.');
    }

    // ---------- NORMAL MESSAGE ----------
    if (mutedNames.has(me.name.toLowerCase()))
      return socket.emit('sys', 'You are muted.');

    const msg = { name: me.name, text: cleanText(text), admin: me.admin, t: now };
    history.push(msg);
    if (history.length > 50) history.shift();
    io.emit('msg', msg);
  });

  socket.on('disconnect', () => {
    if (me) { users.delete(socket.id); sys(`${me.name} left`); }
  });
});

server.listen(process.env.PORT || 3000);
