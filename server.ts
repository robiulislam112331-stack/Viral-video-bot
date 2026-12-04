import crypto from 'crypto';
import dotenv from 'dotenv';
import express, { type Request } from 'express';
import fs from 'fs';
import http from 'http';
import path from 'path';
import { fileURLToPath } from 'url';
import { createServer as createViteServer } from 'vite';

dotenv.config({ path: '.env.local' });
dotenv.config();

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const SERVER_SIGNING_SECRET =
  process.env.SESSION_SECRET && process.env.SESSION_SECRET.trim().length >= 16
    ? process.env.SESSION_SECRET.trim()
    : crypto.randomBytes(32).toString('hex');

interface FirebaseAppletConfig {
  projectId: string;
  apiKey: string;
  firestoreDatabaseId?: string;
}

function cleanEnvStr(val: string | undefined): string {
  return (val || '').trim().replace(/^["']+|["']+$/g, '').trim();
}

function loadFirebaseServerConfig(): FirebaseAppletConfig {
  let fileCfg: Partial<FirebaseAppletConfig> = {};
  const cfgPath = path.resolve(__dirname, 'firebase-applet-config.json');
  if (fs.existsSync(cfgPath)) {
    try {
      fileCfg = JSON.parse(fs.readFileSync(cfgPath, 'utf-8')) as Partial<FirebaseAppletConfig>;
    } catch {
      // ignore parse errors
    }
  }
  const hasProvisionedFileCfg = Boolean(
    fileCfg.projectId && fileCfg.projectId !== 'remixed-project-id'
  );
  return {
    projectId:
      (hasProvisionedFileCfg ? fileCfg.projectId : '') ||
      cleanEnvStr(process.env.VITE_FIREBASE_PROJECT_ID) ||
      fileCfg.projectId ||
      '',
    apiKey:
      (hasProvisionedFileCfg ? fileCfg.apiKey : '') ||
      cleanEnvStr(process.env.VITE_FIREBASE_API_KEY) ||
      fileCfg.apiKey ||
      '',
    firestoreDatabaseId:
      (hasProvisionedFileCfg ? fileCfg.firestoreDatabaseId : '') ||
      cleanEnvStr(process.env.VITE_FIREBASE_FIRESTORE_DATABASE_ID) ||
      fileCfg.firestoreDatabaseId ||
      '(default)',
  };
}

const FIREBASE_CFG = loadFirebaseServerConfig();

function firestoreRestBaseUrl(): string | null {
  if (!FIREBASE_CFG.projectId || !FIREBASE_CFG.apiKey) return null;
  const dbId = encodeURIComponent(FIREBASE_CFG.firestoreDatabaseId || '(default)');
  return `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(FIREBASE_CFG.projectId)}/databases/${dbId}/documents`;
}

async function fetchPublicBotSettingsFromFirestore(): Promise<{
  botName: string;
  welcomeTitle: string;
  welcomeSubtitle: string;
  channel1Url: string;
  channel2Url: string;
  maintenanceMode: boolean;
  maintenanceMessage: string;
  maintenanceAdminId: string;
  referMinAdsWatched: number;
  referMinChannelsJoined: number;
  referMinTasksCompleted: number;
}> {
  const defaults = {
    botName: 'Earn Money',
    welcomeTitle: 'Welcome to Earn Money',
    welcomeSubtitle: 'Join our 2 official channels to stay updated.',
    channel1Url: 'https://t.me/waincomesite',
    channel2Url: 'https://t.me/premiumapps5462',
    maintenanceMode: false,
    maintenanceMessage:
      'Bot is under maintenance. New features coming soon. Please try again later.',
    maintenanceAdminId: '',
    referMinAdsWatched: 0,
    referMinChannelsJoined: 0,
    referMinTasksCompleted: 0,
  };

  const base = firestoreRestBaseUrl();
  if (!base) return defaults;

  try {
    const res = await fetch(`${base}/settings/app?key=${encodeURIComponent(FIREBASE_CFG.apiKey)}`);
    if (!res.ok) return defaults;
    const docJson = (await res.json()) as {
      fields?: Record<
        string,
        { stringValue?: string; booleanValue?: boolean; integerValue?: string; doubleValue?: number }
      >;
    };
    const f = docJson.fields;
    if (!f) return defaults;

    const str = (k: string, fb: string) => f[k]?.stringValue ?? fb;
    const bool = (k: string, fb: boolean) =>
      typeof f[k]?.booleanValue === 'boolean' ? f[k]!.booleanValue! : fb;
    const num = (k: string, fb: number) => {
      if (f[k]?.integerValue !== undefined) return Number(f[k]!.integerValue);
      if (typeof f[k]?.doubleValue === 'number') return f[k]!.doubleValue!;
      return fb;
    };

    return {
      botName: str('botName', defaults.botName),
      welcomeTitle: str('welcomeTitle', defaults.welcomeTitle),
      welcomeSubtitle: str('welcomeSubtitle', defaults.welcomeSubtitle),
      channel1Url: str('channel1Url', defaults.channel1Url),
      channel2Url: str('channel2Url', defaults.channel2Url),
      maintenanceMode: bool('maintenanceMode', defaults.maintenanceMode),
      maintenanceMessage: str('maintenanceMessage', defaults.maintenanceMessage),
      maintenanceAdminId: str('maintenanceAdminId', defaults.maintenanceAdminId),
      referMinAdsWatched: num('referMinAdsWatched', defaults.referMinAdsWatched),
      referMinChannelsJoined: num('referMinChannelsJoined', defaults.referMinChannelsJoined),
      referMinTasksCompleted: num('referMinTasksCompleted', defaults.referMinTasksCompleted),
    };
  } catch {
    return defaults;
  }
}

async function ensureTelegramUserInFirestoreRest(params: {
  uid: string;
  firstName?: string;
  lastName?: string;
  username?: string;
  refUid?: string;
}): Promise<void> {
  const base = firestoreRestBaseUrl();
  if (!base || !params.uid) return;

  const { uid, firstName, lastName, username, refUid } = params;
  const fullName =
    [firstName, lastName].filter(Boolean).join(' ').trim() ||
    (username ? `@${username}` : `User ${uid}`);
  const nowIso = new Date().toISOString();
  const today = nowIso.slice(0, 10);

  try {
    const getRes = await fetch(
      `${base}/users/${encodeURIComponent(uid)}?key=${encodeURIComponent(FIREBASE_CFG.apiKey)}`
    );

    if (getRes.status === 404) {
      const settings = await fetchPublicBotSettingsFromFirestore();
      const instantRefer =
        settings.referMinAdsWatched === 0 &&
        settings.referMinChannelsJoined === 0 &&
        settings.referMinTasksCompleted === 0;

      const fields = {
        userId: { stringValue: uid },
        balance: { doubleValue: 0 },
        totalIncome: { doubleValue: 0 },
        referBalance: { doubleValue: 0 },
        totalWithdraw: { doubleValue: 0 },
        dailyAdCount: { integerValue: '0' },
        adsWatchedTotal: { integerValue: '0' },
        lastResetDate: { stringValue: today },
        username: { stringValue: (username || '').slice(0, 64) },
        userName: { stringValue: fullName.slice(0, 120) },
        firstName: { stringValue: (firstName || '').slice(0, 80) },
        lastName: { stringValue: (lastName || '').slice(0, 80) },
        userAvatar: { stringValue: `/api/telegram/avatar/${uid}` },
        isTelegramUser: { booleanValue: true },
        isBlocked: { booleanValue: false },
        joinedAt: { stringValue: nowIso },
        lastActiveAt: { stringValue: nowIso },
        referralsInvited: { integerValue: '0' },
        totalReferrals: { integerValue: '0' },
        activeReferrals: { integerValue: '0' },
        pendingReferrals: { integerValue: '0' },
        referralActivated: { booleanValue: instantRefer },
        referredBy: { stringValue: refUid && refUid !== uid ? refUid.slice(0, 64) : '' },
        joinedWaincomesite: { booleanValue: false },
        joinedPremiumApps: { booleanValue: false },
        completedTaskIds: { arrayValue: {} },
        taskCompletions: { mapValue: {} },
        adSlotClaims: { mapValue: {} },
        bonusTasks: { arrayValue: {} },
        referralsList: { arrayValue: {} },
        withdrawHistory: { arrayValue: {} },
      };

      await fetch(
        `${base}/users?documentId=${encodeURIComponent(uid)}&key=${encodeURIComponent(FIREBASE_CFG.apiKey)}`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ fields }),
        }
      );
      return;
    }

    if (getRes.ok) {
      const patchFields = {
        username: { stringValue: (username || '').slice(0, 64) },
        userName: { stringValue: fullName.slice(0, 120) },
        firstName: { stringValue: (firstName || '').slice(0, 80) },
        lastName: { stringValue: (lastName || '').slice(0, 80) },
        userAvatar: { stringValue: `/api/telegram/avatar/${uid}` },
        isTelegramUser: { booleanValue: true },
        lastActiveAt: { stringValue: nowIso },
      };

      const maskParams = [
        'username',
        'userName',
        'firstName',
        'lastName',
        'userAvatar',
        'isTelegramUser',
        'lastActiveAt',
      ]
        .map((k) => `updateMask.fieldPaths=${k}`)
        .join('&');

      await fetch(
        `${base}/users/${encodeURIComponent(uid)}?${maskParams}&key=${encodeURIComponent(FIREBASE_CFG.apiKey)}`,
        {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ fields: patchFields }),
        }
      );
    }
  } catch {
    // non-fatal webhook Firestore sync error
  }
}

async function fetchMonetagLinkFromFirestoreRest(): Promise<string> {
  const base = firestoreRestBaseUrl();
  if (!base) return '';
  try {
    const res = await fetch(
      `${base}/ads_config/app?key=${encodeURIComponent(FIREBASE_CFG.apiKey)}`
    );
    if (!res.ok) return '';
    const docJson = (await res.json()) as {
      fields?: Record<string, { stringValue?: string }>;
    };
    const val = (docJson.fields?.monetagLink?.stringValue || '').trim();
    if (!val || val.includes('<') || /libtl\.com/i.test(val)) return '';
    const parsed = new URL(val);
    if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
      return parsed.toString();
    }
    return '';
  } catch {
    return '';
  }
}

async function startServer() {
  const app = express();
  app.set('trust proxy', 1);
  app.use(express.json({ limit: '1mb' }));
  app.use('/api', (_req, res, next) => {
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
    res.setHeader('Pragma', 'no-cache');
    res.setHeader('Expires', '0');
    next();
  });

  const TELEGRAM_BOT_USERNAME =
    process.env.TELEGRAM_BOT_USERNAME?.trim().replace(/^@/, '') || 'moneyxearnbot';

  const REQUIRED_FORCE_JOIN_CHANNELS = [
    {
      key: 'waincomesite' as const,
      username: '@waincomesite',
      url: 'https://t.me/waincomesite',
    },
    {
      key: 'premiumapps' as const,
      username: '@premiumapps5462',
      url: 'https://t.me/premiumapps5462',
    },
  ];

  // --- Ad Fallback Direct Link Persistence (no Firestore rules change needed) ---

  const AD_FALLBACK_FILE = path.resolve(__dirname, 'data', 'earnmoney_ad_fallback.json');

  function readMonetagDirectLink(): string {
    try {
      if (!fs.existsSync(AD_FALLBACK_FILE)) return '';
      const raw = JSON.parse(fs.readFileSync(AD_FALLBACK_FILE, 'utf-8')) as {
        monetagDirectLink?: unknown;
      };
      return typeof raw.monetagDirectLink === 'string' ? raw.monetagDirectLink.trim() : '';
    } catch {
      return '';
    }
  }

  function writeMonetagDirectLink(url: string): void {
    const dir = path.dirname(AD_FALLBACK_FILE);
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
    fs.writeFileSync(
      AD_FALLBACK_FILE,
      JSON.stringify({ monetagDirectLink: url, updatedAt: new Date().toISOString() }, null, 2),
      'utf-8'
    );
  }

  app.get('/api/earnmoney/ad-fallback-config', async (_req, res) => {
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
    let link = readMonetagDirectLink();
    if (!link || link.includes('<') || /libtl\.com/i.test(link)) {
      link = await fetchMonetagLinkFromFirestoreRest();
    }
    res.json({ monetagDirectLink: link });
  });

  app.post('/api/earnmoney/ad-fallback-config', (req, res) => {
    const body = (req.body || {}) as Record<string, unknown>;
    const raw = typeof body.monetagDirectLink === 'string' ? body.monetagDirectLink.trim() : '';
    if (raw.length > 600) {
      res.status(400).json({ error: 'Monetag Direct Link must be 600 characters or less.' });
      return;
    }
    if (raw) {
      try {
        const parsed = new URL(raw);
        if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
          res.status(400).json({ error: 'Monetag Direct Link must start with http:// or https://.' });
          return;
        }
      } catch {
        res.status(400).json({ error: 'Monetag Direct Link must be a valid URL.' });
        return;
      }
    }
    try {
      writeMonetagDirectLink(raw);
      res.json({ ok: true, monetagDirectLink: raw });
    } catch (err) {
      console.error('[Server] Failed to save monetagDirectLink:', err);
      res.status(500).json({ error: 'Unable to save Monetag Direct Link.' });
    }
  });

  // --- Server-Side Ad Session Verification (View-Only + 5s Direct Link Fallback) ---

  const AD_MIN_VIEW_SECONDS = 15;
  const AD_MIN_VIEW_MS = 14500;
  const AD_FALLBACK_VIEW_SECONDS = 5;
  const AD_FALLBACK_VIEW_MS = 4500;
  const AD_SESSION_TTL_MS = 15 * 60 * 1000;
  const NO_AD_AVAILABLE_MSG = 'No ad available right now, try again shortly';

  interface ServerAdWatchSession {
    sessionId: string;
    uid: string;
    slotId: number;
    mode: 'view';
    fallbackMode: 'sdk' | 'direct_link';
    createdAt: number;
    expiresAt: number;
    loadedAt: number | null;
    impressionAt: number | null;
    sdkProvider?: string;
    cancelled: boolean;
    consumed: boolean;
  }

  const adWatchSessions = new Map<string, ServerAdWatchSession>();

  function issueAdSessionToken(
    sessionId: string,
    uid: string,
    slotId: number,
    mode: 'view',
    fallbackMode: 'sdk' | 'direct_link',
    expiresAt: number
  ): string {
    const payload = `${sessionId}.${uid}.${slotId}.${mode}.${fallbackMode}.${expiresAt}`;
    return crypto.createHmac('sha256', SERVER_SIGNING_SECRET).update(payload).digest('hex');
  }

  function verifyAdSessionToken(token: string, session: ServerAdWatchSession): boolean {
    if (!token || typeof token !== 'string') return false;
    const expected = issueAdSessionToken(
      session.sessionId,
      session.uid,
      session.slotId,
      session.mode,
      session.fallbackMode,
      session.expiresAt
    );
    const a = Buffer.from(token, 'utf8');
    const b = Buffer.from(expected, 'utf8');
    return a.length === b.length && crypto.timingSafeEqual(a, b);
  }

  function cleanupExpiredAdSessions(now: number): void {
    for (const [id, sess] of adWatchSessions.entries()) {
      if (sess.expiresAt < now || (sess.consumed && now - sess.createdAt > 120000)) {
        adWatchSessions.delete(id);
      }
    }
  }

  app.post('/api/earnmoney/ad-session/start', (req, res) => {
    const body = (req.body || {}) as Record<string, unknown>;
    const rawUid = typeof body.uid === 'string' ? body.uid.trim() : '';
    const uid = rawUid.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 64);

    if (!uid) {
      res.status(400).json({ error: 'Valid uid is required.' });
      return;
    }

    if (body.mode === 'click') {
      res.status(400).json({ error: 'Only ad view rewards are supported.' });
      return;
    }

    const fallbackMode: 'sdk' | 'direct_link' =
      body.fallbackMode === 'direct_link' ? 'direct_link' : 'sdk';

    const requestedSlotRaw = Number(body.slotId);
    const slotId =
      Number.isInteger(requestedSlotRaw) && requestedSlotRaw >= 1 && requestedSlotRaw <= 10000
        ? requestedSlotRaw
        : 1;

    const now = Date.now();
    cleanupExpiredAdSessions(now);

    const sessionId = `ads_${crypto.randomBytes(12).toString('hex')}`;
    const expiresAt = now + AD_SESSION_TTL_MS;
    const session: ServerAdWatchSession = {
      sessionId,
      uid,
      slotId,
      mode: 'view',
      fallbackMode,
      createdAt: now,
      expiresAt,
      loadedAt: null,
      impressionAt: null,
      cancelled: false,
      consumed: false,
    };
    adWatchSessions.set(sessionId, session);

    const adSessionToken = issueAdSessionToken(
      sessionId,
      uid,
      slotId,
      'view',
      fallbackMode,
      expiresAt
    );
    res.json({
      sessionId,
      adSessionToken,
      minWatchSeconds:
        fallbackMode === 'direct_link' ? AD_FALLBACK_VIEW_SECONDS : AD_MIN_VIEW_SECONDS,
      fallbackMode,
    });
  });

  app.post('/api/earnmoney/ad-session/impression', (req, res) => {
    const body = (req.body || {}) as Record<string, unknown>;
    const rawUid = typeof body.uid === 'string' ? body.uid.trim() : '';
    const uid = rawUid.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 64);
    const sessionId = typeof body.sessionId === 'string' ? body.sessionId.trim() : '';
    const adSessionToken =
      typeof body.adSessionToken === 'string' ? body.adSessionToken.trim() : '';
    const adLoaded = body.adLoaded === true;
    const adImpression = body.adImpression === true;
    const sdkProvider =
      typeof body.sdkProvider === 'string' ? body.sdkProvider.slice(0, 40) : 'Monetag';

    const session = adWatchSessions.get(sessionId);
    if (
      !session ||
      session.uid !== uid ||
      !verifyAdSessionToken(adSessionToken, session) ||
      session.cancelled ||
      session.consumed ||
      Date.now() > session.expiresAt
    ) {
      res.status(403).json({ error: 'Invalid or expired ad verification session.' });
      return;
    }

    if (!adLoaded || !adImpression) {
      session.cancelled = true;
      res.status(400).json({ error: NO_AD_AVAILABLE_MSG });
      return;
    }

    const now = Date.now();
    if (session.loadedAt === null) session.loadedAt = now;
    if (session.impressionAt === null) session.impressionAt = now;
    session.sdkProvider = sdkProvider;

    res.json({
      ok: true,
      impressionAt: session.impressionAt,
    });
  });

  app.post('/api/earnmoney/ad-session/cancel', (req, res) => {
    const body = (req.body || {}) as Record<string, unknown>;
    const rawUid = typeof body.uid === 'string' ? body.uid.trim() : '';
    const uid = rawUid.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 64);
    const sessionId = typeof body.sessionId === 'string' ? body.sessionId.trim() : '';
    const adSessionToken =
      typeof body.adSessionToken === 'string' ? body.adSessionToken.trim() : '';

    const session = adWatchSessions.get(sessionId);
    if (session && session.uid === uid && verifyAdSessionToken(adSessionToken, session)) {
      session.cancelled = true;
    }
    res.json({ ok: true });
  });

  app.post('/api/earnmoney/ad-session/verify-claim', (req, res) => {
    const body = (req.body || {}) as Record<string, unknown>;
    const rawUid = typeof body.uid === 'string' ? body.uid.trim() : '';
    const uid = rawUid.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 64);
    const slotId = Number(body.slotId);
    const sessionId = typeof body.sessionId === 'string' ? body.sessionId.trim() : '';
    const adSessionToken =
      typeof body.adSessionToken === 'string' ? body.adSessionToken.trim() : '';

    if (!uid || !Number.isInteger(slotId) || slotId < 1) {
      res.status(400).json({ error: 'Valid uid and slotId are required.' });
      return;
    }

    if (body.mode === 'click') {
      res.status(400).json({ error: 'Only ad view rewards are supported.' });
      return;
    }

    const session = adWatchSessions.get(sessionId);
    if (
      !session ||
      session.uid !== uid ||
      session.slotId !== slotId ||
      session.mode !== 'view' ||
      !verifyAdSessionToken(adSessionToken, session)
    ) {
      res.status(403).json({ error: NO_AD_AVAILABLE_MSG });
      return;
    }
    if (session.cancelled) {
      res.status(403).json({ error: 'Ad was closed early or not visible. Reward cancelled.' });
      return;
    }
    if (session.consumed) {
      res.status(409).json({ error: 'Ad reward session already claimed.' });
      return;
    }

    const now = Date.now();
    if (now > session.expiresAt) {
      res.status(403).json({ error: 'Ad session expired. Please watch the ad again.' });
      return;
    }
    if (session.loadedAt === null || session.impressionAt === null) {
      res.status(403).json({ error: NO_AD_AVAILABLE_MSG });
      return;
    }

    const elapsedSinceImpression = now - session.impressionAt;
    const minRequiredMs =
      session.fallbackMode === 'direct_link' ? AD_FALLBACK_VIEW_MS : AD_MIN_VIEW_MS;
    if (elapsedSinceImpression < minRequiredMs) {
      const remainingSec = Math.ceil((minRequiredMs - elapsedSinceImpression) / 1000);
      res.status(400).json({
        error: `Please watch the full ad (${remainingSec}s remaining on server).`,
      });
      return;
    }

    session.consumed = true;
    res.json({
      verified: true,
      slotId,
      mode: 'view',
      fallbackMode: session.fallbackMode,
    });
  });

  // --- Telegram Bot Helpers & Routes ---

  async function telegramBotApiCall<T = unknown>(
    botToken: string,
    method: string,
    payload: Record<string, unknown>
  ): Promise<{ ok: boolean; result?: T; description?: string }> {
    try {
      const response = await fetch(`https://api.telegram.org/bot${botToken}/${method}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      return (await response.json()) as { ok: boolean; result?: T; description?: string };
    } catch {
      return { ok: false, description: 'Telegram API request failed' };
    }
  }

  async function checkLiveTelegramChannelMember(
    botToken: string,
    chatUsername: string,
    telegramUserId: string
  ): Promise<boolean> {
    if (!/^\d{4,20}$/.test(telegramUserId)) return false;
    const res = await telegramBotApiCall<{ status?: string; is_member?: boolean }>(
      botToken,
      'getChatMember',
      {
        chat_id: chatUsername,
        user_id: Number(telegramUserId),
      }
    );
    if (!res.ok || !res.result) return false;
    const st = res.result.status;
    return (
      st === 'member' ||
      st === 'administrator' ||
      st === 'creator' ||
      (st === 'restricted' && res.result.is_member === true)
    );
  }

  async function fetchTelegramProfilePhotoFileId(
    botToken: string,
    telegramUserId: string
  ): Promise<string | undefined> {
    if (!botToken || !/^\d{4,20}$/.test(telegramUserId)) return undefined;
    const res = await telegramBotApiCall<{
      total_count?: number;
      photos?: Array<Array<{ file_id?: string }>>;
    }>(botToken, 'getUserProfilePhotos', {
      user_id: Number(telegramUserId),
      limit: 1,
    });
    if (!res.ok || !res.result?.photos?.length) return undefined;
    const sizes = res.result.photos[0];
    if (!Array.isArray(sizes) || sizes.length === 0) return undefined;
    const chosen = sizes[sizes.length - 1] || sizes[0];
    return typeof chosen?.file_id === 'string' && chosen.file_id ? chosen.file_id : undefined;
  }

  app.get('/api/telegram/avatar/:uid', async (req, res) => {
    const uid = String(req.params.uid || '').replace(/[^0-9]/g, '').slice(0, 20);
    if (!/^\d{4,20}$/.test(uid)) {
      res.status(404).end();
      return;
    }

    const botToken = process.env.TELEGRAM_BOT_TOKEN?.trim() || '';
    if (!botToken) {
      res.status(404).end();
      return;
    }

    try {
      const fileId = await fetchTelegramProfilePhotoFileId(botToken, uid);
      if (!fileId) {
        res.status(404).end();
        return;
      }

      const fileInfo = await telegramBotApiCall<{ file_path?: string }>(botToken, 'getFile', {
        file_id: fileId,
      });
      const filePath = fileInfo.result?.file_path;
      if (!fileInfo.ok || !filePath || filePath.includes('..')) {
        res.status(404).end();
        return;
      }

      const fileUrl = `https://api.telegram.org/file/bot${botToken}/${filePath.replace(/^\/+/, '')}`;
      const imgRes = await fetch(fileUrl);
      if (!imgRes.ok) {
        res.status(404).end();
        return;
      }
      const contentType = imgRes.headers.get('content-type') || 'image/jpeg';
      const buf = Buffer.from(await imgRes.arrayBuffer());
      res.setHeader('Content-Type', contentType);
      res.setHeader('Cache-Control', 'public, max-age=1800');
      res.send(buf);
    } catch {
      res.status(404).end();
    }
  });

  app.post('/api/earnmoney/verify-membership', async (req, res) => {
    const rawUid = typeof req.body?.uid === 'string' ? req.body.uid.trim() : '';
    const uid = rawUid.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 64);
    if (!uid) {
      res.status(400).json({ error: 'Valid uid is required.' });
      return;
    }

    const isTelegramUser = Boolean(req.body?.isTelegramUser);
    const botToken = process.env.TELEGRAM_BOT_TOKEN?.trim() || '';
    const canLiveCheck = Boolean(botToken) && isTelegramUser && /^\d{4,20}$/.test(uid);

    let joinedWaincomesite = false;
    let joinedPremiumApps = false;
    if (canLiveCheck) {
      [joinedWaincomesite, joinedPremiumApps] = await Promise.all([
        checkLiveTelegramChannelMember(botToken, '@waincomesite', uid),
        checkLiveTelegramChannelMember(botToken, '@premiumapps5462', uid),
      ]);
    }

    const missing: string[] = [];
    if (!joinedWaincomesite) missing.push('@waincomesite');
    if (!joinedPremiumApps) missing.push('@premiumapps5462');

    res.setHeader('Cache-Control', 'no-store');
    res.json({
      verified: canLiveCheck ? missing.length === 0 : true,
      joinedWaincomesite,
      joinedPremiumApps,
      missing,
      message:
        canLiveCheck && missing.length > 0
          ? `Please join both channels. You have not joined: ${missing.join(' / ')}`
          : null,
      liveChecked: canLiveCheck,
      channels: REQUIRED_FORCE_JOIN_CHANNELS,
    });
  });

  interface TelegramUpdatePayload {
    update_id?: number;
    message?: {
      chat?: { id?: number | string };
      from?: { id?: number | string; first_name?: string; last_name?: string; username?: string };
      text?: string;
    };
    callback_query?: {
      id: string;
      from?: { id?: number | string; first_name?: string; last_name?: string; username?: string };
      message?: { chat?: { id?: number | string } };
      data?: string;
    };
  }

  function isMaintenanceBlocked(
    settings: Awaited<ReturnType<typeof fetchPublicBotSettingsFromFirestore>>,
    uid: string
  ): boolean {
    if (!settings.maintenanceMode) return false;
    const envAdminId = process.env.ADMIN_TELEGRAM_ID?.trim() || '';
    const cfgAdminId = (settings.maintenanceAdminId || '').trim();
    const isMaintAdmin = Boolean(
      (envAdminId && uid === envAdminId) || (cfgAdminId && uid === cfgAdminId)
    );
    return !isMaintAdmin;
  }

  async function processTelegramUpdate(
    update: TelegramUpdatePayload,
    botToken: string,
    appBaseUrl: string
  ): Promise<void> {
    const settings = await fetchPublicBotSettingsFromFirestore();

    if (update?.message?.text && update.message.chat?.id && update.message.from?.id) {
      const text = update.message.text.trim();
      const chatId = update.message.chat.id;
      const uid = String(update.message.from.id).replace(/[^0-9]/g, '');
      const firstName = update.message.from.first_name?.trim() || undefined;
      const lastName = update.message.from.last_name?.trim() || undefined;
      const username = update.message.from.username?.trim().replace(/^@+/, '') || undefined;

      if (text.startsWith('/start')) {
        if (isMaintenanceBlocked(settings, uid)) {
          if (botToken) {
            await telegramBotApiCall(botToken, 'sendMessage', {
              chat_id: chatId,
              text: settings.maintenanceMessage,
            });
          }
          return;
        }

        const refMatch = text.match(/ref_([a-zA-Z0-9_-]{4,64})/);
        const refUid = refMatch ? refMatch[1] : '';

        if (uid) {
          await ensureTelegramUserInFirestoreRest({
            uid,
            firstName,
            lastName,
            username,
            refUid,
          });
        }

        if (botToken) {
          await telegramBotApiCall(botToken, 'sendMessage', {
            chat_id: chatId,
            text: `${settings.welcomeTitle} 🎁\n${settings.welcomeSubtitle}`,
            reply_markup: {
              inline_keyboard: [
                [
                  { text: 'Join Channel 1', url: settings.channel1Url },
                  { text: 'Join Channel 2', url: settings.channel2Url },
                ],
                [{ text: '✅ Verify & Continue', callback_data: 'verify_membership' }],
              ],
            },
          });
        }
      }
    }

    if (update?.callback_query?.id && update.callback_query.data === 'verify_membership') {
      const chatId = update.callback_query.message?.chat?.id;
      const cbFrom = update.callback_query.from;
      const cbUid = String(cbFrom?.id ?? '').replace(/[^0-9]/g, '');

      if (cbUid) {
        await ensureTelegramUserInFirestoreRest({
          uid: cbUid,
          firstName: cbFrom?.first_name?.trim() || undefined,
          lastName: cbFrom?.last_name?.trim() || undefined,
          username: cbFrom?.username?.trim().replace(/^@+/, '') || undefined,
        });
      }

      if (botToken) {
        if (isMaintenanceBlocked(settings, cbUid)) {
          await telegramBotApiCall(botToken, 'answerCallbackQuery', {
            callback_query_id: update.callback_query.id,
            text: settings.maintenanceMessage.slice(0, 180),
            show_alert: true,
          });
          return;
        }

        await telegramBotApiCall(botToken, 'answerCallbackQuery', {
          callback_query_id: update.callback_query.id,
          text: `Opening ${settings.botName}...`,
          show_alert: false,
        });
        if (chatId) {
          await telegramBotApiCall(botToken, 'sendMessage', {
            chat_id: chatId,
            text: `✅ Welcome to ${settings.botName}! Tap below to open:`,
            reply_markup: {
              inline_keyboard: [
                [{ text: `Open ${settings.botName} 🎁`, web_app: { url: appBaseUrl } }],
              ],
            },
          });
        }
      }
    }
  }

  app.get('/api/telegram/bot-info', async (_req, res) => {
    const botToken = process.env.TELEGRAM_BOT_TOKEN?.trim() || '';
    let liveBotUsername: string | null = null;
    if (botToken) {
      const me = await telegramBotApiCall<{ username?: string }>(botToken, 'getMe', {});
      if (me.ok && me.result?.username) {
        liveBotUsername = me.result.username;
      }
    }
    res.setHeader('Cache-Control', 'no-store');
    res.json({
      botUsername: TELEGRAM_BOT_USERNAME,
      configured: Boolean(botToken),
      liveBotUsername,
    });
  });

  app.post('/api/telegram/webhook', async (req, res) => {
    const webhookSecret = process.env.TELEGRAM_WEBHOOK_SECRET?.trim();
    if (webhookSecret) {
      const incomingHeader =
        typeof req.headers['x-telegram-bot-api-secret-token'] === 'string'
          ? req.headers['x-telegram-bot-api-secret-token']
          : '';
      const a = Buffer.from(incomingHeader, 'utf8');
      const b = Buffer.from(webhookSecret, 'utf8');
      if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
        res.status(401).json({ error: 'Invalid webhook secret token.' });
        return;
      }
    }

    const botToken = process.env.TELEGRAM_BOT_TOKEN?.trim() || '';
    const update = req.body as TelegramUpdatePayload;
    const appBaseUrl =
      process.env.APP_URL?.trim() ||
      `${req.protocol}://${req.get('host') || 'localhost:3000'}`;

    await processTelegramUpdate(update, botToken, appBaseUrl);
    res.json({ ok: true });
  });

  const httpServer = http.createServer(app);

  // --- Vite / Static Frontend Serving ---

  if (process.env.NODE_ENV !== 'production') {
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        allowedHosts: true,
        ws: { server: httpServer },
      },
      appType: 'custom',
    });

    const noCacheHtmlHeaders = {
      'Content-Type': 'text/html',
      'Cache-Control': 'no-store, no-cache, must-revalidate, proxy-revalidate',
      Pragma: 'no-cache',
      Expires: '0',
    };

    app.get('/admin', async (req, res, next) => {
      try {
        const rawHtml = fs.readFileSync(path.resolve(__dirname, 'admin.html'), 'utf-8');
        const html = await vite.transformIndexHtml(req.originalUrl, rawHtml);
        res.status(200).set(noCacheHtmlHeaders).end(html);
      } catch (err) {
        next(err);
      }
    });

    app.use(vite.middlewares);

    app.get('*', async (req, res, next) => {
      try {
        const rawHtml = fs.readFileSync(path.resolve(__dirname, 'index.html'), 'utf-8');
        const html = await vite.transformIndexHtml(req.originalUrl, rawHtml);
        res.status(200).set(noCacheHtmlHeaders).end(html);
      } catch (err) {
        next(err);
      }
    });
  } else {
    const distDir = path.resolve(__dirname, 'dist');
    const setNoStoreHtml = (res: express.Response) => {
      res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
      res.setHeader('Pragma', 'no-cache');
      res.setHeader('Expires', '0');
    };
    app.use(
      express.static(distDir, {
        setHeaders: (res, filePath) => {
          if (filePath.endsWith('.html')) {
            setNoStoreHtml(res);
          }
        },
      })
    );
    app.get('/admin', (_req, res) => {
      setNoStoreHtml(res);
      res.sendFile(path.resolve(distDir, 'admin.html'));
    });
    app.get('*', (_req, res) => {
      setNoStoreHtml(res);
      res.sendFile(path.resolve(distDir, 'index.html'));
    });
  }

  async function startTelegramPollingIfConfigured() {
    const botToken = process.env.TELEGRAM_BOT_TOKEN?.trim() || '';
    if (!botToken || process.env.TELEGRAM_USE_WEBHOOK === 'true') return;

    const appBaseUrl =
      process.env.APP_URL?.trim() || `http://localhost:${Number(process.env.PORT) || 3000}`;
    await telegramBotApiCall(botToken, 'deleteWebhook', { drop_pending_updates: false });

    let offset = 0;
    const poll = async () => {
      try {
        const res = await telegramBotApiCall<TelegramUpdatePayload[]>(botToken, 'getUpdates', {
          offset,
          timeout: 25,
          allowed_updates: ['message', 'callback_query'],
        });
        if (res.ok && Array.isArray(res.result)) {
          for (const upd of res.result) {
            if (typeof upd.update_id === 'number') {
              offset = Math.max(offset, upd.update_id + 1);
            }
            await processTelegramUpdate(upd, botToken, appBaseUrl);
          }
        }
      } catch {
        // retry after short backoff
      }
      setTimeout(() => void poll(), 800);
    };

    console.log(`Telegram bot polling active for @${TELEGRAM_BOT_USERNAME}`);
    void poll();
  }

  const PORT = Number(process.env.PORT) || 3000;
  httpServer.listen(PORT, '0.0.0.0', () => {
    console.log(
      `Earn Money Mini App (@${TELEGRAM_BOT_USERNAME}) listening on http://0.0.0.0:${PORT} [DB: Firebase Firestore (${FIREBASE_CFG.projectId}/${FIREBASE_CFG.firestoreDatabaseId})]`
    );
    void startTelegramPollingIfConfigured();
  });
}

startServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
