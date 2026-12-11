export class ApiError extends Error {
  constructor(public code: string, public status: number, public retryAfter: string | null = null) { super(code); }
}
const base = "/api/v1";
export const pdfUrl = (chat: string, citation: string) => `${base}/conversations/${chat}/citations/${citation}/file`;
export const documentFileUrl = (document: string, version: string) => `${base}/documents/${document}/versions/${version}/file`;

export async function api<T>(path: string, options?: RequestInit): Promise<T> {
  let response: Response;
  try { response = await fetch(base + path, options); }
  catch (error) { if (options?.signal?.aborted) throw error; throw new ApiError("NETWORK", 0); }
  if (!response.ok) {
    const error = await response.json().catch(() => ({}));
    throw new ApiError(error.code ?? "NETWORK", response.status, response.headers.get("Retry-After"));
  }
  if (response.status === 204) return undefined as T;
  return response.json();
}

export function post<T>(path: string, data?: unknown) {
  return api<T>(path, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(data ?? {}) });
}

export function upload(file: File, progress: (value: number | null) => void, signal: AbortSignal,
  replacement?: { documentId: string; expectedLatestVersionId: string }) {
  return new Promise<void>((resolve, reject) => {
    const request = new XMLHttpRequest();
    request.open("POST", replacement ? `${base}/documents/${replacement.documentId}/versions` : base + "/documents");
    request.responseType = "json";
    request.timeout = 35_000;
    request.upload.onprogress = (event) => progress(event.lengthComputable ? 100 * event.loaded / event.total : null);
    request.upload.onload = () => progress(100);
    request.onload = () => request.status === 202 ? resolve() :
      reject(new ApiError(request.response?.code ?? "NETWORK", request.status, request.getResponseHeader("Retry-After")));
    request.onerror = request.ontimeout = request.onabort = () => reject(new ApiError("NETWORK", 0));
    const form = new FormData();
    if (replacement) form.set("expectedLatestVersionId", replacement.expectedLatestVersionId);
    form.set("pdf", file);
    signal.addEventListener("abort", () => request.abort(), { once: true });
    request.send(form);
  });
}

const messages: Record<string, string> = {
  INVALID_CREDENTIALS: "Enter a valid email and a password of at least 12 characters.",
  INCORRECT_LOGIN: "The email or password is incorrect.",
  EMAIL_IN_USE: "An account already uses that email. Sign in to continue.",
  INVALID_PDF: "Choose a readable PDF file.",
  PDF_TOO_LARGE: "Choose a PDF of 10 MiB or less.",
  UPLOAD_TIMEOUT: "The upload timed out. Select the PDF and try again.",
  NO_SEARCHABLE_TEXT: "This PDF has no searchable text. Upload a text-based copy.",
  ENCRYPTED_PDF: "Unlock the PDF and upload an unencrypted copy.",
  PAGE_LIMIT: "This PDF exceeds the 200-page limit.",
  TEXT_LIMIT: "This PDF contains too much text to index. Upload a shorter copy.",
  CHUNK_LIMIT: "The index exceeds the document limit. Upload a shorter copy.",
  INDEX_FAILED: "Processing failed. Try uploading a readable copy.",
  STORAGE_QUOTA_EXCEEDED: "This upload would exceed the account’s 100 MiB storage limit.",
  DOCUMENT_LIMIT: "Your workspace has reached its 20-document limit.",
  VERSION_LIMIT_REACHED: "This document already has five retained versions.",
  STALE_DOCUMENT_VERSION: "The current version changed. Review version history before trying again.",
  RETRY_UNAVAILABLE: "This version cannot be retried. Upload a replacement PDF to try again.",
  DOCUMENT_NOT_FOUND: "This document is no longer available.",
  CONVERSATION_NOT_FOUND: "This chat is no longer available.",
  CITATION_NOT_FOUND: "This source is no longer available.",
  SCOPE_UNAVAILABLE: "Select documents that are ready to use.",
  QUESTION_WORDPIECE_LIMIT: "Shorten your question and try again.",
  PROVIDER_DISABLED: "Live answers are unavailable. The operator must verify the Groq Free plan and configure access.",
  PROVIDER_TIMEOUT: "The answer timed out. Retry your question.",
  PROVIDER_INVALID_RESPONSE: "The answer could not be verified against the sources. Retry your question.",
  CONVERSATION_READ_ONLY: "This chat is read-only. Start a fresh chat to ask another question.",
  SIGN_IN_REQUIRED: "Your session ended. Sign in again.",
  NETWORK: "The request could not be completed. Try again.",
};

export function errorMessage(error: unknown) {
  const code = error instanceof ApiError ? error.code : String(error);
  if (error instanceof ApiError && error.status === 429) {
    return error.retryAfter && /^\d+$/.test(error.retryAfter)
      ? `Too many requests. Try again in ${error.retryAfter} seconds.` : "Too many requests. Try again shortly.";
  }
  return messages[code] ?? "Something went wrong. Try again.";
}
