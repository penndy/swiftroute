import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { getApp, getApps, initializeApp } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

function resolveFirebaseProjectId(): string | undefined {
  const envProjectId =
    process.env.FIREBASE_PROJECT_ID || process.env.GOOGLE_CLOUD_PROJECT;
  if (envProjectId && envProjectId.trim()) {
    return envProjectId.trim();
  }

  const configCandidates = [
    path.resolve(__dirname, '../../firebase-applet-config.json'),
    path.resolve(__dirname, 'firebase-applet-config.json'),
    path.resolve(process.cwd(), 'firebase-applet-config.json'),
  ];
  const configPath = configCandidates.find((candidate) => fs.existsSync(candidate));
  if (!configPath) {
    return undefined;
  }

  try {
    const raw = JSON.parse(fs.readFileSync(configPath, 'utf8')) as {
      projectId?: unknown;
    };
    return typeof raw.projectId === 'string' && raw.projectId.trim()
      ? raw.projectId.trim()
      : undefined;
  } catch {
    return undefined;
  }
}

const projectId = resolveFirebaseProjectId();
const app = getApps().length
  ? getApp()
  : initializeApp(projectId ? { projectId } : undefined);

export const adminAuth = getAuth(app);
