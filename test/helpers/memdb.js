/* 内存数据库：模拟微信云开发 DB 的最小接口，用于云函数集成测试（无需真实环境）
 * 支持：collection/doc(get/set/update/remove)/add、where(get/count/update/remove)、
 *       orderBy/limit/skip、runTransaction（快照隔离）、command(inc/gt/gte/lt/lte/in/neq/and/or)
 *
 * ⚠ 事务内**不支持** where（刻意与云端对齐）：微信云开发 runTransaction 只支持 doc 单记录操作，
 *   不支持 where 批量查询（官方限制）。若工装也实现 where，测试会在内存里通过而生产不可用（假绿），
 *   因此事务对象上的 collection(name).where(...) 直接抛 ERR_TX_WHERE_UNSUPPORTED。
 *   事务内请只用 doc(id).get/set/update/remove；需要按条件查询时放到事务外做。
 */
'use strict';

function clone(v) {
  return v === undefined ? undefined : JSON.parse(JSON.stringify(v));
}

function setPath(obj, dotted, value) {
  const parts = dotted.split('.');
  let cur = obj;
  for (let i = 0; i < parts.length - 1; i++) {
    if (typeof cur[parts[i]] !== 'object' || cur[parts[i]] === null) cur[parts[i]] = {};
    cur = cur[parts[i]];
  }
  cur[parts[parts.length - 1]] = value;
}

function getPath(obj, dotted) {
  return dotted.split('.').reduce((o, k) => (o === undefined || o === null ? undefined : o[k]), obj);
}

// ── 查询命令
function cmd(kind, value) {
  const node = {
    __cmd: true,
    kind,
    value,
    and(other) {
      return { __cmd: true, kind: 'and', value: [node, other] };
    }
  };
  return node;
}

const command = {
  inc: (n) => ({ __cmd: true, kind: 'inc', value: n }),
  set: (value) => ({ __cmd: true, kind: 'set', value }),
  eq: (v) => cmd('eq', v),
  neq: (v) => cmd('neq', v),
  gt: (v) => cmd('gt', v),
  gte: (v) => cmd('gte', v),
  lt: (v) => cmd('lt', v),
  lte: (v) => cmd('lte', v),
  in: (v) => cmd('in', v),
  nin: (v) => cmd('nin', v),
  exists: (v) => cmd('exists', v),
  and: (list) => ({ __cmd: true, kind: 'and', value: list }),
  or: (list) => ({ __cmd: true, kind: 'or', value: list })
};

function isCmd(v) {
  return !!(v && typeof v === 'object' && v.__cmd);
}

function matchCondition(value, cond) {
  if (!isCmd(cond)) return value === cond;
  switch (cond.kind) {
    case 'eq':
      return value === cond.value;
    case 'neq':
      return value !== cond.value;
    case 'gt':
      return value > cond.value;
    case 'gte':
      return value >= cond.value;
    case 'lt':
      return value < cond.value;
    case 'lte':
      return value <= cond.value;
    case 'in':
      return Array.isArray(cond.value) && cond.value.indexOf(value) >= 0;
    case 'nin':
      return Array.isArray(cond.value) && cond.value.indexOf(value) < 0;
    case 'exists':
      return (value !== undefined) === !!cond.value;
    case 'and':
      return cond.value.every((c) => matchCondition(value, c));
    case 'or':
      return cond.value.some((c) => matchCondition(value, c));
    default:
      return false;
  }
}

function matchDoc(doc, condition) {
  if (!condition) return true;
  if (isCmd(condition) && condition.kind === 'and') return condition.value.every((c) => matchDoc(doc, c));
  if (isCmd(condition) && condition.kind === 'or') return condition.value.some((c) => matchDoc(doc, c));
  return Object.keys(condition).every((k) => matchCondition(getPath(doc, k), condition[k]));
}

function notFound(id) {
  const e = new Error('document does not exist');
  e.errCode = -1;
  e.errMsg = `document.get:fail document with _id ${id} does not exist`;
  return e;
}

function duplicate(id) {
  const e = new Error('duplicate key');
  e.errCode = -502002;
  e.errMsg = `duplicate key _id: ${id}`;
  return e;
}

// 事务内 where：云端不支持，工装刻意不实现（防「测试假绿」）
function txWhereUnsupported() {
  const e = new Error(
    '微信云开发事务不支持 where 批量查询（仅支持 doc 单记录操作），内存工装刻意不实现，防止测试假绿；请改用事务外查询或事务内 doc 操作'
  );
  e.code = 'ERR_TX_WHERE_UNSUPPORTED';
  return e;
}

class MemDB {
  constructor(options) {
    this.options = options || {};
    this.store = Object.create(null);
    this.command = command;
    this._failNext = null;
    this._inTx = false; // 事务对象标记：仅事务内禁止 where（与云端限制对齐）
  }

  collection(name) {
    return new Collection(this, name);
  }

  /** 测试用：下一次事务失败（模拟冲突/崩溃） */
  failNextTransaction(message) {
    this._failNext = message || 'injected failure';
  }

  async runTransaction(fn) {
    if (this._failNext) {
      const msg = this._failNext;
      this._failNext = null;
      throw new Error(msg);
    }
    const snapshot = clone(this.store);
    const tx = new MemDB(this.options);
    tx._inTx = true;
    tx.store = snapshot;
    try {
      const result = await fn(tx);
      this.store = tx.store;
      return result;
    } catch (e) {
      // 回滚：丢弃 tx.store
      throw e;
    }
  }
}

class Collection {
  constructor(db, name) {
    this.db = db;
    this.name = name;
  }
  _docs() {
    if (!this.db.store[this.name]) this.db.store[this.name] = Object.create(null);
    return this.db.store[this.name];
  }
  doc(id) {
    return new DocRef(this.db, this.name, id);
  }
  async add({ data }) {
    const docs = this._docs();
    const id = data._id || `auto_${Math.random().toString(36).slice(2, 10)}`;
    if (docs[id]) throw duplicate(id);
    docs[id] = clone(Object.assign({}, data, { _id: id }));
    return { _id: id };
  }
  where(condition) {
    // 微信云开发事务内不支持 where；工装同样不支持，避免测试假绿
    if (this.db && this.db._inTx) throw txWhereUnsupported();
    return new Query(this.db, this.name, condition);
  }
  orderBy(field, dir) {
    return new Query(this.db, this.name, null).orderBy(field, dir);
  }
  limit(n) {
    return new Query(this.db, this.name, null).limit(n);
  }
  async get() {
    return new Query(this.db, this.name, null).get();
  }
}

class DocRef {
  constructor(db, name, id) {
    this.db = db;
    this.name = name;
    this.id = id;
  }
  _docs() {
    if (!this.db.store[this.name]) this.db.store[this.name] = Object.create(null);
    return this.db.store[this.name];
  }
  async get() {
    const doc = this._docs()[this.id];
    if (!doc) throw notFound(this.id);
    return { data: clone(doc) };
  }
  async set({ data }) {
    // 模拟微信云数据库：doc(id).set 的 data 不能带 _id（-501007）
    if (this.db.options && this.db.options.strictSetId && data && Object.prototype.hasOwnProperty.call(data, '_id')) {
      const e = new Error('不能更新_id的值');
      e.errCode = -501007;
      e.errMsg = 'document.set:fail -501007 invalid parameters. 不能更新_id的值';
      throw e;
    }
    this._docs()[this.id] = clone(Object.assign({}, data, { _id: this.id }));
    return { _id: this.id, stats: { created: 1, updated: 0 } };
  }
  async update({ data }) {
    const docs = this._docs();
    const doc = docs[this.id];
    if (!doc) throw notFound(this.id);
    for (const key of Object.keys(data)) {
      const v = data[key];
      if (isCmd(v) && v.kind === 'inc') {
        setPath(doc, key, (getPath(doc, key) || 0) + v.value);
      } else if (isCmd(v) && v.kind === 'set') {
        setPath(doc, key, clone(v.value));
      } else {
        setPath(doc, key, clone(v));
      }
    }
    return { stats: { updated: 1 } };
  }
  async remove() {
    const docs = this._docs();
    if (!docs[this.id]) throw notFound(this.id);
    delete docs[this.id];
    return { stats: { removed: 1 } };
  }
}

class Query {
  constructor(db, name, condition) {
    this.db = db;
    this.name = name;
    this.condition = condition;
    this._order = null;
    this._limit = null;
    this._skip = 0;
  }
  orderBy(field, dir) {
    this._order = { field, dir: dir === 'asc' ? 1 : -1 };
    return this;
  }
  limit(n) {
    this._limit = n;
    return this;
  }
  skip(n) {
    this._skip = n;
    return this;
  }
  _all() {
    const docs = (this.db.store[this.name] && Object.values(this.db.store[this.name])) || [];
    let list = docs.filter((d) => matchDoc(d, this.condition));
    if (this._order) {
      const { field, dir } = this._order;
      list = list.slice().sort((a, b) => {
        const av = getPath(a, field);
        const bv = getPath(b, field);
        if (av === bv) return 0;
        return (av > bv ? 1 : -1) * dir;
      });
    }
    if (this._skip) list = list.slice(this._skip);
    if (this._limit !== null) list = list.slice(0, this._limit);
    return list;
  }
  async get() {
    return { data: this._all().map(clone) };
  }
  async count() {
    const docs = (this.db.store[this.name] && Object.values(this.db.store[this.name])) || [];
    return { total: docs.filter((d) => matchDoc(d, this.condition)).length };
  }
  async update({ data }) {
    const docs = this.db.store[this.name] || {};
    const targets = this._all();
    let updated = 0;
    for (const t of targets) {
      const doc = docs[t._id];
      for (const key of Object.keys(data)) {
        const v = data[key];
        if (isCmd(v) && v.kind === 'inc') setPath(doc, key, (getPath(doc, key) || 0) + v.value);
        else if (isCmd(v) && v.kind === 'set') setPath(doc, key, clone(v.value));
        else setPath(doc, key, clone(v));
      }
      updated += 1;
    }
    return { stats: { updated } };
  }
  async remove() {
    const docs = this.db.store[this.name] || {};
    const targets = this._all();
    for (const t of targets) delete docs[t._id];
    return { stats: { removed: targets.length } };
  }
}

module.exports = { MemDB, command };
