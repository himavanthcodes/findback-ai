import fs from "node:fs";
import path from "node:path";
import { MAX_STORED_IMAGE_BYTES } from "../config";
import type {
  AgentEventRecord,
  ClaimRecord,
  ImageRecord,
  MatchRecord,
  NotificationRecord,
  PersistedDatabase,
  ReportRecord,
  UserRecord,
} from "../types";
import type { ReportFilter, StorageAdapter, StorageDiagnostics } from "./types";

const EMPTY_DB: PersistedDatabase = {
  users: [],
  reports: [],
  images: [],
  matches: [],
  claims: [],
  notifications: [],
  agentEvents: [],
};

export class LocalJsonStorageAdapter implements StorageAdapter {
  private readonly filePath: string;
  private writeQueue: Promise<void> = Promise.resolve();

  constructor(filePath?: string) {
    this.filePath =
      filePath ||
      process.env.FINDBACK_LOCAL_DB_PATH ||
      path.join(process.cwd(), ".local-data", "findback-db.json");
  }

  getDiagnostics(): StorageDiagnostics {
    return {
      mode: "local-dev",
      authMode: "none",
      persistentInProd: false,
      imageStorage: "local-dev",
      detail:
        "Using local JSON file adapter (.local-data). Suitable for local dev and automated tests; configure FIREBASE_PROJECT_ID for Cloud Run / Vercel production persistence.",
    };
  }

  async ping(): Promise<{ ok: boolean; detail: string }> {
    this.ensureDir();
    return { ok: true, detail: "Local JSON storage writable." };
  }

  private ensureDir() {
    const dir = path.dirname(this.filePath);
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
  }

  private readDb(): PersistedDatabase {
    this.ensureDir();
    if (!fs.existsSync(this.filePath)) {
      return structuredClone(EMPTY_DB);
    }
    try {
      const raw = fs.readFileSync(this.filePath, "utf8");
      const parsed = JSON.parse(raw) as Partial<PersistedDatabase>;
      return {
        users: Array.isArray(parsed.users) ? parsed.users : [],
        reports: Array.isArray(parsed.reports) ? parsed.reports : [],
        images: Array.isArray(parsed.images) ? parsed.images : [],
        matches: Array.isArray(parsed.matches) ? parsed.matches : [],
        claims: Array.isArray(parsed.claims) ? parsed.claims : [],
        notifications: Array.isArray(parsed.notifications)
          ? parsed.notifications
          : [],
        agentEvents: Array.isArray(parsed.agentEvents) ? parsed.agentEvents : [],
      };
    } catch {
      return structuredClone(EMPTY_DB);
    }
  }

  private async withWriteLock<T>(
    mutator: (db: PersistedDatabase) => T
  ): Promise<T> {
    let result!: T;
    const next = this.writeQueue.then(() => {
      const db = this.readDb();
      result = mutator(db);
      this.ensureDir();
      const tmpPath = `${this.filePath}.${process.pid}.tmp`;
      fs.writeFileSync(tmpPath, JSON.stringify(db, null, 2), "utf8");
      fs.renameSync(tmpPath, this.filePath);
    });
    this.writeQueue = next.catch(() => {});
    await next;
    return result;
  }

  async findUserByEmail(email: string): Promise<UserRecord | null> {
    const normalized = email.trim().toLowerCase();
    const db = this.readDb();
    return (
      db.users.find((u) => u.email.toLowerCase() === normalized) ?? null
    );
  }

  async findUserById(id: string): Promise<UserRecord | null> {
    const db = this.readDb();
    return db.users.find((u) => u.id === id) ?? null;
  }

  async createUser(user: UserRecord): Promise<UserRecord> {
    return this.withWriteLock((db) => {
      const existing = db.users.find(
        (u) => u.email.toLowerCase() === user.email.toLowerCase()
      );
      if (existing) {
        throw new Error("A user with this email already exists.");
      }
      db.users.push(user);
      return user;
    });
  }

  async listDemoUsers(): Promise<UserRecord[]> {
    const db = this.readDb();
    return db.users.filter((u) => Boolean(u.isDemo));
  }

  async createReport(report: ReportRecord): Promise<ReportRecord> {
    return this.withWriteLock((db) => {
      db.reports.push(report);
      return report;
    });
  }

  async updateReport(
    id: string,
    patch: Partial<ReportRecord>
  ): Promise<ReportRecord | null> {
    return this.withWriteLock((db) => {
      const idx = db.reports.findIndex((r) => r.id === id);
      if (idx === -1) return null;
      db.reports[idx] = {
        ...db.reports[idx],
        ...patch,
        id: db.reports[idx].id,
        updatedAt: new Date().toISOString(),
      };
      return db.reports[idx];
    });
  }

  async getReportById(id: string): Promise<ReportRecord | null> {
    const db = this.readDb();
    return db.reports.find((r) => r.id === id) ?? null;
  }

  async deleteReport(id: string): Promise<boolean> {
    return this.withWriteLock((db) => {
      const before = db.reports.length;
      db.reports = db.reports.filter((r) => r.id !== id);
      return db.reports.length < before;
    });
  }

  async listReports(filter?: ReportFilter): Promise<ReportRecord[]> {
    const db = this.readDb();
    let list = db.reports.slice();
    if (filter?.userId) {
      list = list.filter((r) => r.userId === filter.userId);
    }
    if (filter?.type) {
      list = list.filter((r) => r.type === filter.type);
    }
    if (filter?.category) {
      list = list.filter((r) => r.category === filter.category);
    }
    if (filter?.status) {
      list = list.filter((r) => r.status === filter.status);
    }
    list.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    if (filter?.limit && filter.limit > 0) {
      list = list.slice(0, filter.limit);
    }
    return list;
  }

  async saveImage(image: ImageRecord): Promise<ImageRecord> {
    const rawBytes = Buffer.from(image.dataBase64, "base64").length;
    if (rawBytes > MAX_STORED_IMAGE_BYTES) {
      throw new Error(
        `Image payload (${Math.round(rawBytes / 1024)} KB) exceeds the ${Math.round(
          MAX_STORED_IMAGE_BYTES / 1024
        )} KB inline storage limit.`
      );
    }
    return this.withWriteLock((db) => {
      db.images.push(image);
      return image;
    });
  }

  async deleteImage(id: string): Promise<boolean> {
    return this.withWriteLock((db) => {
      const before = db.images.length;
      db.images = db.images.filter((img) => img.id !== id);
      return db.images.length < before;
    });
  }

  async getImageById(id: string): Promise<ImageRecord | null> {
    const db = this.readDb();
    return db.images.find((img) => img.id === id) ?? null;
  }

  async updateImage(
    id: string,
    patch: Partial<ImageRecord>
  ): Promise<ImageRecord | null> {
    return this.withWriteLock((db) => {
      const idx = db.images.findIndex((img) => img.id === id);
      if (idx === -1) return null;
      db.images[idx] = { ...db.images[idx], ...patch, id: db.images[idx].id };
      return db.images[idx];
    });
  }

  async createMatch(match: MatchRecord): Promise<MatchRecord> {
    return this.withWriteLock((db) => {
      const dup = db.matches.find(
        (m) =>
          m.lostReportId === match.lostReportId &&
          m.foundReportId === match.foundReportId
      );
      if (dup) return dup;
      db.matches.push(match);
      return match;
    });
  }

  async updateMatch(
    id: string,
    patch: Partial<MatchRecord>
  ): Promise<MatchRecord | null> {
    return this.withWriteLock((db) => {
      const idx = db.matches.findIndex((m) => m.id === id);
      if (idx === -1) return null;
      db.matches[idx] = {
        ...db.matches[idx],
        ...patch,
        id: db.matches[idx].id,
        updatedAt: new Date().toISOString(),
      };
      return db.matches[idx];
    });
  }

  async getMatchById(id: string): Promise<MatchRecord | null> {
    const db = this.readDb();
    return db.matches.find((m) => m.id === id) ?? null;
  }

  async findMatchByReports(
    lostReportId: string,
    foundReportId: string
  ): Promise<MatchRecord | null> {
    const db = this.readDb();
    return (
      db.matches.find(
        (m) =>
          m.lostReportId === lostReportId && m.foundReportId === foundReportId
      ) ?? null
    );
  }

  async listMatchesByReportId(reportId: string): Promise<MatchRecord[]> {
    const db = this.readDb();
    return db.matches.filter(
      (m) => m.lostReportId === reportId || m.foundReportId === reportId
    );
  }

  async deleteMatchesByReportId(reportId: string): Promise<number> {
    return this.withWriteLock((db) => {
      const before = db.matches.length;
      db.matches = db.matches.filter(
        (m) => m.lostReportId !== reportId && m.foundReportId !== reportId
      );
      return before - db.matches.length;
    });
  }

  async listMatchesForUser(userId: string): Promise<MatchRecord[]> {
    const db = this.readDb();
    return db.matches
      .filter((m) => m.lostUserId === userId || m.foundUserId === userId)
      .sort((a, b) => b.overallScore - a.overallScore);
  }

  async listAllMatches(): Promise<MatchRecord[]> {
    const db = this.readDb();
    return db.matches.slice().sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  async createClaim(claim: ClaimRecord): Promise<ClaimRecord> {
    return this.withWriteLock((db) => {
      db.claims.push(claim);
      return claim;
    });
  }

  async updateClaim(
    id: string,
    patch: Partial<ClaimRecord>
  ): Promise<ClaimRecord | null> {
    return this.withWriteLock((db) => {
      const idx = db.claims.findIndex((c) => c.id === id);
      if (idx === -1) return null;
      db.claims[idx] = {
        ...db.claims[idx],
        ...patch,
        id: db.claims[idx].id,
        updatedAt: new Date().toISOString(),
      };
      return db.claims[idx];
    });
  }

  async getClaimById(id: string): Promise<ClaimRecord | null> {
    const db = this.readDb();
    return db.claims.find((c) => c.id === id) ?? null;
  }

  async getClaimByMatchId(matchId: string): Promise<ClaimRecord | null> {
    const db = this.readDb();
    return db.claims.find((c) => c.matchId === matchId) ?? null;
  }

  async listClaimsForUser(userId: string): Promise<ClaimRecord[]> {
    const db = this.readDb();
    return db.claims
      .filter((c) => c.claimantId === userId || c.finderId === userId)
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }

  async createNotification(
    notification: NotificationRecord
  ): Promise<NotificationRecord> {
    return this.withWriteLock((db) => {
      db.notifications.push(notification);
      return notification;
    });
  }

  async listNotificationsForUser(userId: string): Promise<NotificationRecord[]> {
    const db = this.readDb();
    return db.notifications
      .filter((n) => n.userId === userId)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  async markNotificationRead(
    id: string,
    userId: string
  ): Promise<NotificationRecord | null> {
    return this.withWriteLock((db) => {
      const idx = db.notifications.findIndex(
        (n) => n.id === id && n.userId === userId
      );
      if (idx === -1) return null;
      db.notifications[idx] = { ...db.notifications[idx], read: true };
      return db.notifications[idx];
    });
  }

  async markAllNotificationsRead(userId: string): Promise<number> {
    return this.withWriteLock((db) => {
      let count = 0;
      db.notifications = db.notifications.map((n) => {
        if (n.userId === userId && !n.read) {
          count += 1;
          return { ...n, read: true };
        }
        return n;
      });
      return count;
    });
  }

  async recordAgentEvent(event: AgentEventRecord): Promise<AgentEventRecord> {
    return this.withWriteLock((db) => {
      db.agentEvents.push(event);
      if (db.agentEvents.length > 500) {
        db.agentEvents = db.agentEvents.slice(-500);
      }
      return event;
    });
  }

  async listAgentEvents(limit = 60): Promise<AgentEventRecord[]> {
    const db = this.readDb();
    return db.agentEvents
      .slice()
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      .slice(0, limit);
  }
}
