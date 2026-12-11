import { spawn, execFile, type ChildProcess } from 'node:child_process';
import { existsSync, mkdirSync, openSync, closeSync, readSync, fstatSync } from 'node:fs';
import { createServer } from 'node:net';
import { dirname } from 'node:path';
import { EngineError, type EngineStatus, type EngineId } from './types.ts';

export interface SupervisorOptions {
  name: EngineId;
  bin: string;
  args: (port: number) => string[];
  /** When this changes between starts, a running engine is restarted so it gets the new arguments. */
  argsKey?: () => string;
  healthPath: string;
  logFile: string;
  env?: Record<string, string>;
  cwd?: string;
  backoffMs?: number;
  maxRestarts?: number;
  healthTimeoutMs?: number;
}

export function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const s = createServer();
    s.unref();
    s.on('error', reject);
    s.listen(0, '127.0.0.1', () => {
      const port = (s.address() as { port: number }).port;
      s.close(() => resolve(port));
    });
  });
}

/** Runs one engine binary on a loopback port, checks health, restarts it with backoff, kills its whole process tree on stop. */
export class Supervisor {
  private child: ChildProcess | null = null;
  private port = 0;
  private state: EngineStatus['state'] = 'stopped';
  private message = '';
  private stopping = false;
  private restartTimer: NodeJS.Timeout | null = null;
  private starting: Promise<void> | null = null;
  private exitListeners = new Set<() => void>();
  restarts = 0;
  lastPid: number | undefined;
  private spawnedKey = '';

  constructor(readonly o: SupervisorOptions) {}

  get url(): string {
    return `http://127.0.0.1:${this.port}`;
  }

  status(): EngineStatus {
    return { id: this.o.name, state: this.state, message: this.message || undefined, url: this.state === 'ready' ? this.url : undefined };
  }

  /** The last few non-empty lines of the engine log, for crash messages. */
  logTail(lines = 6): string {
    let fd: number | null = null;
    try {
      fd = openSync(this.o.logFile, 'r');
      const size = fstatSync(fd).size;
      const len = Math.min(size, 4096);
      const buf = Buffer.alloc(len);
      readSync(fd, buf, 0, len, size - len);
      return buf.toString('utf8').split(/\r?\n/).map((l) => l.trim()).filter(Boolean).slice(-lines).join('\n');
    } catch {
      return '';
    } finally {
      if (fd !== null) closeSync(fd);
    }
  }

  /** Called whenever the engine process goes away, so adapters can forget what was loaded. */
  onExit(fn: () => void): () => void {
    this.exitListeners.add(fn);
    return () => this.exitListeners.delete(fn);
  }

  private notifyExit() {
    for (const fn of this.exitListeners) {
      try {
        fn();
      } catch {
        /* listener errors must not break supervision */
      }
    }
  }

  /** Concurrent callers share one start; all of them resolve only once the engine is healthy. */
  start(): Promise<void> {
    if (this.state === 'ready' && this.child && this.o.argsKey && this.o.argsKey() !== this.spawnedKey && !this.starting) {
      this.starting = (async () => {
        this.stopping = true;
        await this.killChild();
        this.state = 'stopped';
        this.restarts = 0;
        await this.doStart();
      })().finally(() => (this.starting = null));
      return this.starting;
    }
    if (this.state === 'ready' && this.child) return Promise.resolve();
    if (this.starting) return this.starting;
    this.starting = this.doStart().finally(() => (this.starting = null));
    return this.starting;
  }

  private async doStart(): Promise<void> {
    if (!existsSync(this.o.bin)) {
      this.state = 'stopped';
      this.message = `Engine binary not found at ${this.o.bin}. Install the engines in Settings or point Insula at your own build.`;
      throw new EngineError(this.message, 'missing');
    }
    this.stopping = false;
    this.state = 'starting';
    this.message = '';
    this.port = await freePort();
    mkdirSync(dirname(this.o.logFile), { recursive: true });
    const log = openSync(this.o.logFile, 'a');
    let child: ChildProcess;
    try {
      this.spawnedKey = this.o.argsKey?.() ?? '';
      child = spawn(this.o.bin, this.o.args(this.port), {
        cwd: this.o.cwd,
        env: { ...process.env, ...this.o.env },
        stdio: ['ignore', log, log],
        detached: process.platform !== 'win32',
        windowsHide: true,
      });
    } catch (e) {
      closeSync(log);
      this.state = 'error';
      this.message = `Could not start the engine: ${(e as Error).message}`;
      throw new EngineError(this.message, 'unavailable');
    }
    closeSync(log);
    this.child = child;
    this.lastPid = child.pid;
    child.once('error', (e) => {
      if (this.child !== child) return;
      this.child = null;
      this.state = 'error';
      this.message = `Could not start the engine at ${this.o.bin}: ${e.message}`;
      this.notifyExit();
    });
    child.on('exit', (code, signal) => {
      if (this.child !== child) return;
      this.child = null;
      this.notifyExit();
      if (this.stopping) {
        this.state = 'stopped';
        return;
      }
      this.state = 'error';
      const tail = this.logTail(4);
      this.message = `Engine exited (${signal ?? code}).${tail ? ` Last log lines:\n${tail}` : ''}\nFull log: ${this.o.logFile}`;
      const max = this.o.maxRestarts ?? 5;
      if (this.restarts >= max) return;
      const delay = Math.min(30000, (this.o.backoffMs ?? 1000) * 2 ** this.restarts);
      this.restarts++;
      this.restartTimer = setTimeout(() => void this.start().catch(() => {}), delay);
    });
    try {
      await this.waitHealthy(this.o.healthTimeoutMs ?? 60000);
      this.state = 'ready';
    } catch (e) {
      const msg = this.message || (e as Error).message;
      await this.killChild();
      this.state = 'error';
      this.message = msg;
      throw e instanceof EngineError ? e : new EngineError(msg, 'unavailable');
    }
  }

  private async waitHealthy(timeout: number): Promise<void> {
    const t0 = Date.now();
    while (Date.now() - t0 < timeout) {
      if (!this.child) throw new EngineError(this.message || `Engine exited during startup. See ${this.o.logFile}.`, 'unavailable');
      try {
        const r = await fetch(this.url + this.o.healthPath, { signal: AbortSignal.timeout(1000) });
        if (r.ok) return;
      } catch {
        /* not up yet */
      }
      await new Promise((r) => setTimeout(r, 100));
    }
    throw new EngineError(`Engine did not become healthy within ${Math.round(timeout / 1000)} s. See ${this.o.logFile}.`, 'unavailable');
  }

  private async killChild(): Promise<void> {
    const child = this.child;
    if (!child?.pid) {
      this.child = null;
      return;
    }
    this.stopping = true;
    const exited = new Promise<void>((r) => child.once('exit', () => r()));
    killTree(child.pid, 'SIGTERM');
    const t = setTimeout(() => child.pid && killTree(child.pid, 'SIGKILL'), 3000);
    await Promise.race([exited, new Promise((r) => setTimeout(r, 5000))]);
    clearTimeout(t);
    this.child = null;
  }

  async stop(): Promise<void> {
    this.stopping = true;
    if (this.restartTimer) clearTimeout(this.restartTimer);
    if (this.starting) await this.starting.catch(() => {});
    await this.killChild();
    this.state = 'stopped';
  }

  async restart(): Promise<void> {
    await this.stop();
    this.restarts = 0;
    await this.start();
  }
}

function killTree(pid: number, sig: NodeJS.Signals): void {
  if (process.platform === 'win32') {
    execFile('taskkill', ['/pid', String(pid), '/T', '/F'], () => {});
    return;
  }
  try {
    process.kill(-pid, sig);
  } catch {
    try {
      process.kill(pid, sig);
    } catch {
      /* already gone */
    }
  }
}
