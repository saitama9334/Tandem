/** Shared form validation helpers. Keep rules in one place. */

export type FieldErrors = Record<string, string>;

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const HANDLE_RE = /^[a-z0-9](?:[a-z0-9-]{1,22}[a-z0-9])$/;

export function isValidEmail(value: string): boolean {
  return EMAIL_RE.test(value.trim());
}

export function isValidHandle(value: string): boolean {
  return HANDLE_RE.test(value.trim());
}

export function normalizeHandle(value: string): string {
  return value
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 24);
}

export function slugify(value: string): string {
  return value
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48);
}

export function validateSignUp(input: { name: string; email: string; password: string }): FieldErrors {
  const errors: FieldErrors = {};
  if (input.name.trim().length < 2) errors.name = 'Enter your full name.';
  if (!isValidEmail(input.email)) errors.email = 'Enter a valid email address.';
  if (input.password.length < 8) errors.password = 'Use at least 8 characters.';
  return errors;
}

export function validateSignIn(input: { email: string; password: string }): FieldErrors {
  const errors: FieldErrors = {};
  if (!isValidEmail(input.email)) errors.email = 'Enter a valid email address.';
  if (input.password.length === 0) errors.password = 'Enter your password.';
  return errors;
}

export function validateProject(input: { name: string; description: string }): FieldErrors {
  const errors: FieldErrors = {};
  const name = input.name.trim();
  if (name.length < 2) errors.name = 'Use at least 2 characters.';
  if (name.length > 48) errors.name = 'Use 48 characters or fewer.';
  if (input.description.trim().length > 240) errors.description = 'Use 240 characters or fewer.';
  return errors;
}

export function validateTeam(input: { name: string; description: string }): FieldErrors {
  const errors: FieldErrors = {};
  const name = input.name.trim();
  if (name.length < 2) errors.name = 'Use at least 2 characters.';
  if (name.length > 60) errors.name = 'Use 60 characters or fewer.';
  if (input.description.trim().length > 240) errors.description = 'Use 240 characters or fewer.';
  return errors;
}

export function validateProfile(input: {
  name: string;
  handle: string;
  bio: string;
  workspaceName: string;
}): FieldErrors {
  const errors: FieldErrors = {};
  if (input.name.trim().length < 2) errors.name = 'Enter your full name.';
  if (!isValidHandle(input.handle)) {
    errors.handle = 'Use 3–24 lowercase letters, numbers or hyphens.';
  }
  if (input.bio.trim().length > 200) errors.bio = 'Use 200 characters or fewer.';
  if (input.workspaceName.trim().length < 2) {
    errors.workspaceName = 'Use at least 2 characters.';
  }
  if (input.workspaceName.trim().length > 40) {
    errors.workspaceName = 'Use 40 characters or fewer.';
  }
  return errors;
}

export function hasErrors(errors: FieldErrors): boolean {
  return Object.keys(errors).length > 0;
}
