/**
 * How the domain layer says no.
 *
 * Why: a refusal is a normal answer, not a crash. Returning it as data lets the
 * transaction commit, so the refusal reaches the audit log, and gives a model a
 * stable code and a next step instead of an exception it would blindly retry.
 */
export type RefusalCode =
  | "ALLERGEN" | "DIET" | "RESTAURANT_CLOSED" | "OUT_OF_AREA"
  | "NOT_FOUND" | "INVALID_INPUT" | "DIFFERENT_RESTAURANT" | "QUANTITY_LIMIT"
  | "CART_EMPTY" | "OVER_REQUEST_LIMIT"
  | "CONFIRMATION_INVALID" | "CONFIRMATION_EXPIRED" | "CONFIRMATION_USED" | "CART_CHANGED"
  | "TOO_LATE_TO_CANCEL" | "EMAIL_TAKEN" | "LOGIN_FAILED" | "RATE_LIMITED" | "UNAUTHORIZED";

export interface Refusal {
  ok: false;
  code: RefusalCode;
  message: string;
  nextStep?: string;
  details?: Record<string, unknown>;
}

export type Result<T> = { ok: true; data: T } | Refusal;

export const ok = <T>(data: T): Result<T> => ({ ok: true, data });

export const refuse = (
  code: RefusalCode, message: string, nextStep?: string, details?: Record<string, unknown>,
): Refusal => ({ ok: false, code, message, nextStep, details });
