import { createClient } from '@libsql/client';

/** Upstash-Redis-compatible adapter backed by Turso (libSQL). */
export class TursoRedis {
  #ready = null;

  constructor(client) { this.client = client; }

  /** Lazily create storage tables once per instance. */
  async ready() {
    if (!this.#ready) {
      this.#ready = (async () => {
        await this.client.execute({ sql: `CREATE TABLE IF NOT EXISTS kv (k TEXT NOT NULL, f TEXT NOT NULL DEFAULT '', v TEXT, score REAL, typ TEXT NOT NULL, PRIMARY KEY (k, f))` });
        await this.client.execute({ sql: `CREATE TABLE IF NOT EXISTS kv_ttl (k TEXT PRIMARY KEY, exp INTEGER NOT NULL)` });
        await this.client.execute({ sql: `CREATE INDEX IF NOT EXISTS kv_k_score ON kv (k, score)` });
      })();
    }
    return this.#ready;
  }

  /** Lazy-expire a key if its TTL has passed. */
  async #purge(k) {
    const now = Date.now();
    await this.client.execute({ sql: `DELETE FROM kv WHERE k = ?1 AND EXISTS (SELECT 1 FROM kv_ttl WHERE k = ?1 AND exp <= ?2)`, args: [k, now] });
    await this.client.execute({ sql: `DELETE FROM kv_ttl WHERE k = ?1 AND exp <= ?2`, args: [k, now] });
  }

  /** Delete all expired keys (call from a cron). */
  async sweep() {
    const now = Date.now();
    await this.client.execute({ sql: `DELETE FROM kv WHERE k IN (SELECT k FROM kv_ttl WHERE exp <= ?1)`, args: [now] });
    await this.client.execute({ sql: `DELETE FROM kv_ttl WHERE exp <= ?1`, args: [now] });
  }

  /** Resolve Redis start/stop (inclusive, negative from end) to LIMIT/OFFSET. */
  #range(start, stop, len) {
    let s = start < 0 ? Math.max(len + start, 0) : start;
    let e = stop < 0 ? len + stop : stop;
    if (s > e || s >= len) return null;
    return { offset: s, limit: Math.min(e - s + 1, len - s) };
  }

  /** Health check, like Redis PING. @returns {Promise<string>} */
  async ping() { await this.ready(); await this.client.execute('SELECT 1'); return 'PONG'; }

  /** Get string value. @returns {Promise<string|null>} */
  async get(k) {
    await this.ready(); await this.#purge(k);
    const r = await this.client.execute({ sql: `SELECT v FROM kv WHERE k = ?1 AND f = '' AND typ = 'str'`, args: [k] });
    return r.rows.length ? String(r.rows[0].v) : null;
  }

  /** Set string value with optional expiry / nx guard. @returns {Promise<string|null>} */
  async set(k, v, opts = {}) {
    await this.ready(); await this.#purge(k);
    if (opts.nx) {
      const ex = await this.client.execute({ sql: `SELECT 1 FROM kv WHERE k = ?1 LIMIT 1`, args: [k] });
      if (ex.rows.length) return null;
    }
    await this.client.batch([
      { sql: `DELETE FROM kv WHERE k = ?1`, args: [k] },
      { sql: `INSERT INTO kv (k, f, v, typ) VALUES (?1, '', ?2, 'str')`, args: [k, String(v)] },
      { sql: `DELETE FROM kv_ttl WHERE k = ?1`, args: [k] },
    ], 'write');
    if (opts.ex != null) await this.client.execute({ sql: `INSERT OR REPLACE INTO kv_ttl (k, exp) VALUES (?1, ?2)`, args: [k, Date.now() + opts.ex * 1000] });
    return 'OK';
  }

  /** Delete one or more keys. @returns {Promise<number>} */
  async del(...keys) {
    await this.ready();
    let n = 0;
    for (const k of keys) {
      await this.#purge(k);
      const r = await this.client.execute({ sql: `SELECT 1 FROM kv WHERE k = ?1 LIMIT 1`, args: [k] });
      if (r.rows.length) n++;
      await this.client.batch([
        { sql: `DELETE FROM kv WHERE k = ?1`, args: [k] },
        { sql: `DELETE FROM kv_ttl WHERE k = ?1`, args: [k] },
      ], 'write');
    }
    return n;
  }

  /** Count existing keys. @returns {Promise<number>} */
  async exists(...keys) {
    await this.ready();
    let n = 0;
    for (const k of keys) {
      await this.#purge(k);
      const r = await this.client.execute({ sql: `SELECT 1 FROM kv WHERE k = ?1 LIMIT 1`, args: [k] });
      if (r.rows.length) n++;
    }
    return n;
  }

  /** Set TTL in seconds on an existing key. @returns {Promise<number>} */
  async expire(k, sec) {
    await this.ready(); await this.#purge(k);
    const r = await this.client.execute({ sql: `SELECT 1 FROM kv WHERE k = ?1 LIMIT 1`, args: [k] });
    if (!r.rows.length) return 0;
    await this.client.execute({ sql: `INSERT OR REPLACE INTO kv_ttl (k, exp) VALUES (?1, ?2)`, args: [k, Date.now() + sec * 1000] });
    return 1;
  }

  /** Atomically increment a string key by 1. @returns {Promise<number>} */
  async incr(k) {
    await this.ready(); await this.#purge(k);
    const r = await this.client.execute({ sql: `INSERT INTO kv (k, f, v, typ) VALUES (?1, '', '1', 'str') ON CONFLICT(k,f) DO UPDATE SET v = CAST(v AS INTEGER) + 1 RETURNING v`, args: [k] });
    return Number(r.rows[0].v);
  }

  /** Get a hash field. @returns {Promise<string|null>} */
  async hget(k, f) {
    await this.ready(); await this.#purge(k);
    const r = await this.client.execute({ sql: `SELECT v FROM kv WHERE k = ?1 AND f = ?2 AND typ = 'hash'`, args: [k, String(f)] });
    return r.rows.length ? String(r.rows[0].v) : null;
  }

  /** Upsert multiple hash fields. @returns {Promise<number>} count of new fields */
  async hset(k, obj) {
    await this.ready(); await this.#purge(k);
    let added = 0;
    for (const [f, v] of Object.entries(obj)) {
      const r = await this.client.execute({ sql: `INSERT INTO kv (k, f, v, typ) VALUES (?1, ?2, ?3, 'hash') ON CONFLICT(k,f) DO UPDATE SET v = excluded.v`, args: [k, String(f), String(v)] });
      if (r.rowsAffected === 1) added++;
    }
    return added;
  }

  /** Does the hash field exist. @returns {Promise<number>} */
  async hexists(k, f) { return (await this.hget(k, f)) === null ? 0 : 1; }

  /** Set hash field only if absent. @returns {Promise<number>} */
  async hsetnx(k, f, v) {
    await this.ready(); await this.#purge(k);
    const r = await this.client.execute({ sql: `INSERT INTO kv (k, f, v, typ) VALUES (?1, ?2, ?3, 'hash') ON CONFLICT(k,f) DO NOTHING`, args: [k, String(f), String(v)] });
    return r.rowsAffected === 1 ? 1 : 0;
  }

  /** Delete hash fields. @returns {Promise<number>} */
  async hdel(k, ...fields) {
    await this.ready(); await this.#purge(k);
    let n = 0;
    for (const f of fields) {
      const r = await this.client.execute({ sql: `DELETE FROM kv WHERE k = ?1 AND f = ?2 AND typ = 'hash'`, args: [k, String(f)] });
      if (r.rowsAffected > 0) n++;
    }
    return n;
  }

  /** Get all hash fields. @returns {Promise<object|null>} */
  async hgetall(k) {
    await this.ready(); await this.#purge(k);
    const r = await this.client.execute({ sql: `SELECT f, v FROM kv WHERE k = ?1 AND typ = 'hash'`, args: [k] });
    if (!r.rows.length) return null;
    const obj = {};
    for (const row of r.rows) obj[String(row.f)] = String(row.v);
    return obj;
  }

  /** Hash field count. @returns {Promise<number>} */
  async hlen(k) {
    await this.ready(); await this.#purge(k);
    const r = await this.client.execute({ sql: `SELECT COUNT(*) AS c FROM kv WHERE k = ?1 AND typ = 'hash'`, args: [k] });
    return Number(r.rows[0].c);
  }

  /** Atomically increment hash field by n. @returns {Promise<number>} */
  async hincrby(k, f, n) {
    await this.ready(); await this.#purge(k);
    const r = await this.client.execute({ sql: `INSERT INTO kv (k, f, v, typ) VALUES (?1, ?2, CAST(?3 AS TEXT), 'hash') ON CONFLICT(k,f) DO UPDATE SET v = CAST(v AS INTEGER) + ?3 RETURNING v`, args: [k, String(f), Number(n)] });
    return Number(r.rows[0].v);
  }

  /** Push values to list head. @returns {Promise<number>} new length */
  async lpush(k, ...vals) {
    await this.ready(); await this.#purge(k);
    const minR = await this.client.execute({ sql: `SELECT MIN(score) AS s FROM kv WHERE k = ?1 AND typ = 'list'`, args: [k] });
    let score = (minR.rows[0].s != null ? Number(minR.rows[0].s) : 0) - 1;
    for (const v of vals) {
      await this.client.execute({ sql: `INSERT INTO kv (k, f, v, score, typ) VALUES (?1, ?2, ?3, ?4, 'list')`, args: [k, String(score), String(v), score] });
      score--;
    }
    const len = await this.client.execute({ sql: `SELECT COUNT(*) AS c FROM kv WHERE k = ?1 AND typ = 'list'`, args: [k] });
    return Number(len.rows[0].c);
  }

  /** Push values to list tail. @returns {Promise<number>} new length */
  async rpush(k, ...vals) {
    await this.ready(); await this.#purge(k);
    const maxR = await this.client.execute({ sql: `SELECT MAX(score) AS s FROM kv WHERE k = ?1 AND typ = 'list'`, args: [k] });
    let score = (maxR.rows[0].s != null ? Number(maxR.rows[0].s) : 0) + 1;
    for (const v of vals) {
      await this.client.execute({ sql: `INSERT INTO kv (k, f, v, score, typ) VALUES (?1, ?2, ?3, ?4, 'list')`, args: [k, String(score), String(v), score] });
      score++;
    }
    const len = await this.client.execute({ sql: `SELECT COUNT(*) AS c FROM kv WHERE k = ?1 AND typ = 'list'`, args: [k] });
    return Number(len.rows[0].c);
  }

  /** Get list range by index. @returns {Promise<string[]>} */
  async lrange(k, start, stop) {
    await this.ready(); await this.#purge(k);
    const lenR = await this.client.execute({ sql: `SELECT COUNT(*) AS c FROM kv WHERE k = ?1 AND typ = 'list'`, args: [k] });
    const len = Number(lenR.rows[0].c);
    const r = this.#range(start, stop, len);
    if (!r) return [];
    const rows = await this.client.execute({ sql: `SELECT v FROM kv WHERE k = ?1 AND typ = 'list' ORDER BY score ASC LIMIT ?2 OFFSET ?3`, args: [k, r.limit, r.offset] });
    return rows.rows.map(row => String(row.v));
  }

  /** Trim list to index range. @returns {Promise<string>} */
  async ltrim(k, start, stop) {
    await this.ready(); await this.#purge(k);
    const lenR = await this.client.execute({ sql: `SELECT COUNT(*) AS c FROM kv WHERE k = ?1 AND typ = 'list'`, args: [k] });
    const len = Number(lenR.rows[0].c);
    const r = this.#range(start, stop, len);
    if (!r) { await this.client.execute({ sql: `DELETE FROM kv WHERE k = ?1 AND typ = 'list'`, args: [k] }); return 'OK'; }
    const keep = await this.client.execute({ sql: `SELECT f FROM kv WHERE k = ?1 AND typ = 'list' ORDER BY score ASC LIMIT ?2 OFFSET ?3`, args: [k, r.limit, r.offset] });
    if (keep.rows.length < len) {
      const all = await this.client.execute({ sql: `SELECT f FROM kv WHERE k = ?1 AND typ = 'list' ORDER BY score ASC`, args: [k] });
      const keepSet = new Set(keep.rows.map(row => String(row.f)));
      for (const row of all.rows) { if (!keepSet.has(String(row.f))) await this.client.execute({ sql: `DELETE FROM kv WHERE k = ?1 AND f = ?2`, args: [k, String(row.f)] }); }
    }
    return 'OK';
  }

  /** Remove elements equal to value. @returns {Promise<number>} */
  async lrem(k, count, v) {
    await this.ready(); await this.#purge(k);
    const n = Number(count);
    let rows;
    if (n > 0) rows = await this.client.execute({ sql: `SELECT f FROM kv WHERE k = ?1 AND typ = 'list' AND v = ?2 ORDER BY score ASC LIMIT ?3`, args: [k, String(v), n] });
    else if (n < 0) rows = await this.client.execute({ sql: `SELECT f FROM kv WHERE k = ?1 AND typ = 'list' AND v = ?2 ORDER BY score DESC LIMIT ?3`, args: [k, String(v), -n] });
    else rows = await this.client.execute({ sql: `SELECT f FROM kv WHERE k = ?1 AND typ = 'list' AND v = ?2`, args: [k, String(v)] });
    for (const row of rows.rows) await this.client.execute({ sql: `DELETE FROM kv WHERE k = ?1 AND f = ?2`, args: [k, String(row.f)] });
    return rows.rows.length;
  }

  /** Pop head element(s) from list; returns string or array when count is given. @returns {Promise<string|string[]|null>} */
  async lpop(k, count) {
    await this.ready(); await this.#purge(k);
    if (count == null) {
      const r = await this.client.execute({ sql: `SELECT f, v FROM kv WHERE k = ?1 AND typ = 'list' ORDER BY score ASC LIMIT 1`, args: [k] });
      if (!r.rows.length) return null;
      await this.client.execute({ sql: `DELETE FROM kv WHERE k = ?1 AND f = ?2`, args: [k, String(r.rows[0].f)] });
      return String(r.rows[0].v);
    }
    const n = Number(count);
    const r = await this.client.execute({ sql: `SELECT f, v FROM kv WHERE k = ?1 AND typ = 'list' ORDER BY score ASC LIMIT ?2`, args: [k, n] });
    if (!r.rows.length) return null;
    for (const row of r.rows) await this.client.execute({ sql: `DELETE FROM kv WHERE k = ?1 AND f = ?2`, args: [k, String(row.f)] });
    return r.rows.map(row => String(row.v));
  }

  /** Add scored members to a sorted set. @returns {Promise<number>} new members */
  async zadd(k, ...pairs) {
    await this.ready(); await this.#purge(k);
    let added = 0;
    for (const { score, member } of pairs) {
      const r = await this.client.execute({ sql: `INSERT INTO kv (k, f, score, typ) VALUES (?1, ?2, ?3, 'zset') ON CONFLICT(k,f) DO UPDATE SET score = excluded.score`, args: [k, String(member), Number(score)] });
      if (r.rowsAffected === 1) added++;
    }
    return added;
  }

  /** Remove members from sorted set. @returns {Promise<number>} */
  async zrem(k, ...members) {
    await this.ready(); await this.#purge(k);
    let n = 0;
    for (const m of members) {
      const r = await this.client.execute({ sql: `DELETE FROM kv WHERE k = ?1 AND f = ?2 AND typ = 'zset'`, args: [k, String(m)] });
      if (r.rowsAffected > 0) n++;
    }
    return n;
  }

  /** Range query on sorted set. @returns {Promise<Array>} */
  async zrange(k, start, stop, opts = {}) {
    await this.ready(); await this.#purge(k);
    const order = opts.rev ? 'DESC' : 'ASC';
    const lenR = await this.client.execute({ sql: `SELECT COUNT(*) AS c FROM kv WHERE k = ?1 AND typ = 'zset'`, args: [k] });
    const len = Number(lenR.rows[0].c);
    const r = this.#range(start, stop, len);
    if (!r) return [];
    const rows = await this.client.execute({ sql: `SELECT f, score FROM kv WHERE k = ?1 AND typ = 'zset' ORDER BY score ${order}, f ASC LIMIT ?2 OFFSET ?3`, args: [k, r.limit, r.offset] });
    if (opts.withScores) { const a = []; for (const row of rows.rows) { a.push(String(row.f)); a.push(Number(row.score)); } return a; }
    return rows.rows.map(row => String(row.f));
  }

  /** Add members to a set. @returns {Promise<number>} added */
  async sadd(k, ...members) {
    await this.ready(); await this.#purge(k);
    let added = 0;
    for (const m of members) {
      const r = await this.client.execute({ sql: `INSERT INTO kv (k, f, typ) VALUES (?1, ?2, 'set') ON CONFLICT(k,f) DO NOTHING`, args: [k, String(m)] });
      if (r.rowsAffected === 1) added++;
    }
    return added;
  }

  /** Check set membership. @returns {Promise<number>} */
  async sismember(k, m) {
    await this.ready(); await this.#purge(k);
    const r = await this.client.execute({ sql: `SELECT 1 FROM kv WHERE k = ?1 AND f = ?2 AND typ = 'set'`, args: [k, String(m)] });
    return r.rows.length ? 1 : 0;
  }

  /** Set cardinality. @returns {Promise<number>} */
  async scard(k) {
    await this.ready(); await this.#purge(k);
    const r = await this.client.execute({ sql: `SELECT COUNT(*) AS c FROM kv WHERE k = ?1 AND typ = 'set'`, args: [k] });
    return Number(r.rows[0].c);
  }

  /** Create a chainable pipeline; exec() runs the queued commands in order, like Upstash. @returns {object} */
  pipeline() {
    const queue = [];
    const methods = ['get','set','del','exists','expire','incr','hget','hexists','hset','hsetnx','hdel','hgetall','hlen','hincrby','lpush','rpush','lrange','ltrim','lrem','lpop','zadd','zrem','zrange','sadd','sismember','scard'];
    const p = { exec: async () => { const out = []; for (const { m, a } of queue) out.push(await this[m](...a)); return out; } };
    for (const m of methods) p[m] = (...a) => { queue.push({ m, a }); return p; };
    return p;
  }
}

/** Create a TursoRedis instance from url and auth token. @returns {TursoRedis} */
export function createTursoRedis({ url, authToken }) {
  return new TursoRedis(createClient({ url, authToken }));
}
