import { GoogleAuth } from "google-auth-library";
import type {
  AgentEventRecord,
  ClaimRecord,
  ImageRecord,
  MatchRecord,
  NotificationRecord,
  ReportRecord,
  UserRecord,
} from "../types";
import type { ReportFilter, StorageAdapter, StorageDiagnostics } from "./types";

/**
 * Lightweight Google Cloud Firestore REST adapter using official google-auth-library.
 * Works seamlessly on Google Cloud Run (ADC) and Vercel (service account credentials)
 * without requiring heavy native gRPC binaries.
 */
export class FirestoreStorageAdapter implements StorageAdapter {
  private readonly projectId: string;
  private readonly gcsBucketName: string;
  private readonly auth: GoogleAuth;

  constructor(projectId: string, gcsBucketName = "") {
    this.projectId = projectId;
    this.gcsBucketName = gcsBucketName;
    this.auth = new GoogleAuth({
      scopes: [
        "https://www.googleapis.com/auth/datastore",
        ...(gcsBucketName
          ? ["https://www.googleapis.com/auth/devstorage.read_write"]
          : []),
      ],
    });
  }

  getDiagnostics(): StorageDiagnostics {
    return {
      mode: "firestore",
      persistentInProd: true,
      imageStorage: this.gcsBucketName ? "gcs" : "firestore-inline",
      detail: `Connected to Google Cloud Firestore (project: ${this.projectId}).`,
    };
  }

  private get baseDocUrl(): string {
    return `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(
      this.projectId
    )}/databases/(default)/documents`;
  }

  private async getAccessToken(): Promise<string> {
    const client = await this.auth.getClient();
    const tokenResponse = await client.getAccessToken();
    const token =
      typeof tokenResponse === "string" ? tokenResponse : tokenResponse?.token;
    if (!token) {
      throw new Error("Unable to acquire Google Cloud access token for Firestore.");
    }
    return token;
  }

  private async requestJson<T>(
    url: string,
    init?: RequestInit
  ): Promise<T> {
    const token = await this.getAccessToken();
    const res = await fetch(url, {
      ...init,
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
        ...(init?.headers || {}),
      },
      signal: AbortSignal.timeout(12000),
    });
    if (!res.ok) {
      const text = await res.text().catch(() => "");
      throw new Error(`Firestore API error (${res.status}): ${text.slice(0, 200)}`);
    }
    return (await res.json()) as T;
  }

  private encodeDoc<T extends object>(obj: T): {
    fields: Record<string, unknown>;
  } {
    // Store serialized JSON payload alongside indexed scalar keys for clean schema evolution
    const payload = JSON.stringify(obj);
    const fields: Record<string, unknown> = {
      payload: { stringValue: payload },
    };
    const record = obj as Record<string, unknown>;
    if (typeof record.id === "string") {
      fields.id = { stringValue: record.id };
    }
    if (typeof record.email === "string") {
      fields.email = { stringValue: record.email.toLowerCase() };
    }
    if (typeof record.userId === "string") {
      fields.userId = { stringValue: record.userId };
    }
    if (typeof record.createdAt === "string") {
      fields.createdAt = { stringValue: record.createdAt };
    }
    return { fields };
  }

  private decodeDoc<T>(doc: { fields?: { payload?: { stringValue?: string } } }): T {
    const raw = doc.fields?.payload?.stringValue;
    if (!raw) {
      throw new Error("Malformed Firestore document missing payload field.");
    }
    return JSON.parse(raw) as T;
  }

  private async putDoc<T extends { id: string }>(
    collection: string,
    record: T
  ): Promise<T> {
    const url = `${this.baseDocUrl}/${collection}/${encodeURIComponent(
      record.id
    )}`;
    await this.requestJson(url, {
      method: "PATCH",
      body: JSON.stringify(this.encodeDoc(record)),
    });
    return record;
  }

  private async getDoc<T>(
    collection: string,
    id: string
  ): Promise<T | null> {
    const token = await this.getAccessToken();
    const url = `${this.baseDocUrl}/${collection}/${encodeURIComponent(id)}`;
    const res = await fetch(url, {
      headers: { Authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(10000),
    });
    if (res.status === 404) return null;
    if (!res.ok) {
      throw new Error(`Firestore read failed (${res.status})`);
    }
    const json = (await res.json()) as {
      fields?: { payload?: { stringValue?: string } };
    };
    return this.decodeDoc<T>(json);
  }

  private async listCollection<T>(
    collection: string,
    pageSize = 200
  ): Promise<T[]> {
    const url = `${this.baseDocUrl}/${collection}?pageSize=${pageSize}`;
    const res = await this.requestJson<{
      documents?: Array<{ fields?: { payload?: { stringValue?: string } } }>;
    }>(url);
    return (res.documents || []).map((doc) => this.decodeDoc<T>(doc));
  }

  async findUserByEmail(email: string): Promise<UserRecord | null> {
    const normalized = email.trim().toLowerCase();
    const users = await this.listCollection<UserRecord>("users", 500);
    return users.find((u) => u.email.toLowerCase() === normalized) ?? null;
  }

  async findUserById(id: string): Promise<UserRecord | null> {
    return this.getDoc<UserRecord>("users", id);
  }

  async createUser(user: UserRecord): Promise<UserRecord> {
    const existing = await this.findUserByEmail(user.email);
    if (existing) {
      throw new Error("A user with this email already exists.");
    }
    return this.putDoc("users", user);
  }

  async listDemoUsers(): Promise<UserRecord[]> {
    const users = await this.listCollection<UserRecord>("users", 200);
    return users.filter((u) => Boolean(u.isDemo));
  }

  async createReport(report: ReportRecord): Promise<ReportRecord> {
    return this.putDoc("reports", report);
  }

  async updateReport(
    id: string,
    patch: Partial<ReportRecord>
  ): Promise<ReportRecord | null> {
    const existing = await this.getReportById(id);
    if (!existing) return null;
    const updated: ReportRecord = {
      ...existing,
      ...patch,
      id: existing.id,
      updatedAt: new Date().toISOString(),
    };
    return this.putDoc("reports", updated);
  }

  async getReportById(id: string): Promise<ReportRecord | null> {
    return this.getDoc<ReportRecord>("reports", id);
  }

  async listReports(filter?: ReportFilter): Promise<ReportRecord[]> {
    let list = await this.listCollection<ReportRecord>("reports", 300);
    if (filter?.userId) list = list.filter((r) => r.userId === filter.userId);
    if (filter?.type) list = list.filter((r) => r.type === filter.type);
    if (filter?.category) list = list.filter((r) => r.category === filter.category);
    if (filter?.status) list = list.filter((r) => r.status === filter.status);
    list.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    if (filter?.limit && filter.limit > 0) list = list.slice(0, filter.limit);
    return list;
  }

  async saveImage(image: ImageRecord): Promise<ImageRecord> {
    if (this.gcsBucketName) {
      const token = await this.getAccessToken();
      const objectName = `images/${image.id}`;
      const uploadUrl = `https://storage.googleapis.com/upload/storage/v1/b/${encodeURIComponent(
        this.gcsBucketName
      )}/o?uploadType=media&name=${encodeURIComponent(objectName)}`;
      const buf = Buffer.from(image.dataBase64, "base64");
      const res = await fetch(uploadUrl, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": image.mimeType,
        },
        body: buf,
        signal: AbortSignal.timeout(15000),
      });
      if (!res.ok) {
        throw new Error(`GCS image upload failed (${res.status})`);
      }
      // Store metadata without duplicating large binary in Firestore
      await this.putDoc("images", { ...image, dataBase64: "" });
      return image;
    }
    return this.putDoc("images", image);
  }

  async getImageById(id: string): Promise<ImageRecord | null> {
    const meta = await this.getDoc<ImageRecord>("images", id);
    if (!meta) return null;
    if (this.gcsBucketName && !meta.dataBase64) {
      const token = await this.getAccessToken();
      const objectName = `images/${meta.id}`;
      const downloadUrl = `https://storage.googleapis.com/storage/v1/b/${encodeURIComponent(
        this.gcsBucketName
      )}/o/${encodeURIComponent(objectName)}?alt=media`;
      const res = await fetch(downloadUrl, {
        headers: { Authorization: `Bearer ${token}` },
        signal: AbortSignal.timeout(15000),
      });
      if (!res.ok) return null;
      const arr = await res.arrayBuffer();
      return {
        ...meta,
        dataBase64: Buffer.from(arr).toString("base64"),
      };
    }
    return meta;
  }

  async updateImage(
    id: string,
    patch: Partial<ImageRecord>
  ): Promise<ImageRecord | null> {
    const existing = await this.getDoc<ImageRecord>("images", id);
    if (!existing) return null;
    const updated: ImageRecord = { ...existing, ...patch, id: existing.id };
    await this.putDoc("images", updated);
    return updated;
  }

  async createMatch(match: MatchRecord): Promise<MatchRecord> {
    const existing = await this.findMatchByReports(
      match.lostReportId,
      match.foundReportId
    );
    if (existing) return existing;
    return this.putDoc("matches", match);
  }

  async updateMatch(
    id: string,
    patch: Partial<MatchRecord>
  ): Promise<MatchRecord | null> {
    const existing = await this.getMatchById(id);
    if (!existing) return null;
    const updated: MatchRecord = {
      ...existing,
      ...patch,
      id: existing.id,
      updatedAt: new Date().toISOString(),
    };
    return this.putDoc("matches", updated);
  }

  async getMatchById(id: string): Promise<MatchRecord | null> {
    return this.getDoc<MatchRecord>("matches", id);
  }

  async findMatchByReports(
    lostReportId: string,
    foundReportId: string
  ): Promise<MatchRecord | null> {
    const all = await this.listAllMatches();
    return (
      all.find(
        (m) =>
          m.lostReportId === lostReportId && m.foundReportId === foundReportId
      ) ?? null
    );
  }

  async listMatchesForUser(userId: string): Promise<MatchRecord[]> {
    const all = await this.listAllMatches();
    return all
      .filter((m) => m.lostUserId === userId || m.foundUserId === userId)
      .sort((a, b) => b.overallScore - a.overallScore);
  }

  async listAllMatches(): Promise<MatchRecord[]> {
    const list = await this.listCollection<MatchRecord>("matches", 300);
    return list.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  async createClaim(claim: ClaimRecord): Promise<ClaimRecord> {
    return this.putDoc("claims", claim);
  }

  async updateClaim(
    id: string,
    patch: Partial<ClaimRecord>
  ): Promise<ClaimRecord | null> {
    const existing = await this.getClaimById(id);
    if (!existing) return null;
    const updated: ClaimRecord = {
      ...existing,
      ...patch,
      id: existing.id,
      updatedAt: new Date().toISOString(),
    };
    return this.putDoc("claims", updated);
  }

  async getClaimById(id: string): Promise<ClaimRecord | null> {
    return this.getDoc<ClaimRecord>("claims", id);
  }

  async getClaimByMatchId(matchId: string): Promise<ClaimRecord | null> {
    const claims = await this.listCollection<ClaimRecord>("claims", 300);
    return claims.find((c) => c.matchId === matchId) ?? null;
  }

  async listClaimsForUser(userId: string): Promise<ClaimRecord[]> {
    const claims = await this.listCollection<ClaimRecord>("claims", 300);
    return claims
      .filter((c) => c.claimantId === userId || c.finderId === userId)
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }

  async createNotification(
    notification: NotificationRecord
  ): Promise<NotificationRecord> {
    return this.putDoc("notifications", notification);
  }

  async listNotificationsForUser(userId: string): Promise<NotificationRecord[]> {
    const all = await this.listCollection<NotificationRecord>("notifications", 300);
    return all
      .filter((n) => n.userId === userId)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  async markNotificationRead(
    id: string,
    userId: string
  ): Promise<NotificationRecord | null> {
    const existing = await this.getDoc<NotificationRecord>("notifications", id);
    if (!existing || existing.userId !== userId) return null;
    const updated = { ...existing, read: true };
    return this.putDoc("notifications", updated);
  }

  async markAllNotificationsRead(userId: string): Promise<number> {
    const mine = await this.listNotificationsForUser(userId);
    let count = 0;
    for (const item of mine) {
      if (!item.read) {
        await this.putDoc("notifications", { ...item, read: true });
        count += 1;
      }
    }
    return count;
  }

  async recordAgentEvent(event: AgentEventRecord): Promise<AgentEventRecord> {
    return this.putDoc("agentEvents", event);
  }

  async listAgentEvents(limit = 60): Promise<AgentEventRecord[]> {
    const all = await this.listCollection<AgentEventRecord>("agentEvents", 300);
    return all
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      .slice(0, limit);
  }
}
