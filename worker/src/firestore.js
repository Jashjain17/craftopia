import { ApiError, FirestoreCommitError } from "./errors.js";

const FIRESTORE_HOST = "https://firestore.googleapis.com/v1";

export function toFirestoreValue(value) {
  if (value === null || value === undefined) return { nullValue: null };
  if (typeof value === "boolean") return { booleanValue: value };
  if (typeof value === "string") return { stringValue: value };
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new Error("Invalid Firestore number");
    return Number.isInteger(value) ? { integerValue: String(value) } : { doubleValue: value };
  }
  if (Array.isArray(value)) {
    return { arrayValue: { values: value.map(toFirestoreValue) } };
  }
  if (typeof value === "object") {
    return { mapValue: { fields: toFirestoreFields(value) } };
  }
  throw new Error("Unsupported Firestore value");
}

export function toFirestoreFields(object) {
  const fields = {};
  for (const [key, value] of Object.entries(object || {})) {
    if (value === undefined) continue;
    fields[key] = toFirestoreValue(value);
  }
  return fields;
}

export function fromFirestoreValue(value) {
  if (!value || typeof value !== "object") return null;
  if ("nullValue" in value) return null;
  if ("booleanValue" in value) return Boolean(value.booleanValue);
  if ("stringValue" in value) return value.stringValue;
  if ("integerValue" in value) return Number(value.integerValue);
  if ("doubleValue" in value) return Number(value.doubleValue);
  if ("timestampValue" in value) return value.timestampValue;
  if ("arrayValue" in value) {
    return (value.arrayValue.values || []).map(fromFirestoreValue);
  }
  if ("mapValue" in value) {
    return fromFirestoreFields(value.mapValue.fields || {});
  }
  return null;
}

export function fromFirestoreFields(fields) {
  const result = {};
  for (const [key, value] of Object.entries(fields || {})) {
    result[key] = fromFirestoreValue(value);
  }
  return result;
}

export function decodeDocument(document) {
  if (!document) return null;
  const name = document.name || "";
  return {
    id: name.split("/").pop(),
    ...fromFirestoreFields(document.fields || {}),
  };
}

export class FirestoreRest {
  constructor({ projectId, accessToken, fetchFn = fetch, host = FIRESTORE_HOST }) {
    if (!projectId) throw new ApiError(500, "server_not_configured", "Firestore is not configured.");
    if (!accessToken) throw new ApiError(500, "server_not_configured", "Firestore is not configured.");

    this.projectId = projectId;
    this.accessToken = accessToken;
    this.fetchFn = fetchFn;
    this.base = `${host}/projects/${encodeURIComponent(projectId)}/databases/(default)/documents`;
  }

  documentName(path) {
    return `projects/${this.projectId}/databases/(default)/documents/${path}`;
  }

  documentUrl(path) {
    const encoded = path
      .split("/")
      .map((segment) => encodeURIComponent(segment))
      .join("/");
    return `${this.base}/${encoded}`;
  }

  async request(url, options = {}) {
    let response;
    try {
      response = await this.fetchFn.call(globalThis, url, {
        ...options,
        headers: {
          Authorization: `Bearer ${this.accessToken}`,
          ...(options.body ? { "Content-Type": "application/json" } : {}),
          ...(options.headers || {}),
        },
      });
    } catch (error) {
      let host = "";
      try {
        host = new URL(url).host;
      } catch {
        host = "";
      }
      console.error(
        JSON.stringify({
          level: "error",
          message: "Firestore fetch failed",
          host,
          errorName: error?.name,
          errorMessage: error?.message,
        })
      );
      throw new ApiError(503, "firestore_unavailable", "Could not reach Firestore. Try again.");
    }

    const text = await response.text();
    let body = null;
    if (text) {
      try {
        body = JSON.parse(text);
      } catch {
        body = null;
      }
    }

    if (!response.ok) {
      throw new FirestoreCommitError(response.status, body);
    }

    return body;
  }

  // Transactional reads go through batchGet (see Store.runTransaction): it is
  // the one read path that is verified against both the emulator and the live
  // API. A plain GET is not used inside transactions.
  async getDocument(path) {
    try {
      const body = await this.request(this.documentUrl(path));
      return decodeDocument(body);
    } catch (error) {
      if (error instanceof FirestoreCommitError && error.status === 404) return null;
      throw error;
    }
  }

  async setDocument(path, data) {
    const body = await this.request(this.documentUrl(path), {
      method: "PATCH",
      body: JSON.stringify({ fields: toFirestoreFields(data) }),
    });
    return decodeDocument(body);
  }

  async listCollection(collectionId, limit = 1000) {
    const request = {
      structuredQuery: {
        from: [{ collectionId }],
        limit,
      },
    };
    const body = await this.request(`${this.base}:runQuery`, {
      method: "POST",
      body: JSON.stringify(request),
    });

    if (!Array.isArray(body)) return [];
    return body
      .map((entry) => entry.document)
      .filter(Boolean)
      .map(decodeDocument);
  }

  async queryCollection(collectionId, field, value, limit = 50, options = {}) {    const { op = "EQUAL", transaction } = options;
    const request = {
      structuredQuery: {
        from: [{ collectionId }],
        where: {
          fieldFilter: {
            field: { fieldPath: field },
            op,
            value: toFirestoreValue(value),
          },
        },
        limit,
      },
    };
    if (transaction) request.transaction = transaction;

    const body = await this.request(`${this.base}:runQuery`, {
      method: "POST",
      body: JSON.stringify(request),
    });

    if (!Array.isArray(body)) return [];
    return body
      .map((entry) => entry.document)
      .filter(Boolean)
      .map(decodeDocument);
  }

  async batchGetDocuments(paths, { transaction } = {}) {
    if (paths.length === 0) return [];

    const request = { documents: paths.map((path) => this.documentName(path)) };
    if (transaction) request.transaction = transaction;

    const body = await this.request(`${this.base}:batchGet`, {
      method: "POST",
      body: JSON.stringify(request),
    });

    if (!Array.isArray(body)) return [];
    return body
      .map((entry) => entry.found)
      .filter(Boolean)
      .map(decodeDocument);
  }

  async beginTransaction() {
    const body = await this.request(`${this.base}:beginTransaction`, {
      method: "POST",
      body: JSON.stringify({ options: { readWrite: {} } }),
    });

    if (!body?.transaction) {
      throw new ApiError(503, "firestore_unavailable", "Could not start a Firestore transaction.");
    }
    return body.transaction;
  }

  async rollback(transaction) {
    await this.request(`${this.base}:rollback`, {
      method: "POST",
      body: JSON.stringify({ transaction }),
    });
  }

  async commit(writes, { transaction } = {}) {
    if (!Array.isArray(writes) || writes.length === 0) return [];
    const request = { writes };
    if (transaction) request.transaction = transaction;

    const body = await this.request(`${this.base}:commit`, {
      method: "POST",
      body: JSON.stringify(request),
    });
    return body?.writeResults || [];
  }

  async createDocument(path, data) {
    await this.commit([
      {
        update: {
          name: this.documentName(path),
          fields: toFirestoreFields(data),
        },
        currentDocument: { exists: false },
      },
    ]);
  }

  async updateDocument(path, data, mask = Object.keys(data)) {
    await this.commit([
      {
        update: {
          name: this.documentName(path),
          fields: toFirestoreFields(data),
        },
        updateMask: { fieldPaths: mask },
        currentDocument: { exists: true },
      },
    ]);
  }

  async deleteDocument(path) {
    await this.commit([{ delete: this.documentName(path) }]);
  }
}
