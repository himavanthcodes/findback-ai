import { MAX_STORED_IMAGE_BYTES } from "../config";
import {
  createFirestoreAuthProvider,
  type FirestoreAuthProvider,
} from "./firestore-auth";
import type {
  AgentEventRecord,
  ClaimRecord,
  ImageRecord,
  MatchRecord,
  NotificationRecord,
  RateLimitBucket,
  RecoveryStatus,
  ReportRecord,
  UserRecord,
  VerificationAnswer,
  VerificationEvaluation,
} from "../types";
import {
  isClaimTransitionAllowed,
  isReportTransitionAllowed,
  TERMINAL_REPORT_STATUSES,
  validateSubmittedVerificationAnswers,
  WorkflowTransactionError,
} from "../workflow-transitions";
import type {
  AtomicClaimDecisionResult,
  AtomicClaimReservationResult,
  AtomicDeleteReportResult,
  AtomicEvaluationResult,
  AtomicWithdrawReportResult,
  ReportFilter,
  StorageAdapter,
  StorageDiagnostics,
} from "./types";

interface FirestoreDoc {
  name?: string;
  updateTime?: string;
  fields?: { payload?: { stringValue?: string } };
}

/**
 * Google Cloud Firestore REST adapter supporting:
 * - Vercel Workload Identity Federation (OIDC, zero static keys)
 * - FIREBASE_SERVICE_ACCOUNT_JSON (server-only JSON credentials)
 * - Application Default Credentials (local gcloud ADC / Cloud Run identity)
 */
export class FirestoreStorageAdapter implements StorageAdapter {
  private readonly projectId: string;
  private readonly gcsBucketName: string;
  private readonly authProvider: FirestoreAuthProvider;

  constructor(
    projectId: string,
    gcsBucketName = "",
    authProvider?: FirestoreAuthProvider
  ) {
    this.projectId = projectId;
    this.gcsBucketName = gcsBucketName;
    this.authProvider =
      authProvider ??
      createFirestoreAuthProvider({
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
      authMode: this.authProvider.mode,
      persistentInProd: true,
      imageStorage: this.gcsBucketName ? "gcs" : "firestore-inline",
      detail: `Connected to Google Cloud Firestore (project: ${this.projectId}, auth: ${this.authProvider.mode}).`,
    };
  }

  async ping(): Promise<{ ok: boolean; detail: string }> {
    try {
      const url = `${this.baseDocUrl}/users?pageSize=1`;
      await this.requestJson(url);
      return {
        ok: true,
        detail: `Firestore reachable (project: ${this.projectId}, auth: ${this.authProvider.mode}).`,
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
    return this.authProvider.getAccessToken();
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
      "demoWorkspaceId",
      "relatedReportId",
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
    if (typeof r.isArchived === "boolean") {
      fields.isArchived = { booleanValue: r.isArchived };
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

  private docPath(collection: string, id: string): string {
    return `projects/${this.projectId}/databases/(default)/documents/${collection}/${id}`;
  }

  private async putDocIfNotExists<T extends { id: string }>(
    collection: string,
    record: T
  ): Promise<{ created: boolean; record: T }> {
    const token = await this.getAccessToken();
    const url = `${this.baseDocUrl}/${collection}/${encodeURIComponent(
      record.id
    )}?currentDocument.exists=false`;
    const res = await fetch(url, {
      method: "PATCH",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(this.encodeDoc(record)),
      signal: AbortSignal.timeout(12000),
    });
    if (res.status === 409) {
      const existing = await this.getDoc<T>(collection, record.id);
      if (existing) return { created: false, record: existing };
    }
    if (!res.ok) {
      const text = await res.text().catch(() => "");
      throw new Error(
        `Firestore conditional write error (${res.status}): ${text.slice(0, 200)}`
      );
    }
    return { created: true, record };
  }

  private async getDocWithMeta<T>(
    collection: string,
    id: string,
    transaction?: string
  ): Promise<{ data: T; updateTime?: string } | null> {
    const token = await this.getAccessToken();
    const txQuery = transaction
      ? `?transaction=${encodeURIComponent(transaction)}`
      : "";
    const url = `${this.baseDocUrl}/${collection}/${encodeURIComponent(id)}${txQuery}`;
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

  private async runFirestoreTransaction<T>(
    fn: (tx: string) => Promise<{ writes: Array<Record<string, unknown>>; result: T }>
  ): Promise<T> {
    const maxAttempts = 3;
    for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
      const { transaction } = await this.requestJson<{ transaction: string }>(
        `${this.baseDocUrl}:beginTransaction`,
        {
          method: "POST",
          body: JSON.stringify({ options: { readWrite: {} } }),
        }
      );

      let payload: { writes: Array<Record<string, unknown>>; result: T };
      try {
        payload = await fn(transaction);
      } catch (err) {
        await this.requestJson(`${this.baseDocUrl}:rollback`, {
          method: "POST",
          body: JSON.stringify({ transaction }),
        }).catch(() => {});
        throw err;
      }

      const token = await this.getAccessToken();
      const res = await fetch(`${this.baseDocUrl}:commit`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          transaction,
          writes: payload.writes,
        }),
        signal: AbortSignal.timeout(12000),
      });

      if (res.ok) {
        return payload.result;
      }

      const text = await res.text().catch(() => "");
      const isContention =
        res.status === 409 ||
        text.includes("ABORTED") ||
        text.includes("FAILED_PRECONDITION");
      if (isContention && attempt < maxAttempts) {
        await new Promise((r) => setTimeout(r, 60 * attempt));
        continue;
      }
      throw new WorkflowTransactionError(
        `Transaction conflict while updating workflow state (${res.status}). Please retry.`,
        res.status === 409 ? 409 : 500
      );
    }
    throw new WorkflowTransactionError(
      "Transaction conflict after retries.",
      409
    );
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
    pageSize = 200,
    maxPages = 10
  ): Promise<T[]> {
    const all: T[] = [];
    let pageToken: string | undefined;
    for (let page = 0; page < maxPages; page += 1) {
      const tokenParam = pageToken
        ? `&pageToken=${encodeURIComponent(pageToken)}`
        : "";
      const url = `${this.baseDocUrl}/${collection}?pageSize=${Math.min(pageSize, 200)}${tokenParam}`;
      const res = await this.requestJson<{
        documents?: FirestoreDoc[];
        nextPageToken?: string;
      }>(url);
      for (const doc of res.documents || []) {
        all.push(this.decodeDoc<T>(doc));
      }
      if (!res.nextPageToken) break;
      pageToken = res.nextPageToken;
    }
    return all;
  }

  private async queryEqual<T>(
    collection: string,
    field: string,
    value: string | boolean,
    limit = 250,
    transaction?: string,
    offset = 0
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
          ...(transaction ? { transaction } : {}),
          structuredQuery: {
            from: [{ collectionId: collection }],
            where: {
              fieldFilter: {
                field: { fieldPath: field },
                op: "EQUAL",
                value: typedValue,
              },
            },
            ...(offset > 0 ? { offset } : {}),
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

  /**
   * Paginates targeted single-field queries in bounded 250-doc batches (up to maxTotal)
   * so security-sensitive checks, claims, matches, and deletion never silently omit records.
   */
  private async queryAllEqual<T>(
    collection: string,
    field: string,
    value: string | boolean,
    transaction?: string,
    maxTotal = 2500
  ): Promise<T[]> {
    const batchSize = 250;
    const all: T[] = [];
    let offset = 0;
    while (all.length < maxTotal) {
      const batch = await this.queryEqual<T>(
        collection,
        field,
        value,
        batchSize,
        transaction,
        offset
      );
      all.push(...batch);
      if (batch.length < batchSize) break;
      offset += batch.length;
    }
    return all;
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
      list = await this.queryAllEqual<ReportRecord>(
        "reports",
        "userId",
        filter.userId
      );
    } else if (filter?.demoWorkspaceId) {
      list = await this.queryAllEqual<ReportRecord>(
        "reports",
        "demoWorkspaceId",
        filter.demoWorkspaceId
      );
    } else if (filter?.type) {
      list = await this.queryAllEqual<ReportRecord>(
        "reports",
        "type",
        filter.type
      );
    } else if (filter?.category) {
      list = await this.queryAllEqual<ReportRecord>(
        "reports",
        "category",
        filter.category
      );
    } else {
      list = await this.listCollection<ReportRecord>("reports", 200);
    }

    if (filter?.userId) list = list.filter((r) => r.userId === filter.userId);
    if (filter?.type) list = list.filter((r) => r.type === filter.type);
    if (filter?.category) list = list.filter((r) => r.category === filter.category);
    if (filter?.status) list = list.filter((r) => r.status === filter.status);
    if (filter?.demoWorkspaceId !== undefined) {
      list = list.filter(
        (r) => (r.demoWorkspaceId || "") === filter.demoWorkspaceId
      );
    }
    if (filter?.includeArchived === false) {
      list = list.filter((r) => !r.isArchived);
    }
    list.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    const offset = filter?.offset && filter.offset > 0 ? filter.offset : 0;
    if (filter?.limit && filter.limit > 0) {
      list = list.slice(offset, offset + filter.limit);
    } else if (offset > 0) {
      list = list.slice(offset);
    }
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
    const { record } = await this.putDocIfNotExists("matches", match);
    return record;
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
    const matches = await this.queryAllEqual<MatchRecord>(
      "matches",
      "lostReportId",
      lostReportId
    );
    return matches.find((m) => m.foundReportId === foundReportId) ?? null;
  }

  async listMatchesByReportId(reportId: string): Promise<MatchRecord[]> {
    const [asLost, asFound] = await Promise.all([
      this.queryAllEqual<MatchRecord>("matches", "lostReportId", reportId),
      this.queryAllEqual<MatchRecord>("matches", "foundReportId", reportId),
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
      this.queryAllEqual<MatchRecord>("matches", "lostUserId", userId),
      this.queryAllEqual<MatchRecord>("matches", "foundUserId", userId),
    ]);
    const map = new Map<string, MatchRecord>();
    for (const m of [...asLost, ...asFound]) map.set(m.id, m);
    return Array.from(map.values()).sort(
      (a, b) => b.overallScore - a.overallScore
    );
  }

  async listAllMatches(): Promise<MatchRecord[]> {
    const list = await this.listCollection<MatchRecord>("matches", 200);
    return list.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  async createClaim(claim: ClaimRecord): Promise<ClaimRecord> {
    const { record } = await this.putDocIfNotExists("claims", claim);
    return record;
  }

  async createClaimAtomic(params: {
    claim: ClaimRecord;
    matchId: string;
    lostReportId: string;
    foundReportId: string;
  }): Promise<{ created: boolean; claim: ClaimRecord }> {
    return this.runFirestoreTransaction<{ created: boolean; claim: ClaimRecord }>(async (tx) => {
      const existingByMatch = await this.queryEqual<ClaimRecord>(
        "claims",
        "matchId",
        params.matchId,
        5,
        tx
      );
      if (existingByMatch.length > 0) {
        return { writes: [], result: { created: false, claim: existingByMatch[0] } };
      }

      const [foundSnap, lostSnap, matchSnap, foundClaims] = await Promise.all([
        this.getDocWithMeta<ReportRecord>("reports", params.foundReportId, tx),
        this.getDocWithMeta<ReportRecord>("reports", params.lostReportId, tx),
        this.getDocWithMeta<MatchRecord>("matches", params.matchId, tx),
        this.queryAllEqual<ClaimRecord>(
          "claims",
          "foundReportId",
          params.foundReportId,
          tx
        ),
      ]);

      if (!foundSnap || !lostSnap || !matchSnap) {
        throw new WorkflowTransactionError("Match or related reports missing.", 404);
      }

      const foundReport = foundSnap.data;
      const lostReport = lostSnap.data;
      if (
        foundReport.isArchived ||
        TERMINAL_REPORT_STATUSES.has(foundReport.status) ||
        lostReport.isArchived ||
        TERMINAL_REPORT_STATUSES.has(lostReport.status)
      ) {
        throw new WorkflowTransactionError(
          "This item already has an approved or closed claim and cannot accept new claims.",
          409
        );
      }

      if (
        foundClaims.some(
          (c) => c.status === "approved" || c.status === "recovered"
        )
      ) {
        throw new WorkflowTransactionError(
          "This item already has an approved or recovered claim.",
          409
        );
      }

      const writes: Array<Record<string, unknown>> = [
        {
          update: {
            name: this.docPath("claims", params.claim.id),
            ...this.encodeDoc(params.claim),
          },
          currentDocument: { exists: false },
        },
        {
          update: {
            name: this.docPath("matches", matchSnap.data.id),
            ...this.encodeDoc({
              ...matchSnap.data,
              status: "verification_pending",
              updatedAt: params.claim.createdAt,
            }),
          },
        },
      ];

      if (isReportTransitionAllowed(lostReport.status, "verification_pending")) {
        writes.push({
          update: {
            name: this.docPath("reports", lostReport.id),
            ...this.encodeDoc({
              ...lostReport,
              status: "verification_pending",
              updatedAt: params.claim.createdAt,
            }),
          },
        });
      }
      if (isReportTransitionAllowed(foundReport.status, "verification_pending")) {
        writes.push({
          update: {
            name: this.docPath("reports", foundReport.id),
            ...this.encodeDoc({
              ...foundReport,
              status: "verification_pending",
              updatedAt: params.claim.createdAt,
            }),
          },
        });
      }

      return { writes, result: { created: true, claim: params.claim } };
    });
  }

  async reserveVerificationAttemptAtomic(params: {
    claimId: string;
    claimantId: string;
    actorDemoWorkspaceId?: string;
    maxAttempts: number;
    answers: VerificationAnswer[];
  }): Promise<AtomicClaimReservationResult> {
    return this.runFirestoreTransaction(async (tx) => {
      const snap = await this.getDocWithMeta<ClaimRecord>(
        "claims",
        params.claimId,
        tx
      );
      if (!snap) {
        throw new WorkflowTransactionError("Claim record not found.", 404);
      }
      const claim = snap.data;
      if (claim.claimantId !== params.claimantId) {
        throw new WorkflowTransactionError(
          "Only the claimant may submit verification answers.",
          403
        );
      }
      if (
        claim.isDemo &&
        (claim.demoWorkspaceId || "") !== (params.actorDemoWorkspaceId || "")
      ) {
        throw new WorkflowTransactionError(
          "Demo workspace isolation prevents accessing this claim.",
          403
        );
      }
      if (
        claim.status !== "verification_pending" &&
        claim.status !== "claim_review"
      ) {
        throw new WorkflowTransactionError(
          `Verification is no longer open for claims in '${claim.status}' status.`,
          409
        );
      }
      const effectiveMax = Math.min(claim.maxAttempts, params.maxAttempts);
      if (claim.attemptCount >= effectiveMax) {
        throw new WorkflowTransactionError(
          `Maximum verification attempts (${effectiveMax}) reached for this claim.`,
          400
        );
      }

      const validatedAnswers = validateSubmittedVerificationAnswers(
        claim,
        params.answers
      );
      const nextAttempt = claim.attemptCount + 1;
      const now = new Date().toISOString();
      const updated: ClaimRecord = {
        ...claim,
        answers: validatedAnswers,
        attemptCount: nextAttempt,
        updatedAt: now,
      };

      return {
        writes: [
          {
            update: {
              name: this.docPath("claims", updated.id),
              ...this.encodeDoc(updated),
            },
          },
        ],
        result: { claim: updated, attemptNumber: nextAttempt },
      };
    });
  }

  async finalizeVerificationEvaluationAtomic(params: {
    claimId: string;
    expectedAttemptCount: number;
    evaluation: VerificationEvaluation;
  }): Promise<AtomicEvaluationResult> {
    return this.runFirestoreTransaction<AtomicEvaluationResult>(async (tx) => {
      const snap = await this.getDocWithMeta<ClaimRecord>(
        "claims",
        params.claimId,
        tx
      );
      if (!snap) {
        throw new WorkflowTransactionError("Claim record not found.", 404);
      }
      const claim = snap.data;
      // Discard stale out-of-order evaluations or evaluations arriving after terminal claim decisions
      if (
        claim.attemptCount !== params.expectedAttemptCount ||
        (claim.status !== "verification_pending" &&
          claim.status !== "claim_review")
      ) {
        return { writes: [], result: { applied: false, claim } };
      }

      const now = new Date().toISOString();
      const updated: ClaimRecord = {
        ...claim,
        evaluation: params.evaluation,
        status: "claim_review",
        updatedAt: now,
      };

      const writes: Array<Record<string, unknown>> = [
        {
          update: {
            name: this.docPath("claims", updated.id),
            ...this.encodeDoc(updated),
          },
        },
      ];

      const [matchSnap, lostSnap, foundSnap] = await Promise.all([
        this.getDocWithMeta<MatchRecord>("matches", claim.matchId, tx),
        this.getDocWithMeta<ReportRecord>("reports", claim.lostReportId, tx),
        this.getDocWithMeta<ReportRecord>("reports", claim.foundReportId, tx),
      ]);
      if (matchSnap && matchSnap.data.status === "verification_pending") {
        writes.push({
          update: {
            name: this.docPath("matches", matchSnap.data.id),
            ...this.encodeDoc({
              ...matchSnap.data,
              status: "claim_review",
              updatedAt: now,
            }),
          },
        });
      }
      if (lostSnap && isReportTransitionAllowed(lostSnap.data.status, "claim_review")) {
        writes.push({
          update: {
            name: this.docPath("reports", lostSnap.data.id),
            ...this.encodeDoc({
              ...lostSnap.data,
              status: "claim_review",
              updatedAt: now,
            }),
          },
        });
      }
      if (foundSnap && isReportTransitionAllowed(foundSnap.data.status, "claim_review")) {
        writes.push({
          update: {
            name: this.docPath("reports", foundSnap.data.id),
            ...this.encodeDoc({
              ...foundSnap.data,
              status: "claim_review",
              updatedAt: now,
            }),
          },
        });
      }

      return { writes, result: { applied: true, claim: updated } };
    });
  }

  async withdrawReportAtomic(params: {
    reportId: string;
    actorId: string;
    actorDemoWorkspaceId?: string;
  }): Promise<AtomicWithdrawReportResult> {
    return this.runFirestoreTransaction<AtomicWithdrawReportResult>(async (tx) => {
      const snap = await this.getDocWithMeta<ReportRecord>(
        "reports",
        params.reportId,
        tx
      );
      if (!snap) {
        throw new WorkflowTransactionError("Report not found.", 404);
      }
      const existing = snap.data;
      if (existing.userId !== params.actorId) {
        throw new WorkflowTransactionError(
          "Only the report owner can withdraw this report.",
          403
        );
      }
      if (
        existing.isDemo &&
        params.actorDemoWorkspaceId !== undefined &&
        (existing.demoWorkspaceId || "") !== params.actorDemoWorkspaceId
      ) {
        throw new WorkflowTransactionError(
          "Demo workspace isolation prevents withdrawing this report.",
          403
        );
      }
      if (existing.status === "approved" || existing.status === "recovered") {
        throw new WorkflowTransactionError(
          "Approved or recovered reports cannot be withdrawn; archive instead.",
          409
        );
      }

      const [asLost, asFound] = await Promise.all([
        this.queryAllEqual<MatchRecord>("matches", "lostReportId", existing.id, tx),
        this.queryAllEqual<MatchRecord>("matches", "foundReportId", existing.id, tx),
      ]);
      const matchMap = new Map<string, MatchRecord>();
      for (const m of [...asLost, ...asFound]) matchMap.set(m.id, m);
      const relatedMatches = Array.from(matchMap.values());

      const claimSnaps = await Promise.all(
        relatedMatches.map((m) =>
          this.queryEqual<ClaimRecord>("claims", "matchId", m.id, 5, tx)
        )
      );
      const relatedClaims = claimSnaps.flat();
      if (
        relatedClaims.some(
          (c) => c.status === "approved" || c.status === "recovered"
        )
      ) {
        throw new WorkflowTransactionError(
          "Approved or recovered claims exist on this report; archive instead.",
          409
        );
      }

      const now = new Date().toISOString();
      const writes: Array<Record<string, unknown>> = [];
      const cancelledClaimIds: string[] = [];

      for (const c of relatedClaims) {
        if (c.status === "verification_pending" || c.status === "claim_review") {
          writes.push({
            update: {
              name: this.docPath("claims", c.id),
              ...this.encodeDoc({
                ...c,
                status: "cancelled",
                decisionNote: "Parent report withdrawn by owner.",
                updatedAt: now,
              }),
            },
          });
          cancelledClaimIds.push(c.id);
        }
      }

      const cancelledMatchIds: string[] = [];
      const counterpartIds = new Set<string>();
      for (const m of relatedMatches) {
        if (
          m.status !== "approved" &&
          m.status !== "recovered" &&
          m.status !== "cancelled"
        ) {
          writes.push({
            update: {
              name: this.docPath("matches", m.id),
              ...this.encodeDoc({ ...m, status: "cancelled", updatedAt: now }),
            },
          });
          cancelledMatchIds.push(m.id);
          counterpartIds.add(
            m.lostReportId === existing.id ? m.foundReportId : m.lostReportId
          );
        }
      }

      for (const otherId of counterpartIds) {
        const otherSnap = await this.getDocWithMeta<ReportRecord>(
          "reports",
          otherId,
          tx
        );
        if (!otherSnap) continue;
        const other = otherSnap.data;
        if (
          !other.isArchived &&
          other.status !== "approved" &&
          other.status !== "recovered" &&
          other.status !== "cancelled"
        ) {
          const [oLost, oFound] = await Promise.all([
            this.queryAllEqual<MatchRecord>("matches", "lostReportId", other.id, tx),
            this.queryAllEqual<MatchRecord>("matches", "foundReportId", other.id, tx),
          ]);
          const oMap = new Map<string, MatchRecord>();
          for (const om of [...oLost, ...oFound]) oMap.set(om.id, om);
          const stillHasOpen = Array.from(oMap.values()).some(
            (om) =>
              !cancelledMatchIds.includes(om.id) &&
              om.status !== "cancelled" &&
              om.status !== "rejected" &&
              om.status !== "dismissed"
          );
          if (!stillHasOpen && other.status !== "reported") {
            writes.push({
              update: {
                name: this.docPath("reports", other.id),
                ...this.encodeDoc({ ...other, status: "reported", updatedAt: now }),
              },
            });
          }
        }
      }

      const withdrawn: ReportRecord = {
        ...existing,
        status: "cancelled",
        updatedAt: now,
      };
      writes.push({
        update: {
          name: this.docPath("reports", withdrawn.id),
          ...this.encodeDoc(withdrawn),
        },
      });

      return {
        writes,
        result: { report: withdrawn, cancelledMatchIds, cancelledClaimIds },
      };
    });
  }

  async deleteReportAtomic(params: {
    reportId: string;
    actorId: string;
    actorDemoWorkspaceId?: string;
  }): Promise<AtomicDeleteReportResult> {
    const result = await this.runFirestoreTransaction<AtomicDeleteReportResult>(
      async (tx) => {
        const snap = await this.getDocWithMeta<ReportRecord>(
          "reports",
          params.reportId,
          tx
        );
        if (!snap) {
          throw new WorkflowTransactionError("Report not found.", 404);
        }
        const existing = snap.data;
        if (existing.userId !== params.actorId) {
          throw new WorkflowTransactionError(
            "Only the report owner can delete this report.",
            403
          );
        }
        if (
          existing.isDemo &&
          params.actorDemoWorkspaceId !== undefined &&
          (existing.demoWorkspaceId || "") !== params.actorDemoWorkspaceId
        ) {
          throw new WorkflowTransactionError(
            "Demo workspace isolation prevents deleting this report.",
            403
          );
        }
        if (existing.status === "approved" || existing.status === "recovered") {
          throw new WorkflowTransactionError(
            "Approved or recovered reports cannot be deleted to preserve recovery records; archive instead.",
            409
          );
        }

        const [asLost, asFound, relatedNotifications] = await Promise.all([
          this.queryAllEqual<MatchRecord>("matches", "lostReportId", existing.id, tx),
          this.queryAllEqual<MatchRecord>("matches", "foundReportId", existing.id, tx),
          this.queryAllEqual<NotificationRecord>(
            "notifications",
            "relatedReportId",
            existing.id,
            tx
          ),
        ]);
        const matchMap = new Map<string, MatchRecord>();
        for (const m of [...asLost, ...asFound]) matchMap.set(m.id, m);
        const relatedMatches = Array.from(matchMap.values());

        const claimSnaps = await Promise.all(
          relatedMatches.map((m) =>
            this.queryEqual<ClaimRecord>("claims", "matchId", m.id, 5, tx)
          )
        );
        const relatedClaims = claimSnaps.flat();
        const activeClaim = relatedClaims.find(
          (c) => c.status !== "rejected" && c.status !== "cancelled"
        );
        if (activeClaim) {
          throw new WorkflowTransactionError(
            "This report has an active claim. Withdraw or cancel the claim before deleting.",
            409
          );
        }

        const now = new Date().toISOString();
        const writes: Array<Record<string, unknown>> = [];
        const deletedMatchIds = new Set(relatedMatches.map((m) => m.id));
        const counterpartIds = new Set(
          relatedMatches.map((m) =>
            m.lostReportId === existing.id ? m.foundReportId : m.lostReportId
          )
        );

        for (const otherId of counterpartIds) {
          const otherSnap = await this.getDocWithMeta<ReportRecord>(
            "reports",
            otherId,
            tx
          );
          if (!otherSnap) continue;
          const other = otherSnap.data;
          if (!other.isArchived && other.status === "potential_match") {
            const [oLost, oFound] = await Promise.all([
              this.queryAllEqual<MatchRecord>("matches", "lostReportId", other.id, tx),
              this.queryAllEqual<MatchRecord>("matches", "foundReportId", other.id, tx),
            ]);
            const oMap = new Map<string, MatchRecord>();
            for (const om of [...oLost, ...oFound]) oMap.set(om.id, om);
            const stillOpen = Array.from(oMap.values()).some(
              (om) =>
                !deletedMatchIds.has(om.id) &&
                om.status !== "dismissed" &&
                om.status !== "rejected" &&
                om.status !== "cancelled"
            );
            if (!stillOpen && isReportTransitionAllowed(other.status, "reported")) {
              writes.push({
                update: {
                  name: this.docPath("reports", other.id),
                  ...this.encodeDoc({ ...other, status: "reported", updatedAt: now }),
                },
              });
            }
          }
        }

        for (const m of relatedMatches) {
          writes.push({ delete: this.docPath("matches", m.id) });
        }
        for (const c of relatedClaims) {
          writes.push({ delete: this.docPath("claims", c.id) });
        }
        for (const n of relatedNotifications) {
          writes.push({ delete: this.docPath("notifications", n.id) });
        }
        if (existing.imageId) {
          writes.push({ delete: this.docPath("images", existing.imageId) });
        }
        writes.push({ delete: this.docPath("reports", existing.id) });

        return {
          writes,
          result: {
            deletedMatches: relatedMatches.length,
            deletedClaims: relatedClaims.length,
            deletedImageId: existing.imageId,
            reportItemName: existing.itemName,
            isDemo: Boolean(existing.isDemo),
            demoWorkspaceId: existing.demoWorkspaceId,
          },
        };
      }
    );

    if (this.gcsBucketName && result.deletedImageId) {
      try {
        const token = await this.getAccessToken();
        const objectName = `images/${result.deletedImageId}`;
        await fetch(
          `https://storage.googleapis.com/storage/v1/b/${encodeURIComponent(
            this.gcsBucketName
          )}/o/${encodeURIComponent(objectName)}`,
          {
            method: "DELETE",
            headers: { Authorization: `Bearer ${token}` },
            signal: AbortSignal.timeout(10000),
          }
        );
      } catch {
        // Non-fatal: Firestore references are already atomically removed
      }
    }

    return result;
  }

  async commitClaimDecisionAtomic(params: {
    claimId: string;
    actorId: string;
    actorDemoWorkspaceId?: string;
    action: "approve" | "reject" | "recover" | "cancel";
    decisionNote?: string;
  }): Promise<AtomicClaimDecisionResult> {
    return this.runFirestoreTransaction(async (tx) => {
      const claimSnap = await this.getDocWithMeta<ClaimRecord>(
        "claims",
        params.claimId,
        tx
      );
      if (!claimSnap) {
        throw new WorkflowTransactionError("Claim record not found.", 404);
      }
      const claim = claimSnap.data;
      if (
        claim.isDemo &&
        (claim.demoWorkspaceId || "") !== (params.actorDemoWorkspaceId || "")
      ) {
        throw new WorkflowTransactionError(
          "Demo workspace isolation prevents acting on this claim.",
          403
        );
      }

      if (params.action === "cancel") {
        if (
          params.actorId !== claim.claimantId &&
          params.actorId !== claim.finderId
        ) {
          throw new WorkflowTransactionError(
            "Only claim participants can cancel a claim.",
            403
          );
        }
      } else if (params.actorId !== claim.finderId) {
        throw new WorkflowTransactionError(
          "Only the item finder may approve, reject, or confirm final recovery.",
          403
        );
      }

      const targetStatus =
        params.action === "approve"
          ? "approved"
          : params.action === "reject"
            ? "rejected"
            : params.action === "recover"
              ? "recovered"
              : "cancelled";

      if (!isClaimTransitionAllowed(claim.status, targetStatus)) {
        throw new WorkflowTransactionError(
          `Cannot transition claim from '${claim.status}' to '${targetStatus}'.`,
          409
        );
      }

      const [matchSnap, lostSnap, foundSnap, foundClaims, lostClaims] =
        await Promise.all([
          this.getDocWithMeta<MatchRecord>("matches", claim.matchId, tx),
          this.getDocWithMeta<ReportRecord>("reports", claim.lostReportId, tx),
          this.getDocWithMeta<ReportRecord>("reports", claim.foundReportId, tx),
          this.queryAllEqual<ClaimRecord>(
            "claims",
            "foundReportId",
            claim.foundReportId,
            tx
          ),
          this.queryAllEqual<ClaimRecord>(
            "claims",
            "lostReportId",
            claim.lostReportId,
            tx
          ),
        ]);

      const lostReport = lostSnap?.data ?? null;
      const foundReport = foundSnap?.data ?? null;

      if (params.action === "approve") {
        if (
          foundReport &&
          (foundReport.status === "approved" || foundReport.status === "recovered")
        ) {
          throw new WorkflowTransactionError(
            "Another claim for this found item has already been approved or recovered.",
            409
          );
        }
        if (
          lostReport &&
          (lostReport.status === "approved" || lostReport.status === "recovered")
        ) {
          throw new WorkflowTransactionError(
            "This lost report already has an approved or recovered claim.",
            409
          );
        }
        const competing = [...foundClaims, ...lostClaims].find(
          (other) =>
            other.id !== claim.id &&
            (other.status === "approved" || other.status === "recovered")
        );
        if (competing) {
          throw new WorkflowTransactionError(
            "Another claimant already holds an approved claim for this item.",
            409
          );
        }
      }

      const now = new Date().toISOString();
      const handoverInstructions =
        targetStatus === "approved" || targetStatus === "recovered"
          ? foundReport?.handoverInstructions || claim.handoverInstructions
          : null;

      const updatedClaim: ClaimRecord = {
        ...claim,
        status: targetStatus,
        decisionNote: params.decisionNote ?? claim.decisionNote,
        handoverInstructions,
        updatedAt: now,
      };

      const writes: Array<Record<string, unknown>> = [
        {
          update: {
            name: this.docPath("claims", updatedClaim.id),
            ...this.encodeDoc(updatedClaim),
          },
        },
      ];

      let updatedMatch: MatchRecord | null = matchSnap?.data ?? null;
      if (matchSnap) {
        updatedMatch = {
          ...matchSnap.data,
          status: targetStatus,
          updatedAt: now,
        };
        writes.push({
          update: {
            name: this.docPath("matches", updatedMatch.id),
            ...this.encodeDoc(updatedMatch),
          },
        });
      }

      let updatedLost = lostReport;
      let updatedFound = foundReport;
      let reopenedLostStatus: RecoveryStatus | undefined;
      let reopenedFoundStatus: RecoveryStatus | undefined;

      if (targetStatus === "approved" || targetStatus === "recovered") {
        if (
          lostReport &&
          isReportTransitionAllowed(lostReport.status, targetStatus)
        ) {
          updatedLost = { ...lostReport, status: targetStatus, updatedAt: now };
          writes.push({
            update: {
              name: this.docPath("reports", updatedLost.id),
              ...this.encodeDoc(updatedLost),
            },
          });
        }
        if (
          foundReport &&
          isReportTransitionAllowed(foundReport.status, targetStatus)
        ) {
          updatedFound = { ...foundReport, status: targetStatus, updatedAt: now };
          writes.push({
            update: {
              name: this.docPath("reports", updatedFound.id),
              ...this.encodeDoc(updatedFound),
            },
          });
        }
      } else {
        const [lostMatches, foundMatches] = await Promise.all([
          lostReport
            ? this.queryAllEqual<MatchRecord>(
                "matches",
                "lostReportId",
                lostReport.id,
                tx
              )
            : Promise.resolve([]),
          foundReport
            ? this.queryAllEqual<MatchRecord>(
                "matches",
                "foundReportId",
                foundReport.id,
                tx
              )
            : Promise.resolve([]),
        ]);

        const isActiveMatch = (m: MatchRecord) =>
          m.id !== claim.matchId &&
          m.status !== "rejected" &&
          m.status !== "cancelled" &&
          m.status !== "dismissed";

        if (
          lostReport &&
          !lostReport.isArchived &&
          lostReport.status !== "recovered"
        ) {
          reopenedLostStatus = lostMatches.some(isActiveMatch)
            ? "potential_match"
            : "reported";
          updatedLost = {
            ...lostReport,
            status: reopenedLostStatus,
            updatedAt: now,
          };
          writes.push({
            update: {
              name: this.docPath("reports", updatedLost.id),
              ...this.encodeDoc(updatedLost),
            },
          });
        }

        if (
          foundReport &&
          !foundReport.isArchived &&
          foundReport.status !== "recovered"
        ) {
          reopenedFoundStatus = foundMatches.some(isActiveMatch)
            ? "potential_match"
            : "reported";
          updatedFound = {
            ...foundReport,
            status: reopenedFoundStatus,
            updatedAt: now,
          };
          writes.push({
            update: {
              name: this.docPath("reports", updatedFound.id),
              ...this.encodeDoc(updatedFound),
            },
          });
        }
      }

      return {
        writes,
        result: {
          claim: updatedClaim,
          match: updatedMatch,
          lostReport: updatedLost,
          foundReport: updatedFound,
          reopenedLostStatus,
          reopenedFoundStatus,
        },
      };
    });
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

  async listClaimsByFoundReportId(foundReportId: string): Promise<ClaimRecord[]> {
    return this.queryAllEqual<ClaimRecord>("claims", "foundReportId", foundReportId);
  }

  async deleteClaim(id: string): Promise<boolean> {
    return this.deleteDoc("claims", id);
  }

  async listClaimsForUser(userId: string): Promise<ClaimRecord[]> {
    const [asClaimant, asFinder] = await Promise.all([
      this.queryAllEqual<ClaimRecord>("claims", "claimantId", userId),
      this.queryAllEqual<ClaimRecord>("claims", "finderId", userId),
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
    const { record } = await this.putDocIfNotExists("notifications", notification);
    return record;
  }

  async deleteNotificationsByReportId(reportId: string): Promise<number> {
    const items = await this.queryAllEqual<NotificationRecord>(
      "notifications",
      "relatedReportId",
      reportId
    );
    let count = 0;
    for (const item of items) {
      if (await this.deleteDoc("notifications", item.id)) count += 1;
    }
    return count;
  }

  async listNotificationsForUser(
    userId: string
  ): Promise<NotificationRecord[]> {
    const list = await this.queryAllEqual<NotificationRecord>(
      "notifications",
      "userId",
      userId
    );
    return list.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  async countUnreadNotifications(
    userId: string,
    isDemo = false,
    demoWorkspaceId?: string
  ): Promise<number> {
    const list = await this.queryAllEqual<NotificationRecord>(
      "notifications",
      "userId",
      userId
    );
    return list.filter((n) => {
      if (n.read) return false;
      if (isDemo) {
        return (n.demoWorkspaceId || "") === (demoWorkspaceId || "");
      }
      return !n.isDemo;
    }).length;
  }

  async markNotificationRead(
    id: string,
    userId: string,
    isDemo?: boolean,
    demoWorkspaceId?: string
  ): Promise<NotificationRecord | null> {
    const existing = await this.getDocWithMeta<NotificationRecord>(
      "notifications",
      id
    );
    if (!existing || existing.data.userId !== userId) return null;
    if (
      isDemo === true &&
      (existing.data.demoWorkspaceId || "") !== (demoWorkspaceId || "")
    ) {
      return null;
    }
    if (isDemo === false && existing.data.isDemo) {
      return null;
    }
    const updated = { ...existing.data, read: true };
    return this.putDoc("notifications", updated, existing.updateTime);
  }

  async markAllNotificationsRead(
    userId: string,
    isDemo?: boolean,
    demoWorkspaceId?: string
  ): Promise<number> {
    const mine = await this.listNotificationsForUser(userId);
    let count = 0;
    for (const item of mine) {
      const matchesCohort =
        isDemo === true
          ? (item.demoWorkspaceId || "") === (demoWorkspaceId || "")
          : isDemo === false
            ? !item.isDemo
            : true;
      if (!item.read && matchesCohort) {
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

  async consumeRateLimit(
    key: string,
    maxRequests: number,
    windowMs: number
  ): Promise<{ allowed: boolean; remaining: number; retryAfterSeconds: number }> {
    const safeId = `rl_${Buffer.from(key).toString("base64url").slice(0, 64)}`;
    return this.runFirestoreTransaction<{
      allowed: boolean;
      remaining: number;
      retryAfterSeconds: number;
    }>(async (tx) => {
      const now = Date.now();
      const cutoff = now - windowMs;
      const snap = await this.getDocWithMeta<RateLimitBucket>(
        "rateLimits",
        safeId,
        tx
      );
      const existing = (snap?.data?.timestamps || []).filter((t) => t > cutoff);

      if (existing.length >= maxRequests) {
        const oldest = existing[0] ?? now;
        return {
          writes: [],
          result: {
            allowed: false,
            remaining: 0,
            retryAfterSeconds: Math.max(
              1,
              Math.ceil((oldest + windowMs - now) / 1000)
            ),
          },
        };
      }

      const nextBucket: RateLimitBucket = {
        key: safeId,
        timestamps: [...existing, now],
      };

      return {
        writes: [
          {
            update: {
              name: this.docPath("rateLimits", safeId),
              ...this.encodeDoc({ id: safeId, ...nextBucket }),
            },
          },
        ],
        result: {
          allowed: true,
          remaining: Math.max(0, maxRequests - nextBucket.timestamps.length),
          retryAfterSeconds: 0,
        },
      };
    });
  }
}
