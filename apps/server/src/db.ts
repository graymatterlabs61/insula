import { DatabaseSync } from 'node:sqlite';
import type { Measurement } from '@graymatterlabs/core';

const SCHEMA = [
  'CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL)',
  `CREATE TABLE IF NOT EXISTS jobs (
    id TEXT PRIMARY KEY, kind TEXT NOT NULL, status TEXT NOT NULL, input TEXT NOT NULL,
    progress TEXT, error TEXT, output_ids TEXT, created_at TEXT NOT NULL, started_at TEXT, finished_at TEXT)`,
  `CREATE TABLE IF NOT EXISTS outputs (
    id TEXT PRIMARY KEY, job_id TEXT, kind TEXT NOT NULL, path TEXT NOT NULL, mime TEXT NOT NULL,
    width INTEGER, height INTEGER, recipe TEXT NOT NULL, created_at TEXT NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS measurements (
    id INTEGER PRIMARY KEY AUTOINCREMENT, model_id TEXT, variant_id TEXT, device_id TEXT, backend TEXT,
    settings_key TEXT, peak_mb REAL, seconds REAL, tps REAL, oom INTEGER, at TEXT)`,
  `CREATE TABLE IF NOT EXISTS downloads (
    id TEXT PRIMARY KEY, model_id TEXT, variant_id TEXT, status TEXT, received INTEGER, total INTEGER,
    error TEXT, created_at TEXT)`,
  'CREATE TABLE IF NOT EXISTS roots (path TEXT PRIMARY KEY, source TEXT NOT NULL, added_at TEXT NOT NULL)',
  'CREATE TABLE IF NOT EXISTS chats (id TEXT PRIMARY KEY, title TEXT, model_id TEXT, created_at TEXT NOT NULL)',
  `CREATE TABLE IF NOT EXISTS messages (
    id TEXT PRIMARY KEY, chat_id TEXT NOT NULL, role TEXT NOT NULL, content TEXT NOT NULL, created_at TEXT NOT NULL)`,
];

export interface JobRow {
  id: string; kind: string; status: string; input: unknown; progress: unknown; error: string | null;
  outputIds: string[]; createdAt: string; startedAt: string | null; finishedAt: string | null;
}

export interface OutputRow {
  id: string; jobId: string | null; kind: string; path: string; mime: string;
  width: number | null; height: number | null; recipe: Record<string, unknown>; createdAt: string;
}

const j = (v: unknown) => JSON.stringify(v ?? null);
const p = <T>(v: unknown, d: T): T => (typeof v === 'string' ? (JSON.parse(v) as T) : d);

export function openDb(file: string) {
  const sql = new DatabaseSync(file);
  sql.prepare('PRAGMA journal_mode = WAL').get();
  for (const stmt of SCHEMA) sql.prepare(stmt).run();

  const jobFromRow = (r: Record<string, unknown>): JobRow => ({
    id: String(r.id), kind: String(r.kind), status: String(r.status), input: p(r.input, {}), progress: p(r.progress, null),
    error: (r.error as string) ?? null, outputIds: p(r.output_ids, []), createdAt: String(r.created_at),
    startedAt: (r.started_at as string) ?? null, finishedAt: (r.finished_at as string) ?? null,
  });
  const outFromRow = (r: Record<string, unknown>): OutputRow => ({
    id: String(r.id), jobId: (r.job_id as string) ?? null, kind: String(r.kind), path: String(r.path), mime: String(r.mime),
    width: (r.width as number) ?? null, height: (r.height as number) ?? null, recipe: p(r.recipe, {}), createdAt: String(r.created_at),
  });

  return {
    sql,
    close: () => sql.close(),
    getSetting<T>(key: string, fallback: T): T {
      const r = sql.prepare('SELECT value FROM settings WHERE key = ?').get(key) as { value: string } | undefined;
      return r ? (JSON.parse(r.value) as T) : fallback;
    },
    setSetting(key: string, value: unknown) {
      sql.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(key, j(value));
    },
    insertJob(row: { id: string; kind: string; status: string; input: unknown; createdAt: string }) {
      sql.prepare('INSERT INTO jobs (id, kind, status, input, created_at) VALUES (?, ?, ?, ?, ?)').run(row.id, row.kind, row.status, j(row.input), row.createdAt);
    },
    updateJob(id: string, patch: Partial<Pick<JobRow, 'status' | 'progress' | 'error' | 'outputIds' | 'startedAt' | 'finishedAt'>>) {
      const cols: string[] = [];
      const vals: (string | null)[] = [];
      const map: Record<string, [string, (v: unknown) => string | null]> = {
        status: ['status', (v) => String(v)], progress: ['progress', j], error: ['error', (v) => (v == null ? null : String(v))],
        outputIds: ['output_ids', j], startedAt: ['started_at', (v) => (v as string) ?? null], finishedAt: ['finished_at', (v) => (v as string) ?? null],
      };
      for (const [k, v] of Object.entries(patch)) {
        const m = map[k];
        if (!m) continue;
        cols.push(`${m[0]} = ?`);
        vals.push(m[1](v));
      }
      if (cols.length) sql.prepare(`UPDATE jobs SET ${cols.join(', ')} WHERE id = ?`).run(...vals, id);
    },
    job(id: string): JobRow | null {
      const r = sql.prepare('SELECT * FROM jobs WHERE id = ?').get(id) as Record<string, unknown> | undefined;
      return r ? jobFromRow(r) : null;
    },
    jobs(limit = 100): JobRow[] {
      return (sql.prepare('SELECT * FROM jobs ORDER BY created_at DESC LIMIT ?').all(limit) as Record<string, unknown>[]).map(jobFromRow);
    },
    insertOutput(o: OutputRow) {
      sql.prepare('INSERT INTO outputs (id, job_id, kind, path, mime, width, height, recipe, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
        .run(o.id, o.jobId, o.kind, o.path, o.mime, o.width, o.height, j(o.recipe), o.createdAt);
    },
    output(id: string): OutputRow | null {
      const r = sql.prepare('SELECT * FROM outputs WHERE id = ?').get(id) as Record<string, unknown> | undefined;
      return r ? outFromRow(r) : null;
    },
    outputs(limit = 500, offset = 0): OutputRow[] {
      return (sql.prepare('SELECT * FROM outputs ORDER BY created_at DESC LIMIT ? OFFSET ?').all(limit, offset) as Record<string, unknown>[]).map(outFromRow);
    },
    /** Outputs with no 18+ tag either way: made before the tag existed. */
    untaggedOutputs(): OutputRow[] {
      return (sql.prepare("SELECT * FROM outputs WHERE json_extract(recipe, '$.adult') IS NULL").all() as Record<string, unknown>[]).map(outFromRow);
    },
    setOutputRecipe(id: string, recipe: Record<string, unknown>) {
      sql.prepare('UPDATE outputs SET recipe = ? WHERE id = ?').run(j(recipe), id);
    },
    deleteOutput(id: string) {
      sql.prepare('DELETE FROM outputs WHERE id = ?').run(id);
    },
    addMeasurement(m: Measurement) {
      sql.prepare('INSERT INTO measurements (model_id, variant_id, device_id, backend, settings_key, peak_mb, seconds, tps, oom, at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
        .run(m.modelId, m.variantId, m.deviceId, m.backend, m.settingsKey, m.peakMB, m.seconds, m.tokensPerSecond ?? null, m.oom ? 1 : 0, m.at);
    },
    measurements(): Measurement[] {
      return (sql.prepare('SELECT * FROM measurements ORDER BY at DESC').all() as Record<string, unknown>[]).map((r) => ({
        modelId: String(r.model_id), variantId: String(r.variant_id), deviceId: (r.device_id as string) ?? null,
        backend: r.backend as Measurement['backend'], settingsKey: String(r.settings_key ?? ''), peakMB: (r.peak_mb as number) ?? null,
        seconds: (r.seconds as number) ?? null, tokensPerSecond: (r.tps as number) ?? null, oom: r.oom === 1, at: String(r.at),
      }));
    },
    roots(): { path: string; source: string }[] {
      return sql.prepare('SELECT path, source FROM roots ORDER BY added_at').all() as { path: string; source: string }[];
    },
    addRoot(path: string, source: string) {
      sql.prepare('INSERT OR IGNORE INTO roots (path, source, added_at) VALUES (?, ?, ?)').run(path, source, new Date().toISOString());
    },
    removeRoot(path: string) {
      sql.prepare('DELETE FROM roots WHERE path = ?').run(path);
    },
  };
}

export type Db = ReturnType<typeof openDb>;
