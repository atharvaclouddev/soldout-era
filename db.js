import { DatabaseSync } from 'node:sqlite';
import { createClient } from '@libsql/client';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ensureSchemaAndSeed } from './src/db-core.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

function normalizeRow(row) {
  if (!row) return null;
  const out = {};
  for (const [k, v] of Object.entries(row)) {
    out[k] = typeof v === 'bigint' ? Number(v) : v;
  }
  return out;
}

export function createNodeDbAdapter(env = process.env) {
  if (env.TURSO_DATABASE_URL) {
    const turso = createClient({
      url: env.TURSO_DATABASE_URL,
      authToken: env.TURSO_AUTH_TOKEN || undefined
    });
    return {
      async queryAll(sql, params = []) {
        const res = await turso.execute({ sql, args: params });
        return res.rows.map(normalizeRow);
      },
      async queryOne(sql, params = []) {
        const res = await turso.execute({ sql, args: params });
        return normalizeRow(res.rows[0]) || null;
      },
      async execute(sql, params = []) {
        const res = await turso.execute({ sql, args: params });
        return {
          changes: Number(res.rowsAffected || 0),
          lastInsertRowid: res.lastInsertRowid != null ? Number(res.lastInsertRowid) : null
        };
      }
    };
  }

  const dbPath = env.CLUBPASS_DB || path.join(__dirname, 'clubpass.db');
  const localDb = new DatabaseSync(dbPath);
  localDb.exec('PRAGMA foreign_keys = ON;');

  return {
    async queryAll(sql, params = []) {
      return localDb.prepare(sql).all(...params).map(normalizeRow);
    },
    async queryOne(sql, params = []) {
      return normalizeRow(localDb.prepare(sql).get(...params)) || null;
    },
    async execute(sql, params = []) {
      const info = localDb.prepare(sql).run(...params);
      return {
        changes: Number(info.changes || 0),
        lastInsertRowid: info.lastInsertRowid != null ? Number(info.lastInsertRowid) : null
      };
    }
  };
}

export async function initDb(env = process.env) {
  const db = createNodeDbAdapter(env);
  await ensureSchemaAndSeed(db, env);
  return db;
}
