import { getAppConfig } from "../config";
import { hashPassword } from "../auth/password";
import { FirestoreStorageAdapter } from "./firestore-adapter";
import { LocalJsonStorageAdapter } from "./local-adapter";
import type { StorageAdapter } from "./types";

let cachedAdapter: StorageAdapter | null = null;
let seeded = false;

export function getStorage(customAdapter?: StorageAdapter): StorageAdapter {
  if (customAdapter) return customAdapter;
  if (cachedAdapter) return cachedAdapter;

  const cfg = getAppConfig();
  if (cfg.firebaseProjectId) {
    cachedAdapter = new FirestoreStorageAdapter(
      cfg.firebaseProjectId,
      cfg.gcsBucketName
    );
  } else {
    if (cfg.isProd && !cfg.allowLocalStorageInProd) {
      console.warn(
        "[FindBack AI] FIREBASE_PROJECT_ID is not set in production mode. Falling back to ephemeral local JSON adapter; set FIREBASE_PROJECT_ID for persistent Cloud Run storage."
      );
    }
    cachedAdapter = new LocalJsonStorageAdapter();
  }
  return cachedAdapter;
}

export function resetStorageForTests(adapter?: StorageAdapter) {
  cachedAdapter = adapter ?? null;
  seeded = false;
}

export async function ensureDemoUsersSeeded(
  storage: StorageAdapter = getStorage()
): Promise<void> {
  if (seeded) return;
  const demoUsers = [
    {
      id: "user_demo_sarah",
      email: "sarah.chen@campus.edu",
      name: "Sarah Chen (Student)",
      campusRole: "student" as const,
      passwordPlain: "CampusDemo2026!",
      isDemo: true,
    },
    {
      id: "user_demo_alex",
      email: "alex.rivera@campus.edu",
      name: "Alex Rivera (Campus Staff)",
      campusRole: "staff" as const,
      passwordPlain: "CampusDemo2026!",
      isDemo: true,
    },
  ];

  for (const demo of demoUsers) {
    const existing = await storage.findUserByEmail(demo.email);
    if (!existing) {
      const { hash, salt } = hashPassword(demo.passwordPlain);
      await storage.createUser({
        id: demo.id,
        email: demo.email,
        name: demo.name,
        campusRole: demo.campusRole,
        passwordHash: hash,
        passwordSalt: salt,
        isDemo: true,
        createdAt: new Date().toISOString(),
      });
    }
  }
  seeded = true;
}
