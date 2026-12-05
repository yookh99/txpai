'use strict';
// node:sqlite(DatabaseSync)를 sql.js(asm.js 빌드)로 흉내 낸다. 체험판 전용.
let SQL = null;
const store = { load: () => null, save: () => {} };
function setSQL(s) { SQL = s; }
const norm = (args) => {
  if (args.length === 1 && args[0] && typeof args[0] === 'object' && !(args[0] instanceof Uint8Array)) {
    const o = {}; for (const [k, v] of Object.entries(args[0])) o[/^[:@$]/.test(k) ? k : `:${k}`] = v === undefined ? null : v; return o;
  }
  return args.map((v) => (v === undefined ? null : v));
};
class DatabaseSync {
  constructor() { const saved = store.load(); this.db = saved ? new SQL.Database(saved) : new SQL.Database(); }
  exec(sql) { this.db.exec(sql); }
  prepare(sql) {
    const db = this.db;
    const withStmt = (args, fn) => { const st = db.prepare(sql); try { st.bind(norm(args)); return fn(st); } finally { st.free(); } };
    return {
      run: (...a) => withStmt(a, (st) => { st.step(); const changes = db.getRowsModified(); const id = db.exec('SELECT last_insert_rowid()')[0].values[0][0]; return { changes, lastInsertRowid: id }; }),
      get: (...a) => withStmt(a, (st) => (st.step() ? st.getAsObject() : undefined)),
      all: (...a) => withStmt(a, (st) => { const out = []; while (st.step()) out.push(st.getAsObject()); return out; }),
    };
  }
  export() { return this.db.export(); }
}
module.exports = { DatabaseSync, setSQL, store };
