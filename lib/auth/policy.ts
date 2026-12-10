export const PASSWORD_MIN_LENGTH = 6;
export const SESSION_DAYS = 30;
export const SESSION_MS = SESSION_DAYS * 24 * 60 * 60 * 1000;
export const ENROLLMENT_DAYS = 7;
export const ENROLLMENT_MS = ENROLLMENT_DAYS * 24 * 60 * 60 * 1000;
export class AuthError extends Error {
  constructor(message: string, public status = 400, public code = "AUTH_ERROR") { super(message); }
}
