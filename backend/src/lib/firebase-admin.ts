import fs from 'node:fs';
import path from 'node:path';
import {
  applicationDefault,
  cert,
  getApps,
  initializeApp,
  type ServiceAccount,
} from 'firebase-admin/app';
import { getAuth, type DecodedIdToken } from 'firebase-admin/auth';

function resolveFirebaseConfigFile(): { projectId: string } {
  const candidates = [
    path.resolve(process.cwd(), 'firebase-applet-config.json'),
    path.resolve(process.cwd(), '..', 'firebase-applet-config.json'),
    path.resolve(import.meta.dirname, '../../../firebase-applet-config.json'),
    path.resolve(import.meta.dirname, '../../firebase-applet-config.json'),
  ];

  for (const candidate of candidates) {
    try {
      if (fs.existsSync(candidate)) {
        return JSON.parse(fs.readFileSync(candidate, 'utf8')) as { projectId: string };
      }
    } catch {
      // Try next location
    }
  }

  const envProjectId = (
    process.env.FIREBASE_PROJECT_ID ||
    process.env.VITE_FIREBASE_PROJECT_ID ||
    ''
  ).trim();
  if (envProjectId) {
    return { projectId: envProjectId };
  }

  return { projectId: '' };
}

const firebaseConfig = resolveFirebaseConfigFile();

export interface FirebaseCredentialResolution {
  mode:
    | 'service-account-json'
    | 'service-account-fields'
    | 'google-application-credentials'
    | 'project-id-only';
  hasCredentials: boolean;
  serviceAccount?: ServiceAccount;
}

export function resolveFirebaseAdminCredentialConfig(
  env: NodeJS.ProcessEnv = process.env
): FirebaseCredentialResolution {
  const rawJson = (env.FIREBASE_SERVICE_ACCOUNT_JSON ?? '').trim();
  if (rawJson) {
    try {
      const parsed = JSON.parse(rawJson) as Record<string, unknown>;
      const projectId =
        typeof parsed.project_id === 'string'
          ? parsed.project_id
          : typeof parsed.projectId === 'string'
            ? parsed.projectId
            : firebaseConfig.projectId;
      const clientEmail =
        typeof parsed.client_email === 'string'
          ? parsed.client_email
          : typeof parsed.clientEmail === 'string'
            ? parsed.clientEmail
            : '';
      const rawKey =
        typeof parsed.private_key === 'string'
          ? parsed.private_key
          : typeof parsed.privateKey === 'string'
            ? parsed.privateKey
            : '';
      const privateKey = rawKey.replace(/\\n/g, '\n').trim();

      if (projectId && clientEmail && privateKey) {
        return {
          mode: 'service-account-json',
          hasCredentials: true,
          serviceAccount: {
            projectId,
            clientEmail,
            privateKey,
          },
        };
      }
    } catch {
      console.warn(
        '[firebase-admin] FIREBASE_SERVICE_ACCOUNT_JSON is invalid JSON; falling back.'
      );
    }
  }

  const clientEmail = (env.FIREBASE_CLIENT_EMAIL ?? '').trim();
  const privateKey = (env.FIREBASE_PRIVATE_KEY ?? '').replace(/\\n/g, '\n').trim();
  if (clientEmail && privateKey) {
    return {
      mode: 'service-account-fields',
      hasCredentials: true,
      serviceAccount: {
        projectId: firebaseConfig.projectId,
        clientEmail,
        privateKey,
      },
    };
  }

  const gacPath = (env.GOOGLE_APPLICATION_CREDENTIALS ?? '').trim();
  if (gacPath) {
    return {
      mode: 'google-application-credentials',
      hasCredentials: true,
    };
  }

  return {
    mode: 'project-id-only',
    hasCredentials: false,
  };
}

const resolvedConfig = resolveFirebaseAdminCredentialConfig();

export const hasFirebaseAdminCredentials = resolvedConfig.hasCredentials;

if (!getApps().length) {
  if (resolvedConfig.serviceAccount) {
    initializeApp({
      credential: cert(resolvedConfig.serviceAccount),
      projectId: resolvedConfig.serviceAccount.projectId || firebaseConfig.projectId,
    });
  } else if (resolvedConfig.mode === 'google-application-credentials') {
    initializeApp({
      credential: applicationDefault(),
      projectId: firebaseConfig.projectId,
    });
  } else if (firebaseConfig.projectId) {
    initializeApp({
      projectId: firebaseConfig.projectId,
    });
  }
}

export const adminAuth = getAuth();

export function resolveFirebaseCheckRevoked(
  hasCredentials: boolean = hasFirebaseAdminCredentials,
  isProd: boolean = process.env.NODE_ENV === 'production'
): boolean {
  // Always request revocation checks when service account credentials exist.
  // In production, log a clear configuration error if credentials are missing rather than silently weakening.
  if (hasCredentials) return true;
  if (isProd && process.env.NODE_TEST_CONTEXT === undefined) {
    console.warn(
      '[firebase-admin] Revocation checking (checkRevoked: true) requires FIREBASE_SERVICE_ACCOUNT_JSON, FIREBASE_CLIENT_EMAIL + FIREBASE_PRIVATE_KEY, or GOOGLE_APPLICATION_CREDENTIALS in production.'
    );
  }
  return false;
}

export async function verifyFirebaseIdToken(
  idToken: string,
  checkRevoked: boolean = resolveFirebaseCheckRevoked()
): Promise<DecodedIdToken> {
  return adminAuth.verifyIdToken(idToken, checkRevoked);
}
