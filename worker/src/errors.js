export class ApiError extends Error {
  constructor(status, code, message, details = undefined) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

export class FirestoreCommitError extends Error {
  constructor(status, body) {
    super(body?.error?.message || "Firestore commit failed");
    this.name = "FirestoreCommitError";
    this.status = status;
    this.body = body;
  }

  get isPreconditionFailure() {
    return (
      this.body?.error?.status === "FAILED_PRECONDITION" ||
      /precondition/i.test(this.body?.error?.message || "")
    );
  }

  // Firestore aborts a read-write transaction when another writer touched a
  // document we read. The caller should retry the whole transaction.
  get isAborted() {
    return (
      this.status === 409 ||
      this.body?.error?.status === "ABORTED" ||
      /aborted/i.test(this.body?.error?.message || "")
    );
  }

  get isTransactionExpired() {
    return (
      this.status === 400 &&
      /transaction has expired/i.test(this.body?.error?.message || "")
    );
  }

  get isRetryable() {
    return this.isAborted || this.isTransactionExpired;
  }
}
