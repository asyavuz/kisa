// RFC 9457 problem details. See docs/decisions.md §4, "Errors".

export type ErrorCode =
  | "invalid_request"
  | "unauthorized"
  | "forbidden"
  | "host_not_allowed"
  | "app_suspended"
  | "not_found"
  | "method_not_allowed"
  | "slug_taken"
  | "url_taken"
  | "edit_conflict"
  | "payload_too_large"
  | "unsupported_media_type"
  | "rate_limited"
  | "internal"
  | "unavailable";

export const STATUS: Record<ErrorCode, number> = {
  invalid_request: 400,
  unauthorized: 401,
  forbidden: 403,
  host_not_allowed: 403,
  app_suspended: 403,
  not_found: 404,
  method_not_allowed: 405,
  slug_taken: 409,
  url_taken: 409,
  edit_conflict: 409,
  payload_too_large: 413,
  unsupported_media_type: 415,
  rate_limited: 429,
  internal: 500,
  unavailable: 503,
};

const TITLES: Record<number, string> = {
  400: "Bad Request",
  401: "Unauthorized",
  403: "Forbidden",
  404: "Not Found",
  405: "Method Not Allowed",
  409: "Conflict",
  413: "Content Too Large",
  415: "Unsupported Media Type",
  429: "Too Many Requests",
  500: "Internal Server Error",
  503: "Service Unavailable",
};

const DEFAULT_DETAIL: Record<ErrorCode, string> = {
  invalid_request: "The request is not valid",
  unauthorized: "A valid API key is required",
  forbidden: "This key can't change that link",
  host_not_allowed: "This key isn't allowed to link to that host",
  app_suspended: "This app is suspended",
  not_found: "Not found",
  method_not_allowed: "Method not allowed",
  slug_taken: "That slug already points at another URL",
  url_taken: "Another permanent link already points at that URL",
  edit_conflict: "The link changed while you were editing it; read it and try again",
  payload_too_large: "The request body is too large",
  unsupported_media_type: "Request bodies must be application/json",
  rate_limited: "Too many requests; try again shortly",
  internal: "Something went wrong",
  unavailable: "The service is temporarily unavailable; try again shortly",
};

export interface ProblemBody {
  type: "about:blank";
  status: number;
  title: string;
  code: ErrorCode;
  detail: string;
  [extra: string]: unknown;
}

export function problemBody(code: ErrorCode, detail?: string, extra?: Record<string, unknown>): ProblemBody {
  const status = STATUS[code];
  return { type: "about:blank", status, title: TITLES[status] ?? "Error", code, detail: detail ?? DEFAULT_DETAIL[code], ...extra };
}

export function problem(
  code: ErrorCode,
  detail?: string,
  extra?: Record<string, unknown>,
  headers?: Record<string, string>,
): Response {
  const body = problemBody(code, detail, extra);
  const h = new Headers({ "content-type": "application/problem+json" });
  if (code === "unauthorized") h.set("www-authenticate", "Bearer");
  if (code === "rate_limited" || code === "unavailable") h.set("retry-after", "60");
  for (const [k, v] of Object.entries(headers ?? {})) h.set(k, v);
  return new Response(JSON.stringify(body), { status: body.status, headers: h });
}

/** A typed failure that handlers can throw; the router turns it into a problem response. */
export class ApiError extends Error {
  constructor(
    readonly code: ErrorCode,
    detail?: string,
    readonly extra?: Record<string, unknown>,
  ) {
    super(detail ?? DEFAULT_DETAIL[code]);
  }
}
