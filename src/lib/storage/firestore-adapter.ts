import { GoogleAuth } from "google-auth-library";
import { MAX_STORED_IMAGE_BYTES } from "../config";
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

interface FirestoreDoc {
  name?: string;
  updateTime?: string;
  fields?: { payload?: { stringValue?: string } };
}

/**
 * Google Cloud Firestore REST adapter using official google-auth-library.
 * Uses targeted single-field structured queries (zero composite index dependencies),
 * optimistic concurrency preconditions on critical updates, and 1 MiB inline image bounds.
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

  async ping(): Promise<{ ok: boolean; detail: string }> {
    try {
      const url = `${this.baseDocUrl}/users?pageSize=1`;
      await this.requestJson(url);
      return {
        ok: true,
        detail: `Firestore reachable (project: ${this.projectId}).`,
      };
    } catch (err) {
      return {
        ok: false,
        detail:
          err instanceof Error
            ? err.message
            : "Firestore connectivity check failed.",
      };
    }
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
      throw new Error(
        "Unable to acquire Google Cloud access token for Firestore."
      );
    }
    return token;
  }

  private async requestJson<T>(url: string, init?: RequestInit): Promise<T> {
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
      throw new Error(
        `Firestore API error (${res.status}): ${text.slice(0, 200)}`
      );
    }
    return (await res.json()) as T;
  }

  private encodeDoc<T extends object>(obj: T): {
    fields: Record<string, unknown>;
  } {
    const payload = JSON.stringify(obj);
    const fields: Record<string, unknown> = {
      payload: { stringValue: payload },
    };
    const r = obj as Record<string, unknown>;
    const stringFields = [
      "id",
      "userId",
      "type",
      "category",
      "status",
      "lostReportId",
      "foundReportId",
      "lostUserId",
      "foundUserId",
      "matchId",
      "claimantId",
      "finderId",
      "createdAt",
      "updatedAt",
    ];
    for (const key of stringFields) {
      if (typeof r[key] === "string") {
        fields[key] = { stringValue: r[key] as string };
      }
    }
    if (typeof r.email === "string") {
      fields.email = { stringValue: r.email.toLowerCase() };
    }
    if (typeof r.isDemo === "boolean") {
      fields.isDemo = { booleanValue: r.isDemo };
    }
    if (typeof r.read === "boolean") {
      fields.read = { booleanValue: r.read };
    }
    return { fields };
  }

  private decodeDoc<T>(doc: FirestoreDoc): T {
    const raw = doc.fields?.payload?.stringValue;
    if (!raw) {
      throw new Error("Malformed Firestore document missing payload field.");
    }
    return JSON.parse(raw) as T;
  }

  private async putDoc<T extends { id: string }>(
    collection: string,
    record: T,
    expectedUpdateTime?: string
  ): Promise<T> {
    const query = expectedUpdateTime
      ? `?currentDocument.updateTime=${encodeURIComponent(expectedUpdateTime)}`
      : "";
    const url = `${this.baseDocUrl}/${collection}/${encodeURIComponent(
      record.id
    )}${query}`;
    await this.requestJson(url, {
      method: "PATCH",
      body: JSON.stringify(this.encodeDoc(record)),
    });
    return record;
  }

  private async getDocWithMeta<T>(
    collection: string,
    id: string
  ): Promise<{ data: T; updateTime?: string } | null> {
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
    const json = (await res.json()) as FirestoreDoc;
    return { data: this.decodeDoc<T>(json), updateTime: json.updateTime };
  }

  private async getDoc<T>(collection: string, id: string): Promise<T | null> {
    const res = await this.getDocWithMeta<T>(collection, id);
    return res ? res.data : null;
  }

  private async deleteDoc(collection: string, id: string): Promise<boolean> {
    const token = await this.getAccessToken();
    const url = `${this.baseDocUrl}/${collection}/${encodeURIComponent(id)}`;
    const res = await fetch(url, {
      method: "DELETE",
      headers: { Authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(10000),
    });
    if (res.status === 404) return false;
    if (!res.ok) {
      throw new Error(`Firestore delete failed (${res.status})`);
    }
    return true;
  }

  private async listCollection<T>(
    collection: string,
    pageSize = 200
  ): Promise<T[]> {
    const url = `${this.baseDocUrl}/${collection}?pageSize=${pageSize}`;
    const res = await this.requestJson<{ documents?: FirestoreDoc[] }>(url);
    return (res.documents || []).map((doc) => this.decodeDoc<T>(doc));
  }

  private async queryEqual<T>(
    collection: string,
    field: string,
    value: string | boolean,
    limit = 200
  ): Promise<T[]> {
    const typedValue =
      typeof value === "boolean"
        ? { booleanValue: value }
        : { stringValue: value };

    const url = `${this.baseDocUrl}:runQuery`;
    const rows = await this.requestJson<Array<{ document?: FirestoreDoc }>>(
      url,
      {
        method: "POST",
        body: JSON.stringify({
          structuredQuery: {
            from: [{ collectionId: collection }],
            where: {
              fieldFilter: {
                field: { fieldPath: field },
                op: "EQUAL",
                value: typedValue,
              },
            },
            limit,
          },
        }),
      }
    );

    const results: T[] = [];
    for (const row of rows) {
      if (row.document?.fields?.payload?.stringValue) {
        results.push(this.decodeDoc<T>(row.document));
      }
    }
    return results;
  }

  async findUserByEmail(email: string): Promise<UserRecord | null> {
    const normalized = email.trim().toLowerCase();
    const users = await this.queryEqual<UserRecord>(
      "users",
      "email",
      normalized,
      5
    );
    return users[0] ?? null;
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
    return this.queryEqual<UserRecord>("users", "isDemo", true, 50);
  }

  async createReport(report: ReportRecord): Promise<ReportRecord> {
    return this.putDoc("reports", report);
  }

  async updateReport(
    id: string,
    patch: Partial<ReportRecord>
  ): Promise<ReportRecord | null> {
    const existing = await this.getDocWithMeta<ReportRecord>("reports", id);
    if (!existing) return null;
    const updated: ReportRecord = {
      ...existing.data,
      ...patch,
      id: existing.data.id,
      updatedAt: new Date().toISOString(),
    };
    return this.putDoc("reports", updated, existing.updateTime);
  }

  async deleteReport(id: string): Promise<boolean> {
    return this.deleteDoc("reports", id);
  }

  async getReportById(id: string): Promise<ReportRecord | null> {
    return this.getDoc<ReportRecord>("reports", id);
  }

  async listReports(filter?: ReportFilter): Promise<ReportRecord[]> {
    let list: ReportRecord[];
    if (filter?.userId) {
      list = await this.queryEqual<ReportRecord>(
        "reports",
        "userId",
        filter.userId,
        250
      );
    } else if (filter?.type) {
      list = await this.queryEqual<ReportRecord>(
        "reports",
        "type",
        filter.type,
        250
      );
    } else if (filter?.category) {
      list = await this.queryEqual<ReportRecord>(
        "reports",
        "category",
        filter.category,
        250
      );
    } else {
      list = await this.listCollection<ReportRecord>("reports", 250);
    }

    if (filter?.userId) list = list.filter((r) => r.userId === filter.userId);
    if (filter?.type) list = list.filter((r) => r.type === filter.type);
    if (filter?.category) list = list.filter((r) => r.category === filter.category);
    if (filter?.status) list = list.filter((r) => r.status === filter.status);
    list.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    if (filter?.limit && filter.limit > 0) list = list.slice(0, filter.limit);
    return list;
  }

  async saveImage(image: ImageRecord): Promise<ImageRecord> {
    const rawBytes = Buffer.from(image.dataBase64, "base64").length;
    if (!this.gcsBucketName && rawBytes > MAX_STORED_IMAGE_BYTES) {
      throw new Error(
        `Image payload (${Math.round(rawBytes / 1024)} KB) exceeds the ${Math.round(
          MAX_STORED_IMAGE_BYTES / 1024
        )} KB Firestore inline document safety limit.`
      );
    }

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
    const existing = await this.getDocWithMeta<ImageRecord>("images", id);
    if (!existing) return null;
    const updated: ImageRecord = {
      ...existing.data,
      ...patch,
      id: existing.data.id,
    };
    await this.putDoc("images", updated, existing.updateTime);
    return updated;
  }

  async deleteImage(id: string): Promise<boolean> {
    return this.deleteDoc("images", id);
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
    const existing = await this.getDocWithMeta<MatchRecord>("matches", id);
    if (!existing) return null;
    const updated: MatchRecord = {
      ...existing.data,
      ...patch,
      id: existing.data.id,
      updatedAt: new Date().toISOString(),
    };
    return this.putDoc("matches", updated, existing.updateTime);
  }

  async getMatchById(id: string): Promise<MatchRecord | null> {
    return this.getDoc<MatchRecord>("matches", id);
  }

  async findMatchByReports(
    lostReportId: string,
    foundReportId: string
  ): Promise<MatchRecord | null> {
    const matches = await this.queryEqual<MatchRecord>(
      "matches",
      "lostReportId",
      lostReportId,
      100
    );
    return matches.find((m) => m.foundReportId === foundReportId) ?? null;
  }

  async listMatchesByReportId(reportId: string): Promise<MatchRecord[]> {
    const [asLost, asFound] = await Promise.all([
      this.queryEqual<MatchRecord>("matches", "lostReportId", reportId, 100),
      this.queryEqual<MatchRecord>("matches", "foundReportId", reportId, 100),
    ]);
    const map = new Map<string, MatchRecord>();
    for (const m of [...asLost, ...asFound]) map.set(m.id, m);
    return Array.from(map.values());
  }

  async deleteMatchesByReportId(reportId: string): Promise<number> {
    const matches = await this.listMatchesByReportId(reportId);
    let count = 0;
    for (const m of matches) {
      if (await this.deleteDoc("matches", m.id)) count += 1;
    }
    return count;
  }

  async listMatchesForUser(userId: string): Promise<MatchRecord[]> {
    const [asLost, asFound] = await Promise.all([
      this.queryEqual<MatchRecord>("matches", "lostUserId", userId, 150),
      this.queryEqual<MatchRecord>("matches", "foundUserId", userId, 150),
    ]);
    const map = new Map<string, MatchRecord>();
    for (const m of [...asLost, ...asFound]) map.set(m.id, m);
    return Array.from(map.values()).sort(
      (a, b) => b.overallScore - a.overallScore
    );
  }

  async listAllMatches(): Promise<MatchRecord[]> {
    const list = await this.listCollection<MatchRecord>("matches", 250);
    return list.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  async createClaim(claim: ClaimRecord): Promise<ClaimRecord> {
    return this.putDoc("claims", claim);
  }

  async updateClaim(
    id: string,
    patch: Partial<ClaimRecord>
  ): Promise<ClaimRecord | null> {
    const existing = await this.getDocWithMeta<ClaimRecord>("claims", id);
    if (!existing) return null;
    const updated: ClaimRecord = {
      ...existing.data,
      ...patch,
      id: existing.data.id,
      updatedAt: new Date().toISOString(),
    };
    return this.putDoc("claims", updated, existing.updateTime);
  }

  async getClaimById(id: string): Promise<ClaimRecord | null> {
    return this.getDoc<ClaimRecord>("claims", id);
  }

  async getClaimByMatchId(matchId: string): Promise<ClaimRecord | null> {
    const claims = await this.queryEqual<ClaimRecord>(
      "claims",
      "matchId",
      matchId,
      5
    );
    return claims[0] ?? null;
  }

  async listClaimsForUser(userId: string): Promise<ClaimRecord[]> {
    const [asClaimant, asFinder] = await Promise.all([
      this.queryEqual<ClaimRecord>("claims", "claimantId", userId, 150),
      this.queryEqual<ClaimRecord>("claims", "finderId", userId, 150),
    ]);
    const map = new Map<string, ClaimRecord>();
    for (const c of [...asClaimant, ...asFinder]) map.set(c.id, c);
    return Array.from(map.values()).sort((a, b) =>
      b.updatedAt.localeCompare(a.updatedAt)
    );
  }

  async createNotification(
    notification: NotificationRecord
  ): Promise<NotificationRecord> {
    return this.putDoc("notifications", notification);
  }

  async listNotificationsForUser(
    userId: string
  ): Promise<NotificationRecord[]> {
    const list = await this.queryEqual<NotificationRecord>(
      "notifications",
      "userId",
      userId,
      150
    );
    return list.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  async markNotificationRead(
    id: string,
    userId: string
  ): Promise<NotificationRecord | null> {
    const existing = await this.getDocWithMeta<NotificationRecord>(
      "notifications",
      id
    );
    if (!existing || existing.data.userId !== userId) return null;
    const updated = { ...existing.data, read: true };
    return this.putDoc("notifications", updated, existing.updateTime);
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
    const url = `${this.baseDocUrl}:runQuery`;
    try {
      const rows = await this.requestJson<Array<{ document?: FirestoreDoc }>>(
        url,
        {
          method: "POST",
          body: JSON.stringify({
            structuredQuery: {
              from: [{ collectionId: "agentEvents" }],
              orderBy: [
                { field: { fieldPath: "createdAt" }, direction: "DESCENDING" },
              ],
              limit,
            },
          }),
        }
      );
      return rows
        .map((r) => (r.document ? this.decodeDoc<AgentEventRecord>(r.document) : null))
        .filter((x): x is AgentEventRecord => Boolean(x));
    } catch {
      const all = await this.listCollection<AgentEventRecord>("agentEvents", 200);
      return all
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
        .slice(0, limit);
    }
  }
}
