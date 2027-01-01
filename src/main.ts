import {
  App,
  Modal,
  Notice,
  Plugin,
  PluginSettingTab,
  TFile,
  TFolder,
  type TAbstractFile,
  normalizePath,
  requestUrl,
  setIcon,
  type SettingDefinitionItem,
} from 'obsidian';
import {
  WereadClient,
  checkCookie,
  describeCookieCheck,
  normalizeCookie,
  fetchProfile,
  fetchCurrentUser,
  probeAccess,
  type AccessProbe,
  type ArticleItem,
  type HttpFn,
  RiskError,
} from './core/weread';
import { htmlToMarkdown, replaceImagePlaceholders, replaceMediaPlaceholders, safeFileName } from './core/html2md';
import { detectSvgBitmap, buildSvgBitmapMarkdown, type SvgBitmapResult } from './core/svg-slices';
import { planReel, buildReelSvg, type FrameSig, type ReelImage, type ReelPlan } from './core/reel';
import { detectGreenBook, greenBookMeta, contentPages, pageExt } from './core/green-book';
import { GreenBookModal } from './host/green-book-modal';
import { WmcView, VIEW_TYPE_WMC } from './host/view-linear';
import { BackfillModal } from './host/backfill-modal';
import { ASSET_AVATAR, ASSET_MP_QR, ASSET_TIP_QR } from './core/assets';
import type { BfItem, BfProgress, BfResult } from './core/bf';
import {
  childProcessModule,
  createWebviewElement,
  RemoteWindowLike,
  electronModule,
  isArr,
  isObj,
  nodeOs,
  nodeRequire,
  parseJson,
  pickArr,
  pickNum,
  pickObj,
  processEnv,
  vaultBasePath,
  type CliChild,
  type CdpTarget,
  type CookieItem,
  type WebviewElement,
} from './core/typed';
import { WereadAgentApi, fetchApiKey } from './core/weread-api';
import { isExhausted, nextOffset } from './core/paging';
import { SKILL_NAME, SKILL_TARGETS, renderSkillMd, renderWorkbuddyMeta } from './core/skill-pack';
import {
  LLM_DEFAULTS,
  PROVIDERS,
  summarize as llmSummarize,
  testConnection as testLLM,
  quotaToday,
  checkQuota,
  validateConfig,
  type LLMSettings,
  type ProviderId,
} from './core/llm';

/* ---------------------------------- types --------------------------------- */

export interface AccountRef {
  name: string;
  bookId: string;
}

export interface LoginProfile {
  name: string;
  avatar: string;
  avatarPath?: string;
  vid: string;
  desc?: string;
}

export interface WMSettings {
  cookie: string;
  wereadApiKey: string;
  accounts: AccountRef[];
  shelfAccounts: AccountRef[];
  loginProfile?: LoginProfile;
  layout: 'card' | 'feed' | 'official' | 'compact';
  theme: 'linear' | 'brand';
  maxMediaMB: number;
  panelOpen: boolean;
  agent: AgentSettings;
  agentDocked: boolean;
  /** true = 用 Obsidian 自带 session 的登录态（不手动传 Cookie） */
  useSession?: boolean;
  /**
   * 用户手动点过「退出登录」后置 true：期间 autoDetectSession / http 兜底都不许把
   * Obsidian 浏览器会话里的旧登录态再捞回来，否则「退出」永远退不干净。
   * 下次扫码登录成功时清掉。
   */
  sessionOptOut?: boolean;
  /** 最近一次退出登录的实证结果（设置页直接展示，不靠猜） */
  lastWipe?: {
    at: number;
    removed: number;
    leftSession: number;
    leftDisk: string[];
    serverLoggedOut: boolean | null;
    msg: string;
  };
  /**
   * 风控冷却闸。-2041（公众号接口对该账号受限）与 -2012（登录过期）都必须让插件
   * 停止继续打接口：撞一次就冷却，否则每 30 分钟自动更新、每点一次公众号列表都在
   * 加重风控，-2041 会升级成 -2012，越清越糟。
   */
  riskBlock?: { code: number; at: number; until: number };
  /** 连续撞风控次数（成功抓一次清零）：撞得越多冷却越久（指数退避） */
  riskStrikes?: number;
  /** 今日请求用量（按自然日重置）：事前硬预算，别让账号再被跑成 -2041 */
  quota?: { day: string; list: number; content: number };
  /** 一次性迁移标记（450 = v4.5.0 把旧的 30 分钟/8 篇改成安全值，只执行一次） */
  migrations?: number;
  /** 最近一次安装技能包的时间（设置页展示用） */
  skillInstalledAt?: number;
  /** 最近一次实测的网页登录态（列表/正文用），undefined = 没测过 */
  webLoginOk?: boolean;
  webLoginAt?: number;
  webLoginMsg?: string;
  /**
   * 最近一次实测的结论。webLoginOk 只有 true/false，会把「账号被 -2041 限流」和
   * 「cookie 真过期」压成同一种失败 —— 前者扫码没用、后者必须重扫，界面上必须分开。
   */
  webLoginVerdict?: 'ok' | 'restricted' | 'expired' | 'unknown';
  outputDir: string;
  listWidth: number;
  llm: LLMSettings;
  pages: number;
  intervalMin: number;
  maxPerRun: number;
  maxPerAccount: number;
  delayListMs: number;
  delayContentMs: number;
  downloadImages: boolean;
  /** 序列帧文章生成自播 reel（去重 + 停顿加权 + 内联 WebP） */
  reelEnabled: boolean;
  /** reel 每个权重单位对应多少毫秒（默认 250） */
  reelSlotMs: number;
  /** dHash 汉明距阈值，> 该值才算新画面（默认 6） */
  reelThreshold: number;
  /** reel 的 MAD 阈值（默认 0.01，收紧保运动） */
  reelMotionThreshold: number;
  /** 静帧的 MAD 阈值（默认 0.05，放宽到页面级） */
  reelStillsThreshold: number;
  /** 静帧最小停留权重，低于此值的过渡态不出图（默认 2） */
  reelStillsMinWeight: number;
  /** 尾卡高度阈值比：末段切片高度 < 正文众数高 × 该比值 → 判为品牌/社媒卡，不进帧序列（默认 0.6） */
  reelTailHeightRatio: number;
  /** 长序列段内每多少原帧抽 1 帧（默认 8） */
  reelSampleEvery: number;
  /** WebP 质量 1–100（默认 70） */
  reelQuality: number;
  /** reel 画布最大宽度（默认 900） */
  reelMaxWidth: number;
  autoStart: boolean;
}

interface ProcessedEntry {
  account: string;
  title: string;
  time: number;
  path: string;
  at: number;
}

interface DiscoveredEntry {
  account: string;
  title: string;
  time: number;
  readNum?: number;
  likeNum?: number;
  picUrl?: string;
  localCover?: string;
}

interface WMState {
  processed: Record<string, ProcessedEntry>;
  discovered?: Record<string, DiscoveredEntry>;
  read?: Record<string, number>;
  summaries?: Record<string, string>;
  accountOffsets?: Record<string, number>;
  /** 该号列表已翻到底（存量固定，不必再翻） */
  accountDone?: Record<string, boolean>;
  /**
   * v4.5.1 一次性清理标记。旧逻辑用「返回条数 < 20」判到底，把大量号错误标成
   * done=true（孙可可keke 只加载 20 篇就显示到底）；offset 也按条数累加错过位。
   * 升级时清掉这两张表，让用户重新往下滚能一路翻到最早那篇。
   */
  v451?: boolean;
  llmQuota?: { day: string; count: number };
  lastRun?: { at: number; found: number; written: number; skipped: number; error?: string };
  watchSince?: number;
}

const DEFAULTS: WMSettings = {
  cookie: '',
  wereadApiKey: '',
  accounts: [],
  shelfAccounts: [],
  layout: 'card',
  theme: 'linear',
  maxMediaMB: 50,
  panelOpen: false,
  agent: { preset: 'hermes', cmd: '', args: [], cwd: '' },
  agentDocked: true,
  outputDir: '微信读书公众号',
  listWidth: 300,
  llm: { ...LLM_DEFAULTS },
  pages: 1,
  intervalMin: 30,
  maxPerRun: 6,
  maxPerAccount: 2,
  delayListMs: 1200,
  delayContentMs: 2500,
  downloadImages: true,
  reelEnabled: true,
  reelSlotMs: 250,
  reelThreshold: 6,
  reelMotionThreshold: 0.01,
  reelStillsThreshold: 0.05,
  reelStillsMinWeight: 2,
  reelTailHeightRatio: 0.6,
  reelSampleEvery: 8,
  reelQuality: 70,
  reelMaxWidth: 900,
  autoStart: false,
};

const MIN_INTERVAL = 15; // 风控下限：低于 15 分钟不进风控红线

/**
 * 预算耗尽 —— 这是插件自己踩刹车，不是微信读书的风控。
 * 必须单独一个类型：混进 RiskError 会被 UI 报成「登录过期」，用户就会去重扫码，
 * 越弄越乱（这正是之前最误导人的那条提示的来源）。
 */
class BudgetError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'BudgetError';
  }
}

/** 每账号每天的列表请求预算（社区实测安全线约「10 个号 × 每天 2 次」） */
const LIST_QUOTA_PER_ACCOUNT = 20;

/**
 * 公众号列表接口的服务端页槽位。
 *
 * 实测（2026-10-20，孙可可keke MP_WXS_3878069141）：
 *   offset=0  → 20 条
 *   offset=20 → **19 条**（服务端过滤掉一条）
 *   offset=40 → **9 条**
 *   offset=60 → 0 条（到底）
 *
 * 由此定两条铁律，之前的两个 bug 都是违反它们造成的：
 * 1. offset 必须按 20 固定步长推进，**不能按返回条数累加**（否则错位：offset=39 会
 *    重复返回 2025-06-19 那条）。
 * 2. 「到底」的唯一判据是**返回 0 条**，返回条数 < 20 不代表到底（否则前 20 篇就
 *    显示「已经到底了」，用户永远拉不到 2019 年那篇）。
 *
 * 这两条已抽成 src/core/paging.ts 并有单测（tests/paging.test.mjs）：
 * 动手改分页前先跑 `npm test`，别再把「<20 就当最后一页」写回来。
 */
/** 每账号每天的正文抓取预算 */
const CONTENT_QUOTA_PER_ACCOUNT = 20;

const sleep = (ms: number) => new Promise<void>((r) => window.setTimeout(r, ms));

function fmtDate(sec: number): string {
  if (!sec) return '';
  const d = new Date(sec * 1000);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

function ymdNow(): string {
  return fmtDate(Math.floor(Date.now() / 1000));
}

/** 按魔数判图片扩展名（微信 CDN 会把 PNG 挂在 .jpg 名下） */
function guessExt(buf: ArrayBuffer): string {
  const b = new Uint8Array(buf.slice(0, 12));
  if (b[0] === 0xff && b[1] === 0xd8) return 'jpg';
  if (b[0] === 0x89 && b[1] === 0x50) return 'png';
  if (b[0] === 0x47 && b[1] === 0x49) return 'gif';
  if (b[0] === 0x52 && b[1] === 0x49 && b[8] === 0x57) return 'webp';
  return 'jpg';
}

/* ------------------------------ 本地 Agent 适配层 ------------------------------ */

export interface AgentSettings {
  preset: string;
  cmd: string;
  args: string[];
  cwd: string;
}

export interface AgentPreset {
  id: string;
  label: string;
  cmd: string;
  args: string[];
  hint: string;
}

/** 每个预设的 args 里 {prompt} 会被替换成用户输入 */
export const AGENT_PRESETS: AgentPreset[] = [
  { id: 'hermes', label: 'Hermes（默认）', cmd: 'hermes', args: ['-z', '{prompt}'], hint: 'hermes -z "<prompt>"' },
  {
    id: 'claude',
    label: 'Claude Code',
    cmd: 'claude',
    args: ['-p', '{prompt}', '--output-format', 'text'],
    hint: 'claude -p "<prompt>" --output-format text',
  },
  { id: 'codex', label: 'Codex CLI', cmd: 'codex', args: ['exec', '{prompt}'], hint: 'codex exec "<prompt>"' },
  { id: 'kimi', label: 'Kimi CLI', cmd: 'kimi', args: ['-p', '{prompt}'], hint: 'kimi -p "<prompt>"' },
  { id: 'gemini', label: 'Gemini CLI', cmd: 'gemini', args: ['-p', '{prompt}'], hint: 'gemini -p "<prompt>"' },
  {
    id: 'codebuddy',
    label: 'CodeBuddy / WorkBuddy 内核',
    cmd: 'codebuddy',
    args: ['-p', '{prompt}', '--output-format', 'text'],
    hint: 'codebuddy -p "<prompt>" --output-format text（首次需在终端跑一次 codebuddy 完成 /login）',
  },
  { id: 'cursor', label: 'Cursor Agent', cmd: 'cursor-agent', args: ['-p', '{prompt}'], hint: 'cursor-agent -p "<prompt>"' },
  { id: 'custom', label: '自定义命令', cmd: '', args: [], hint: '自己填命令，{prompt} 是占位符' },
];

/* --------------------------------- plugin --------------------------------- */

export interface WatchLogItem {
  at: number;
  text: string;
  kind: 'info' | 'ok' | 'warn' | 'err';
}

export interface WatchStatus {
  running: boolean;
  busy: boolean;
  phase: 'idle' | 'list' | 'fetch' | 'done' | 'cooldown';
  account?: string;
  accountIndex: number;
  accountTotal: number;
  queueTotal: number;
  found: number;
  written: number;
  skipped: number;
  lastRunAt?: number;
  nextRunAt?: number;
  lastError?: string;
  log: WatchLogItem[];
}

export default class WereadMpCatcher extends Plugin {
  settings: WMSettings = { ...DEFAULTS };
  state: WMState = { processed: {} };
  private timer: number | null = null;
  private running = false;
  private loginPolling = false;
  /** 当前打开的扫码弹窗（单例） */
  private loginModal: Modal | null = null;
  /** 真实的 Electron 登录窗口（能拿到 HttpOnly cookie） */
  private loginWin: RemoteWindowLike | null = null;
  /** 设置页注册的刷新回调：登出等状态变更后要当场重绘设置页 */
  settingsRefresh?: () => void;
  private statusEl: HTMLElement | null = null;

  private watch: WatchStatus = {
    running: false,
    busy: false,
    phase: 'idle',
    accountIndex: 0,
    accountTotal: 0,
    queueTotal: 0,
    found: 0,
    written: 0,
    skipped: 0,
    log: [],
  };
  private watchListeners = new Set<() => void>();

  onWatch(cb: () => void): () => void {
    this.watchListeners.add(cb);
    return () => {
      this.watchListeners.delete(cb);
    };
  }

  private emitWatch(): void {
    for (const cb of this.watchListeners) {
      try {
        cb();
      } catch {
        /* noop */
      }
    }
  }

  private pushLog(text: string, kind: WatchLogItem['kind'] = 'info'): void {
    this.watch.log.push({ at: Date.now(), text, kind });
    if (this.watch.log.length > 60) this.watch.log.shift();
  }

  getWatchStatus(): WatchStatus {
    return this.watch;
  }

  private notifyViews(): void {
    for (const leaf of this.app.workspace.getLeavesOfType(VIEW_TYPE_WMC)) {
      const v = leaf.view as unknown as { render?: () => void };
      try {
        v?.render?.();
      } catch {
        /* noop */
      }
    }
  }

  /**
   * HTTP 层：Obsidian requestUrl + 8s 超时兜底。
   * 教训：v0.9.2 曾改用 Electron net.request + 独立 partition，结果 response 事件不触发，
   * 请求永久 pending → 界面"假死"。net.request 在 renderer 里不可靠，已回退。
   */
  private rawHttp = async (url: string, headers: Record<string, string>) => {
    let timer: number | undefined;
    try {
      const r = await Promise.race([
        requestUrl({ url, method: 'GET', headers, throw: false }),
        new Promise<never>((_, rej) => {
          timer = window.setTimeout(() => rej(new Error(`请求超时 8 秒：${url.slice(0, 70)}`)), 8000);
        }),
      ]);
      return { status: r.status, text: r.text, bytes: r.arrayBuffer };
    } finally {
      if (timer !== undefined) window.clearTimeout(timer);
    }
  };

  /**
   * HTTP 双保险：
   * 1) 先用插件里存的 Cookie；
   * 2) 若返回风控/登录失效码（-20xx），去掉 Cookie 头重试一次
   *    —— Obsidian 的 requestUrl 走 Electron defaultSession，用户在本应用内
   *       登录微信读书后的新登录态就在里面，这条兜底能自动接管。
   */
  private respOk(r: { status: number; text: string }): boolean {
    if (r.status !== 200) return false;
    // 微信读书的错误码字段名有 errCode / errcode / errorCode 几种写法
    const m = /"err(?:Code|code|orCode)"\s*:\s*(-?\d+)/.exec(r.text);
    if (m && /^-20\d\d$/.test(m[1])) return false;
    if (/^-20\d\d$/.test(r.text.slice(0, 40).trim())) return false;
    return true;
  }

  private http: HttpFn = async (url: string, headers: Record<string, string>) => {
    // 出站第一道闸：预算。放在 http 层才不会漏路径（翻页/补抓/批量归档都走这里）
    this.quotaTick(url);
    const useSession = !!this.settings.useSession;
    const h1: Record<string, string> = { ...headers };
    if (useSession) {
      delete h1.Cookie;
      delete h1.cookie;
    }
    const r1 = await this.rawHttp(url, h1);
    if (this.respOk(r1)) return r1;
    // 反向兜底：session 模式失败就试手动 Cookie，反之亦然
    const h2: Record<string, string> = { ...headers };
    if (useSession) {
      if (this.settings.cookie) h2.Cookie = this.settings.cookie;
    } else {
      delete h2.Cookie;
      delete h2.cookie;
    }
    try {
      const r2 = await this.rawHttp(url, h2);
      if (this.respOk(r2)) {
        // 兜底成功 → 记住哪种方式可用；但用户主动退过登录时不许在这里偷偷切回
        // 浏览器会话，否则下一次请求又把旧账号捞回来
        if (!this.settings.sessionOptOut) this.settings.useSession = !useSession;
        return r2;
      }
    } catch {
      /* 保留第一次结果 */
    }
    return r1;
  };

  /**
   * 从正在运行的 Chrome 通过 CDP 读取完整登录态（含 wr_gid 这类会话级 cookie）。
   * 前提：Chrome 以 --remote-debugging-port=9222 启动；已经登录过 weread.qq.com。
   */
  async importCookieFromChrome(): Promise<string> {
    let targets: CdpTarget[] = [];
    try {
      const r = await requestUrl({ url: 'http://127.0.0.1:9222/json', method: 'GET', throw: false });
      if (r.status !== 200) throw new Error(`HTTP ${r.status}`);
      const parsed = parseJson(r.text);
      targets = isArr(parsed) ? parsed.filter(isObj).map((o): CdpTarget => o) : [];
    } catch (e) {
      return `CDP_OFF：连不上 127.0.0.1:9222（${String(e).slice(0, 50)}）`;
    }
    const page = targets.find((t) => t.type === 'page' && t.webSocketDebuggerUrl) || targets[0];
    if (!page?.webSocketDebuggerUrl) return 'CDP_OFF：没有可用页面';

    const wsUrl = page.webSocketDebuggerUrl;
    if (!wsUrl) return 'CDP_OFF：页面没有调试端点';

    let cookies: CookieItem[] = [];
    try {
      cookies = await new Promise<CookieItem[]>((resolve, reject) => {
        const ws = new WebSocket(wsUrl);
        const timer = window.setTimeout(() => {
          try {
            ws.close();
          } catch {
            /* noop */
          }
          reject(new Error('WebSocket 超时'));
        }, 8000);
        ws.onopen = () => ws.send(JSON.stringify({ id: 1, method: 'Network.getAllCookies' }));
        ws.onmessage = (ev) => {
          try {
            const msg = parseJson(String(ev.data));
            const result = pickObj(msg, 'result');
            const list = pickArr(result, 'cookies');
            if (pickNum(msg, 'id') === 1 && list.length) {
              window.clearTimeout(timer);
              ws.close();
              resolve(list.filter(isObj) as unknown as CookieItem[]);
            }
          } catch {
            /* 忽略非 JSON 帧 */
          }
        };
        ws.onerror = () => {
          window.clearTimeout(timer);
          reject(new Error('WebSocket 错误'));
        };
      });
    } catch (e) {
      return `CDP_FAIL：${String(e).slice(0, 60)}`;
    }

    const wr = cookies.filter((c) => c.name.startsWith('wr_') && /weread/.test(c.domain ?? ''));
    if (!wr.length) return 'NO_WEREAD_COOKIE：Chrome 里没找到 weread 登录态，先在浏览器登录一次';
    const jar: Record<string, string> = {};
    for (const c of wr) jar[c.name] = c.value;
    if (!jar.wr_vid || !jar.wr_skey) return `INCOMPLETE：只拿到 ${Object.keys(jar).join(',')}`;

    this.settings.cookie = Object.entries(jar).map(([k, v]) => `${k}=${v}`).join('; ');
    this.settings.useSession = false;
    await this.saveAll();
    const web = await this.checkWebLogin();
    await this.refreshProfile().catch(() => null);
    await this.syncAccountsFromShelf().catch(() => 0);
    this.notifyViews();
    this.renderStatus();
    return web.ok
      ? `OK：导入 ${wr.length} 项（含 ${jar.wr_gid ? 'wr_gid' : '无 wr_gid'}）· ${web.msg}`
      : `IMPORTED_BUT_BAD：导入 ${wr.length} 项，但列表仍不通：${web.msg}`;
  }

  /** 探测 Obsidian 自带 session 里是否有有效登录态（不依赖已移除的 electron.remote） */
  async probeSessionLogin(): Promise<boolean> {
    const UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
    const acc = this.settings.shelfAccounts[0] || this.settings.accounts[0];
    // 首选判据：真的能拉到文章列表 —— 这才是我们要的能力
    if (acc?.bookId) {
      try {
        const r = await this.rawHttp(
          `https://weread.qq.com/web/mp/articles?bookId=${acc.bookId}&offset=0`,
          { 'User-Agent': UA, Referer: `https://weread.qq.com/web/mp/${acc.bookId}`, Accept: 'application/json' },
        );
        if (r.status === 200 && /"subReviews"|"reviews"/.test(r.text) && !/"err(?:Code|code)"\s*:\s*-20\d\d/.test(r.text)) {
          return true;
        }
      } catch {
        /* 继续兜底 */
      }
    }
    // 兜底：书架接口
    for (const u of ['https://weread.qq.com/web/shelf/sync?synckey=0', 'https://weread.qq.com/web/user?userVid=']) {
      try {
        const r = await this.rawHttp(u, { 'User-Agent': UA, Referer: 'https://weread.qq.com/', Accept: 'application/json, text/plain, */*' });
        if (r.status !== 200) continue;
        if (/"err(?:Code|code)"\s*:\s*-20\d\d/.test(r.text)) continue;
        if (/"books"|"archive"|"synckey"|"userVid"/.test(r.text)) return true;
      } catch {
        /* 下一个 */
      }
    }
    return false;
  }


  async onload() {
    await this.loadAll();

    this.statusEl = this.addStatusBarItem();
    this.renderStatus();

    this.registerView(VIEW_TYPE_WMC, (leaf) => new WmcView(leaf, this));
    // 清理历史遗留的重复面板（同类型 leaf > 1，只保留第一个）
    this.app.workspace.onLayoutReady(() => {
      const dup = this.app.workspace.getLeavesOfType(VIEW_TYPE_WMC);
      if (dup.length > 1) dup.slice(1).forEach((leaf) => leaf.detach());
    });
    this.addRibbonIcon('rss', '微信读书公众号：打开列表', () => void this.activateView());
    this.addCommand({
      id: 'open-list',
      name: '打开公众号列表',
      callback: () => void this.activateView(),
    });

    this.addCommand({
      id: 'fetch-now',
      name: '立即抓取一轮',
      callback: () => void this.runOnce(true),
    });
    this.addCommand({
      id: 'toggle-watch',
      name: '开始 / 停止自动盯采',
      callback: () => (this.timer ? this.stopWatch(true) : this.startWatch(true)),
    });
    this.addCommand({
      id: 'open-login',
      name: '扫码登录微信读书（内嵌窗口）',
      callback: () => this.startQrLogin(),
    });
    this.addCommand({
      id: 'logout-account',
      name: '退出微信读书账号（清空登录态后可重新扫码）',
      callback: () => void this.logoutAccount(),
    });
    this.addCommand({
      id: 'fill-green-book',
      name: '补全小绿书（贴原链接）',
      callback: () => this.openGreenBookModal(),
    });
    this.addCommand({
      id: 'repair-images',
      name: '补全当前笔记的图片（重新采集）',
      callback: () => void this.repairActiveNote(),
    });
    this.addCommand({
      id: 'repair-all-images',
      name: '补全所有缺图笔记（批量重新采集）',
      callback: () => void this.repairAllNotes(),
    });
    this.addCommand({
      id: 'toggle-theme',
      name: '切换界面主题（linear ⇄ 紫苏子品牌）',
      callback: async () => {
        this.settings.theme = this.settings.theme === 'brand' ? 'linear' : 'brand';
        await this.saveAll();
        new Notice(`界面主题：${this.settings.theme === 'brand' ? '紫苏子品牌' : 'Linear 中性'}`);
        for (const leaf of this.app.workspace.getLeavesOfType(VIEW_TYPE_WMC)) {
          const v = leaf.view as unknown as { applyTheme?: () => void; render?: () => void };
          v?.applyTheme?.();
          v?.render?.();
        }
      },
    });
    this.addCommand({
      id: 'selftest',
      name: '诊断：登录态 + 公众号接口（分清过期/被限）',
      callback: async () => {
        const ck = normalizeCookie(this.settings.cookie || '');
        const probeBookId = this.settings.accounts[0]?.bookId || this.settings.shelfAccounts[0]?.bookId || 'mpbook';
        const probe = await probeAccess(this.http, ck, probeBookId);
        const tag =
          probe.verdict === 'ok'
            ? '正常'
            : probe.verdict === 'restricted'
              ? '被限（-2041）'
              : probe.verdict === 'expired'
                ? '过期'
                : probe.verdict === 'no-cookie'
                  ? '未登录'
                  : '未知';
        this.pushLog(
          `自检：${tag}｜账号=${probe.account ?? '读不到'}｜列表码=${probe.listCode}｜${probe.hint}`,
          probe.verdict === 'ok' ? 'ok' : 'err',
        );
        for (const leaf of this.app.workspace.getLeavesOfType(VIEW_TYPE_WMC)) {
          const v = leaf.view as unknown as { render?: () => void };
          v?.render?.();
        }
        new Notice(
          `自检结果：${tag}\n账号：${probe.account ?? '读不到'}\n列表接口：${probe.listCode}\n${probe.hint}`,
          12000,
        );
      },
    });
    void this.autoDetectSession();
    this.addCommand({
      id: 'diagnose-login',
      name: '诊断登录态（写入 诊断.txt）',
      callback: () => void this.diagnoseLogin(),
    });
    this.addCommand({
      id: 'backfill',
      name: '归档某个号的全部历史（分批·防风控）',
      callback: () => this.openBackfill(),
    });

    this.addSettingTab(new WMSettingTab(this.app, this));

    // 上次被风控冷却中 → 先不自动开盯采，否则一重启就再撞一次
    if (this.settings.autoStart && this.riskCooldownMin() === 0) this.startWatch(false);
    else if (this.settings.autoStart) this.renderStatus();
  }

  onunload() {
    this.stopWatch(false);
    this.statusEl?.remove();
    this.statusEl = null;
  }

  /* ------------------------------- persistence ------------------------------ */

  async loadAll() {
    const raw = (await this.loadData()) as { settings?: Partial<WMSettings>; state?: WMState } | null;
    this.settings = { ...DEFAULTS, ...(raw?.settings ?? {}) };
    this.state = raw?.state ?? { processed: {} };
    if (!this.state.processed) this.state.processed = {};
    // v4.5.0 一次性迁移：老版本默认「每 30 分钟一轮 × 每轮 8 篇」，3 个号一天就是
    // 上百次列表请求 —— 这正是 -2041 的根因。只迁移一次，之后用户自己怎么调都行。
    if ((this.settings.migrations ?? 0) < 450) {
      if (!this.settings.intervalMin || this.settings.intervalMin < 120) this.settings.intervalMin = 240;
      if (!this.settings.maxPerRun || this.settings.maxPerRun > 3) this.settings.maxPerRun = 3;
      this.settings.migrations = 450;
      void this.saveAll();
    }
    // v4.5.1 一次性清理：旧「到底」判定用「返回条数 < 20」，把大量号错标成 done
    // （表现为只加载 20 篇就显示「已经到底了」）；旧 offset 也按条数累加错过位。
    // 清掉这两张表，用户重新往下滚就能一路翻到该号最早那篇。
    if (!this.state.v451) {
      this.state.accountDone = {};
      this.state.accountOffsets = {};
      this.state.v451 = true;
      void this.saveAll();
    }
  }

  async saveAll() {
    const payload: { settings: WMSettings; state: WMState } = {
      settings: { ...this.settings },
      state: this.state,
    };
    // 防护：永不把不完整的 cookie 写进磁盘（否则会覆盖掉可用登录态）
    const now = checkCookie(this.settings.cookie || '');
    if (!now.ok) {
      const disk = (await this.loadData()) as { settings?: Partial<WMSettings> } | null;
      const prev = disk?.settings?.cookie ?? '';
      if (checkCookie(prev).ok) {
        payload.settings.cookie = prev;
        this.settings.cookie = prev;
      }
    }
    await this.saveData(payload);
  }

  /* --------------------------------- cookie -------------------------------- */

  /** 尝试从 Obsidian(Electron) session 读取 weread cookie；不可用时返回 null */
  async tryReadSessionCookie(): Promise<string | null> {
    try {
      // 运行时按需加载 electron 模块：静态 import 会在移动端直接崩
      const cookies = electronModule()?.remote?.session?.defaultSession?.cookies;
      if (!cookies?.get) return null;
      const list = await cookies.get({ domain: '.weread.qq.com' });
      if (!list?.length) return null;
      return list.map((c) => `${c.name}=${c.value}`).join('; ');
    } catch {
      return null;
    }
  }

  async importSessionCookie(): Promise<boolean> {
    const ck = await this.tryReadSessionCookie();
    if (!ck) return false;
    const chk = checkCookie(ck);
    if (!chk.ok) {
      new Notice(`读到的 Cookie 不完整（缺 ${chk.missing.join(', ')}），已拒绝覆盖现有配置`, 8000);
      return false;
    }
    this.settings.cookie = ck;
    await this.saveAll();
    await this.verifyCookieLive(true);
    return true;
  }

  /* ------------------------------ 补图 / 再采集 ------------------------------ */

  /**
   * 修复一篇笔记的图片：从 source 里的 reviewId 重新拉正文，下载全部图片，
   * 再把笔记里的图片链接重写为带尖括号的相对路径（路径含空格时必需）。
   */
  async repairNote(f: TFile): Promise<{ ok: number; fail: number; total: number }> {
    const md = await this.app.vault.read(f);
    const m = /^source:\s*"?weread:\/\/([^"\n]+)"?/m.exec(md);
    if (!m) throw new Error('这篇笔记里没有 weread 来源标记，无法定位原文');
    const reviewId = m[1].trim();
    const cookie = normalizeCookie(this.settings.cookie || '');
    if (!this.hasLogin()) throw new Error('登录态无效，请先去设置里扫码登录');

    const client = new WereadClient(this.http, cookie);
    const html = await client.getContentHtml(reviewId);
    const { images } = htmlToMarkdown(html);
    if (!images.length) throw new Error('正文里没有找到图片');

    const base = safeFileName(f.basename);
    const parentDir = f.parent?.path && f.parent.path !== '/' ? f.parent.path : this.settings.outputDir;
    const assetDir = normalizePath(`${parentDir}/assets/${base}`);
    await this.ensureFolder(assetDir);

    const localRel: string[] = [];
    let ok = 0;
    let fail = 0;
    for (let i = 0; i < images.length; i++) {
      try {
        const buf = await client.fetchImage(images[i].src);
        const ext = guessExt(buf);
        const name = `img-${String(i + 1).padStart(2, '0')}.${ext}`;
        await this.app.vault.adapter.writeBinary(normalizePath(`${assetDir}/${name}`), buf);
        localRel.push(normalizePath(`assets/${base}/${name}`));
        ok++;
      } catch {
        localRel.push('');
        fail++;
      }
      await sleep(Math.max(600, this.settings.delayContentMs));
    }

    let idx = 0;
    const rewritten = md.replace(/!\[([^\]]*)\]\([^)]*\)/g, (whole, alt) => {
      const rel = localRel[idx++];
      if (!rel) return whole;
      return `![${alt || 'img'}](<${rel}>)`;
    });
    await this.app.vault.modify(f, rewritten);
    return { ok, fail, total: images.length };
  }

  async repairActiveNote(): Promise<void> {
    const f = this.app.workspace.getActiveFile();
    if (!f || f.extension !== 'md') {
      new Notice('先打开一篇公众号笔记，再运行这个命令');
      return;
    }
    const t = new Notice(`正在补全「${f.basename.slice(0, 20)}…」的图片`, 0);
    try {
      const r = await this.repairNote(f);
      t.hide();
      new Notice(`补全完成：成功 ${r.ok} / 共 ${r.total} 张${r.fail ? `，失败 ${r.fail}` : ''}`, 8000);
    } catch (e) {
      t.hide();
      new Notice(`补全失败：${e instanceof Error ? e.message : String(e)}`, 8000);
    }
  }

  /** 扫描笔记里指向不存在文件的图片，逐篇重采 */
  async repairAllNotes(): Promise<void> {
    const folder = this.app.vault.getAbstractFileByPath(this.settings.outputDir);
    const files: TFile[] = [];
    const walk = (node: TAbstractFile) => {
      if (node instanceof TFile) {
        if (node.extension === 'md') files.push(node);
        return;
      }
      if (node instanceof TFolder) {
        for (const child of node.children) walk(child);
      }
    };
    if (folder) walk(folder);
    if (!files.length) {
      new Notice(`「${this.settings.outputDir}」下没有笔记`);
      return;
    }

    const broken: TFile[] = [];
    for (const f of files) {
      const md = await this.app.vault.cachedRead(f);
      const links = [...md.matchAll(/!\[[^\]]*\]\(<?([^)>\n]+)>?\)/g)].map((m) => m[1]);
      const missing = links.some((p) => !p.startsWith('http') && !this.app.vault.getAbstractFileByPath(normalizePath(p)));
      if (missing) broken.push(f);
    }
    if (!broken.length) {
      new Notice('没有发现缺图的笔记 🎉');
      return;
    }

    const t = new Notice(`发现 ${broken.length} 篇缺图，开始补全…`, 0);
    let totalOk = 0;
    for (const f of broken) {
      try {
        const r = await this.repairNote(f);
        totalOk += r.ok;
      } catch {
        /* 单篇失败继续 */
      }
      await sleep(1500);
    }
    t.hide();
    new Notice(`补全完成：${broken.length} 篇 · 共下载 ${totalOk} 张图`, 10000);
  }

  /** 往笔记末尾追加内容（AI 处理结果写回） */
  async appendToNote(path: string, text: string): Promise<void> {
    const f = this.app.vault.getAbstractFileByPath(path);
    if (!f || !(f instanceof TFile)) throw new Error('笔记不存在');
    await this.app.vault.append(f, text);
  }

  /** 跑一遍本地 Agent CLI（流式回调）。默认 Hermes，可切 Claude Code / Codex / Kimi / Gemini / Cursor / 自定义 */
  async runAgent(prompt: string, onChunk?: (t: string) => void): Promise<{ code: number; out: string; err: string; cmd: string }> {
    // 运行时按需加载 child_process：静态 import 会在移动端直接崩
    const spawn = childProcessModule()?.spawn;
    if (!spawn) throw new Error('当前环境不支持执行本地命令（仅桌面端可用）');

    const cfg = this.settings.agent || { preset: 'hermes', cmd: '', args: [], cwd: '' };
    const preset = AGENT_PRESETS.find((p) => p.id === cfg.preset) || AGENT_PRESETS[0];
    const cmd = (cfg.preset === 'custom' && cfg.cmd ? cfg.cmd : preset.cmd).trim();
    const rawArgs = cfg.preset === 'custom' && cfg.args?.length ? cfg.args : preset.args;
    if (!cmd) throw new Error('还没配置 Agent 命令');
    const args = rawArgs.map((a) => a.replace('{prompt}', prompt));

    // Obsidian 是 GUI 进程，PATH 往往只有 /usr/bin:/bin —— 必须手工补全
    const home = nodeOs()?.homedir?.() || '';
    const baseEnv = processEnv();
    const env = {
      ...baseEnv,
      PATH: ['/opt/homebrew/bin', '/usr/local/bin', home ? `${home}/.local/bin` : '', home ? `${home}/.kimi-code/bin` : '', '/usr/bin', '/bin', '/usr/sbin', '/sbin']
        .filter(Boolean)
        .join(':'),
    };
    const cwd = cfg.cwd || vaultBasePath(this.app.vault.adapter) || undefined;

    return new Promise((resolve) => {
      let out = '';
      let err = '';
      let child: CliChild;
      try {
        child = spawn(cmd, args, { cwd, env });
      } catch (e) {
        resolve({ code: -1, out: '', err: String(e), cmd });
        return;
      }
      child.stdout?.on('data', (d) => {
        const s = d.toString();
        out += s;
        onChunk?.(s);
      });
      child.stderr?.on('data', (d) => {
        err += d.toString();
      });
      child.on('error', (e) => resolve({ code: -1, out, err: `${err}\n${String(e)}`.trim(), cmd }));
      child.on('close', (code) => resolve({ code: code ?? -1, out, err, cmd }));
    });
  }

  /** 批量下载选中的文章（只下选的，不碰其他） */
  async archiveMany(rids: string[]): Promise<{ ok: number; fail: number }> {
    const cookie = normalizeCookie(this.settings.cookie || '');
    if (!this.hasLogin()) throw new Error('登录态无效，请先扫码登录');
    const client = new WereadClient(this.http, cookie);
    let ok = 0;
    let fail = 0;
    const t = new Notice(`开始下载 ${rids.length} 篇…`, 0);
    for (let i = 0; i < rids.length; i++) {
      const rid = rids[i];
      const d = this.state.discovered?.[rid];
      if (!d) {
        fail++;
        continue;
      }
      try {
        const done = await this.fetchOne(client, { name: d.account, bookId: '' }, {
          reviewId: rid,
          title: d.title,
          time: d.time,
          readNum: d.readNum,
          likeNum: d.likeNum,
          picUrl: d.picUrl,
          mpName: d.account,
        });
        if (done) ok++;
        else fail++;
      } catch (e) {
        if (e instanceof RiskError) {
          t.hide();
          this.markRisk(e.code);
          this.riskNotice(e);
          new Notice(`已停止下载（成功 ${ok} 篇）`, 9000);
          break;
        }
        if (e instanceof BudgetError) {
          t.hide();
          new Notice(`${e.message}（本轮已成功 ${ok} 篇）`, 12000);
          break;
        }
        fail++;
      }
      t.setMessage(`下载中 ${i + 1}/${rids.length} · 成功 ${ok}`);
      await sleep(this.settings.delayContentMs);
    }
    t.hide();
    await this.saveAll();
    this.notifyViews();
    return { ok, fail };
  }

  /* ------------------------------ 扫码登录 ------------------------------ */

  /**
   * 加载某个号的文章列表。reset=true 从第一页开始（首屏秒开 20 条），
   * 之后由 loadMoreForAccount 增量续拉（对齐网页版的滚动加载体验）。
   */
  async fetchAccountList(name: string, reset = true): Promise<number> {
    const acc =
      this.settings.accounts.find((a) => a.name === name) ||
      this.settings.shelfAccounts.find((a) => a.name === name);
    if (!acc?.bookId) return 0;
    const cookie = normalizeCookie(this.settings.cookie || '');
    if (!this.hasLogin()) return 0;
    // 冷却期内一律不打接口：每点一次公众号、每轮自动更新都在加重风控，
    // -2041 会因此升级成 -2012（账号被判会话失效），越救越糟。
    const cd = this.riskCooldownMin();
    if (cd > 0) {
      new Notice(`风控冷却中：还需 ${cd} 分钟（${this.settings.riskBlock?.code ?? ''}）。这期间刷新不会成功，别再点。`, 8000);
      return 0;
    }
    const client = new WereadClient(this.http, cookie);
    // 翻页节流：单页 ≥2.5 秒、每分钟 ≤8 次，防止滚动手势或自动增量连发把会话打成 -2012
    await this.pageGate();
    if (!this.state.discovered) this.state.discovered = {};
    if (!this.state.accountOffsets) this.state.accountOffsets = {};
    if (!this.state.accountDone) this.state.accountDone = {};
    if (reset) {
      // 重新从第一页开始：offset 归零，「到底」标记复位（否则重进这个号还停在到底状态）
      this.state.accountOffsets[acc.name] = 0;
      this.state.accountDone[acc.name] = false;
    }
    const offset = this.state.accountOffsets[acc.name] || 0;
    try {
      const items = await client.listArticles(acc.bookId, offset);
      let added = 0;
      for (const it of items) {
        if (!this.state.discovered[it.reviewId]) {
          this.state.discovered[it.reviewId] = {
            account: acc.name,
            title: it.title,
            time: it.time,
            readNum: it.readNum,
            likeNum: it.likeNum,
            picUrl: it.picUrl,
          };
          added++;
        }
      }
      // ① offset 按服务端页槽位（20）推进，不按返回条数累加 —— 实测这个接口会因过滤
      //    少返回（20/19/9 都见过），按 items.length 累加会错位、重复或漏文章。
      this.state.accountOffsets[acc.name] = nextOffset(offset);
      // ② 「到底」唯一判据：服务端返回 0 条。少于 20 条不等于到底
      //    （孙可可keke offset=40 只回 9 条，offset=60 才是 0 条）。
      if (isExhausted(items.length)) {
        this.state.accountDone[acc.name] = true;
        delete this.state.accountOffsets[acc.name];
      }
      if (added || reset) await this.saveAll();
      this.noteRiskCleared(); // 能拉到列表 = 账号没被限，把「连续撞墙次数」清零
      this.notifyViews();
      if (reset && added) new Notice(`「${name}」首批 ${items.length} 篇已就绪，往下滚继续加载`, 5000);
      return items.length;
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      if (e instanceof RiskError) {
        this.markRisk(e.code);
        this.riskNotice(e, name);
      } else if (e instanceof BudgetError) {
        new Notice(msg, 12000);
        // 抛给视图：底部要显示「今日翻页额度用完」，不能装成「已经到底了」
        throw e;
      } else {
        new Notice(`加载「${name}」失败：${msg}`, 7000);
      }
      return 0;
    }
  }

  /** 滚到底时续拉下一页（20 条一页，与网页版一致） */
  /**
   * 静默增量同步：只拉最新几页，和本地缓存对比。
   * 一旦某页全是已知文章，说明作者没有新发（存量列表是固定的），立即停。
   * 这样选号时无需重新翻全部历史。
   */
  async syncNewArticles(name: string, maxPages = 5): Promise<number> {
    const acc =
      this.settings.accounts.find((a) => a.name === name) ||
      this.settings.shelfAccounts.find((a) => a.name === name);
    if (!acc?.bookId) return 0;
    const cookie = normalizeCookie(this.settings.cookie || '');
    if (!this.hasLogin()) return 0;
    const client = new WereadClient(this.http, cookie);
    // 翻页节流：单页 ≥2.5 秒、每分钟 ≤8 次，防止滚动手势或自动增量连发把会话打成 -2012
    await this.pageGate();
    if (!this.state.discovered) this.state.discovered = {};
    let added = 0;
    let offset = 0;
    for (let page = 0; page < maxPages; page++) {
      let items: ArticleItem[];
      try {
        items = await client.listArticles(acc.bookId, offset);
      } catch (e) {
        if (e instanceof RiskError) {
          this.markRisk(e.code);
          this.riskNotice(e, name);
        } else if (e instanceof BudgetError) {
          new Notice(e.message, 10000);
        }
        break;
      }
      if (!items.length) break;
      let fresh = 0;
      for (const it of items) {
        if (!this.state.discovered[it.reviewId]) {
          this.state.discovered[it.reviewId] = {
            account: acc.name,
            title: it.title,
            time: it.time,
            readNum: it.readNum,
            likeNum: it.likeNum,
            picUrl: it.picUrl,
          };
          fresh++;
        }
      }
      added += fresh;
      if (fresh === 0) break; // 整页都认识 → 没有更新的了
      offset = nextOffset(offset); // 与列表接口的页槽位一致，别按返回条数累加
      await sleep(this.settings.delayListMs || 1200);
    }
    if (added) {
      await this.saveAll();
      this.notifyViews();
    }
    return added;
  }

  async loadMoreForAccount(name: string): Promise<{ added: number; got: number; exhausted: boolean }> {
    const before = Object.keys(this.state.discovered || {}).length;
    const got = await this.fetchAccountList(name, false);
    const after = Object.keys(this.state.discovered || {}).length;
    // exhausted 只认服务端返回空 —— 视图据此显示「已经到底了」，别再用 got < 20 猜
    return { added: after - before, got, exhausted: !!this.state.accountDone?.[name] };
  }

  /** 登出：清本地登录态 + 清 Electron session 里 weread 域 cookie（不清的话重扫码还是旧账号） */
  /**
   * 真正清掉「Obsidian 里那个浏览器」的 weread 登录态。
   *
   * 为什么必须要这一步（2026-10-19 实测）：登出后 `~/Library/Application Support/obsidian/Cookies`
   * 里 `wr_vid` / `wr_skey` / `wr_rt` 仍然在（`is_httponly=1`，更新于登录那一刻）。
   * `clearStorageData({ origin })` 按 origin 过滤**删不掉** `domain=.weread.qq.com` 这类域 cookie，
   * 于是插件一登出、只要再读一次 session，旧登录态就被重新捞回来 —— 用户看到的就是「登不干净」。
   *
   * 所以这里逐个 `cookies.remove(url, name)` 显式删除，再清站点存储（localStorage/IndexedDB/
   * Service Worker/缓存），最后回读一次确认。
   */
  private async wipeWereadSession(): Promise<{ removed: number; leftSession: number; leftDisk: string[] }> {
    const session = electronModule()?.remote?.session?.defaultSession;
    const store = session?.cookies;
    let removed = 0;
    const tried = new Set<string>();

    // ① 全量取该 session 的所有 cookie，按域名筛。
    //    比 `{ url }` / `{ domain }` 过滤更不容易漏：domain=.weread.qq.com + path=/web/xxx
    //    这类组合用 url 过滤时会静默漏删，而它们正是 wr_skey 的藏身处。
    const hits = await this.listWereadSessionCookies();
    for (const c of hits) {
      const host = (c.domain || 'weread.qq.com').replace(/^\./, '');
      const path = c.path || '/';
      // Electron 的 remove(url, name) 要求 url 精确匹配 domain/path/secure：真身 + 兜底各试一遍
      for (const url of [
        c.url || `https://${host}${path}`,
        `https://${host}/`,
        `https://i.weread.qq.com${path}`,
        'https://weread.qq.com/',
      ]) {
        const key = `${url}|${c.name}`;
        if (tried.has(key)) continue;
        tried.add(key);
        try {
          await store?.remove?.(url, c.name);
          removed++;
        } catch {
          /* 该 url 下没有这个 cookie 时也会抛，忽略 */
        }
      }
    }

    // ② 兜底：老路子按 filter 枚举（应对某些 Electron 版本 cookies.get({}) 不给全量）
    try {
      if (store?.get && store.remove) {
        const names = new Set<string>();
        for (const filter of [
          { url: 'https://weread.qq.com/' },
          { domain: '.weread.qq.com' },
          { domain: 'weread.qq.com' },
          { domain: 'i.weread.qq.com' },
        ]) {
          const list = (await store.get(filter).catch(() => [])) ?? [];
          for (const c of list) names.add(c.name);
        }
        for (const name of names) {
          for (const url of ['https://weread.qq.com/', 'https://i.weread.qq.com/']) {
            try {
              await store.remove(url, name);
            } catch {
              /* 忽略 */
            }
          }
        }
      }
    } catch {
      /* 非 Electron 环境 */
    }

    // ③ 清站点存储：localStorage / IndexedDB / SW 里也留着登录痕迹，不清会「看着像没退」
    try {
      for (const origin of ['https://weread.qq.com', 'https://i.weread.qq.com']) {
        await session?.clearStorageData?.({
          origin,
          storages: ['cookies', 'localstorage', 'indexeddb', 'cachestorage', 'serviceworkers', 'websql'],
        });
      }
    } catch {
      /* noop */
    }

    // ④ 关键：把删除落盘。不 flushStore 时内存删了、磁盘 Cookies 库里的旧行还在，
    //    下一次 readCookiesFromStore() 又把 wr_vid/wr_skey/wr_rt 读回来 ——
    //    这正是「退出了、一刷新又登录着」的物理原因。
    try {
      await store?.flushStore?.();
    } catch {
      /* 老 Electron 没有这个方法 */
    }
    await sleep(350);

    const leftSession = (await this.listWereadSessionCookies()).length;
    let leftDisk: string[] = [];
    try {
      leftDisk = await this.readCookieNamesFromStore();
    } catch {
      /* 读不到就当没有 */
    }
    return { removed, leftSession, leftDisk };
  }

  /** 会话里现存的 weread cookie（含 HttpOnly 的 wr_vid/wr_skey/wr_rt） */
  private async listWereadSessionCookies(): Promise<CookieItem[]> {
    try {
      const store = electronModule()?.remote?.session?.defaultSession?.cookies;
      const all = (await store?.get?.({})) ?? [];
      return all.filter((c) => /(^|\.)weread\.qq\.com$/i.test(c.domain || ''));
    } catch {
      return [];
    }
  }

  /** 磁盘 cookie 库里现存的 weread 键名（登出是否真落盘的证据） */
  private async readCookieNamesFromStore(): Promise<string[]> {
    const rows = await this.cookieDbQuery(
      "SELECT name FROM cookies WHERE host_key LIKE '%weread.qq.com' AND length(value) > 0;",
    );
    return [...new Set(rows)].sort();
  }

  /**
   * 硬验证：用 Obsidian 浏览器会话（此时 cookie 已清空）去打微信读书的用户端点。
   * true  = 服务端也不认这个会话了（-2010 用户不存在）→ 网页端确实退出了
   * false = 服务端仍认（说明清得不干净）
   * null  = 这个 Electron 版本没有 session.fetch，无法验证（退回 cookie 计数判断）
   */
  private async verifySessionLoggedOut(vid: string): Promise<boolean | null> {
    const session = electronModule()?.remote?.session?.defaultSession;
    if (!session?.fetch) return null;
    try {
      const r = await session.fetch(`https://weread.qq.com/web/user?userVid=${vid || '0'}`, {
        headers: { Referer: 'https://weread.qq.com/', Accept: 'application/json, text/plain, */*' },
      });
      const txt = await r.text();
      if (/-2010|-2003/.test(txt) || /用户不存在/.test(txt)) return true;
      // 只有明确看到「用户档案」才算服务端仍认这个会话；其他响应一律当「验证不了」，
      // 免得拿一次空响应误报「退出失败」吓用户。
      if (/"userVid"\s*:\s*\d+/.test(txt) && /"name"\s*:/.test(txt)) return false;
      return null;
    } catch {
      return null;
    }
  }

  /** 关掉所有可能把 cookie 续期写回来的登录表面（扫码 modal / 远程 BrowserWindow） */
  private closeLoginSurfaces(): void {
    this.loginPolling = false;
    try {
      this.loginModal?.close();
    } catch {
      /* 用户已手动关闭 */
    }
    this.loginModal = null;
    try {
      const w = this.loginWin;
      if (w && !w.isDestroyed?.()) w.close();
    } catch {
      /* noop */
    }
    this.loginWin = null;
  }

  async logout(): Promise<NonNullable<WMSettings['lastWipe']>> {
    // 正在盯采就先停掉，否则空 cookie 的轮询会刷一堆 -2012 错误
    if (this.timer !== null) this.stopWatch(false);

    // 先记住要验证的 vid（清空后就没了）
    const rawCk = normalizeCookie(this.settings.cookie || '');
    const vidFromCookie = (rawCk.split(';').map((x) => x.trim()).find((x) => x.startsWith('wr_vid=')) || '').slice(7);
    const vid = (this.settings.loginProfile?.vid || vidFromCookie || '').trim();

    // 关窗口必须在清 cookie 之前：扫码窗口还开着时，站点会周期性续期 wr_skey，
    // 删掉之后又被页面写回来 —— 这是「退了但一看还是登录着」的第二个物理原因。
    this.closeLoginSurfaces();

    // 浏览器会话不清干净，登出就是假的：随便读一次 session 旧登录态就回来了
    const wiped = await this.wipeWereadSession().catch(() => ({
      removed: 0,
      leftSession: -1,
      leftDisk: [] as string[],
    }));

    this.settings.cookie = '';
    this.settings.wereadApiKey = '';
    this.settings.loginProfile = undefined;
    // 关掉 http 兜底的「session 自动接管」：不清这个，下次请求会自动回退到浏览器会话
    this.settings.useSession = false;
    // 防复活开关：autoDetectSession 看到它就闭嘴，否则重启 Obsidian 又自动登录回来
    this.settings.sessionOptOut = true;
    // 网页登录态是上一次实测结果，登出后必须回到「未检测」，否则界面还显示正常
    this.settings.webLoginOk = undefined;
    this.settings.webLoginVerdict = undefined;
    this.settings.webLoginAt = undefined;
    this.settings.webLoginMsg = '';
    // 切换账号必须清掉旧账号的书架/勾选/文章索引，否则两个账号数据混在一个视图里
    this.settings.accounts = [];
    this.settings.shelfAccounts = [];
    // 换了账号，旧账号的风控冷却不该跟着走
    this.settings.riskBlock = undefined;
    this.state.discovered = {};
    this.state.read = {};
    this.state.summaries = {};
    this.state.processed = {};
    try {
      const avatarPath = `${this.manifest.dir}/avatar.jpg`;
      if (await this.app.vault.adapter.exists(avatarPath)) await this.app.vault.adapter.remove(avatarPath);
    } catch {
      /* noop */
    }

    // 硬验证：拿「已清空 cookie 的 Obsidian 会话」再打一次用户端点。
    // 服务端回 -2010「用户不存在」= 网页端确实退出了，不是我们自以为清了。
    const serverLoggedOut = await this.verifySessionLoggedOut(vid).catch(() => null);

    const clean = wiped.leftSession <= 0 && wiped.leftDisk.length === 0;
    const report: NonNullable<WMSettings['lastWipe']> = {
      at: Date.now(),
      removed: wiped.removed,
      leftSession: Math.max(0, wiped.leftSession),
      leftDisk: wiped.leftDisk,
      serverLoggedOut,
      msg: clean
        ? serverLoggedOut === true
          ? '浏览器会话已登出（服务端实测不认了，0 残留）'
          : serverLoggedOut === false
            ? '本地 cookie 已清空，但服务端仍认这个会话 —— 请重启 Obsidian 后再退一次'
            : '浏览器会话已清空（本版 Electron 无法做服务端验证）'
        : `会话残留 ${Math.max(0, wiped.leftSession)} 项${wiped.leftDisk.length ? ` · 磁盘残留 ${wiped.leftDisk.join('/')}` : ''}`,
    };
    this.settings.lastWipe = report;

    await this.saveAll();
    this.renderStatus();
    this.notifyViews(); // 立刻清掉旧账号的头像 / 昵称 / 订阅列表残影
    this.settingsRefresh?.(); // 设置页也要当场重绘，否则还挂着旧头像 / 昵称
    this.emitWatch();

    if (!clean) {
      // 不假装干净：清不掉就直说，别让用户以为已经登出
      new Notice(
        `浏览器会话里还留着 ${report.leftSession} 项微信读书 cookie（已尝试删除 ${wiped.removed} 项）。` +
          '请重启 Obsidian 后再退出一次，或手动在插件里重新扫码覆盖。',
        14000,
      );
    }
    return report;
  }

  /** 退出登录（命令面板 / 顶部按钮 / 设置页共用）：清干净后让用户自己重新扫码 */
  async logoutAccount(): Promise<void> {
    const r = await this.logout();
    if (r.leftSession > 0 || r.leftDisk.length > 0) return; // logout 里已经给过「清不干净」的提示
    new Notice(
      `已退出：插件凭据、官方 Key、书架缓存、头像，以及 Obsidian 里的微信读书登录态都已清空` +
        `${r.serverLoggedOut === true ? '（服务端实测已不认这个会话）' : ''}。现在点「扫码登录」就是全新扫码。`,
      9000,
    );
  }

  /**
   * 真实窗口登录：对齐 zhaohongxuan/obsidian-weread-plugin（MIT, 2.3k stars）的做法 ——
   * `require('electron').remote` → `new BrowserWindow()` → 读 `webContents.session.cookies`。
   *
   * 关键差别：session.cookies 能拿到 **HttpOnly** 的 wr_vid / wr_skey / wr_rt；
   * 内嵌 webview 里的 `document.cookie` 永远拿不到它们（2026-10-19 实测 is_httponly=1），
   * 这正是「扫码了却一直提示还缺 wr_vid/wr_skey/wr_rt」的根因。
   *
   * 返回 false 表示宿主没有 remote（被裁掉 / 移动端），调用方退回内嵌 webview。
   */
  private async startRemoteLogin(): Promise<boolean> {
    const remote = electronModule()?.remote;
    const RemoteWindow = remote?.BrowserWindow;
    if (!RemoteWindow) return false;
    let win: RemoteWindowLike;
    try {
      win = new RemoteWindow({
        parent: remote?.getCurrentWindow?.(),
        width: 960,
        height: 560,
        title: '登录微信读书',
      });
      this.loginWin = win;
      // #login 让登录面板（二维码）直接展开，省得用户自己找入口
      await win.loadURL('https://weread.qq.com/#login').catch(() => undefined);
    } catch {
      return false;
    }

    this.loginPolling = true;
    void (async () => {
      const t0 = Date.now();
      while (this.loginPolling && Date.now() - t0 < 6 * 60 * 1000) {
        await sleep(1500);
        const ck = await this.readCookiesFromRemote();
        if (!ck || !checkCookie(ck).ok) continue;
        this.settings.cookie = ck;
        this.settings.useSession = false;
        const probe = await this.verifyCookieLive(false).catch(() => null);
        const alive = !!probe && (probe.verdict === 'ok' || probe.verdict === 'restricted');
        if (!alive) continue;
        this.loginPolling = false;
        this.settings.sessionOptOut = false; // 新登录已生效，解除「不许自动捞会话」的闸
        this.settings.riskBlock = undefined; // 新会话重新判定风控，不沿用旧冷却
        try {
          if (!win.isDestroyed?.()) win.close();
        } catch {
          /* 用户已手动关闭 */
        }
        this.loginWin = null;
        const key = await this.refreshApiKey().catch(() => null);
        const prof = await this.refreshProfile().catch(() => null);
        const n = await this.syncAccountsFromShelf().catch(() => 0);
        const web = await this.checkWebLogin().catch(() => ({ ok: false, msg: '未知' }));
        this.notifyViews();
        this.renderStatus();
        this.emitWatch();
        new Notice(
          `登录成功${prof?.name ? `：${prof.name}` : ''}${key ? ' · 已换出官方 Key' : ''}${
            n ? ` · 书架 ${n} 个` : ''
          }${web.ok ? ' · 列表可用' : ` · 列表仍不通：${web.msg}`}`,
          web.ok ? 10000 : 16000,
        );
        return;
      }
    })();
    return true;
  }

  /** 从 defaultSession 读 cookie（含 HttpOnly；内嵌 webview 与真实窗口都落在这里） */
  private async readCookiesFromRemote(): Promise<string | null> {
    try {
      const cookies = electronModule()?.remote?.session?.defaultSession?.cookies;
      if (!cookies?.get) return null;
      const list = (await cookies.get({ url: 'https://weread.qq.com/' })) ?? [];
      if (!list.length) return null;
      return normalizeCookie(list.map((c) => `${c.name}=${c.value}`).join('; '));
    } catch {
      return null;
    }
  }

  /**
   * 内嵌扫码登录。
   *
   * 教训 1（Windows 点扫码却跳系统浏览器）：不能用 window.open 开 weread.qq.com ——
   * Obsidian 桌面端用 setWindowOpenHandler 把 window.open 一律转交系统默认浏览器，
   * 登录态落在浏览器 session 里，插件侧读不到，必须走内嵌 webview。
   *
   * 教训 2（2026-10-19「小窗白色、页面点不动、找不到二维码」）：原实现先创建游离（未挂载）
   * 的 webview 并设好 src，之后才 modal.open()。部分 Electron/Obsidian 组合下 guest 不加载，
   * 表现为白框、无法滚动、点哪都没反应。现在改为：先 open() → 下一帧把 webview 挂进已挂载的
   * DOM → 再设 src；并加 15 秒 dom-ready 看门狗、失败诊断行与两条手动出路。
   *
   * 教训 3（2026-10-19「弹窗刚点就自己消失」）：原判据只看 document.cookie 里有没有
   * wr_skey/wr_vid —— 过期的旧登录态同样带着这两个键，于是 dom-ready 当场判定成功并 close()，
   * 用户永远看不到二维码。现在改为：打开时给 cookie 拍快照，只有「cookie 变了」或
   * 「旧 cookie 经真实接口验证仍然有效」才收工；任何一次收工都必须先过 verifyCookieLive()。
   */
  startIframeLogin(): void {
    const self = this;

    // 单例：命令/按钮可被连点，叠两个一样的窗口会被当成渲染 bug
    if (this.loginModal) {
      try {
        this.loginModal.close();
      } catch {
        /* noop */
      }
      this.loginModal = null;
    }

    const modal = new Modal(this.app);
    this.loginModal = modal;
    modal.titleEl.setText('扫码登录微信读书');
    modal.modalEl.addClass('wmc-login-modal');

    const box = modal.contentEl.createDiv('wmc-login-iframe-box');
    box.createDiv({
      cls: 'wmc-login-tip',
      text: '在下面窗口里用微信扫码。检测到登录态后会自动关闭并同步书架，不需要复制任何东西。',
    });
    const status = box.createDiv({ cls: 'wmc-login-status', text: '正在打开窗口…' });
    const frameHost = box.createDiv('wmc-login-frame-host');
    const diag = box.createDiv({ cls: 'wmc-login-diag' });
    const manual = box.createEl('button', { cls: 'wmc-hero-btn', text: '我已经扫码了，立即同步' });
    const actions = box.createDiv('wmc-login-actions');
    const qrBtn = actions.createEl('button', { cls: 'wmc-login-link', text: '没看到二维码？点这里' });
    const reloadBtn = actions.createEl('button', { cls: 'wmc-login-link', text: '重新加载窗口' });
    const browserBtn = actions.createEl('button', { cls: 'wmc-login-link', text: '在浏览器里打开' });

    let wv: WebviewElement | null = null;
    let baseline = ''; // 打开那一刻的 cookie 快照：用来区分「旧登录态」和「这次扫码」
    let baselineTaken = false;
    let ready = false;
    let finished = false;
    let lastLiveProbe = 0;
    const timers: number[] = [];

    const showDiag = (msg: string): void => {
      diag.setText(msg);
      diag.addClass('is-on');
      actions.removeClass('is-off');
    };

    this.loginPolling = true;
    modal.open(); // 顺序关键：先把 modal 挂进文档，再把 webview 挂进已挂载的 DOM

    /**
     * 微信读书首页默认只渲染书架/热搜，二维码藏在「登录」入口后面（.login_qrcode_container）。
     * 不点开它，用户就会对着一个没有码的首页发呆 —— 2026-10-19 的真实反馈即此。
     * 已经在登录态时这里直接返回 'qr'，不会重复点。
     */
    async function openLoginPanel(): Promise<boolean> {
      if (!wv) return false;
      try {
        const r = await wv.executeJavaScript(`(() => {
          if (document.querySelector('.login_qrcode_container')) return 'qr';
          const nodes = Array.from(document.querySelectorAll('a,button,div,span'));
          const hit = nodes.find((el) => {
            const t = (el.textContent || '').trim();
            return (t === '登录' || t === '立即登录' || t === '登录/注册') && el.offsetParent;
          });
          if (hit) { hit.click(); return 'clicked'; }
          return 'none';
        })()`);
        return r === 'qr' || r === 'clicked';
      } catch {
        return false;
      }
    }

    function attach(): void {
      try {
        const el = createWebviewElement();
        el.className = 'wmc-login-frame';
        el.setAttribute('allowpopups', 'false');
        frameHost.appendChild(el);
        wv = el;
      } catch (err) {
        wv = null;
        showDiag(`创建 webview 失败：${String(err).slice(0, 120)}`);
      }
      const el = wv;
      if (!el) {
        status.setText('这个 Obsidian 环境没能创建内嵌窗口。请点「在浏览器里打开」登录后，用设置里的「粘贴 Cookie」。');
        return;
      }

      el.addEventListener('dom-ready', () => {
        ready = true;
        timers.length = 0;
        actions.addClass('is-off');
        status.setText('等待扫码…');
        void (async () => {
          if (baselineTaken) {
            await finish();
            return;
          }
          baselineTaken = true;
          baseline = await collectCookie();
          // 首页不会自己弹二维码：cookie 不全时先把登录面板点开
          if (!checkCookie(normalizeCookie(baseline)).ok) {
            const ok = await openLoginPanel();
            status.setText(ok ? '等待扫码…（二维码在窗口里）' : '等待扫码…（没找到登录入口，可点下方「重新加载窗口」）');
          }
          // 旧登录态若本来就在、且服务端仍认，直接收工；认不了就留在原地等用户重扫
          await finish();
        })();
      });
      el.addEventListener('did-navigate', () => void finish());
      el.addEventListener('did-navigate-in-page', () => void finish());
      el.addEventListener('did-fail-load', (ev) => {
        const e = ev as unknown as { errorCode?: number; errorDescription?: string };
        showDiag(`页面加载失败：${e?.errorCode ?? '?'} ${e?.errorDescription ?? ''}`);
        status.setText('登录页没加载出来，点「重新加载窗口」再试，或改用浏览器登录后粘贴 Cookie。');
      });

      // 挂载完成、下一帧再设 src —— 游离状态下设 src 会让部分 Electron 版本渲染白框
      window.requestAnimationFrame(() => {
        try {
          el.setAttribute('src', 'https://weread.qq.com/#login');
        } catch (err) {
          showDiag(`设置登录页地址失败：${String(err).slice(0, 120)}`);
        }
      });

      timers.push(
        window.setTimeout(() => {
          if (ready) return;
          showDiag('dom-ready 15 秒未触发：可能是网络被拦，或当前 Obsidian 版本限制 webview 加载第三方站点。');
          status.setText('内嵌窗口还没加载出来。可以先点「在浏览器里打开」，或点「重新加载窗口」。');
        }, 15000),
      );
    }

    /** 探测一次；只有通过真实接口校验才关窗 */
    /** document.cookie + cookie 库合并：HttpOnly 的三个键只能从库里拿到 */
    async function collectCookie(): Promise<string> {
      let fromJs = '';
      try {
        const raw = await wv?.executeJavaScript('document.cookie');
        fromJs = typeof raw === 'string' ? raw : '';
      } catch {
        /* 页面还没加载完 */
      }
      // ① 真实 session（含 HttpOnly，最正）
      const fromSession = (await self.readCookiesFromRemote().catch(() => null)) || '';
      // ② Obsidian 的 Chromium cookie 库（remote 不可用时的等价来源）
      const fromStore = (await self.readCookiesFromStore().catch(() => null)) || '';
      const base = fromSession || fromStore;
      if (!base) return normalizeCookie(fromJs);
      if (!fromJs) return normalizeCookie(base);
      return normalizeCookie(self.mergeCookies(base, fromJs));
    }

    async function finish(): Promise<boolean> {
      if (finished || !wv) return finished;
      const str = await collectCookie();
      const chk = checkCookie(str);
      if (!str || !chk.ok) {
        status.setText(`等待扫码…（还缺 ${chk.missing.join('、') || '登录态'}）`);
        return false;
      }
      if (Date.now() - lastLiveProbe < 12000) return false; // 别把接口探针打成每两秒一轮
      lastLiveProbe = Date.now();
      const changed = baseline !== '' && str !== baseline;

      const prevCookie = self.settings.cookie;
      const prevUseSession = !!self.settings.useSession;
      // 探针只能读 settings.cookie，所以先临时挂上；验证不通过就还原 ——
      // 否则一份过期 cookie 会被写进设置，界面永远显示「登录不完整 / 已失效」。
      self.settings.cookie = str;
      self.settings.useSession = false;
      const probe = await self.verifyCookieLive(false).catch(() => null);
      // restricted = 登录态有效、只是「公众号接口」对这个账号限流（-2041）。
      // 这种情况扫码也救不了，必须当成功收工，并在 Notice 里说清是限流而不是没登录。
      const alive = !!probe && (probe.verdict === 'ok' || probe.verdict === 'restricted');
      if (!alive) {
        self.settings.cookie = prevCookie;
        self.settings.useSession = prevUseSession;
        await self.saveAll().catch(() => undefined);
        status.setText(
          changed
            ? `已拿到 Cookie，但接口还不通（${probe ? probe.hint : '无响应'}）：点「我已经扫码了，立即同步」重试`
            : '检测到一份旧登录态，但接口已经不通 —— 请在下方扫码刷新',
        );
        return false;
      }
      return succeed();
    }

    async function succeed(): Promise<boolean> {
      finished = true;
      self.loginPolling = false;
      self.settings.sessionOptOut = false; // 新登录已生效，解除「不许自动捞会话」的闸
      self.settings.riskBlock = undefined; // 新会话重新判定风控，不沿用旧冷却
      timers.length = 0;
      status.setText('登录成功，正在同步…');
      try {
        modal.close();
      } catch {
        /* 用户已手动关闭 */
      }
      const key = await self.refreshApiKey().catch(() => null);
      const prof = await self.refreshProfile().catch(() => null);
      const n = await self.syncAccountsFromShelf().catch(() => 0);
      const web = await self.checkWebLogin().catch(() => ({ ok: false, msg: '未知' }));
      self.notifyViews();
      self.renderStatus();
      self.emitWatch();
      new Notice(
        `登录成功${prof?.name ? `：${prof.name}` : ''}${key ? ' · 已换出官方 Key' : ''}${
          n ? ` · 书架 ${n} 个` : ''
        }${web.ok ? ' · 列表可用' : ` · 列表仍不通：${web.msg}`}`,
        web.ok ? 10000 : 16000,
      );
      return true;
    }

    reloadBtn.addEventListener('click', () => {
      if (!wv) {
        attach();
        return;
      }
      ready = false;
      baselineTaken = false;
      baseline = '';
      lastLiveProbe = 0;
      status.setText('正在重新加载…');
      try {
        wv.setAttribute('src', `https://weread.qq.com/?t=${Date.now()}`);
      } catch {
        /* noop */
      }
    });

    qrBtn.addEventListener('click', () => {
      void (async () => {
        status.setText('正在打开登录二维码…');
        const ok = await openLoginPanel();
        status.setText(ok ? '二维码已打开，用微信扫一下' : '页面里没找到登录入口，点「重新加载窗口」再试');
      })();
    });

    browserBtn.addEventListener('click', () => {
      window.open('https://weread.qq.com/', '_blank');
      new Notice('已在浏览器打开：扫码登录后，把浏览器里的 Cookie 粘贴到插件设置即可完成登录', 12000);
    });

    manual.addEventListener('click', () => {
      void (async () => {
        status.setText('正在检测登录态…');
        lastLiveProbe = 0; // 手动点 = 用户要求立刻探，绕过节流
        if (await finish()) return;
        status.setText('还没检测到有效登录态，再等一下或重扫一次');
      })();
    });

    modal.onClose = () => {
      finished = true;
      self.loginPolling = false;
      timers.length = 0;
      if (self.loginModal === modal) self.loginModal = null;
    };

    attach();

    void (async () => {
      const t0 = Date.now();
      let tries = 0;
      while (self.loginPolling && !finished && Date.now() - t0 < 6 * 60 * 1000) {
        await sleep(1800);
        tries++;
        if (finished) return;
        if (tries <= 8 && tries % 2 === 0 && ready) void openLoginPanel();
        if (tries % 3 === 0 && ready) status.setText(`等待扫码…（已检测 ${tries} 次，登录后会自动关闭）`);
        if (await finish()) return;
      }
      if (finished) return;
      self.loginPolling = false;
      try {
        modal.close();
      } catch {
        /* noop */
      }
      new Notice('等待扫码超时（6 分钟），已关闭窗口', 8000);
    })();
  }

  /** 启动自检：没有 cookie 但 Obsidian session 里已登录 → 自动切 session 模式 */
  async autoDetectSession(): Promise<void> {
    if (this.hasLogin()) return;
    // 用户主动退过登录就别再自动捞：不设这道闸，重启 Obsidian 会把浏览器会话里的
    // 旧登录态重新变成 useSession=true，退出登录等于白点。
    if (this.settings.sessionOptOut) return;
    try {
      if (!(await this.probeSessionLogin())) return;
      this.settings.useSession = true;
      await this.saveAll();
      await this.refreshProfile().catch(() => null);
      await this.syncAccountsFromShelf();
      this.notifyViews();
      this.renderStatus();
      new Notice('已自动识别 Obsidian 内的微信读书登录态', 8000);
    } catch {
      /* 静默 */
    }
  }

  /** 实测「网页登录态」是否真的能用（cookie 字段齐全 ≠ 服务端认账） */
  async checkWebLogin(): Promise<{ ok: boolean; msg: string }> {
    const acc = this.settings.accounts[0] || this.settings.shelfAccounts[0];
    if (!acc?.bookId) return { ok: false, msg: '还没有可测的公众号' };
    try {
      const client = new WereadClient(this.http, normalizeCookie(this.settings.cookie || ''));
      const items = await client.listArticles(acc.bookId, 0);
      const ok = items.length > 0;
      this.settings.webLoginOk = ok;
      this.settings.webLoginVerdict = ok ? 'ok' : 'unknown';
      this.settings.webLoginAt = Date.now();
      this.settings.webLoginMsg = ok ? `列表正常（${items.length} 条）` : '列表返回空';
      await this.saveAll();
      return { ok, msg: this.settings.webLoginMsg };
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      this.settings.webLoginOk = false;
      // -2041 = 账号级限流：登录本身有效，扫码救不了
      this.settings.webLoginVerdict = /-?2041/.test(msg) ? 'restricted' : 'expired';
      this.settings.webLoginAt = Date.now();
      this.settings.webLoginMsg = msg;
      await this.saveAll();
      return { ok: false, msg };
    }
  }

  /* ------------------------------ 翻页节流 ------------------------------- */

  /** 上一次列表请求时间 + 最近一分钟的请求时刻（滑动窗口） */
  private lastPageAt = 0;
  private listHits: number[] = [];

  /**
   * 翻页节流。滚到底是一页接一页，手一抖就连发；实测（2026-10-20）1 分钟内 10 次
   * 列表请求就会被判 `-2012 登录超时` —— 表现是「所有号都加载不出来」，用户会以为
   * 登录坏了又去扫码，越弄越乱。
   *
   * 两道限制：单页最小间隔 2.5 秒；每分钟最多 8 次，超了自动等滑动窗口过去。
   * 正常翻一个几百篇的号会被平滑降速，而不是把会话打死。
   */
  private async pageGate(): Promise<void> {
    const now = Date.now();
    this.listHits = this.listHits.filter((t) => now - t < 60000);
    if (this.listHits.length >= 8) {
      const wait = 60000 - (now - this.listHits[0]) + 500;
      new Notice(`翻页太快：等 ${Math.ceil(wait / 1000)} 秒再继续（请求太密会被判登录超时）`, 6000);
      await sleep(wait);
      this.listHits = [];
    }
    const gap = this.lastPageAt + 2500 - Date.now();
    if (gap > 0) await sleep(gap);
    this.lastPageAt = Date.now();
    this.listHits.push(this.lastPageAt);
  }

  /* ------------------------------ 跨 agent 技能包 ------------------------------ */

  private fsApi(): {
    existsSync?: (p: string) => boolean;
    mkdirSync?: (p: string, o?: unknown) => void;
    writeFileSync?: (p: string, d: string) => void;
    rmSync?: (p: string, o?: unknown) => void;
  } | null {
    const req = nodeRequire();
    if (!req) return null;
    try {
      return req('fs');
    } catch {
      return null;
    }
  }

  /** 本机各 agent 的 skills 目录 + 是否已装 */
  skillTargetStatus(): Array<{ id: string; label: string; path: string; installed: boolean }> {
    const home = nodeOs()?.homedir?.() || '';
    const fs = this.fsApi();
    return SKILL_TARGETS.map((t) => {
      const path = `${home}/${t.dir}/${SKILL_NAME}`;
      return { id: t.id, label: t.label, path, installed: !!fs?.existsSync?.(`${path}/SKILL.md`) };
    });
  }

  /** 库里留的 skill 源目录（任何 agent 都能自己复制过去） */
  skillSourcePath(): string {
    const base = vaultBasePath(this.app.vault.adapter) || '';
    return base ? `${base}/.agent-skills/${SKILL_NAME}` : '';
  }

  private skillFiles(): { md: string; meta: string } | null {
    const base = vaultBasePath(this.app.vault.adapter) || '';
    if (!base) return null;
    return {
      md: renderSkillMd(base, this.settings.outputDir || DEFAULTS.outputDir),
      meta: renderWorkbuddyMeta(),
    };
  }

  /** 一键安装到本机所有 agent 的 skills 目录（同一份 SKILL.md，各家目录不同） */
  async installSkillPack(): Promise<{ ok: string[]; fail: string[]; source: string }> {
    const fs = this.fsApi();
    const files = this.skillFiles();
    if (!fs?.mkdirSync || !fs.writeFileSync || !files) {
      return { ok: [], fail: ['当前环境无法写文件（或拿不到库路径）'], source: '' };
    }
    const ok: string[] = [];
    const fail: string[] = [];
    for (const t of this.skillTargetStatus()) {
      try {
        fs.mkdirSync(t.path, { recursive: true });
        fs.writeFileSync(`${t.path}/SKILL.md`, files.md);
        fs.writeFileSync(`${t.path}/workbuddy.json`, files.meta);
        ok.push(t.label);
      } catch (e) {
        fail.push(`${t.label}：${e instanceof Error ? e.message : String(e)}`);
      }
    }
    // 库里再留一份源：让任何 agent 都能「把 <vault>/.agent-skills/… 复制到你的 skills 目录」一句话自装
    const source = this.skillSourcePath();
    try {
      if (source) {
        fs.mkdirSync(source, { recursive: true });
        fs.writeFileSync(`${source}/SKILL.md`, files.md);
        fs.writeFileSync(`${source}/workbuddy.json`, files.meta);
      }
    } catch {
      /* 库不可写就算了，不阻塞 agent 侧的安装 */
    }
    this.settings.skillInstalledAt = Date.now();
    await this.saveAll();
    return { ok, fail, source };
  }

  /** 只装到某一个 agent（id 见 SKILL_TARGETS） */
  async installSkillTo(id: string): Promise<boolean> {
    const fs = this.fsApi();
    const files = this.skillFiles();
    const t = this.skillTargetStatus().find((x) => x.id === id);
    if (!fs?.mkdirSync || !fs.writeFileSync || !files || !t) return false;
    try {
      fs.mkdirSync(t.path, { recursive: true });
      fs.writeFileSync(`${t.path}/SKILL.md`, files.md);
      fs.writeFileSync(`${t.path}/workbuddy.json`, files.meta);
      this.settings.skillInstalledAt = Date.now();
      await this.saveAll();
      return true;
    } catch {
      return false;
    }
  }

  /** 卸载：只删本 skill 自己的目录，绝不碰别的 skill */
  async uninstallSkillPack(): Promise<string[]> {
    const fs = this.fsApi();
    const done: string[] = [];
    for (const t of this.skillTargetStatus()) {
      if (!t.installed || !fs?.rmSync) continue;
      try {
        fs.rmSync(t.path, { recursive: true, force: true });
        done.push(t.label);
      } catch {
        /* noop */
      }
    }
    return done;
  }

  /* -------------------------------- 请求预算 ------------------------------- */

  /** 今日用量（跨自然日自动归零） */
  private quotaToday(): { day: string; list: number; content: number } {
    const day = ymdNow();
    let q = this.settings.quota;
    if (!q || q.day !== day) {
      q = { day, list: 0, content: 0 };
      this.settings.quota = q;
    }
    return q;
  }

  /** 今日预算上限：按选中的号数给，号越多额度越多，但每号仍受安全线约束 */
  quotaLimits(): { list: number; content: number } {
    const n = Math.max(1, this.settings.accounts.length || 1);
    return { list: n * LIST_QUOTA_PER_ACCOUNT, content: n * CONTENT_QUOTA_PER_ACCOUNT };
  }

  /** 今日用量摘要（设置页展示用，人话） */
  quotaSummary(): string {
    const q = this.quotaToday();
    const lim = this.quotaLimits();
    return `今日已用：列表 ${q.list}/${lim.list} · 正文 ${q.content}/${lim.content}`;
  }

  /**
   * 所有出站请求都从这里过：列表/正文各记一笔，超预算直接抛 BudgetError。
   * 放在 http 层而不是各个业务函数里，是为了不漏路径（翻页、补抓、批量归档都经过这里）。
   */
  private quotaTick(url: string): void {
    const isList = /\/web\/mp\/articles/.test(url);
    const isContent = /\/web\/(?:mp\/)?review\/detail/.test(url);
    if (!isList && !isContent) return;
    const q = this.quotaToday();
    const lim = this.quotaLimits();
    if (isList) {
      if (q.list >= lim.list) {
        throw new BudgetError(`今日列表请求已达上限（${q.list}/${lim.list}）：明天再看，或把「已选公众号」减少一些`);
      }
      q.list += 1;
    } else {
      if (q.content >= lim.content) {
        throw new BudgetError(`今日正文请求已达上限（${q.content}/${lim.content}）：明天再抓，已归档的笔记不受影响`);
      }
      q.content += 1;
    }
    void this.saveAll();
  }

  /* ------------------------------ 风控冷却闸 ------------------------------ */

  /** 冷却剩余分钟（0 = 没在冷却） */
  riskCooldownMin(): number {
    const b = this.settings.riskBlock;
    if (!b) return 0;
    const left = b.until - Date.now();
    return left > 0 ? Math.ceil(left / 60000) : 0;
  }

  /** 撞到风控就记一笔并进入冷却；同一错误码 2 分钟内重复命中不重复写盘 */
  markRisk(code: number): void {
    const b = this.settings.riskBlock;
    if (b && b.code === code && Math.abs(Date.now() - b.at) < 120000) return;
    // 指数退避：连续撞墙时冷却翻倍（60 → 120 → 240 → 封顶 480 分钟）。
    // 固定 1 小时对已经进「小黑屋」的账号太短，用户每小时试一次等于每小时再撞一次。
    const strikes = (this.settings.riskStrikes ?? 0) + 1;
    this.settings.riskStrikes = strikes;
    const base = code === -2041 ? 60 : 15;
    const mins = Math.min(480, base * Math.pow(2, Math.min(strikes - 1, 3)));
    this.settings.riskBlock = { code, at: Date.now(), until: Date.now() + mins * 60000 };
    void this.saveAll();
    this.renderStatus();
    this.emitWatch();
  }

  /** 抓取成功一次就把「连续撞墙次数」清零：别让一次风控永远拉长之后的冷却 */
  noteRiskCleared(): void {
    if (this.settings.riskStrikes) {
      this.settings.riskStrikes = 0;
      void this.saveAll();
    }
  }

  clearRiskBlock(): void {
    if (!this.settings.riskBlock) return;
    this.settings.riskBlock = undefined;
    void this.saveAll();
    this.renderStatus();
    this.emitWatch();
  }

  /**
   * 统一风控提示。别再一律喊「登录过期去扫码」—— -2041 时扫码是白费力气，
   * 用户照着做只会把风控撞得更重（这是之前界面上最误导人的一句）。
   */
  riskNotice(e: RiskError, where = ''): void {
    const at = where ? `「${where}」` : '';
    if (e.code === -2041) {
      new Notice(
        `${at}公众号接口受账号限制（-2041）：登录态本身有效，重扫码也不会好。` +
          '手机微信读书 App 打开该公众号任一篇文章验证一次，或等 24 小时冷却。已暂停请求，避免风控加重。',
        18000,
      );
      return;
    }
    if (e.code === -2012 || e.code === -2010) {
      new Notice(
        `${at}登录态失效（${e.code}）：去设置 → 扫码登录。已暂停请求 15 分钟，避免连环撞风控。`,
        14000,
      );
      return;
    }
    new Notice(`${at}命中风控 ${e.code}：${e.message}`, 12000);
  }

  /** 网页登录态的一行摘要（给设置页/状态条用） */
  webLoginSummary(): string {
    if (this.settings.webLoginOk === undefined) return '未检测（打开设置页会自动测一次）';
    const mins = this.settings.webLoginAt ? Math.round((Date.now() - this.settings.webLoginAt) / 60000) : 0;
    if (this.settings.webLoginOk) return `正常（${mins} 分钟前检测）`;
    if (this.settings.webLoginVerdict === 'restricted') {
      return `受限：账号级限流（-2041），登录本身有效，扫码不会改善 —— 等冷却或换账号`;
    }
    if (this.settings.webLoginVerdict === 'unknown') {
      return `没法确认：${(this.settings.webLoginMsg || '接口无响应').slice(0, 34)}`;
    }
    return `已失效：${(this.settings.webLoginMsg || '').slice(0, 40)}`;
  }

  /**
   * 状态点的语义：绿点只代表「实测可用」，不再代表「凭据写全了」。
   * 未实测 / 限流 / 失效 各给一色，避免「绿点 + 未检测」这种自相矛盾。
   */
  loginDotState(): 'full' | 'restricted' | 'bad' | 'unknown' | 'none' {
    if (this.loginState() === 'none') return 'none';
    if (this.settings.webLoginOk === true) return 'full';
    if (this.settings.webLoginVerdict === 'restricted') return 'restricted';
    if (this.settings.webLoginOk === false) return 'bad';
    return 'unknown';
  }

  /** 是否具备可用登录态：session 模式，或手动 Cookie 完整 */
  hasLogin(): boolean {
    if (this.settings.useSession) return true;
    return checkCookie(normalizeCookie(this.settings.cookie || '')).ok;
  }

  /**
   * 保存 cookie 后用**真实列表接口**再验一次。
   * 「格式完整」不等于「服务端认」——旧版本只判字段存在，于是「四项齐、值全空」的
   * 坏 cookie 在界面上显示已登录，一抓就 -2012。这里把判定升级为「格式 + 接口」双判。
   * @param notify true = 用户主动保存，用 Notice 汇报；false = 后台轮询，只更新状态
   */
  async verifyCookieLive(notify = false): Promise<AccessProbe | null> {
    const ck = normalizeCookie(this.settings.cookie || '');
    if (!ck) return null;
    const stamp = Date.now();
    const chk = checkCookie(ck);

    if (!chk.ok) {
      this.settings.webLoginOk = false;
      this.settings.webLoginVerdict = 'expired';
      this.settings.webLoginAt = stamp;
      this.settings.webLoginMsg = `登录信息不完整：${describeCookieCheck(chk)}（需重新扫码）`;
      await this.saveAll();
      this.notifyViews();
      if (notify) new Notice(this.settings.webLoginMsg, 12000);
      return null;
    }

    const probeBookId = this.settings.accounts[0]?.bookId || this.settings.shelfAccounts[0]?.bookId || 'mpbook';
    const probe = await probeAccess(this.http, ck, probeBookId).catch(() => null);
    if (!probe) {
      this.settings.webLoginOk = false;
      this.settings.webLoginVerdict = 'unknown';
      this.settings.webLoginAt = stamp;
      this.settings.webLoginMsg = '接口探针无响应（网络超时），稍后重试';
      await this.saveAll();
      if (notify) new Notice('没连上微信读书接口，稍后再试', 10000);
      return null;
    }

    this.settings.webLoginOk = probe.verdict === 'ok';
    this.settings.webLoginVerdict =
      probe.verdict === 'ok' ? 'ok' : probe.verdict === 'restricted' ? 'restricted' : 'expired';
    this.settings.webLoginAt = stamp;
    this.settings.webLoginMsg = probe.hint;
    // 探针命中 -2041 就进冷却：连打开设置页自动探测的那一次也算撞墙，
    // 不进冷却的话界面会在后台反复探、反复加重风控。
    if (probe.verdict === 'restricted') this.markRisk(-2041);
    await this.saveAll();
    this.notifyViews();
    if (notify) {
      new Notice(
        probe.verdict === 'ok'
          ? `登录态已验证可用${probe.account ? `：${probe.account}` : ''}`
          : `登录态存疑：${probe.hint}`,
        probe.verdict === 'ok' ? 8000 : 14000,
      );
    }
    return probe;
  }

  /**
   * 从 Obsidian 自己的 Chromium cookie 库里读微信读书登录态。
   *
   * 为什么必须这么干（2026-10-19 实测）：`wr_vid` / `wr_skey` / `wr_rt` 在
   * `~/Library/Application Support/obsidian/Cookies` 里 `is_httponly = 1`，
   * 页面里的 `document.cookie` **永远看不到它们** —— 于是扫码窗口「明明已经登录」，
   * 状态行还在说「还缺 wr_vid、wr_skey、wr_rt」。这不是检测慢，是通道根本取不到。
   *
   * Obsidian 把 cookie 值以明文存在 `value` 列（实测 length(value) 7/8/28），
   * 所以只读查询即可，不需要解密。只取 weread 域几个键，查完删临时副本。
   */
  private async readCookiesFromStore(): Promise<string | null> {
    const parts = await this.cookieDbQuery(
      "SELECT name||'='||value FROM cookies WHERE host_key IN ('.weread.qq.com','weread.qq.com') " +
        "AND length(value) > 0 AND name IN ('wr_vid','wr_skey','wr_rt','wr_gid','wr_ql','wr_fp','wr_localvid','wr_name','wr_avatar');",
    );
    if (!parts.length) return null;
    return normalizeCookie(parts.join('; '));
  }

  /** 只读查询 Obsidian 的 Chromium cookie 库：复制一份 + sqlite3 查，绝不锁运行中的库 */
  private async cookieDbQuery(sql: string): Promise<string[]> {
    const os = nodeOs();
    const cp = childProcessModule();
    const req = nodeRequire();
    if (!os?.homedir || !cp?.spawn || !req) return [];
    const src = this.cookieDbPath();
    if (!src) return [];

    type FsLike = {
      existsSync?: (p: string) => boolean;
      copyFileSync?: (a: string, b: string) => void;
      unlinkSync?: (p: string) => void;
    };
    let fs: FsLike | null = null;
    try {
      fs = req<FsLike>('fs');
    } catch {
      return [];
    }
    if (!fs?.existsSync?.(src)) return [];

    // 运行中的 Obsidian 会锁库：先复制一份（连 -wal 一起，否则读到旧快照）再查
    const tmp = `${src}.wmc-${Date.now()}.db`;
    try {
      fs.copyFileSync?.(src, tmp);
      if (fs.existsSync(`${src}-wal`)) fs.copyFileSync?.(`${src}-wal`, `${tmp}-wal`);
    } catch {
      return [];
    }

    const platform = (window as unknown as { process?: { platform?: string } }).process?.platform ?? '';
    const sqlite = platform === 'darwin' ? '/usr/bin/sqlite3' : 'sqlite3';

    const out = await new Promise<string>((resolve) => {
      let buf = '';
      try {
        const child = cp.spawn?.(sqlite, ['-readonly', tmp, sql], { stdio: ['ignore', 'pipe', 'ignore'] });
        if (!child) {
          resolve('');
          return;
        }
        child.stdout?.on('data', (c) => {
          buf += c.toString();
        });
        child.on('error', () => resolve(''));
        child.on('close', () => resolve(buf));
      } catch {
        resolve('');
      }
    });

    try {
      fs.unlinkSync?.(tmp);
      if (fs.existsSync(`${tmp}-wal`)) fs.unlinkSync?.(`${tmp}-wal`);
    } catch {
      /* 清理失败不影响结果 */
    }

    return out
      .split('\n')
      .map((l) => l.trim())
      .filter(Boolean);
  }

  /** Chromium cookie 库按平台的标准位置 */
  private cookieDbPath(): string | null {
    const home = nodeOs()?.homedir?.();
    if (!home) return null;
    const proc = (window as unknown as { process?: { platform?: string; env?: Record<string, string> } }).process;
    const p = proc?.platform ?? '';
    if (p === 'darwin') return `${home}/Library/Application Support/obsidian/Cookies`;
    if (p === 'win32') return `${proc?.env?.APPDATA ?? ''}/obsidian/Cookies`;
    return `${home}/.config/obsidian/Cookies`;
  }

  /** over 里有的键覆盖 base，其余保留（页面上能看到的优先，HttpOnly 的用库里的补） */
  private mergeCookies(base: string, over: string): string {
    const map = new Map<string, string>();
    for (const part of `${base}; ${over}`.split(';')) {
      const i = part.indexOf('=');
      if (i <= 0) continue;
      const k = part.slice(0, i).trim();
      const v = part.slice(i + 1).trim();
      if (k) map.set(k, v);
    }
    return [...map].map(([k, v]) => `${k}=${v}`).join('; ');
  }

  loginState(): 'none' | 'cookie' | 'full' {
    const ck = checkCookie(this.settings.cookie || '');
    const hasKey = /^wrk-/.test(this.settings.wereadApiKey || '');
    if (ck.ok && hasKey) return 'full';
    if (ck.ok || hasKey) return 'cookie';
    return 'none';
  }

  /** 用当前登录态换官方 API Key */
  async refreshApiKey(): Promise<string | null> {
    const ck = normalizeCookie(this.settings.cookie || '');
    if (!this.hasLogin()) return null;
    const key = await fetchApiKey(this.http, ck);
    if (key) {
      this.settings.wereadApiKey = key;
      await this.saveAll();
    }
    return key;
  }

  /** 诊断登录态：把探测结果写进插件目录，便于定位 cookie/session 问题 */
  async diagnoseLogin(): Promise<string> {
    const out: string[] = [];
    const stamp = new Date().toLocaleString('zh-CN');
    out.push(`# 登录态诊断 ${stamp}`);

    // 1) 插件里存的 cookie
    const ck = normalizeCookie(this.settings.cookie || '');
    const vid = (ck.split(';').map((x) => x.trim()).find((x) => x.startsWith('wr_vid=')) || '').slice(7);
    out.push(`\n[1] 插件 cookie：${ck ? ck.split(';').length + ' 项' : '空'} · wr_vid=${vid || '(无)'}`);
    out.push(`    checkCookie: ${JSON.stringify(checkCookie(ck))}`);
    out.push(`    loginProfile: ${JSON.stringify(this.settings.loginProfile || null)}`);

    // 2) Electron 能力探测
    out.push('\n[2] Electron 能力：');
    try {
      // 运行时按需加载 node/electron 模块
      const req = nodeRequire();
      out.push(`    require 存在: ${!!req}`);
      const el = req ? req<Record<string, unknown>>('electron') : null;
      out.push(`    require('electron'): ${el ? Object.keys(el).slice(0, 12).join(',') : 'null'}`);
      out.push(`    electron.remote: ${el?.remote ? 'ok' : 'null'}`);
      try {
        const r2 = req ? req<Record<string, unknown>>('@electron/remote') : null;
        out.push(`    @electron/remote: ${r2 ? 'ok' : 'null'}`);
      } catch (e) {
        out.push(`    @electron/remote: 抛错 ${String(e).slice(0, 60)}`);
      }
    } catch (e) {
      out.push(`    探测异常: ${String(e).slice(0, 80)}`);
    }

    // 3) 带着插件 cookie 请求
    const acc = this.settings.shelfAccounts[0] || this.settings.accounts[0];
    if (acc?.bookId) {
      const url = `https://weread.qq.com/web/mp/articles?bookId=${acc.bookId}&offset=0`;
      const UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
      out.push(`\n[3] 测号：${acc.name} ${acc.bookId}`);
      try {
        const a = await this.rawHttp(url, { Cookie: ck, 'User-Agent': UA, Referer: 'https://weread.qq.com/' });
        out.push(`    带 Cookie: HTTP ${a.status} · ${a.text.slice(0, 120)}`);
      } catch (e) {
        out.push(`    带 Cookie 异常: ${String(e).slice(0, 80)}`);
      }
      try {
        const b = await this.rawHttp(url, { 'User-Agent': UA, Referer: 'https://weread.qq.com/' });
        out.push(`    不带 Cookie(session): HTTP ${b.status} · ${b.text.slice(0, 120)}`);
      } catch (e) {
        out.push(`    不带 Cookie 异常: ${String(e).slice(0, 80)}`);
      }
    }

    // 4) 用户资料端点逐个试
    out.push('\n[4] 用户资料端点：');
    const UA2 = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
    const cands = [
      `https://weread.qq.com/web/user?userVid=${vid}`,
      'https://weread.qq.com/api/user/info',
      'https://weread.qq.com/api/user/profile',
      'https://weread.qq.com/web/user?userVid=0',
    ];
    for (const u of cands) {
      for (const withCookie of [true, false]) {
        try {
          const h: Record<string, string> = { 'User-Agent': UA2, Referer: 'https://weread.qq.com/', Accept: 'application/json' };
          if (withCookie) h.Cookie = ck;
          const r = await this.rawHttp(u, h);
          out.push(`    ${u.replace('https://weread.qq.com', '')} ${withCookie ? '(cookie)' : '(session)'}: ${r.status} ${r.text.slice(0, 90)}`);
        } catch (e) {
          out.push(`    ${u.replace('https://weread.qq.com', '')}: 异常 ${String(e).slice(0, 50)}`);
        }
      }
    }

    const text = out.join('\n');
    try {
      await this.app.vault.adapter.write(`${this.manifest.dir}/诊断.txt`, text);
    } catch {
      /* 写失败不阻塞 */
    }
    new Notice('诊断已写入插件目录 诊断.txt', 8000);
    return text;
  }

  /** 拉登录用户资料（昵称 / 头像 / VID / 简介） */
  async refreshProfile(): Promise<LoginProfile | null> {
    const ck = normalizeCookie(this.settings.cookie || '');
    if (!this.hasLogin()) return null;
    let p = await fetchProfile(this.http, ck).catch(() => null);
    if (!p || !p.name) {
      // 切换账号后旧 cookie 的 vid 已失效，改用不依赖 vid 的端点
      p = await fetchCurrentUser(this.http, ck).catch(() => null);
    }
    if (p) {
      // 头像落地存插件目录，避免外链 CDN 被拦导致空白
      if (p.avatar) {
        try {
          const r = await requestUrl({
            url: p.avatar,
            method: 'GET',
            throw: false,
            headers: { 'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36' },
          });
          if (r.status === 200 && r.arrayBuffer.byteLength > 300) {
            const path = `${this.manifest.dir}/avatar.jpg`;
            await this.app.vault.adapter.writeBinary(path, r.arrayBuffer);
            p.avatarPath = path;
          }
        } catch {
          /* 头像下载失败不阻塞登录 */
        }
      }
      this.settings.loginProfile = p;
      await this.saveAll();
    }
    return p;
  }

  /** 从官方书架同步公众号清单 */
  async syncAccountsFromShelf(): Promise<number> {
    if (!this.settings.wereadApiKey) {
      const k = await this.refreshApiKey();
      if (!k) {
        new Notice('需要先登录（扫码后再同步书架）');
        return 0;
      }
    }
    try {
      const api = new WereadAgentApi(this.llmHttp, this.settings.wereadApiKey);
      const list = await api.mpAccounts();
      if (!list.length) return 0;
      this.settings.shelfAccounts = list;
      // 首次同步（还没选过）时默认勾前 10 个，之后尊重用户勾选
      if (!this.settings.accounts.length) this.settings.accounts = list.slice(0, 10);
      await this.saveAll();
      return list.length;
    } catch (e) {
      new Notice(`同步书架失败：${e instanceof Error ? e.message : String(e)}`, 8000);
      return 0;
    }
  }

  /**
   * 扫码登录统一入口。
   * 历史教训（Windows 上「点扫码登录却跳出默认浏览器」的根因）：
   * 不能用 window.open 开 weread.qq.com —— Obsidian 桌面端通过 Electron 的
   * setWindowOpenHandler 把 window.open 一律转交系统默认浏览器，登录态落在浏览器
   * session 里，插件侧（requestUrl / electron.remote）根本读不到，必须走内嵌 webview 窗口。
   */
  startQrLogin(): void {
    void (async () => {
      // 上一次退出若没清干净（或用户从浏览器/别处登录过），扫码窗口会直接显示
      // 「已登录」而不给二维码。点「扫码登录」就等于要求重新扫码，所以这里先扫一遍
      // 会话残留，有就静默清掉再开窗。
      const leftover = await this.listWereadSessionCookies().catch(() => [] as CookieItem[]);
      if (!this.hasLogin() && leftover.length) {
        await this.wipeWereadSession().catch(() => undefined);
      }
      if (await this.startRemoteLogin()) return;
      this.startIframeLogin();
    })();
  }

  cancelQrLogin(): void {
    this.loginPolling = false;
  }

  /* -------------------------------- watching ------------------------------- */

  startWatch(notify: boolean) {
    const min = Math.max(MIN_INTERVAL, Math.round(this.settings.intervalMin || 30));
    this.stopWatch(false);
    this.state.watchSince = Date.now();
    this.timer = window.setInterval(() => void this.runOnce(false), min * 60 * 1000);
    this.registerInterval(this.timer);
    this.watch.running = true;
    this.watch.nextRunAt = Date.now() + min * 60 * 1000;
    this.pushLog(`自动更新已开启 · 每 ${min} 分钟看一次`, 'ok');
    this.emitWatch();
    this.renderStatus();
    if (notify) new Notice(`自动盯采已开启：每 ${min} 分钟一轮`);
  }

  stopWatch(notify: boolean) {
    if (this.timer !== null) {
      window.clearInterval(this.timer);
      this.timer = null;
    }
    this.watch.running = false;
    this.watch.nextRunAt = undefined;
    this.pushLog('自动更新已暂停', 'warn');
    this.emitWatch();
    this.renderStatus();
    if (notify) new Notice('自动盯采已停止');
  }

  private renderStatus() {
    if (!this.statusEl) return;
    // 风控冷却优先显示：这时点任何刷新都不会成功，必须让人一眼看到原因
    const cd = this.riskCooldownMin();
    if (cd > 0) {
      const code = this.settings.riskBlock?.code ?? '';
      this.statusEl.setText(`微信读书 ⏸ 风控冷却 ${cd} 分钟（${code}）`);
      return;
    }
    const last = this.state.lastRun;
    const watching = this.timer !== null;
    const icon = watching ? '●' : '○';
    const tail = last
      ? last.error
        ? `错误：${last.error.slice(0, 22)}`
        : `+${last.written}/${last.found}`
      : '未运行';
    this.statusEl.setText(`微信读书 ${icon} ${tail}`);
  }

  /* --------------------------------- fetch --------------------------------- */

  async runOnce(manual: boolean) {
    if (this.running) {
      if (manual) new Notice('上一轮还在跑');
      return;
    }
    // 冷却期内连轮询都不要跑：定时器每 30 分钟撞一次 -2041 只会把账号越推越深
    const cd = this.riskCooldownMin();
    if (cd > 0) {
      if (manual) new Notice(`风控冷却中：还需 ${cd} 分钟，这期间抓取一定失败`, 8000);
      return;
    }
    const cookie = normalizeCookie(this.settings.cookie || '');
    if (!cookie) {
      if (manual) new Notice('还没登录：设置里粘贴 cookie 或点击「打开登录窗口」');
      return;
    }
    const chk = checkCookie(cookie);
    if (!chk.ok) {
      if (manual) new Notice(`Cookie 不完整，缺：${chk.missing.join(', ')}（缺 wr_gid 会报 -2012）`, 8000);
    }
    const accounts = this.settings.accounts.filter((a) => a.bookId?.startsWith('MP_WXS_'));
    if (!accounts.length) {
      if (manual) new Notice('还没有公众号：设置里添加 bookid（mp_wxs_xxx）');
      return;
    }

    this.running = true;
    this.watch.busy = true;
    this.watch.phase = 'list';
    this.watch.accountIndex = 0;
    this.watch.accountTotal = accounts.length;
    this.watch.found = 0;
    this.watch.written = 0;
    this.watch.skipped = 0;
    this.watch.lastError = undefined;
    this.pushLog(`开始更新 · 检查 ${accounts.length} 个公众号`);
    this.emitWatch();
    const client = new WereadClient(this.http, cookie);
    // 翻页节流：单页 ≥2.5 秒、每分钟 ≤8 次，防止滚动手势或自动增量连发把会话打成 -2012
    await this.pageGate();
    let found = 0;
    let written = 0;
    let skipped = 0;
    let riskHit = false;

    try {
      // ① 收集新条目（按号轮转，保证公平）
      const queueByAccount: Array<{ acc: AccountRef; items: ArticleItem[] }> = [];
      for (const acc of accounts) {
        this.watch.account = acc.name;
        this.watch.accountIndex++;
        this.emitWatch();
        try {
          const items = await client.listArticlesPages(acc.bookId, Math.max(1, this.settings.pages));
          const fresh = items.filter((it) => !this.state.processed[it.reviewId]);
          found += fresh.length;
          this.watch.found = found;
          // 记入发现清单，供列表页展示（含未归档条目）；封面顺手本地化，防外链被拦
          if (!this.state.discovered) this.state.discovered = {};
          for (const it of items) {
            if (!this.state.discovered[it.reviewId]) {
              const entry: DiscoveredEntry = {
                account: acc.name,
                title: it.title,
                time: it.time,
                readNum: it.readNum,
                likeNum: it.likeNum,
                picUrl: it.picUrl,
              };
              this.state.discovered[it.reviewId] = entry;
              if (it.picUrl && this.settings.downloadImages) {
                try {
                  const buf = await client.fetchImage(it.picUrl);
                  const ext = guessExt(buf);
                  const cdir = normalizePath(`${this.settings.outputDir}/assets/covers`);
                  await this.ensureFolder(cdir);
                  const rel = normalizePath(`${cdir}/${it.reviewId}.${ext}`);
                  await this.app.vault.adapter.writeBinary(rel, buf);
                  entry.localCover = rel;
                } catch {
                  /* 封面失败不阻塞列表 */
                }
                await sleep(250);
              }
            }
          }
          queueByAccount.push({ acc, items: fresh.slice(0, this.settings.maxPerAccount) });
        } catch (e) {
          if (e instanceof RiskError) throw e;
          skipped++;
        }
        await sleep(this.settings.delayListMs);
      }

      // ② 轮转落盘
      const queue: Array<{ acc: AccountRef; item: ArticleItem }> = [];
      let round = 0;
      while (queue.length < this.settings.maxPerRun) {
        let added = 0;
        for (const g of queueByAccount) {
          const it = g.items[round];
          if (it) {
            queue.push({ acc: g.acc, item: it });
            added++;
            if (queue.length >= this.settings.maxPerRun) break;
          }
        }
        if (!added) break;
        round++;
      }

      for (const job of queue) {
        if (riskHit) break;
        this.watch.phase = 'fetch';
        this.watch.queueTotal = queue.length;
        this.watch.account = job.acc.name;
        this.emitWatch();
        try {
          const ok = await this.fetchOne(client, job.acc, job.item);
          if (ok) {
            written++;
            this.watch.written = written;
          } else {
            skipped++;
            this.watch.skipped = skipped;
          }
          this.emitWatch();
        } catch (e) {
          if (e instanceof RiskError) {
            riskHit = true;
            this.watch.lastError = '风控熔断';
            this.watch.phase = 'cooldown';
            this.pushLog(`命中风控 ${e.message}，本轮停止`, 'err');
            this.emitWatch();
            new Notice(`命中风控 ${e.message}：本轮立即停止（不做重试）`, 10000);
            break;
          }
          skipped++;
          this.watch.skipped = skipped;
        }
        await sleep(this.settings.delayContentMs);
      }

      this.state.lastRun = { at: Date.now(), found, written, skipped, error: riskHit ? '风控熔断' : undefined };
      if (!riskHit) this.noteRiskCleared(); // 整轮没撞风控 = 账号状态正常，冷却计数清零
      await this.saveAll();
      if (manual) {
        new Notice(`抓取完成：发现 ${found} 篇新文，落盘 ${written} 篇${skipped ? `，跳过 ${skipped}` : ''}`);
      }
    } catch (e) {
      if (e instanceof RiskError) {
        this.markRisk(e.code);
        this.riskNotice(e);
        // -2041 时定时器每 30 分钟继续撞墙只会把账号越推越深：直接停掉自动更新
        if ((e.code === -2041 || e.code === -2012 || e.code === -2010) && this.timer !== null) {
          this.stopWatch(false);
          this.pushLog(`因风控（${e.code}）自动暂停自动更新`, 'warn');
        }
      } else if (e instanceof BudgetError) {
        this.pushLog(`今日预算用完：${e.message}`, 'warn');
        new Notice(e.message, 12000);
      }
      const msg = e instanceof Error ? e.message : String(e);
      this.state.lastRun = { at: Date.now(), found, written, skipped, error: msg };
      this.watch.lastError = msg.slice(0, 60);
      this.watch.phase = 'cooldown';
      this.pushLog(`抓取中断：${msg}`, 'err');
      await this.saveAll();
      new Notice(`抓取中断：${msg}`);
    } finally {
      this.running = false;
      this.watch.busy = false;
      if (this.watch.phase !== 'cooldown') this.watch.phase = 'done';
      this.watch.lastRunAt = Date.now();
      const min = Math.max(MIN_INTERVAL, Math.round(this.settings.intervalMin || 30));
      this.watch.nextRunAt = this.timer !== null ? Date.now() + min * 60 * 1000 : undefined;
      this.pushLog(written > 0 ? `这一轮收了 ${written} 篇新文章` : '这一轮没有新文章', written > 0 ? 'ok' : 'info');
      this.emitWatch();
      this.renderStatus();
      this.notifyViews();
    }
  }

  /* ------------------------------ 小绿书补全 ------------------------------ */

  private openGreenBookModal(): void {
    new GreenBookModal(this.app, (url) => void this.fillGreenBook(url)).open();
  }

  /**
   * 用原页（mp.weixin.qq.com）补全小绿书正文。
   * 微信读书对图片消息只给封面+摘要，正文只能回原页抓：
   *   window.picture_page_info_list[].cdn_url
   * 注意 mmbiz_svg 是内页本体（矢量长图），必须按 .svg 存，当 jpg 会是坏图。
   */
  private async fillGreenBook(url: string): Promise<void> {
    const file = this.app.workspace.getActiveFile();
    if (!file) {
      new Notice('请先打开要补全的那篇笔记');
      return;
    }
    const UA =
      'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36';
    const headers = {
      'User-Agent': UA,
      Referer: 'https://mp.weixin.qq.com/',
      'Accept-Language': 'zh-CN,zh;q=0.9',
    };

    let html = '';
    try {
      const r = await requestUrl({ url, method: 'GET', headers, throw: false });
      if (r.status !== 200) throw new Error(`HTTP ${r.status}`);
      html = r.text;
    } catch (e) {
      new Notice(`抓原页失败：${(e as Error).message}`, 8000);
      return;
    }

    const det = detectGreenBook(html);
    const pages = contentPages(det.pages);
    if (!pages.length) {
      new Notice(
        det.pages.length
          ? '只找到二维码 / 无关图，未补全'
          : '这条链接里没有小绿书图列表（可能是普通图文，请用「补全当前笔记的图片」）',
        8000,
      );
      return;
    }

    const meta = greenBookMeta(html);
    const title = meta.title || file.basename;
    const base = safeFileName(title || file.basename);
    const assetDir = normalizePath(`${this.settings.outputDir}/assets/${base}`);
    await this.ensureFolder(assetDir);

    const lines: string[] = [];
    let ok = 0;
    for (let i = 0; i < pages.length; i++) {
      const p = pages[i];
      const ext = pageExt(p);
      const name = `green-${String(i + 1).padStart(2, '0')}.${ext}`;
      try {
        const rr = await requestUrl({
          url: p.url.replace(/^http:/, 'https:'),
          method: 'GET',
          headers,
          throw: false,
        });
        if (rr.status !== 200) throw new Error(`HTTP ${rr.status}`);
        const buf = rr.arrayBuffer;
        if (!buf || buf.byteLength < 200) throw new Error('内容为空');
        await this.app.vault.adapter.writeBinary(normalizePath(`${assetDir}/${name}`), buf);
        ok++;
        lines.push(`![](${'<' + `../assets/${base}/${name}` + '>'})`);
        lines.push('');
      } catch (e) {
        this.pushLog(`小绿书第 ${i + 1} 页失败：${(e as Error).message}`, 'warn');
      }
      await sleep(120);
    }
    if (!ok) {
      new Notice('所有页都下载失败，未改动笔记', 8000);
      return;
    }

    await this.app.fileManager.processFrontMatter(file, (fm: Record<string, unknown>) => {
      fm.green_book = true;
      fm.mp_source = url;
      fm.green_pages = ok;
      if (meta.digest) fm.digest = meta.digest;
      if (meta.author) fm.author_org = `${meta.author}（微信公众号）`;
    });

    const bodyParts: string[] = [
      '## 正文',
      '',
      `> 本文为**小绿书（微信图片消息）**，正文共 **${ok}** 页。SVG 内页在 Obsidian 里直接渲染，带 SMIL 动画的会自己播。`,
      `> 原页：${url}`,
    ];
    if (meta.digest) bodyParts.push(`> 摘要：${meta.digest}`);
    bodyParts.push('');
    for (const l of lines) bodyParts.push(l);
    const body = bodyParts.join('\n');

    const cur = await this.app.vault.read(file);
    const idx = cur.indexOf('## 正文');
    const head = idx >= 0 ? cur.slice(0, idx) : cur.trimEnd() + '\n\n';
    await this.app.vault.modify(file, head + body + '\n');
    new Notice(`小绿书已补全 ${ok} 页 → ${base}`, 6000);
    this.pushLog(`小绿书补全：${title} · ${ok} 页`, 'ok');
  }

  /* ------------------------------ 序列帧 reel ------------------------------ */

  /** ArrayBuffer → base64（分段，避免 apply 参数上限） */
  private abToB64(ab: ArrayBuffer): string {
    const u8 = new Uint8Array(ab);
    let s = '';
    const CH = 0x8000;
    for (let i = 0; i < u8.length; i += CH) {
      const sub = u8.subarray(i, i + CH);
      s += String.fromCharCode.apply(null, Array.from(sub));
    }
    return btoa(s);
  }

  /** 32×32 灰度签名 + 廉价字节指纹 + 原图尺寸；解码失败返回全黑签名（MAD 必然很大 → 独立成簇） */
  private async frameSig(buf: ArrayBuffer, salt: string): Promise<FrameSig & { w: number; h: number }> {
    const u8 = new Uint8Array(buf);
    let h1 = 5381;
    let h2 = 52711;
    for (let i = 0; i < u8.length; i++) {
      h1 = ((h1 * 33) ^ u8[i]) >>> 0;
      h2 = ((h2 * 31) + u8[i]) >>> 0;
    }
    const bytes = `${u8.length}:${h1}:${h2}`;
    try {
      if (typeof createImageBitmap === 'undefined' || typeof OffscreenCanvas === 'undefined') throw new Error('no canvas');
      const bmp = await createImageBitmap(new Blob([buf]));
      const S = 32;
      const cv = new OffscreenCanvas(S, S);
      const ctx = cv.getContext('2d');
      if (!ctx) throw new Error('no ctx');
      ctx.fillStyle = '#fff';
      ctx.fillRect(0, 0, S, S);
      ctx.drawImage(bmp, 0, 0, S, S);
      const bmpW = bmp.width;
      const bmpH = bmp.height;
      if (bmp.close) bmp.close();
      const d = ctx.getImageData(0, 0, S, S).data as Uint8ClampedArray;
      const sig: number[] = new Array<number>(S * S);
      // Rec.601 亮度：8×8 dHash 对大面积留白的排版不够分辨（会把文字页并进插画页），
      // 32×32 灰度 + MAD 才能把「这一篇，留给桂花」和茶壶分成两簇
      for (let i = 0; i < S * S; i++) {
        sig[i] = 0.299 * d[i * 4] + 0.587 * d[i * 4 + 1] + 0.114 * d[i * 4 + 2];
      }
      return { sig, bytes, w: bmpW, h: bmpH };
    } catch {
      return { sig: new Array<number>(1024).fill(0), bytes: `${bytes}:undecodable:${salt}`, w: 0, h: 0 };
    }
  }

  /** 统一画布 + WebP 内联 data URI */
  private async frameWebp(buf: ArrayBuffer, W: number, H: number, quality: number): Promise<string> {
    const bmp = await createImageBitmap(new Blob([buf]));
    const cv = new OffscreenCanvas(W, H);
    const ctx = cv.getContext('2d');
    if (!ctx) throw new Error('OffscreenCanvas 不可用');
    ctx.fillStyle = '#f7f4ec';
    ctx.fillRect(0, 0, W, H);
    const scale = Math.min(W / bmp.width, H / bmp.height);
    const w = Math.max(1, Math.round(bmp.width * scale));
    const h = Math.max(1, Math.round(bmp.height * scale));
    ctx.drawImage(bmp, Math.round((W - w) / 2), Math.round((H - h) / 2), w, h);
    const srcW = bmp.width;
    const srcH = bmp.height;
    if (bmp.close) bmp.close();
    const out = await cv.convertToBlob({ type: 'image/webp', quality });
    const ab = await out.arrayBuffer();
    return `data:image/webp;base64,${this.abToB64(ab)}|${srcW}x${srcH}`;
  }

  /**
   * 把已落盘的切片做成自播 reel。
   * 停顿组（字节全同）→ 1 帧 + 权重=串长；序列帧组（字节不同）→ 等间隔抽样。
   */
  private async buildReel(
    localPaths: string[],
    assetDir: string,
    dir: string,
    base: string,
  ): Promise<{ name: string; rel: string; plan: ReelPlan; bytes: number; tail: number[] } | null> {
    if (!this.settings.reelEnabled) return null;
    const have = localPaths.filter(Boolean).length;
    if (have < 2) return null;
    if (typeof OffscreenCanvas === 'undefined' || typeof createImageBitmap === 'undefined') {
      this.pushLog('跳序帧 reel：当前环境没有 OffscreenCanvas', 'warn');
      return null;
    }

    const bufs: ArrayBuffer[] = [];
    const sigs: (FrameSig & { w: number; h: number })[] = [];
    for (let i = 0; i < localPaths.length; i++) {
      const p = localPaths[i];
      if (!p) {
        bufs.push(new ArrayBuffer(0));
        sigs.push({ sig: new Array<number>(1024).fill(0), bytes: `missing:${i}`, w: 0, h: 0 });
        continue;
      }
      const rel = normalizePath(`${assetDir}/${p.split('/').pop() as string}`);
      let buf = new ArrayBuffer(0);
      try {
        buf = await this.app.vault.adapter.readBinary(rel);
      } catch {
        /* 读不到就当缺帧 */
      }
      bufs.push(buf);
      sigs.push(await this.frameSig(buf, String(i)));
    }

    // ---- 尾卡识别：文末的品牌图 / 社媒引导图 / 页码分隔条不属于帧序列 ----
    // 判据：① 从文末往前连续；② 高度明显小于正文主体高度（< 比值 × 众数高度）；③ 最多 5 张。
    // 实测样本：正文主体 1080×1322，尾部三张 1080×250（页码分隔）、1079×607（动图社媒卡）、
    // 1080×405（微博/小红书/陌陌 COMING SOON 品牌图）——这三张绝不能并进 reel。
    let bodyEnd = sigs.length;
    let tailCount = 0;
    const heights: Record<number, number> = {};
    for (const s of sigs) if (s.h > 0) heights[s.h] = (heights[s.h] || 0) + 1;
    let modeH = 0;
    let modeC = 0;
    for (const [hh, cc] of Object.entries(heights)) {
      if (cc > modeC || (cc === modeC && Number(hh) > modeH)) {
        modeH = Number(hh);
        modeC = cc;
      }
    }
    const ratio = this.settings.reelTailHeightRatio;
    const limitH = modeH > 0 && modeC >= 2 ? modeH * ratio : 0;
    if (limitH > 0) {
      for (let i = sigs.length - 1; i >= 1 && tailCount < 5; i--) {
        const s = sigs[i];
        if (!localPaths[i] || s.h <= 0) break;          // 缺图不猜
        if (s.h >= limitH) break;                        // 遇到正文高度就停
        bodyEnd = i;
        tailCount++;
      }
    }
    const bodySigs = sigs.slice(0, bodyEnd);
    if (tailCount)
      this.pushLog(
        `尾卡识别：末 ${tailCount} 张（高度 < ${limitH.toFixed(0)}px，正文众数高 ${modeH}px）不进帧序列`,
        'ok',
      );
    if (bodySigs.length < 2) return null;

    const plan = planReel(bodySigs, {
      motionThreshold: this.settings.reelMotionThreshold,
      stillsThreshold: this.settings.reelStillsThreshold,
      stillsMinWeight: this.settings.reelStillsMinWeight,
      sampleEvery: this.settings.reelSampleEvery,
    });
    if (plan.frames.length < 2) return null;

    // 画布：取第一张可解码帧的比例
    let W = 0;
    let H = 0;
    for (const f of plan.frames) {
      const b = bufs[f.index];
      if (!b || b.byteLength === 0) continue;
      try {
        const bmp = await createImageBitmap(new Blob([b]));
        W = Math.min(this.settings.reelMaxWidth, bmp.width);
        H = Math.max(1, Math.round((W * bmp.height) / bmp.width));
        if (bmp.close) bmp.close();
        break;
      } catch {
        /* 试下一张 */
      }
    }
    if (!W || !H) return null;

    const imgs: ReelImage[] = [];
    const okIdx: number[] = [];
    for (let i = 0; i < plan.frames.length; i++) {
      const f = plan.frames[i];
      const b = bufs[f.index];
      if (!b || b.byteLength === 0) continue;
      try {
        const uri = await this.frameWebp(b, W, H, this.settings.reelQuality / 100);
        imgs.push({ dataUri: uri.split('|')[0], weight: f.weight });
        okIdx.push(i);
      } catch {
        /* 单帧失败就跳过 */
      }
    }
    if (imgs.length < 2) return null;

    const svg = buildReelSvg(imgs, { width: W, height: H, slotMs: this.settings.reelSlotMs });
    if (!svg) return null;

    const name = `${base}.reel.svg`;
    const rel = normalizePath(`${dir}/${name}`);
    await this.app.vault.adapter.write(rel, svg);
    const bytes = svg.length;
    this.pushLog(
      `序列帧 reel：${plan.slices} 切片 → ${plan.poses} 个唯一画面 → reel ${imgs.length} 帧 / 静帧 ${plan.stills.length} 张` +
        `（簇 ${plan.motionClusters}/${plan.stillsClusters}）· ${(bytes / 1048576).toFixed(2)} MB`,
      'ok',
    );
    const tail: number[] = [];
    for (let i = bodyEnd; i < localPaths.length; i++) if (localPaths[i]) tail.push(i);
    return { name, rel, plan: { ...plan, frames: okIdx.map((i) => plan.frames[i]) }, bytes, tail };
  }

  /** 笔记的落盘路径：归档索引、幂等判定、任务列表三处必须用同一个算法 */
  private notePathOf(accountName: string, title: string): string {
    const base = safeFileName(title || '(无标题)');
    const dir = normalizePath(`${this.settings.outputDir}/${safeFileName(accountName)}`);
    return normalizePath(`${dir}/${base}.md`);
  }

  private async fetchOne(client: WereadClient, acc: AccountRef, item: ArticleItem): Promise<'written' | 'exists' | 'empty'> {
    const base = safeFileName(item.title || '(无标题)');
    const dir = normalizePath(`${this.settings.outputDir}/${safeFileName(acc.name)}`);
    const path = this.notePathOf(acc.name, item.title);

    // 幂等判定必须在**发任何网络请求之前**：文件已经在就直接补登索引返回。
    // 旧实现先下载正文/图片、最后才判 path 存在 —— 于是「文件在但索引里没记录」的号
    // 每批都要白下载一遍正文（48 篇的号一次白抓 28 篇），既慢又容易撞风控；
    // 更糟的是判 exists 后不补登，下一批又把这些篇当「待抓」，永远吃满单批名额。
    if (this.app.vault.getAbstractFileByPath(path)) {
      this.state.processed[item.reviewId] = {
        account: acc.name,
        title: item.title,
        time: item.time,
        path,
        at: Date.now(),
      };
      return 'exists';
    }

    const html = await client.getContentHtml(item.reviewId);
    let { markdown } = htmlToMarkdown(html);
    const { images, media } = htmlToMarkdown(html);

    // SVG 交互图文（变体 B）：E2.COOL 一类编辑器把每屏排版烘焙成整图，
    // 用 background-image 贴在多个内联 <svg> 上 —— 正文 0 个文本节点、0 个 <img>，
    // htmlToMarkdown 三样全空。必须在小绿书分支**之前**拦下来，否则只会存成
    // 「摘要 + 封面」的半截笔记（正文全丢）。
    let svgBitmap: SvgBitmapResult | null = null;
    // ⚠️ 不能用 `!markdown.trim()` 当门禁：E2.COOL 新版会在 SVG 里藏一层
    // `opacity:0` 的「AI 语料学习文本」，htmlToMarkdown 会把它抽成几百字 →
    // 「正文为空」守卫失效 → 整篇位图切片全丢（实测：195 张只剩 295 字引言）。
    // 这里只要求「没有常规图片与音视频」，真伪交给 detectSvgBitmap 的 textOutsideSvg 判据。
    if (!images.length && !media.length) {
      const det = detectSvgBitmap(html);
      if (det.isBitmapArticle && det.slices.length) {
        svgBitmap = det;
        const offset = images.length;
        for (const s of det.slices) images.push({ src: s.src, alt: '' });
        markdown = buildSvgBitmapMarkdown(det, offset);
      }
    }

    // 图片笔记（小绿书）：正文由前端 JS 渲染，HTML 里没有 js_content。
    // 只有封面图 + 摘要可用 —— 用它们生成一篇「图片笔记」而不是判空丢弃。
    if (!markdown.trim() && !images.length && !media.length) {
      if (item.picUrl || item.digest) {
        const bits: string[] = [];
        bits.push('> 这是一篇**图片笔记**（小绿书）。微信读书只提供封面与摘要，完整内容请点原文链接。');
        if (item.digest) bits.push('', item.digest);
        bits.push('', `[在微信读书打开原文](https://weread.qq.com/web/mp/${item.reviewId})`);
        markdown = bits.join('\n');
        if (item.picUrl && !images.length) images.push({ src: item.picUrl } as never);
      } else {
        return 'empty';
      }
    }

    const assetDir = normalizePath(`${this.settings.outputDir}/assets/${base}`);
    await this.ensureFolder(dir);

    // 图片本地化
    const localPaths: string[] = [];
    if (this.settings.downloadImages && images.length) {
      await this.ensureFolder(assetDir);
      // 序列帧文章的切片动辄上百张：它们来自 mmbiz CDN（不是微信读书的限流面），
      // 按 delayContentMs/2 = 1250ms 一张会把一篇 195 张的稿子拖成 4 分钟，
      // 所以 svg_bitmap 场景把间隔压到 ≤300ms。
      const imgDelay = svgBitmap
        ? Math.min(300, Math.round(this.settings.delayContentMs / 2))
        : Math.round(this.settings.delayContentMs / 2);
      for (let i = 0; i < images.length; i++) {
        const img = images[i];
        try {
          const buf = await client.fetchImage(img.src);
          const ext = guessExt(buf);
          const rel = normalizePath(`${assetDir}/img-${i + 1}.${ext}`);
          await this.app.vault.adapter.writeBinary(rel, buf);
          localPaths[i] = normalizePath(`../assets/${base}/img-${i + 1}.${ext}`);
        } catch {
          localPaths[i] = '';
        }
        await sleep(imgDelay);
      }
    }

    // 序列帧文章：去重 + 停顿加权，生成一个自播的 reelsvg（自包含，Obsidian 可播）
    const reel = svgBitmap && this.settings.downloadImages
      ? await this.buildReel(localPaths, assetDir, dir, base)
      : null;

    // 音视频：尽力解析直链 → 本地化 + Obsidian 播放器标签；失败降级为原站链接
    const mediaRefs: Array<{ type: 'audio' | 'video'; path?: string; url: string; name?: string }> = [];
    if (media.length) {
      await this.ensureFolder(assetDir);
      for (let i = 0; i < media.length; i++) {
        const m = media[i];
        let url = m.direct || m.url;
        if (!m.direct && m.type === 'video') url = await client.resolveVideo(url);
        const direct = /\.(mp4|m3u8|mp3|m4a|aac|wav)(\?|$)/i.test(url);
        let saved = false;
        if (this.settings.downloadImages && direct) {
          try {
            const buf = await client.fetchMedia(url);
            const mb = buf.byteLength / 1048576;
            if (mb > this.settings.maxMediaMB) {
              new Notice(
                `${m.type === 'video' ? '视频' : '音频'} ${mb.toFixed(0)}MB 超过上限 ${this.settings.maxMediaMB}MB，改为保留原链接`,
                7000,
              );
              throw new Error('oversize');
            }
            const ext = m.type === 'video' ? 'mp4' : url.match(/\.(mp3|m4a|aac|wav)/i)?.[1] || 'mp3';
            const rel = normalizePath(`${assetDir}/media-${i + 1}.${ext}`);
            await this.app.vault.adapter.writeBinary(rel, buf);
            mediaRefs.push({ ...m, url, path: normalizePath(`../assets/${base}/media-${i + 1}.${ext}`) });
            saved = true;
          } catch {
            /* 落到降级分支 */
          }
          await sleep(this.settings.delayContentMs);
        }
        if (!saved) mediaRefs.push({ ...m, url });
      }
    }

    let bodyMd = replaceImagePlaceholders(markdown, localPaths);
    if (media.length) bodyMd = replaceMediaPlaceholders(bodyMd, mediaRefs);

    // 有 reel 时：正文只嵌「页面级静帧」（全部切片仍在 assets，一帧不删），reel 放最前
    let stillsCaption = '';
    if (reel) {
      const kept = reel.plan.stills;
      if (kept.length >= 1) {
        bodyMd = kept
          .map((s) => `![](${localPaths[s.index] ? `<${localPaths[s.index]}>` : ''})` +
            `\n\n> 停留 ${(s.weight * this.settings.reelSlotMs / 1000).toFixed(1)} s`)
          .join('\n\n');
      }
      stillsCaption =
        `> 原文 **${reel.plan.slices}** 个切片已**全部**存于 assets（含停顿帧，未删除）。` +
        `这里只嵌 **${kept.length}** 张「页面级静帧」：按 32×32 灰度 MAD ≤ ${this.settings.reelStillsThreshold} 聚类成 ` +
        `${reel.plan.stillsClusters} 簇，再筛掉停留权重 < ${this.settings.reelStillsMinWeight} 的过渡态。` +
        `动效用上面的 reel。`;
    }

    // 文末品牌/社媒/分隔卡：单独一节，绝不并进帧序列
    let tailMd = '';
    if (reel && reel.tail.length) {
      const lines: string[] = [];
      lines.push('### 文末卡片（品牌 / 社媒 / 分隔，未进帧序列）');
      lines.push('');
      lines.push(
        `> 尾部 **${reel.tail.length}** 张的高度明显小于正文主体（< ${(this.settings.reelTailHeightRatio * 100).toFixed(0)}% × 正文众数高度），` +
          '判定为账号品牌图 / 社媒引导图 / 页码分隔条，**已排除在动效与页面级静帧之外**。',
      );
      for (const i of reel.tail) {
        if (!localPaths[i]) continue;
        lines.push('');
        lines.push(`![](${'<' + localPaths[i] + '>'})`);
      }
      tailMd = lines.join('\n');
    }

    const published = fmtDate(item.time);
    const fmTags = ['剪藏', '微信读书公众号'];
    if (svgBitmap) fmTags.push('SVG交互图文');
    const note = [
      '---',
      `title: "${(item.title || '').replace(/"/g, '\\"')}"`,
      `date: ${ymdNow()}`,
      `source: "weread://${item.reviewId}"`,
      `author: "${acc.name.replace(/"/g, '\\"')}"`,
      `author_org: "${acc.name.replace(/"/g, '\\"')}（微信读书）"`,
      'tags:',
      ...fmTags.map((t) => `  - ${t}`),
      item.readNum !== undefined ? `readNum: ${item.readNum}` : null,
      item.likeNum !== undefined ? `likeNum: ${item.likeNum}` : null,
      svgBitmap ? 'svg_bitmap: true' : null,
      svgBitmap ? `svg_slices: ${svgBitmap.stats.uniqueImages}` : null,
      reel ? 'reel: true' : null,
      reel ? `reel_frames: ${reel.plan.frames.length}` : null,
      reel ? `reel_body: ${reel.plan.slices}` : null,
      reel ? `reel_tail: ${reel.tail.length}` : null,
      `published: ${published}`,
      `created: ${ymdNow()}`,
      '---',
      '',
      `# ${item.title || '(无标题)'}`,
      '',
      `> 来源：微信读书 · ${acc.name}${item.readNum !== undefined ? `｜阅读 ${item.readNum}` : ''}${
        item.likeNum !== undefined ? ` · 赞 ${item.likeNum}` : ''
      }｜发布 ${published}`,
      '',
      '## 正文',
      '',
      ...(reel
        ? [
            '### 动效（重建 · 可播）',
            '',
            `![[${reel.name}]]`,
            '',
            `> **重建的自动轮播**：${reel.plan.slices} 个切片 → **${reel.plan.poses}** 个字节唯一画面 → ` +
              `**${reel.plan.frames.length}** 帧动画（${reel.plan.motionClusters} 个运动簇，每权重单位 ${this.settings.reelSlotMs} ms，` +
              `${(reel.bytes / 1048576).toFixed(2)} MB 自包含 SVG）。`,
            '>',
            '> 停顿（同一画面重复导出的连续段）按原串长加权，所以「停得久」在动画里就停得久；',
            '> 长序列段每 8 原帧抽 1 帧，不把连续微动压成一帧。',
            '> ⚠️ **不是原文动效**：原文多用 `begin="click"` 触发翻页，而 Obsidian 的 `<img>` 上下文收不到点击事件，' +
              '这里改成自动推进。要看原交互请回原链接。',
            '',
            '### 关键帧静帧（可放大读字）',
            '',
            stillsCaption,
            '',
          ]
        : []),
      bodyMd,
      '',
      ...(tailMd ? [tailMd, ''] : []),
    ]
      .filter((x) => x !== null)
      .join('\n');

    await this.app.vault.create(path, note);
    this.state.processed[item.reviewId] = {
      account: acc.name,
      title: item.title,
      time: item.time,
      path,
      at: Date.now(),
    };
    return 'written';
  }

  private async ensureFolder(path: string) {
    if (!path) return;
    const segs = path.split('/');
    let cur = '';
    for (const s of segs) {
      cur = cur ? `${cur}/${s}` : s;
      if (!this.app.vault.getAbstractFileByPath(cur)) {
        try {
          await this.app.vault.createFolder(cur);
        } catch {
          /* 已存在/并发创建 */
        }
      }
    }
  }

  /** 单号全量历史归档：逐篇状态可观测 + 网络抖动重试 + 风控熔断 */
  /**
   * 某号的历史归档库存（读本地缓存，不耗网络）。
   * archived 用严格判据：processed 有记录【且】笔记文件仍在 vault 里。
   */
  getArchiveStats(accountName: string): { total: number; archived: number; remaining: number; known: boolean } {
    const disc = this.state.discovered || {};
    let total = 0;
    let archived = 0;
    for (const [rid, v] of Object.entries(disc)) {
      if (v.account !== accountName) continue;
      total++;
      const rec = this.state.processed?.[rid];
      if (rec?.path && this.app.vault.getAbstractFileByPath(rec.path)) archived++;
    }
    return { total, archived, remaining: Math.max(0, total - archived), known: total > 0 };
  }

  /** 归档弹窗单例：重复触发时先关旧的，避免叠出两个一模一样的窗口 */
  private bfModal: BackfillModal | null = null;

  openBackfill(preset?: string): void {
    if (this.bfModal) {
      try {
        this.bfModal.close();
      } catch {
        /* 已关闭 */
      }
      this.bfModal = null;
    }
    const m = new BackfillModal(this.app, this, preset);
    m.onClosed = () => {
      if (this.bfModal === m) this.bfModal = null;
    };
    this.bfModal = m;
    m.open();
  }

  async runBackfill(
    acc: AccountRef,
    opts: { maxItems: number; fromDate: string; speed: 'safe' | 'slow'; only?: string[]; cached?: boolean },
    onProgress: (p: BfProgress) => void,
    signal: { stop: boolean },
  ): Promise<BfResult> {
    const cookie = normalizeCookie(this.settings.cookie || '');
    if (!this.hasLogin()) return { written: 0, skipped: 0, failed: 0, stopped: true, error: '登录态无效，请重新扫码', items: [] };
    const client = new WereadClient(this.http, cookie);
    const T =
      opts.speed === 'slow'
        ? { list: 3000, content: 6000, every: 10, rest: 120000 }
        : { list: 1200, content: 2500, every: 15, rest: 60000 };
    const fromTs = opts.fromDate ? Math.floor(new Date(`${opts.fromDate}T00:00:00`).getTime() / 1000) : 0;

    // ① 拿列表：默认用本地缓存（存量固定），需要时才翻网络
    const seen = new Set<string>();
    const list: ArticleItem[] = [];
    if (opts.cached) {
      const disc = this.state.discovered || {};
      for (const [rid, v] of Object.entries(disc)) {
        if (v.account !== acc.name) continue;
        if (seen.has(rid)) continue;
        seen.add(rid);
        list.push({
          reviewId: rid,
          title: v.title,
          time: v.time,
          readNum: v.readNum,
          likeNum: v.likeNum,
          picUrl: v.picUrl,
          mpName: acc.name,
        });
      }
      list.sort((a, b) => (b.time || 0) - (a.time || 0));
      onProgress({
        phase: 'list',
        done: 1,
        total: 1,
        written: 0,
        detail: `用本地缓存 · ${list.length} 篇（不耗网络）`,
        items: [],
      });
    }
    const maxPages = opts.maxItems > 0 ? Math.ceil(opts.maxItems / 20) + 3 : 300;
    for (let p = 0; opts.cached ? false : p < maxPages; p++) {
      if (signal.stop) break;
      const items = await client.listArticles(acc.bookId, p * 20);
      if (!items.length) break;
      let added = 0;
      for (const it of items) {
        if (seen.has(it.reviewId)) continue;
        seen.add(it.reviewId);
        if (fromTs && it.time && it.time < fromTs) continue;
        list.push(it);
        added++;
      }
      onProgress({
        phase: 'list',
        done: p + 1,
        total: maxPages,
        written: 0,
        detail: `已翻 ${p + 1} 页 · 累计 ${list.length} 篇`,
        items: [],
      });
      if (added === 0) break;
      await sleep(T.list);
    }

    // ② 逐篇任务表（已归档的直接标出来）
    const only = opts.only && opts.only.length ? new Set(opts.only) : null;
    const scope = only ? list.filter((a) => only.has(a.reviewId)) : list;
    const tasks: BfItem[] = scope.map((it) => {
      const rec = this.state.processed[it.reviewId];
      // 文件才是唯一事实来源：processed 记录可能被清过（例如退出登录会清索引），
      // 也可能用户手动把笔记挪进来。按统一路径判存在，存在就顺手补登索引 ——
      // 否则这些「文件在、索引无」的篇目会永远显示待抓，每批还白占单批名额。
      const expected = this.notePathOf(acc.name, it.title);
      const onDisk =
        this.app.vault.getAbstractFileByPath(expected) ||
        (rec?.path ? this.app.vault.getAbstractFileByPath(rec.path) : null);
      if (onDisk) {
        this.state.processed[it.reviewId] = {
          account: acc.name,
          title: it.title,
          time: it.time,
          path: rec?.path || expected,
          at: rec?.at || Date.now(),
        };
      }
      const done = !!onDisk && !only;
      return {
        reviewId: it.reviewId,
        title: it.title,
        state: done ? 'skipped' : 'pending',
        note: done ? '已归档' : undefined,
      };
    });
    const todo = tasks
      .filter((t) => t.state === 'pending')
      .slice(0, opts.maxItems > 0 ? opts.maxItems : tasks.length);
    const itemMap = new Map(scope.map((it) => [it.reviewId, it]));
    const emit = (done: number, written: number) => {
      const archivedAll = tasks.filter((t) => t.state === 'done' || t.state === 'skipped').length;
      onProgress({
        phase: 'fetch',
        done,
        total: todo.length,
        written,
        items: tasks,
        totalAll: tasks.length,
        archivedAll,
      });
    };

    emit(0, 0);
    if (!todo.length) {
      return { written: 0, skipped: tasks.length, failed: 0, stopped: false, items: tasks };
    }

    let n = 0;
    for (const row of todo) {
      if (signal.stop) break;
      const it = itemMap.get(row.reviewId);
      if (!it) continue;
      n++;
      row.state = 'running';
      emit(n - 1, tasks.filter((t) => t.state === 'done').length);
      const t0 = Date.now();
      let res: 'written' | 'exists' | 'empty' | '' = '';
      for (let attempt = 1; attempt <= 2; attempt++) {
        try {
          res = await this.fetchOne(client, acc, it);
          break;
        } catch (e) {
          if (e instanceof RiskError) {
            row.state = 'failed';
            row.note = '命中风控，已停止';
            row.ms = Date.now() - t0;
            emit(n, tasks.filter((t) => t.state === 'done').length);
            await this.saveAll();
            return {
              written: tasks.filter((t) => t.state === 'done').length,
              skipped: 0,
              failed: 1,
              stopped: true,
              error: `命中风控 ${e.message}：已停止，不要立刻重试`,
              items: tasks,
            };
          }
          row.tries = attempt;
          if (attempt < 2) {
            row.note = '网络抖动 · 重试 1/2';
            emit(n - 1, tasks.filter((t) => t.state === 'done').length);
            await sleep(2500);
          } else {
            row.state = 'failed';
            row.note = (e instanceof Error ? e.message : String(e)).slice(0, 60);
          }
        }
      }
      row.ms = Date.now() - t0;
      if (res === 'written') {
        row.state = 'done';
        row.note = undefined;
      } else if (res === 'exists') {
        row.state = 'skipped';
        row.note = '文件已存在';
      } else if (row.state !== 'failed') {
        row.state = 'skipped';
        row.note = '无正文（疑似已删除）';
      }
      emit(n, tasks.filter((t) => t.state === 'done').length);
      if (n % T.every === 0) await sleep(T.rest);
      else await sleep(T.content);
    }
    await this.saveAll();
    return {
      written: tasks.filter((t) => t.state === 'done').length,
      skipped: tasks.filter((t) => t.state === 'skipped').length,
      failed: tasks.filter((t) => t.state === 'failed').length,
      stopped: signal.stop,
      items: tasks,
    };
  }

  /** 用当前 cookie 探测书架号数（设置页「测试连接」用） */
  async testConnection(): Promise<string> {
    const cookie = normalizeCookie(this.settings.cookie || '');
    const web = await this.checkWebLogin();
    if (!web.ok) {
      return `列表不通：${web.msg}｜官方 Key 仍有效（书架可读）。修法：点「重新扫码」，在**插件弹窗**里扫码（Chrome 里的登录态插件读不到）。`;
    }
    const chk = checkCookie(cookie);
    if (!chk.ok) return `Cookie 不完整，缺 ${chk.missing.join(', ')}`;
    const accounts = this.settings.accounts.filter((a) => a.bookId?.startsWith('MP_WXS_'));
    if (!accounts.length) return 'Cookie 格式 OK（但还没添加公众号）';
    const client = new WereadClient(this.http, cookie);
    try {
      const list = await client.listArticles(accounts[0].bookId, 0);
      return `连接正常：首个号拉到 ${list.length} 条（${list[0]?.title?.slice(0, 18) ?? '无标题'}…）`;
    } catch (e) {
      return `连接失败：${e instanceof Error ? e.message : String(e)}`;
    }
  }

  /* --------------------------- 列表视图 / 单篇 / AI --------------------------- */

  async activateView(): Promise<void> {
    const { workspace } = this.app;
    const leaves = workspace.getLeavesOfType(VIEW_TYPE_WMC);
    // 优先复用主区域的视图；侧栏里的（历史遗留）一律关掉，避免"打开却出现在右边"
    const inMain = leaves.find((l) => l.getRoot() === workspace.rootSplit);
    if (inMain) {
      leaves.forEach((l) => {
        if (l !== inMain) l.detach();
      });
      const v = inMain.view as unknown as { render?: () => void };
      v?.render?.();
      void workspace.revealLeaf(inMain);
      return;
    }
    leaves.forEach((l) => l.detach());
    // 主标签页打开（对齐 qiaomu-home 的观感），不用右侧插件栏
    const leaf = workspace.getLeaf('tab');
    await leaf.setViewState({ type: VIEW_TYPE_WMC, active: true });
    void workspace.revealLeaf(leaf);
  }

  isWatching(): boolean {
    return this.timer !== null;
  }

  toggleWatchFromView(): void {
    if (this.timer) this.stopWatch(true);
    else this.startWatch(true);
  }

  accountNames(): string[] {
    return this.settings.accounts.map((a) => a.name || a.bookId);
  }

  markRead(reviewId: string): void {
    if (!this.state.read) this.state.read = {};
    if (!this.state.read[reviewId]) {
      this.state.read[reviewId] = Date.now();
      void this.saveAll();
    }
  }

  async readNoteBody(path: string): Promise<string> {
    const f = this.app.vault.getAbstractFileByPath(path);
    if (!(f instanceof TFile)) return '';
    const md = await this.app.vault.cachedRead(f);
    const i = md.indexOf('## 正文');
    return i >= 0 ? md.slice(i + 5) : md;
  }

  /** 列表里点「抓取并归档」走这里 */
  async archiveSingle(reviewId: string, accountName: string): Promise<boolean> {
    const acc = this.settings.accounts.find((a) => (a.name || a.bookId) === accountName);
    if (!acc) {
      new Notice('找不到该公众号配置');
      return false;
    }
    const d = this.state.discovered?.[reviewId];
    const item: ArticleItem = {
      reviewId,
      title: d?.title ?? '(无标题)',
      time: d?.time ?? Math.floor(Date.now() / 1000),
      readNum: d?.readNum,
      likeNum: d?.likeNum,
      mpName: acc.name,
    };
    const cookie = normalizeCookie(this.settings.cookie || '');
    if (!cookie) {
      new Notice('还没登录：设置里填 cookie');
      return false;
    }
    const client = new WereadClient(this.http, cookie);
    try {
      const ok = await this.fetchOne(client, acc, item);
      if (ok === 'written') await this.saveAll();
      return ok === 'written' || ok === 'exists';
    } catch (e) {
      new Notice(`抓取失败：${e instanceof Error ? e.message : String(e)}`);
      return false;
    }
  }

  /** LLM 的 http 适配（requestUrl 支持 POST） */
  private llmHttp = async (url: string, headers: Record<string, string>, method = 'GET', body?: string) => {
    const r = await requestUrl({ url, method, headers, body, throw: false });
    return { status: r.status, text: r.text };
  };

  async testLLMConnection(): Promise<string> {
    try {
      return await testLLM(this.llmHttp, this.settings.llm);
    } catch (e) {
      return `失败：${e instanceof Error ? e.message : String(e)}`;
    }
  }

  /** 总结正文 → 写回笔记「## AI 摘要」（幂等） */
  async aiSummarizeNote(path: string, title: string, body: string): Promise<boolean> {
    const cfg = this.settings.llm;
    const bad = validateConfig(cfg);
    if (bad) {
      new Notice(`LLM 未配置：${bad}`);
      return false;
    }
    this.state.llmQuota = quotaToday(this.state.llmQuota, ymdNow());
    try {
      checkQuota(cfg, this.state.llmQuota);
    } catch (e) {
      new Notice(e instanceof Error ? e.message : String(e));
      return false;
    }

    const text = await llmSummarize(this.llmHttp, cfg, title, body);
    this.state.llmQuota.count++;
    const stamp = new Date().toLocaleString();
    const block = `\n\n## AI 摘要\n\n> ${cfg.model} · ${stamp}\n\n${text}\n`;
    const f = this.app.vault.getAbstractFileByPath(path);
    if (!(f instanceof TFile)) return false;
    const md = await this.app.vault.cachedRead(f);
    const marker = '## AI 摘要';
    const next = md.includes(marker)
      ? md.slice(0, md.indexOf(marker)).replace(/\s+$/, '') + block
      : md.replace(/\s+$/, '') + block;
    await this.app.vault.process(f, () => next);
    await this.saveAll();
    return true;
  }
}

/* -------------------------------- settings -------------------------------- */

class WMSettingTab extends PluginSettingTab {
  /** 本次打开设置页是否已经自动做过一次网页登录态实测 */
  private autoProbed = false;
  plugin: WereadMpCatcher;
  private accountsDraft = '';

  constructor(app: App, plugin: WereadMpCatcher) {
    super(app, plugin);
    this.plugin = plugin;
  }

  /**
   * Obsidian 1.13+ 声明式设置入口。
   * 整个设置页是手写 DOM（不用原生 Setting 行），所以用一条 render 型定义把页面接管下来：
   * 声明式 API 只负责挂载与搜索索引，视觉与交互仍走自定义设计系统。
   */
  getSettingDefinitions(): SettingDefinitionItem[] {
    return [
      {
        name: '微信读书公众号盯采',
        render: (setting) => {
          const host = setting.settingEl;
          host.empty();
          host.addClass('wmc-settings', 'wmc-settings-host');
          this.renderBody(host);
          return () => host.removeClass('wmc-settings', 'wmc-settings-host');
        },
      },
    ];
  }

  /** 立即重绘设置页（声明式 api 下改状态后调用） */
  private refreshUI(): void {
    this.update();
  }

  /**
   * 设置页最上面那句人话结论。小白只看这一条就该知道「现在能不能抓、下一步点哪」。
   * 原则：不解释 -20xx 是什么，只给动作。
   */
  private renderHealthBanner(el: HTMLElement): void {
    const p = this.plugin;
    const cd = p.riskCooldownMin();
    const code = p.settings.riskBlock?.code ?? '';
    const q = p.settings.quota;
    const lim = p.quotaLimits();
    const listLeft = lim.list - (q?.list ?? 0);

    let cls = 'is-unknown';
    let text = '';
    if (p.loginState() === 'none') {
      text = '还没登录：点下面「扫码登录」，用微信扫一下就完成，不用复制任何 Cookie。';
    } else if (cd > 0 && code === -2041) {
      cls = 'is-bad';
      text =
        `微信读书暂时限制了「公众号列表」（-2041）—— 这不是登录问题，重扫码也没用。` +
        `用手机微信读书 App 打开任一公众号文章（有滑动验证就划一下），回来点「立即解除」再试；不点也行，${cd} 分钟后自动解除。`;
    } else if (cd > 0) {
      cls = 'is-warn';
      text = `登录态需要重扫（${code}）：点「扫码登录」。冷却 ${cd} 分钟后自动放开，这期间点刷新不会成功。`;
    } else if (listLeft <= 0) {
      cls = 'is-warn';
      text = `今日抓取额度用完了（${q?.list ?? 0}/${lim.list}）—— 明天自动重置，已归档的笔记不受影响。`;
    } else if (p.settings.webLoginOk === true) {
      cls = 'is-ok';
      text = `一切正常：登录有效、列表可用。${p.quotaSummary()}`;
    } else {
      text = `还没实测过：点「测试列表」跑一次就知道能不能抓。${p.quotaSummary()}`;
    }
    el.createDiv({ cls: `wmc-health ${cls}`, text });
  }

  private renderBody(containerEl: HTMLElement): void {
    // 让插件在任何状态变更后都能立刻重绘设置页（登出后别再挂着旧昵称/头像）
    this.plugin.settingsRefresh = () => this.refreshUI();

    /* 1. 登录 */
    containerEl.createDiv({ cls: 'wmc-settings-h', text: '登录' });
    this.renderHealthBanner(containerEl); // 大白话：现在能不能抓，不能的话下一步做什么
    const st = this.plugin.loginState();
    const card = containerEl.createDiv('wmc-login');
    const prof = this.plugin.settings.loginProfile;
    const avatarSrc = prof?.avatarPath
      ? this.app.vault.adapter.getResourcePath(prof.avatarPath)
      : prof?.avatar;
    if (avatarSrc) {
      const img = card.createEl('img', { cls: 'wmc-login-avatar' });
      img.src = avatarSrc;
      img.referrerPolicy = 'no-referrer';
      img.addEventListener('error', () => img.addClass('is-broken'));
    } else {
      card.createDiv({ cls: 'wmc-login-avatar is-empty' });
    }
    const dot = this.plugin.loginDotState();
    card.createDiv({ cls: `wmc-login-dot is-${dot}` });
    const txt = card.createDiv('wmc-login-text');
    txt.createDiv({
      cls: 'wmc-login-title',
      text: prof?.name || (st === 'full' ? '已登录' : st === 'cookie' ? '登录不完整' : '未登录'),
    });
    if (st === 'none') {
      txt.createDiv({ cls: 'wmc-login-sub', text: '扫码即可，不需要复制任何 Cookie' });
    } else {
      // 第一行：身份 + 官方 Key（长期有效，只决定书架能不能读）
      txt.createDiv({
        cls: 'wmc-login-sub',
        text: [
          prof?.vid ? `VID ${prof.vid}` : '',
          st === 'full' ? '官方 Key 有效' : 'Key 缺失',
          `书架 ${this.plugin.settings.shelfAccounts.length || this.plugin.settings.accounts.length} 个 · 已选 ${this.plugin.settings.accounts.length}`,
        ]
          .filter(Boolean)
          .join(' · '),
      });
      // 第二行：网页登录态（短命，列表/正文全靠它）—— 这里才是 -2012 的来源
      const webCls = dot === 'full' ? 'is-ok' : dot === 'restricted' ? 'is-warn' : dot === 'bad' ? 'is-bad' : 'is-unknown';
      txt.createDiv({
        cls: `wmc-login-web ${webCls}`,
        text: `网页登录态：${this.plugin.webLoginSummary()}`,
      });
    }
    // 上一次「退出登录」的实证结果：清到什么程度、服务端认不认，直接摆出来
    const lw = this.plugin.settings.lastWipe;
    if (lw) {
      const mins = Math.max(0, Math.round((Date.now() - lw.at) / 60000));
      txt.createDiv({
        cls: `wmc-login-web ${lw.leftSession === 0 && lw.leftDisk.length === 0 ? 'is-ok' : 'is-bad'}`,
        text: `上次退出（${mins} 分钟前）：${lw.msg}`,
      });
    }
    // 风控冷却：这是「登录明明成功了却加载不出列表」的唯一原因，必须显眼 + 可手动解除
    const cdMin = this.plugin.riskCooldownMin();
    if (cdMin > 0) {
      const row = txt.createDiv({
        cls: 'wmc-login-web is-bad',
        text: `⏸ 风控冷却 ${cdMin} 分钟（${this.plugin.settings.riskBlock?.code ?? ''}）：这期间点刷新一定失败，重扫码也不会好。`,
      });
      const un = row.createEl('button', { cls: 'wmc-login-link', text: '手机 App 验证过了，立即解除' });
      un.addEventListener('click', () => {
        this.plugin.clearRiskBlock();
        this.refreshUI();
      });
    }

    // 从没测过网页登录态时，打开设置页自动测一次：绿点/红点必须来自实测，不能停在「未检测」
    if (st !== 'none' && this.plugin.settings.webLoginOk === undefined && !this.autoProbed) {
      this.autoProbed = true;
      void this.plugin.verifyCookieLive(false).then(() => this.refreshUI());
    }

    // 有登录态但还没拉过资料时，异步补一次（不阻塞界面）
    if (!prof && st !== 'none') {
      void this.plugin.refreshProfile().then((p) => {
        if (p) this.refreshUI();
      });
    }

    const loginBtns: { text: string; cta?: boolean; onClick: () => unknown }[] = [
      {
        text: st === 'full' ? '重新扫码' : '扫码登录',
        cta: true,
        onClick: () => this.plugin.startQrLogin(),
      },
    ];
    // 常驻：即使插件侧凭据已空，浏览器会话里也可能还留着旧账号登录态 ——
    // 那正是「点扫码登录却直接显示已登录、看不到二维码」的来源
    loginBtns.push({
      text: '退出登录',
      onClick: async () => {
        // 彻底清态：cookie / 官方 Key / 头像 / 书架缓存 / 网页登录态，
        // 外加 Obsidian 浏览器会话里的 weread cookie（清不干净会当场提示）
        await this.plugin.logoutAccount();
        this.refreshUI();
      },
    });
    loginBtns.push(
      {
        text: '同步书架',
        onClick: async () => {
          const n = await this.plugin.syncAccountsFromShelf();
          new Notice(n ? `已同步 ${n} 个公众号` : '同步失败：先完成扫码登录');
          this.refreshUI();
        },
      },
      {
        text: '测试列表',
        onClick: async () => {
          new Notice(await this.plugin.testConnection(), 8000);
        },
      },
    );
    this.frButtons(
      containerEl,
      '扫码登录',
      '点「重新扫码」，在弹出的内嵌窗口里扫码。登录态会直接落进 Obsidian，不需要复制任何东西。',
      loginBtns,
    );

    // 高级：手动 Cookie（渐进展开，不占视觉）
    const adv = containerEl.createEl('details', { cls: 'wmc-adv' });
    adv.createEl('summary', { text: '高级：手动 cookie / 诊断' });
    this.frButtons(
      adv,
      '从 Chrome 导入登录态',
      'Chrome 需以 --remote-debugging-port=9222 启动（先完全退出 Chrome）且登录过 weread.qq.com，这样能拿到含 wr_gid 的完整 cookie。',
      [
        {
          text: '导入',
          onClick: async () => {
            const r = await this.plugin.importCookieFromChrome();
            new Notice(r, r.startsWith('OK') ? 12000 : 16000);
            this.refreshUI();
          },
        },
      ],
    );
    this.frButtons(adv, '诊断登录态', '把 cookie 与 session 的探测结果写入插件目录「诊断.txt」', [
      { text: '运行诊断', onClick: () => this.plugin.diagnoseLogin() },
    ]);
    this.frArea(
      adv,
      'Cookie',
      '仅当扫码取不到登录态时使用；四项齐全才不会报 -2012',
      this.plugin.settings.cookie,
      async (v) => {
        this.plugin.settings.cookie = v.trim();
        await this.plugin.saveAll();
        // 保存即验证：直接把「格式完整但服务端过期」在当场点出来
        await this.plugin.verifyCookieLive(true);
      },
      {
        placeholder: 'wr_vid=…; wr_skey=…; wr_rt=…; wr_gid=…',
        rows: 3,
        button: {
          text: '换取官方 Key',
          onClick: async () => {
            const k = await this.plugin.refreshApiKey();
            new Notice(k ? '已获取官方 API Key' : '换取失败：登录态无效');
            if (k) this.refreshUI();
          },
        },
      },
    );

    /* 2. 公众号：搜索 + 勾选 */
    containerEl.createDiv({ cls: 'wmc-settings-h', text: '本地 Agent' });
    const agentPreset =
      AGENT_PRESETS.find((p) => p.id === this.plugin.settings.agent.preset) || AGENT_PRESETS[0];
    this.frSelect(
      containerEl,
      'Agent 类型',
      '插件会调用这个本地 CLI 干活（读笔记、写笔记、跑命令）。默认 Hermes，也可换成你已装的其他 Agent。',
      AGENT_PRESETS.map((p) => ({ id: p.id, label: p.label })),
      agentPreset.id,
      async (v) => {
        this.plugin.settings.agent.preset = v;
        await this.plugin.saveAll();
        this.refreshUI();
      },
      {
        text: '测试连接',
        onClick: async () => {
          const t = new Notice('正在测试 agent…', 0);
          try {
            const r = await this.plugin.runAgent('只回四个字：在线可用');
            t.hide();
            new Notice(
              r.code === 0
                ? `可用 · 返回：${r.out.trim().slice(0, 60)}`
                : `失败（退出码 ${r.code}）：${(r.err || '无错误输出').slice(0, 140)}`,
              10000,
            );
          } catch (e) {
            t.hide();
            new Notice(`失败：${e instanceof Error ? e.message : String(e)}`, 9000);
          }
        },
      },
    );
    containerEl.createEl('p', {
      cls: 'setting-item-description',
      text: `实际执行：${agentPreset.hint}`,
    });

    if (this.plugin.settings.agent.preset === 'custom') {
      this.frText(
        containerEl,
        '命令',
        '要执行的程序，例如 /usr/local/bin/my-agent',
        this.plugin.settings.agent.cmd,
        async (v) => {
          this.plugin.settings.agent.cmd = v;
          await this.plugin.saveAll();
        },
      );
      this.frText(
        containerEl,
        '参数',
        '空格分隔，用 {prompt} 代表提问内容，例如 --json {prompt}',
        this.plugin.settings.agent.args.join(' '),
        async (v) => {
          this.plugin.settings.agent.args = v.split(/\s+/).filter(Boolean);
          await this.plugin.saveAll();
        },
      );
    }

    this.frToggle(
      containerEl,
      '文章内嵌入 Agent 侧栏',
      '打开文章时右侧并排显示 Agent（边读边处理）。关掉则只在详情页 Tab 里出现',
      this.plugin.settings.agentDocked,
      async (v) => {
        this.plugin.settings.agentDocked = v;
        await this.plugin.saveAll();
      },
    );

    this.frText(
      containerEl,
      '工作目录',
      'Agent 执行时的当前目录；留空 = 当前库根目录',
      this.plugin.settings.agent.cwd,
      async (v) => {
        this.plugin.settings.agent.cwd = v.trim();
        await this.plugin.saveAll();
      },
      { wide: true },
    );

    containerEl.createDiv({ cls: 'wmc-settings-h', text: '技能包（让 agent 会读这个库）' });
    {
      const targets = this.plugin.skillTargetStatus();
      const box = containerEl.createDiv('wmc-health is-unknown');
      box.createDiv({
        text: '把「查这个公众号归档库」装成 SKILL.md：Hermes / WorkBuddy / Claude Code / Codex / Gemini / Cursor 通用，同一份内容装到各家目录。只读，不改库。',
      });
      const list = box.createDiv();
      for (const t of targets) {
        list.createDiv({ cls: 'wmc-skill-row', text: `${t.installed ? '✔' : '✘'}  ${t.label} ${t.path}` });
      }
      const row = box.createDiv('wmc-bf-inline');
      const bAll = row.createEl('button', { cls: 'wmc-hero-btn is-primary', text: '一键安装到全部' });
      bAll.addEventListener('click', async () => {
        const r = await this.plugin.installSkillPack();
        new Notice(
          r.fail.length
            ? `已装 ${r.ok.length} 个，失败 ${r.fail.length}：${r.fail.join('；')}`
            : `已安装到 ${r.ok.join('、')}`,
          r.fail.length ? 12000 : 8000,
        );
        this.refreshUI();
      });
      const bWb = row.createEl('button', { cls: 'wmc-hero-btn', text: '只装到 WorkBuddy' });
      bWb.addEventListener('click', async () => {
        const ok = await this.plugin.installSkillTo('workbuddy');
        new Notice(ok ? '已装到 WorkBuddy：下次说「统计我的公众号归档」就能用' : '安装失败（检查 ~/.workbuddy/skills 是否可写）', 8000);
        this.refreshUI();
      });
      const bUn = row.createEl('button', { cls: 'wmc-login-link', text: '全部卸载' });
      bUn.addEventListener('click', async () => {
        const done = await this.plugin.uninstallSkillPack();
        new Notice(done.length ? `已卸载：${done.join('、')}` : '没有已安装的技能包', 7000);
        this.refreshUI();
      });
      const src = this.plugin.skillSourcePath();
      if (src) {
        box.createDiv({
          text: `库里也留了一份源：${src} —— 想让某个 agent 自己装，就对它说「把这个目录复制到你的 skills 目录，然后读一下 SKILL.md」。`,
        });
      }
    }

    containerEl.createDiv({ cls: 'wmc-settings-h', text: '盯采公众号' });
    this.renderPicker(containerEl);

    const adv2 = containerEl.createEl('details', { cls: 'wmc-adv' });
    adv2.createEl('summary', { text: '手动添加（书架上没有的号）' });
    this.frArea(
      adv2,
      '名称 | MP_WXS_xxx',
      '一行一个，也接受阅读页 URL',
      this.accountsDraft,
      (v) => {
        this.accountsDraft = v;
      },
      {
        placeholder: '机器之心 | MP_WXS_3073282833',
        rows: 3,
        button: {
          text: '添加',
          onClick: async () => {
            const added = this.parseAccounts(this.accountsDraft);
            if (!added.length) {
              new Notice('没识别到 bookid（需要 mp_wxs_ 开头）');
              return;
            }
            for (const a of added) {
              if (!this.plugin.settings.accounts.some((x) => x.bookId === a.bookId)) {
                this.plugin.settings.accounts.push(a);
              }
            }
            await this.plugin.saveAll();
            this.accountsDraft = '';
            this.refreshUI();
          },
        },
      },
    );

    /* 3. 输出与节奏 */
    containerEl.createDiv({ cls: 'wmc-settings-h', text: '输出' });
    this.frText(
      containerEl,
      '笔记目录',
      '库内相对路径，图片落在 <目录>/assets/<标题>/',
      this.plugin.settings.outputDir,
      async (v) => {
        this.plugin.settings.outputDir = v.trim() || DEFAULTS.outputDir;
        await this.plugin.saveAll();
      },
      { wide: true },
    );

    containerEl.createDiv({ cls: 'wmc-settings-h', text: '盯采节奏' });
    this.frText(
      containerEl,
      '轮询间隔（分钟）',
      '下限 15 分钟；公众号发文是小时级，30 分钟即准实时',
      String(this.plugin.settings.intervalMin),
      async (v) => {
        const n = Number(v);
        if (Number.isFinite(n) && n > 0) {
          this.plugin.settings.intervalMin = Math.max(MIN_INTERVAL, Math.round(n));
          await this.plugin.saveAll();
        }
      },
      { numeric: true },
    );

    this.frText(
      containerEl,
      '每号检查条数 / 翻页数',
      '每页 20 条；翻页越多越耗请求',
      String(this.plugin.settings.pages),
      async (v) => {
        const n = Number(v);
        if (Number.isFinite(n) && n >= 1) {
          this.plugin.settings.pages = Math.min(5, Math.round(n));
          await this.plugin.saveAll();
        }
      },
      { numeric: true },
    );

    this.frPair(
      containerEl,
      '单轮上限 / 每号上限',
      '控制单轮落盘量，避免一次性抓太多',
      {
        value: String(this.plugin.settings.maxPerRun),
        onChange: async (v) => {
          const n = Number(v);
          if (Number.isFinite(n) && n >= 1) {
            this.plugin.settings.maxPerRun = Math.min(30, Math.round(n));
            await this.plugin.saveAll();
          }
        },
      },
      {
        value: String(this.plugin.settings.maxPerAccount),
        onChange: async (v) => {
          const n = Number(v);
          if (Number.isFinite(n) && n >= 1) {
            this.plugin.settings.maxPerAccount = Math.min(10, Math.round(n));
            await this.plugin.saveAll();
          }
        },
      },
    );

    this.frToggle(
      containerEl,
      '图片本地化',
      '下载正文图片到库内 assets，避免外链失效',
      this.plugin.settings.downloadImages,
      async (v) => {
        this.plugin.settings.downloadImages = v;
        await this.plugin.saveAll();
      },
    );

    this.frToggle(
      containerEl,
      '启动时自动盯采',
      'Obsidian 打开后自动开始轮询',
      this.plugin.settings.autoStart,
      async (v) => {
        this.plugin.settings.autoStart = v;
        await this.plugin.saveAll();
      },
    );

    /* 4. AI 模型 */
    containerEl.createDiv({ cls: 'wmc-settings-h', text: 'AI 模型（可选）' });
    const llm = this.plugin.settings.llm;

    this.frSelect(
      containerEl,
      '服务商',
      PROVIDERS[llm.provider]?.note ?? '任何 OpenAI 兼容端点',
      Object.entries(PROVIDERS).map(([id, prov]) => ({ id, label: prov.label })),
      llm.provider,
      async (v) => {
        llm.provider = v as ProviderId;
        const preset = PROVIDERS[v as ProviderId];
        if (preset?.baseUrl) llm.baseUrl = preset.baseUrl;
        if (preset?.model) llm.model = preset.model;
        await this.plugin.saveAll();
        this.refreshUI();
      },
    );

    this.frText(
      containerEl,
      'Base URL',
      'OpenAI 兼容地址，例如 https://api.deepseek.com/v1',
      llm.baseUrl,
      async (v) => {
        llm.baseUrl = v.trim();
        await this.plugin.saveAll();
      },
      { wide: true, placeholder: 'https://api.deepseek.com/v1' },
    );

    this.frText(
      containerEl,
      'API Key',
      '只存在本库插件数据里；本地 Ollama 可留空',
      llm.apiKey,
      async (v) => {
        llm.apiKey = v.trim();
        await this.plugin.saveAll();
      },
      { password: true, wide: true, placeholder: 'sk-…' },
    );

    this.frText(
      containerEl,
      '模型名',
      undefined,
      llm.model,
      async (v) => {
        llm.model = v.trim();
        await this.plugin.saveAll();
      },
      { wide: true },
    );

    this.frPair(
      containerEl,
      '温度 / 最大输出',
      undefined,
      {
        value: String(llm.temperature),
        onChange: async (v) => {
          const n = Number(v);
          if (Number.isFinite(n) && n >= 0 && n <= 2) {
            llm.temperature = n;
            await this.plugin.saveAll();
          }
        },
      },
      {
        value: String(llm.maxTokens),
        onChange: async (v) => {
          const n = Number(v);
          if (Number.isFinite(n) && n >= 64) {
            llm.maxTokens = Math.min(8000, Math.round(n));
            await this.plugin.saveAll();
          }
        },
      },
    );

    this.frText(
      containerEl,
      '每日调用上限',
      `今天已用 ${this.plugin.state.llmQuota?.count ?? 0} 次`,
      String(llm.dailyCallLimit),
      async (v) => {
        const n = Number(v);
        if (Number.isFinite(n) && n >= 1) {
          llm.dailyCallLimit = Math.round(n);
          await this.plugin.saveAll();
        }
      },
      { numeric: true },
    );

    this.frToggle(
      containerEl,
      '入库自动摘要',
      '默认关。开启后每篇归档完成自动调一次模型（约 ¥0.01/篇）',
      llm.autoSummarize,
      async (v) => {
        llm.autoSummarize = v;
        await this.plugin.saveAll();
      },
    );

    this.frButtons(containerEl, '测试连接', undefined, [
      {
        text: '测一下',
        onClick: async () => {
          new Notice('测试中…', 3000);
          new Notice(await this.plugin.testLLMConnection(), 8000);
        },
      },
    ]);

    /* 5. 状态 */
    containerEl.createDiv({ cls: 'wmc-settings-h', text: '状态' });
    const last = this.plugin.state.lastRun;
    const statusBox = containerEl.createDiv('wmc-status');
    statusBox.createEl('p', {
      text: last
        ? `上次运行 ${new Date(last.at).toLocaleString()}｜发现 ${last.found}｜落盘 ${last.written}｜跳过 ${last.skipped}${
            last.error ? `｜${last.error}` : ''
          }`
        : '还没有运行记录',
    });
    statusBox.createEl('p', { text: `已归档：${Object.keys(this.plugin.state.processed).length} 篇` });

    this.frButtons(containerEl, '立即抓取一轮', undefined, [
      { text: '抓取', cta: true, onClick: () => this.plugin.runOnce(true) },
      {
        text: '清空已归档记录',
        danger: true,
        onClick: async () => {
          this.plugin.state.processed = {};
          await this.plugin.saveAll();
          new Notice('已清空（不会删除已有笔记，但会重复抓取）');
          this.refreshUI();
        },
      },
    ]);

    this.renderAbout(containerEl);
  }


  /* ==========================================================================
     设置行 · 手写 DOM 范式（替代 Obsidian 的 new Setting 表单行）
     原生 .setting-item 视觉太弱、开关不可自绘、双输入组排布僵硬。
     这里全部自建：标签左 / 控件右 / 说明在下；颜色走 --wmc-* token。
     ========================================================================== */

  /** 行骨架：返回右侧控件容器 */
  private fr(parent: HTMLElement, label: string, hint?: string, stack = false): HTMLElement {
    const row = parent.createDiv({ cls: stack ? 'wmc-fr is-stack' : 'wmc-fr' });
    const main = row.createDiv('wmc-fr-main');
    main.createDiv({ cls: 'wmc-fr-label', text: label });
    if (hint) main.createDiv({ cls: 'wmc-fr-hint', text: hint });
    return row.createDiv('wmc-fr-ctrl');
  }

  /** 按钮组 */
  private frButtons(
    parent: HTMLElement,
    label: string,
    hint: string | undefined,
    buttons: { text: string; cta?: boolean; danger?: boolean; onClick: () => unknown }[],
  ): void {
    const ctrl = this.fr(parent, label, hint);
    for (const b of buttons) {
      const el = ctrl.createEl('button', {
        cls: `wmc-fr-btn${b.cta ? ' is-cta' : ''}${b.danger ? ' is-danger' : ''}`,
        text: b.text,
      });
      el.addEventListener('click', () => void b.onClick());
    }
  }

  /** 单行输入 */
  private frText(
    parent: HTMLElement,
    label: string,
    hint: string | undefined,
    value: string,
    onChange: (v: string) => unknown,
    opts: { password?: boolean; numeric?: boolean; wide?: boolean; placeholder?: string } = {},
  ): void {
    const ctrl = this.fr(parent, label, hint);
    const inp = ctrl.createEl('input', {
      cls: `wmc-fr-input${opts.numeric ? ' is-num' : ''}${opts.wide ? ' is-wide' : ''}`,
    });
    inp.type = opts.password ? 'password' : 'text';
    if (opts.numeric) inp.inputMode = 'numeric';
    if (opts.placeholder) inp.placeholder = opts.placeholder;
    inp.value = value;
    // 数字框用 change：避免输入中间值（"1" → "12"）被当成最终值存盘
    inp.addEventListener(opts.numeric ? 'change' : 'input', () => void onChange(inp.value));
  }

  /** 双数字输入（单轮/每号、温度/最大输出） */
  private frPair(
    parent: HTMLElement,
    label: string,
    hint: string | undefined,
    a: { value: string; onChange: (v: string) => unknown },
    b: { value: string; onChange: (v: string) => unknown },
    sep = '/',
  ): void {
    const ctrl = this.fr(parent, label, hint);
    const wrap = ctrl.createDiv('wmc-fr-pair');
    const mk = (v: string, cb: (x: string) => unknown) => {
      const inp = wrap.createEl('input', { cls: 'wmc-fr-input is-num' });
      inp.type = 'text';
      inp.inputMode = 'numeric';
      inp.value = v;
      inp.addEventListener('change', () => void cb(inp.value));
    };
    mk(a.value, a.onChange);
    wrap.createDiv({ cls: 'wmc-fr-sep', text: sep });
    mk(b.value, b.onChange);
  }

  /** 开关（自绘，不用 Obsidian checkbox） */
  private frToggle(
    parent: HTMLElement,
    label: string,
    hint: string | undefined,
    value: boolean,
    onChange: (v: boolean) => unknown,
  ): void {
    const ctrl = this.fr(parent, label, hint);
    const sw = ctrl.createDiv({ cls: `wmc-fr-switch${value ? ' is-on' : ''}` });
    sw.setAttribute('role', 'switch');
    sw.setAttribute('aria-checked', String(value));
    // 用 visually-hidden 文本给出可读名，避免 Obsidian 把 aria-label 映射成 hover 气泡
    sw.createSpan({ cls: 'wmc-sr', text: label });
    sw.tabIndex = 0;
    const flip = () => {
      const next = !sw.hasClass('is-on');
      sw.toggleClass('is-on', next);
      sw.setAttribute('aria-checked', String(next));
      void onChange(next);
    };
    sw.addEventListener('click', flip);
    sw.addEventListener('keydown', (e) => {
      if (e.key === ' ' || e.key === 'Enter') {
        e.preventDefault();
        flip();
      }
    });
  }

  /** 下拉（可带一个附加按钮） */
  private frSelect(
    parent: HTMLElement,
    label: string,
    hint: string | undefined,
    options: { id: string; label: string }[],
    value: string,
    onChange: (v: string) => unknown,
    extra?: { text: string; onClick: () => unknown },
  ): void {
    const ctrl = this.fr(parent, label, hint);
    const sel = ctrl.createEl('select', { cls: 'wmc-fr-select' });
    for (const o of options) sel.createEl('option', { value: o.id, text: o.label });
    sel.value = value;
    sel.addEventListener('change', () => void onChange(sel.value));
    if (extra) {
      const btn = ctrl.createEl('button', { cls: 'wmc-fr-btn', text: extra.text });
      btn.addEventListener('click', () => void extra.onClick());
    }
  }

  /** 多行文本（整行竖排，可带底部按钮） */
  private frArea(
    parent: HTMLElement,
    label: string,
    hint: string | undefined,
    value: string,
    onChange: (v: string) => unknown,
    opts: {
      placeholder?: string;
      rows?: number;
      button?: { text: string; onClick: () => unknown };
    } = {},
  ): void {
    const ctrl = this.fr(parent, label, hint, true);
    const ta = ctrl.createEl('textarea', { cls: 'wmc-fr-area' });
    ta.value = value;
    if (opts.placeholder) ta.placeholder = opts.placeholder;
    if (opts.rows) ta.rows = opts.rows;
    ta.addEventListener('input', () => void onChange(ta.value));
    const btnCfg = opts.button;
    if (btnCfg) {
      const bar = ctrl.createDiv('wmc-fr-ctrl');
      const btn = bar.createEl('button', { cls: 'wmc-fr-btn', text: btnCfg.text });
      btn.addEventListener('click', () => void btnCfg.onClick());
    }
  }

  /**
   * 关于：作者信息 + 公众号 + 打赏。
   * 全部手写 DOM（不用 Setting 行）；配色走 Obsidian 原生变量，自动适配明暗主题；
   * 二维码用 webp base64 内嵌（插件分发不带额外文件，外链会 404）。
   */
  private renderAbout(containerEl: HTMLElement): void {
    const wrap = containerEl.createDiv('wmc-about');
    wrap.createDiv({ cls: 'wmc-settings-h', text: '关于' });

    const card = wrap.createDiv('wmc-about-card');
    const av = card.createEl('img', { cls: 'wmc-about-avatar' });
    av.src = ASSET_AVATAR;
    av.alt = '紫苏子ACG';

    const info = card.createDiv('wmc-about-info');
    info.createDiv({ cls: 'wmc-about-name', text: 'Zisuzi-Weread-MP' });
    info.createDiv({ cls: 'wmc-about-ver', text: `v${this.plugin.manifest.version} · GPL-3.0-only` });
    info.createDiv({ cls: 'wmc-about-by', text: '紫苏子ACG · 独立动画导演 · 尊胜精进院' });

    const links = info.createDiv('wmc-about-links');
    const addLink = (text: string, href: string) => {
      const a = links.createEl('a', { cls: 'wmc-about-link', text });
      a.href = href;
      a.target = '_blank';
      a.rel = 'noopener noreferrer';
    };
    addLink('GitHub', 'https://github.com/pixelxzen');
    addLink('小红书', 'https://www.xiaohongshu.com/user/profile/5b80023bd72b6300011273e6');
    addLink('问题反馈', 'https://github.com/pixelxzen/Zisuzi-Weread-MP/issues');
    addLink('更新日志', 'https://github.com/pixelxzen/Zisuzi-Weread-MP/releases');

    const grid = wrap.createDiv('wmc-about-support');
    const tile = (src: string, icon: string, title: string, sub: string) => {
      const t = grid.createDiv('wmc-about-tile');
      const head = t.createDiv('wmc-about-tile-head');
      setIcon(head.createSpan('wmc-about-tile-ico'), icon);
      head.createSpan({ text: title });
      const img = t.createEl('img', { cls: 'wmc-about-qr' });
      img.src = src;
      img.alt = title;
      img.loading = 'lazy';
      t.createDiv({ cls: 'wmc-about-tile-sub', text: sub });
    };
    tile(ASSET_MP_QR, 'qr-code', '关注公众号', '扫码看更多作品与更新');
    tile(ASSET_TIP_QR, 'coffee', '请我喝杯咖啡', '微信扫码支持持续维护');
  }

  /** 书架公众号选号器：搜索 + 勾选（分片渲染，支持上千个号） */
  private renderPicker(parent: HTMLElement): void {
    const plug = this.plugin;
    const shelf = plug.settings.shelfAccounts.length
      ? plug.settings.shelfAccounts
      : plug.settings.accounts;
    const picked = new Set(plug.settings.accounts.map((a) => a.bookId));

    const wrap = parent.createDiv('wmc-picker');
    const head = wrap.createDiv('wmc-picker-head');
    head.createSpan({ cls: 'wmc-picker-count', text: `已选 ${picked.size} / 书架 ${shelf.length}` });
    if (!plug.settings.shelfAccounts.length) {
      head.createSpan({ cls: 'wmc-picker-hint', text: '（点上方「同步书架」拉取全部订阅）' });
    }

    const searchWrap = wrap.createDiv('wmc-picker-search');
    const input = searchWrap.createEl('input', { type: 'search', placeholder: '搜索公众号名称…' });
    input.addClass('wmc-picker-input');

    const listEl = wrap.createDiv('wmc-picker-list');
    let filter = '';

    const syncCount = () => {
      const el = head.querySelector('.wmc-picker-count');
      if (el) el.setText(`已选 ${plug.settings.accounts.length} / 书架 ${shelf.length}`);
    };

    const toggle = async (acc: AccountRef, on: boolean) => {
      if (on) {
        if (!plug.settings.accounts.some((x) => x.bookId === acc.bookId)) plug.settings.accounts.push(acc);
        picked.add(acc.bookId);
      } else {
        plug.settings.accounts = plug.settings.accounts.filter((x) => x.bookId !== acc.bookId);
        picked.delete(acc.bookId);
      }
      await plug.saveAll();
      syncCount();
    };

    const draw = () => {
      listEl.empty();
      const items = shelf.filter((a) => !filter || a.name.toLowerCase().includes(filter) || a.bookId.includes(filter));
      if (!items.length) {
        listEl.createDiv({ cls: 'wmc-empty', text: '没有匹配的公众号' });
        return;
      }
      let i = 0;
      const chunk = 100;
      const step = () => {
        const frag = createFragment();
        for (const a of items.slice(i, i + chunk)) {
          const label = createEl('label', { cls: 'wmc-pick-row' });
          const cb = label.createEl('input', { cls: 'wmc-pick-cb', attr: { type: 'checkbox' } });
          cb.checked = picked.has(a.bookId);
          cb.addEventListener('change', () => void toggle(a, cb.checked));
          const nm = label.createSpan({ cls: 'wmc-pick-name' });
          nm.textContent = a.name;
          const id = label.createSpan({ cls: 'wmc-pick-id' });
          id.textContent = a.bookId.replace('MP_WXS_', '#');
          frag.appendChild(label);
        }
        i += chunk;
        listEl.appendChild(frag);
        if (i < items.length) window.setTimeout(step, 0);
      };
      step();
    };

    input.addEventListener('input', () => {
      filter = input.value.trim().toLowerCase();
      draw();
    });
    draw();

    this.frButtons(wrap, '批量操作', '只作用于当前搜索结果', [
      {
        text: '全选结果',
        onClick: async () => {
          const items = shelf.filter(
            (a) => !filter || a.name.toLowerCase().includes(filter) || a.bookId.includes(filter),
          );
          for (const a of items) {
            if (!picked.has(a.bookId)) {
              plug.settings.accounts.push(a);
              picked.add(a.bookId);
            }
          }
          await plug.saveAll();
          syncCount();
          draw();
        },
      },
      {
        text: '清空',
        danger: true,
        onClick: async () => {
          plug.settings.accounts = [];
          picked.clear();
          await plug.saveAll();
          syncCount();
          draw();
        },
      },
    ]);
  }

  private parseAccounts(raw: string): AccountRef[] {
    const out: AccountRef[] = [];
    for (const line of raw.split('\n')) {
      const s = line.trim();
      if (!s) continue;
      const m = /MP_WXS_\d+/.exec(s);
      if (!m) continue;
      const bookId = m[0];
      let name = s.replace(m[0], '').replace(/[|｜,，\t]+/g, ' ').trim();
      if (!name) name = bookId;
      out.push({ name, bookId });
    }
    return out;
  }
}
