'use strict';
// Express 5 중 server/app.js가 쓰는 부분만 흉내 낸 작은 라우터. 요청은 브라우저의 fetch를 가로채 넣는다.
const { Buffer } = require('buffer');
function compile(p) {
  const keys = []; const re = p.replace(/\/:(\w+)/g, (_, k) => { keys.push(k); return '/([^/]+)'; });
  return { keys, re: new RegExp(`^${re}$`), prefix: new RegExp(`^${p.replace(/\/:(\w+)/g, '/[^/]+')}(/|$)`) };
}
function express() {
  const stack = [];
  const add = (method, args) => {
    let path = null; if (typeof args[0] === 'string') path = args.shift();
    for (const fn of args) stack.push({ method, path, m: path && compile(path), fn });
  };
  const app = { locals: {}, disable() {}, use: (...a) => add(null, a), listen() {} };
  for (const m of ['get', 'post', 'put', 'delete']) app[m] = (...a) => add(m.toUpperCase(), a);
  app.handle = (req) => new Promise((resolve) => {
    const res = {
      statusCode: 200, headers: {}, headersSent: false,
      status(c) { this.statusCode = c; return this; },
      set(k, v) { this.headers[k.toLowerCase()] = v; return this; },
      json(o) { if (!this.headers['content-type']) this.set('Content-Type', 'application/json'); return this.send(JSON.stringify(o)); },
      send(b) { this.headersSent = true; resolve({ status: this.statusCode, headers: this.headers, body: b }); return this; },
    };
    let i = 0;
    const next = (err) => {
      while (i < stack.length) {
        const l = stack[i++];
        if (l.method && l.method !== req.method) continue;
        if (l.path) {
          const mm = l.method ? l.m.re.exec(req.path) : l.m.prefix.exec(req.path);
          if (!mm) continue;
          if (l.method) req.params = Object.fromEntries(l.m.keys.map((k, j) => [k, decodeURIComponent(mm[j + 1])]));
        }
        const isErr = l.fn.length === 4;
        if (err ? !isErr : isErr) continue;
        try { return err ? l.fn(err, req, res, next) : l.fn(req, res, next); } catch (e) { return next(e); }
      }
      res.status(err ? 500 : 404).json({ error: err ? String(err.message || err) : '없는 주소입니다.' });
    };
    next();
  });
  return app;
}
const parse = (kind) => () => (req, res, next) => {
  const ct = String(req.headers['content-type'] || '');
  if (kind === 'json') { if (ct.includes('json') && req.raw) { try { req.body = JSON.parse(Buffer.from(req.raw).toString('utf8')); } catch { return res.status(400).json({ error: '잘못된 요청입니다.' }); } } }
  else if (kind === 'raw') req.body = Buffer.from(req.raw || []);
  else if (kind === 'text') req.body = Buffer.from(req.raw || []).toString('utf8');
  next();
};
express.json = parse('json'); express.raw = parse('raw'); express.text = parse('text');
express.static = () => (req, res, next) => next();
module.exports = express;
