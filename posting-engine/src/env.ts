export interface Env {
  DB: D1Database;
  ASSETS: Fetcher;
  DRY_RUN: string;
  WORKER_URL: string;
  /** Where people open the page. The site passes /upload on to the Worker. */
  SITE_URL: string;
  GRAPH_VERSION: string;
  FB_PAGE_ID: string;
  IG_USER_ID: string;
  DRIVE_ROOT_PATH: string;
  /** The only YouTube channel that may be connected, and its name for messages. */
  YT_CHANNEL_ID: string;
  YT_CHANNEL_NAME: string;
  // Football: the same app with its own database and accounts (see spaceEnv)
  DB_FOOTBALL?: D1Database;
  FOOTBALL_FB_PAGE_ID?: string;
  FOOTBALL_IG_USER_ID?: string;
  FOOTBALL_DRIVE_ROOT_PATH?: string;
  FOOTBALL_YT_CHANNEL_ID?: string;
  FOOTBALL_YT_CHANNEL_NAME?: string;
  FOOTBALL_META_TOKEN?: string;
  FOOTBALL_GOOGLE_REFRESH_TOKEN?: string;
  /** Set by spaceEnv: which side this is, and the gaming side, where the phones and the login are kept. */
  SPACE?: Space;
  HOME?: Env;
  /** The only X account that may be connected. */
  X_USERNAME: string;
  // Secrets
  UPLOAD_PASSWORD?: string;
  META_TOKEN?: string;
  GOOGLE_CLIENT_ID?: string;
  GOOGLE_CLIENT_SECRET?: string;
  GOOGLE_REFRESH_TOKEN?: string;
  X_CLIENT_ID?: string;
  X_CLIENT_SECRET?: string;
  /** Which upload of the Worker is running, so an open app knows when to reload. */
  VERSION?: { id: string };
  // Only set by the local tests, to point at fake servers
  GRAPH_BASE?: string;
  RUPLOAD_BASE?: string;
  GOOGLE_API_BASE?: string;
  GOOGLE_TOKEN_URL?: string;
  PUSH_BASE?: string;
  OEMBED_BASE?: string;
  X_API_BASE?: string;
}

export type Space = 'gaming' | 'football';
/** Gaming's cron line. Football runs on the two others (even and odd minutes, as Cloudflare merges two lines that mean the same), so it has its own free allowance each minute. */
export const GAMING_CRON = '* * * * *';
/** Once an hour: the numbers of every post, for the analytics app (stats.ts). */
export const STATS_CRON = '13 * * * *';
/** X posts and Facebook picture sets (social.ts): every 3 minutes, a run of their own because a long video takes many requests. */
export const SOCIAL_CRON = '2-59/3 * * * *';

/** Everything reads run.env, so the football side is the same code looking at another database and other accounts. */
export function spaceEnv(env: Env, space: Space): Env {
  if (space !== 'football' || !env.DB_FOOTBALL) return env;
  return {
    ...env, SPACE: 'football', HOME: env, DB: env.DB_FOOTBALL,
    FB_PAGE_ID: env.FOOTBALL_FB_PAGE_ID ?? '', IG_USER_ID: env.FOOTBALL_IG_USER_ID ?? '',
    DRIVE_ROOT_PATH: env.FOOTBALL_DRIVE_ROOT_PATH ?? 'DiezBall',
    YT_CHANNEL_ID: env.FOOTBALL_YT_CHANNEL_ID ?? '', YT_CHANNEL_NAME: env.FOOTBALL_YT_CHANNEL_NAME ?? 'the football channel',
    META_TOKEN: env.FOOTBALL_META_TOKEN || env.META_TOKEN, GOOGLE_REFRESH_TOKEN: env.FOOTBALL_GOOGLE_REFRESH_TOKEN,
  };
}
export const isFootball = (env: Env) => env.SPACE === 'football';
/** Football has one version of each video, so there is no best version to wait for. */
export const winnerDelay = (env: Env) => isFootball(env) ? 0 : FB_DELAY;

export const MIN = 60_000;
export const HOUR = 60 * MIN;
export const DAY = 24 * HOUR;

export const IG_LIMIT = 50;
export const FB_LIMIT = 30;
/** Uploads a day in Google's default quota. */
export const YT_LIMIT = 100;
export const FB_DELAY = HOUR;
/** Start preparing a post at Meta this long before its slot. */
export const PREPARE_LEAD = 25 * MIN;
/** Check the files in Drive this long before the slot, so a problem shows up in time. */
export const CHECK_LEAD = 90 * MIN;
/** A post that still isn't ready this long after its slot fails instead of going out late. */
export const LATE_GRACE = 30 * MIN;
/** Meta counts every request, so ask about a video that is still processing only this often. */
export const POLL_EVERY = 3 * MIN;
/** Leave Meta alone this long after it says there were too many requests. */
export const RATE_WAIT = 5 * MIN;

/** A post without a usable thumbnail points at its own video as thumb. Instagram then picks a cover itself. */
export const hasThumb = (p: WorkRow) => p.t_token !== p.v_token && p.t_status !== 'failed';

/** Anything but an explicit "false" is a dry run. */
export const isDry = (env: Env) => env.DRY_RUN !== 'false';

export interface PostRow {
  id: string;
  batch_id: string;
  platform: 'instagram' | 'facebook' | 'youtube';
  version: number | null;
  file_name: string;
  trial: number;
  due_at: number | null;
  status: string;
  remote_id: string | null;
  remote_created_at: number | null;
  create_tries: number;
  publish_tries: number;
  attempted_at: number | null;
  accepted: number;
  note: string | null;
}

/** A post joined with what it needs to be published. */
export interface WorkRow extends PostRow {
  caption: string;
  auto_shift: number;
  v_status: string; v_token: string; v_error: string | null;
  v_file_id: string; v_size: number; v_mime: string;
  t_status: string; t_token: string; t_file_id: string; t_error: string | null;
}

/**
 * Counts external requests and D1 queries: the free plan allows 50 of each per run.
 * Each lane stops picking up work at its own cap and continues on the next minute.
 */
export class Run {
  ext = 0;
  sql = 0;
  /** Database rows read: the free plan allows 5 million a day (see reads.ts). */
  read = 0;
  readonly env: Env;
  readonly now: number;
  private readonly maxExt: number;
  private readonly maxSql: number;
  constructor(env: Env, now: number, maxExt = 1000, maxSql = 1000) {
    this.env = env; this.now = now; this.maxExt = maxExt; this.maxSql = maxSql;
  }
  get full() { return this.ext >= this.maxExt || this.sql >= this.maxSql; }
  async fetch(url: string, init?: RequestInit, timeoutMs = 60_000): Promise<Response> {
    this.ext++;
    return fetch(url, { ...init, signal: AbortSignal.timeout(timeoutMs) });
  }
  stmt(sql: string, ...args: unknown[]) { return this.env.DB.prepare(sql).bind(...args); }
  async all<T>(sql: string, ...args: unknown[]): Promise<T[]> { this.sql++; const r = await this.stmt(sql, ...args).all<T>(); this.read += r.meta?.rows_read ?? 0; return r.results; }
  async first<T>(sql: string, ...args: unknown[]): Promise<T | null> { return (await this.all<T>(sql, ...args))[0] ?? null; }
  /** Returns how many rows changed. */
  async exec(sql: string, ...args: unknown[]): Promise<number> { this.sql++; const { meta } = await this.stmt(sql, ...args).run(); this.read += meta?.rows_read ?? 0; return meta.changes; }
  async batch(stmts: D1PreparedStatement[]) { this.sql++; const all = await this.env.DB.batch(stmts); for (const r of all) this.read += r.meta?.rows_read ?? 0; return all; }
  event(level: 'info' | 'warn' | 'error', message: string, postId: string | null = null) {
    return this.stmt('INSERT INTO events (at, post_id, level, message) VALUES (?, ?, ?, ?)', this.now, postId, level, message.slice(0, 4000));
  }
}

/** The gaming side: phones, notification keys and wrong-password counts live there only. */
export const home = (run: Run) => run.env.HOME ? new Run(run.env.HOME, run.now) : run;

export async function getSetting(run: Run, key: string) {
  return (await run.first<{ value: string }>('SELECT value FROM settings WHERE key = ?', key))?.value ?? null;
}
export const putSetting = (run: Run, key: string, value: string) =>
  run.stmt('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value', key, value);

/** Lease lock, so overlapping cron runs never work on the same thing. A crashed run frees itself after the lease. */
export class Lock {
  private owner = crypto.randomUUID();
  private readonly run: Run;
  private readonly name: string;
  private readonly leaseMs: number;
  constructor(run: Run, name: string, leaseMs: number) { this.run = run; this.name = name; this.leaseMs = leaseMs; }
  async acquire() {
    const now = Date.now();
    return (await this.run.exec(
      `INSERT INTO locks (name, until, owner) VALUES (?1, ?2, ?3)
       ON CONFLICT(name) DO UPDATE SET until = excluded.until, owner = excluded.owner WHERE locks.until < ?4`,
      this.name, now + this.leaseMs, this.owner, now)) === 1;
  }
  /** False = another run took over; stop working. */
  async renew() {
    return (await this.run.exec('UPDATE locks SET until = ? WHERE name = ? AND owner = ?', Date.now() + this.leaseMs, this.name, this.owner)) === 1;
  }
  release() { return this.run.exec('UPDATE locks SET until = 0 WHERE name = ? AND owner = ?', this.name, this.owner); }
}
