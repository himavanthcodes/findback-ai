import type { FirestoreAuthProvider } from "./firestore-auth";
import { WorkflowTransactionError } from "../workflow-transitions";

export interface FirestoreDoc {
  name?: string;
  updateTime?: string;
  fields?: { payload?: { stringValue?: string } };
}

const INDEXED_STRING_FIELDS = [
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
] as const;

/**
 * Low-level Google Cloud Firestore v1 REST transport supporting conditional writes,
 * paginated structured queries, and serializable multi-document transactions.
 */
export class FirestoreRestClient {
  readonly projectId: string;
  readonly authProvider: FirestoreAuthProvider;

  constructor(projectId: string, authProvider: FirestoreAuthProvider) {
    this.projectId = projectId;
    this.authProvider = authProvider;
  }

  get baseDocUrl(): string {
    return `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(
      this.projectId
    )}/databases/(default)/documents`;
  }

  docPath(collection: string, id: string): string {
    return `projects/${this.projectId}/databases/(default)/documents/${collection}/${id}`;
  }

  async getAccessToken(): Promise<string> {
    return this.authProvider.getAccessToken();
  }

  async requestJson<T>(url: string, init?: RequestInit): Promise<T> {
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

  encodeDoc<T extends object>(obj: T): { fields: Record<string, unknown> } {
    const payload = JSON.stringify(obj);
    const fields: Record<string, unknown> = {
      payload: { stringValue: payload },
    };
    const r = obj as Record<string, unknown>;
    for (const key of INDEXED_STRING_FIELDS) {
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

  decodeDoc<T>(doc: FirestoreDoc): T {
    const raw = doc.fields?.payload?.stringValue;
    if (!raw) {
      throw new Error("Malformed Firestore document missing payload field.");
    }
    return JSON.parse(raw) as T;
  }

  async putDoc<T extends { id: string }>(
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

  async putDocIfNotExists<T extends { id: string }>(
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

  async getDocWithMeta<T>(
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

  async getDoc<T>(collection: string, id: string): Promise<T | null> {
    const res = await this.getDocWithMeta<T>(collection, id);
    return res ? res.data : null;
  }

  async deleteDoc(collection: string, id: string): Promise<boolean> {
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

  async listCollection<T>(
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
      const url = `${this.baseDocUrl}/${collection}?pageSize=${Math.min(
        pageSize,
        200
      )}${tokenParam}`;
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

  async queryEqual<T>(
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

    const rows = await this.requestJson<Array<{ document?: FirestoreDoc }>>(
      `${this.baseDocUrl}:runQuery`,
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
   * Paginates targeted single-field queries in 250-doc batches (up to maxTotal)
   * so lifecycle & security checks never silently omit records.
   */
  async queryAllEqual<T>(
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

  async runTransaction<T>(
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
}
