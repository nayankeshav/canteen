/**
 * Canteen Demand Server  v2
 * Run: node server.js
 * Zero external dependencies.
 */
const http = require('http');
const fs   = require('fs');
const path = require('path');
const os   = require('os');

const PORT   = process.env.PORT       || 3000;
const SECRET = process.env.STAFF_CODE || 'canteen';
const DB     = path.join(__dirname, 'data', 'db.json');
const PUBLIC = path.join(__dirname, 'public');

const MIME = {
  '.html': 'text/html', '.css': 'text/css',
  '.js':   'application/javascript', '.json': 'application/json'
};

/* ── DB ── */
function readDB()    { return JSON.parse(fs.readFileSync(DB, 'utf8')); }
function writeDB(db) { fs.writeFileSync(DB, JSON.stringify(db, null, 2)); }

/* ── Helpers ── */
function readBody(req) {
  return new Promise((resolve, reject) => {
    let body = '';
    req.on('data', c => body += c);
    req.on('end',  () => { try { resolve(body ? JSON.parse(body) : {}); } catch { reject(new Error('Bad JSON')); } });
    req.on('error', reject);
  });
}

function json(res, status, data) {
  res.writeHead(status, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(data));
}

function serveStatic(res, fp) {
  try {
    res.writeHead(200, { 'Content-Type': MIME[path.extname(fp)] || 'text/plain' });
    res.end(fs.readFileSync(fp));
  } catch { res.writeHead(404); res.end('Not found'); }
}

function orderId() {
  return 'ORD-' + Math.random().toString(36).slice(2, 8).toUpperCase();
}
function txnId() {
  return 'TXN' + Date.now().toString().slice(-8) + Math.random().toString(36).slice(2, 5).toUpperCase();
}

/* ── Server ── */
const server = http.createServer(async (req, res) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET,POST,PATCH,DELETE,OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  if (req.method === 'OPTIONS') { res.writeHead(204); return res.end(); }

  const url    = new URL(req.url, `http://${req.headers.host}`);
  const route  = url.pathname;
  const method = req.method;

  /* GET /api/menu */
  if (route === '/api/menu' && method === 'GET') {
    const db      = readDB();
    const uid     = url.searchParams.get('uid') || '';
    const myVotes = db.users[uid] || [];
    const myOrders = db.orders.filter(o => o.uid === uid).map(o => o.itemId);
    return json(res, 200, { menu: db.menu, votes: db.votes, myVotes, myOrders });
  }

  /* POST /api/vote  (interest only, no payment) */
  if (route === '/api/vote' && method === 'POST') {
    const { uid, itemId } = await readBody(req);
    if (!uid || !itemId) return json(res, 400, { error: 'Missing fields' });
    const db   = readDB();
    const item = db.menu.find(i => i.id === itemId);
    if (!item || !item.active) return json(res, 400, { error: 'Item unavailable' });
    if (!db.users[uid]) db.users[uid] = [];
    if (db.users[uid].includes(itemId)) return json(res, 409, { error: 'Already voted' });
    db.users[uid].push(itemId);
    db.votes[itemId] = (db.votes[itemId] || 0) + 1;
    writeDB(db);
    return json(res, 200, { ok: true, count: db.votes[itemId] });
  }

  /* DELETE /api/vote */
  if (route === '/api/vote' && method === 'DELETE') {
    const { uid, itemId } = await readBody(req);
    if (!uid || !itemId) return json(res, 400, { error: 'Missing fields' });
    const db = readDB();
    if (!db.users[uid]?.includes(itemId)) return json(res, 400, { error: 'No vote' });
    db.users[uid] = db.users[uid].filter(id => id !== itemId);
    db.votes[itemId] = Math.max(0, (db.votes[itemId] || 1) - 1);
    writeDB(db);
    return json(res, 200, { ok: true, count: db.votes[itemId] });
  }

  /* POST /api/order  (simulated payment + vote) */
  if (route === '/api/order' && method === 'POST') {
    const { uid, userName, itemId, method: payMethod, payDetail } = await readBody(req);
    if (!uid || !itemId || !userName) return json(res, 400, { error: 'Missing fields' });

    const db   = readDB();
    const item = db.menu.find(i => i.id === itemId);
    if (!item || !item.active) return json(res, 400, { error: 'Item unavailable' });

    const alreadyOrdered = db.orders.some(o => o.uid === uid && o.itemId === itemId);
    if (alreadyOrdered) return json(res, 409, { error: 'Already ordered this item' });

    /* Register vote if not already done */
    if (!db.users[uid]) db.users[uid] = [];
    if (!db.users[uid].includes(itemId)) {
      db.users[uid].push(itemId);
      db.votes[itemId] = (db.votes[itemId] || 0) + 1;
    }

    const order = {
      orderId:   orderId(),
      txnId:     txnId(),
      uid,
      userName,
      itemId,
      itemName:  item.name,
      emoji:     item.emoji,
      price:     item.price || 0,
      payMethod: payMethod || 'UPI',
      payDetail: payDetail || '',
      status:    'paid',
      timestamp: new Date().toISOString()
    };

    db.orders.push(order);
    writeDB(db);
    return json(res, 200, { ok: true, order });
  }

  /* GET /api/orders  (staff) */
  if (route === '/api/orders' && method === 'GET') {
    const code = url.searchParams.get('code');
    if (code !== SECRET) return json(res, 401, { error: 'Wrong passcode' });
    const db = readDB();
    return json(res, 200, { orders: [...db.orders].reverse() });
  }

  /* POST /api/menu  (staff add item) */
  if (route === '/api/menu' && method === 'POST') {
    const { code, name, emoji, price } = await readBody(req);
    if (code !== SECRET) return json(res, 401, { error: 'Wrong passcode' });
    if (!name)           return json(res, 400, { error: 'Name required' });
    const db = readDB();
    const id = name.toLowerCase().replace(/\s+/g, '-').replace(/[^a-z0-9-]/g, '') + '-' + Date.now();
    db.menu.push({ id, name, emoji: emoji || '🍽️', active: true, price: Number(price) || 0 });
    writeDB(db);
    return json(res, 200, { ok: true, id });
  }

  /* PATCH /api/menu/:id  (staff toggle/edit) */
  if (route.startsWith('/api/menu/') && method === 'PATCH') {
    const id = route.slice('/api/menu/'.length);
    const body = await readBody(req);
    if (body.code !== SECRET) return json(res, 401, { error: 'Wrong passcode' });
    const db   = readDB();
    const item = db.menu.find(i => i.id === id);
    if (!item) return json(res, 404, { error: 'Not found' });
    if (body.active  !== undefined) item.active = body.active;
    if (body.price   !== undefined) item.price  = Number(body.price);
    writeDB(db);
    return json(res, 200, { ok: true });
  }

  /* DELETE /api/menu/:id  (staff) */
  if (route.startsWith('/api/menu/') && method === 'DELETE') {
    const id = route.slice('/api/menu/'.length);
    const { code } = await readBody(req);
    if (code !== SECRET) return json(res, 401, { error: 'Wrong passcode' });
    const db  = readDB();
    const idx = db.menu.findIndex(i => i.id === id);
    if (idx === -1) return json(res, 404, { error: 'Not found' });
    const [removed] = db.menu.splice(idx, 1);
    delete db.votes[removed.id];
    Object.values(db.users).forEach(arr => { const i = arr.indexOf(removed.id); if (i !== -1) arr.splice(i, 1); });
    writeDB(db);
    return json(res, 200, { ok: true });
  }

  /* POST /api/reset  (staff) */
  if (route === '/api/reset' && method === 'POST') {
    const { code } = await readBody(req);
    if (code !== SECRET) return json(res, 401, { error: 'Wrong passcode' });
    const db = readDB();
    db.votes = {}; db.users = {}; db.orders = [];
    writeDB(db);
    return json(res, 200, { ok: true });
  }

  /* Static files */
  if (route === '/' || route === '') return serveStatic(res, path.join(PUBLIC, 'index.html'));
  const fp = path.join(PUBLIC, route);
  if (fs.existsSync(fp) && fs.statSync(fp).isFile()) return serveStatic(res, fp);

  res.writeHead(404); res.end('Not found');
});

server.listen(PORT, '0.0.0.0', () => {
  const ifaces = os.networkInterfaces();
  let localIP  = 'your-ip';
  Object.values(ifaces).flat().forEach(i => { if (i.family === 'IPv4' && !i.internal) localIP = i.address; });
  console.log('\n  🍛  Canteen server v2\n');
  console.log(`  Local   →  http://localhost:${PORT}`);
  console.log(`  Network →  http://${localIP}:${PORT}   ← share with students\n`);
  console.log(`  Staff passcode : ${SECRET}`);
  console.log(`  Database file  : ${DB}`);
  console.log('\n  Press Ctrl+C to stop.\n');
});
