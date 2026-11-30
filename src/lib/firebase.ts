import { getAnalytics, isSupported, type Analytics } from 'firebase/analytics';
import { initializeApp, type FirebaseApp } from 'firebase/app';
import {
  browserLocalPersistence,
  browserSessionPersistence,
  getAuth,
  GoogleAuthProvider,
  inMemoryPersistence,
  setPersistence,
  type Auth,
} from 'firebase/auth';
import {
  doc,
  getDocFromServer,
  getFirestore,
  initializeFirestore,
  persistentLocalCache,
  persistentMultipleTabManager,
  type Firestore,
} from 'firebase/firestore';
import rawAppletConfig from '../../firebase-applet-config.json';

interface AppletFirebaseConfig {
  projectId: string;
  appId: string;
  apiKey: string;
  authDomain: string;
  firestoreDatabaseId?: string;
  storageBucket?: string;
  messagingSenderId?: string;
  measurementId?: string;
}

function cleanEnvValue(val: unknown): string {
  if (typeof val !== 'string') return '';
  return val.trim().replace(/^["']+|["']+$/g, '').trim();
}

const env = import.meta.env;
const hasProvisionedAppletConfig = Boolean(
  rawAppletConfig?.projectId && rawAppletConfig.projectId !== 'remixed-project-id'
);

export const firebaseConfig: AppletFirebaseConfig = {
  apiKey:
    (hasProvisionedAppletConfig ? rawAppletConfig.apiKey : '') ||
    cleanEnvValue(env.VITE_FIREBASE_API_KEY) ||
    rawAppletConfig.apiKey,
  authDomain:
    (hasProvisionedAppletConfig ? rawAppletConfig.authDomain : '') ||
    cleanEnvValue(env.VITE_FIREBASE_AUTH_DOMAIN) ||
    rawAppletConfig.authDomain,
  projectId:
    (hasProvisionedAppletConfig ? rawAppletConfig.projectId : '') ||
    cleanEnvValue(env.VITE_FIREBASE_PROJECT_ID) ||
    rawAppletConfig.projectId,
  storageBucket:
    (hasProvisionedAppletConfig ? rawAppletConfig.storageBucket : '') ||
    cleanEnvValue(env.VITE_FIREBASE_STORAGE_BUCKET) ||
    rawAppletConfig.storageBucket,
  messagingSenderId:
    (hasProvisionedAppletConfig ? rawAppletConfig.messagingSenderId : '') ||
    cleanEnvValue(env.VITE_FIREBASE_MESSAGING_SENDER_ID) ||
    rawAppletConfig.messagingSenderId,
  appId:
    (hasProvisionedAppletConfig ? rawAppletConfig.appId : '') ||
    cleanEnvValue(env.VITE_FIREBASE_APP_ID) ||
    rawAppletConfig.appId,
  measurementId:
    (hasProvisionedAppletConfig ? rawAppletConfig.measurementId : '') ||
    cleanEnvValue(env.VITE_FIREBASE_MEASUREMENT_ID) ||
    rawAppletConfig.measurementId,
  firestoreDatabaseId:
    (hasProvisionedAppletConfig ? rawAppletConfig.firestoreDatabaseId : '') ||
    cleanEnvValue(env.VITE_FIREBASE_FIRESTORE_DATABASE_ID) ||
    rawAppletConfig.firestoreDatabaseId,
};

export const ADMIN_EMAIL = 'robiulislam112331@gmail.com';
export const firestoreDatabaseId = firebaseConfig.firestoreDatabaseId || '(default)';

export const app: FirebaseApp = initializeApp(firebaseConfig);
export let analytics: Analytics | null = null;
if (typeof window !== 'undefined' && firebaseConfig.measurementId) {
  void isSupported()
    .then((supported) => {
      if (supported) {
        analytics = getAnalytics(app);
      }
    })
    .catch(() => {
      analytics = null;
    });
}
export const auth: Auth = getAuth(app);
export const googleProvider = new GoogleAuthProvider();
googleProvider.setCustomParameters({ prompt: 'select_account' });

export async function ensurePersistentAuthSession(): Promise<void> {
  try {
    await setPersistence(auth, browserLocalPersistence);
  } catch {
    try {
      await setPersistence(auth, browserSessionPersistence);
    } catch {
      await setPersistence(auth, inMemoryPersistence).catch(() => undefined);
    }
  }
}

if (typeof window !== 'undefined') {
  void ensurePersistentAuthSession();
}

function initDb(): Firestore {
  try {
    return initializeFirestore(
      app,
      {
        localCache: persistentLocalCache({
          tabManager: persistentMultipleTabManager(),
        }),
        experimentalAutoDetectLongPolling: true,
      },
      firestoreDatabaseId
    );
  } catch {
    return getFirestore(app, firestoreDatabaseId);
  }
}

export const db: Firestore = initDb();

export enum OperationType {
  CREATE = 'create',
  UPDATE = 'update',
  DELETE = 'delete',
  LIST = 'list',
  GET = 'get',
  WRITE = 'write',
}

export interface FirestoreErrorInfo {
  error: string;
  operationType: OperationType;
  path: string | null;
  authInfo: {
    userId?: string | null;
    email?: string | null;
    emailVerified?: boolean | null;
    isAnonymous?: boolean | null;
    tenantId?: string | null;
    providerInfo?: {
      providerId?: string | null;
      email?: string | null;
    }[];
  };
}

export function handleFirestoreError(
  error: unknown,
  operationType: OperationType,
  path: string | null
): never {
  const errInfo: FirestoreErrorInfo = {
    error: error instanceof Error ? error.message : String(error),
    authInfo: {
      userId: auth.currentUser?.uid,
      email: auth.currentUser?.email,
      emailVerified: auth.currentUser?.emailVerified,
      isAnonymous: auth.currentUser?.isAnonymous,
      tenantId: auth.currentUser?.tenantId,
      providerInfo:
        auth.currentUser?.providerData?.map((provider) => ({
          providerId: provider.providerId,
          email: provider.email,
        })) || [],
    },
    operationType,
    path,
  };
  console.error('Firestore Error: ', JSON.stringify(errInfo));
  throw new Error(JSON.stringify(errInfo));
}

export async function testConnection(): Promise<{ ok: boolean; error?: string }> {
  try {
    await getDocFromServer(doc(db, 'test', 'connection'));
    return { ok: true };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (message.includes('the client is offline')) {
      console.error('Please check your Firebase configuration.');
    }
    return { ok: false, error: message };
  }
}

void testConnection();
