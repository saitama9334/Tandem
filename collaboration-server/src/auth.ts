import { createHash, createPublicKey, createVerify, KeyObject, JsonWebKey } from 'node:crypto';
import http from 'node:http';
import https from 'node:https';
import { URL } from 'node:url';

/**
 * JWT verification foundation for the Tandem collaboration server.
 *
 * This module verifies Supabase-issued JWTs and extracts the authenticated
 * user identity. It does not grant any authorization by itself; authorization
 * is handled by the authorization module.
 *
 * Design notes:
 * - The server trusts only verified JWTs, never raw client identity claims.
 * - The browser never exposes the Supabase service-role key.
 * - Verification is pluggable so tests can use a verifiable mock signer.
 *
 * Required environment variables for production verification:
 * - SUPABASE_URL: project URL used to fetch JWKS and validate issuer/audience.
 * - SUPABASE_JWT_ISSUER (optional override): expected iss claim.
 * - SUPABASE_JWT_AUDIENCE (optional): expected aud claim.
 *
 * If SUPABASE_URL is not configured, verification is disabled and all
 * connections are rejected. This is failure-closed on startup.
 */

export interface VerifiedJwt {
  userId: string;
  issuer: string;
  audience: string | string[];
  subject: string;
  expiresAt: number;
  issuedAt?: number;
  notBefore?: number;
}

export interface AuthOptions {
  /**
   * Base Supabase project URL, e.g. https://abc.supabase.co
   */
  supabaseUrl?: string;

  /**
   * Optional override for the expected issuer. If not provided, the issuer is
   * derived from SUPABASE_URL as `${supabaseUrl}/auth/v1`.
   */
  jwtIssuer?: string;

  /**
   * Optional expected audience. If not provided, aud is accepted if present.
   */
  jwtAudience?: string | string[];

  /**
   * Maximum clock skew for exp/nbf/iat checks, in seconds.
   */
  clockSkewSeconds?: number;

  /**
   * JWKS fetch timeout in milliseconds.
   */
  jwksTimeoutMs?: number;

  /**
   * JWKS cache max age in milliseconds.
   */
  jwksCacheMaxAgeMs?: number;

  /**
   * Test hook: a function that returns a public key object by kid. When
   * provided, this overrides JWKS fetching so tests can use a verifiable mock
   * signer.
   */
  jwkFetcher?: (kid: string) => Promise<KeyObject | null>;
}

export class AuthVerificationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'AuthVerificationError';
  }
}

export class AuthAuthorizationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'AuthAuthorizationError';
  }
}

const defaultCacheMaxAgeMs = 600_000; // 10 minutes

export async function createAuth(options: AuthOptions = {}): Promise<Auth> {
  return new Auth(options);
}

export class Auth {
  private readonly supabaseUrl: string | undefined;
  private readonly jwtIssuer: string | undefined;
  private readonly jwtAudience: string | string[] | undefined;
  private readonly clockSkewSeconds: number;
  private readonly jwksTimeoutMs: number;
  private readonly jwksCacheMaxAgeMs: number;
  private readonly jwkFetcher?: (kid: string) => Promise<KeyObject | null>;

  private jwksCache: Map<string, { key: KeyObject; fetchedAt: number }> = new Map();

  constructor(options: AuthOptions = {}) {
    this.supabaseUrl = options.supabaseUrl;
    this.jwtIssuer = options.jwtIssuer;
    this.jwtAudience = options.jwtAudience;
    this.clockSkewSeconds = options.clockSkewSeconds ?? 60;
    this.jwksTimeoutMs = options.jwksTimeoutMs ?? 5000;
    this.jwksCacheMaxAgeMs = options.jwksCacheMaxAgeMs ?? defaultCacheMaxAgeMs;
    this.jwkFetcher = options.jwkFetcher;
  }

  /**
   * Verify a JWT and return the verified identity.
   */
  async verify(token: string): Promise<VerifiedJwt> {
    const trimmed = token.trim();
    if (!trimmed) {
      throw new AuthVerificationError('Auth token is empty');
    }

    const decoded = decodeJwt(trimmed);
    if (!decoded) {
      throw new AuthVerificationError('Auth token is not a valid JWT');
    }

    const header = decoded.header;
    const payload = decoded.payload;

    if (!header || !payload) {
      throw new AuthVerificationError('Auth token has missing header or payload');
    }

    if (!isString(header.alg)) {
      throw new AuthVerificationError('Auth token header has no algorithm');
    }

    if (header.alg !== 'RS256') {
      throw new AuthVerificationError(`Auth token algorithm is not supported: ${header.alg}`);
    }

    if (!isString(header.kid)) {
      throw new AuthVerificationError('Auth token header has no key id');
    }

    const now = Math.floor(Date.now() / 1000);
    const exp = payload.exp;
    const nbf = payload.nbf;
    const iat = payload.iat;

    if (typeof exp !== 'number' || !isFinite(exp)) {
      throw new AuthVerificationError('Auth token has no valid exp claim');
    }
    if (exp <= now - this.clockSkewSeconds) {
      throw new AuthVerificationError('Auth token is expired');
    }

    if (typeof nbf === 'number' && nbf > now + this.clockSkewSeconds) {
      throw new AuthVerificationError('Auth token is not yet valid');
    }

    if (typeof iat === 'number' && iat > now + this.clockSkewSeconds) {
      throw new AuthVerificationError('Auth token appears issued in the future');
    }

    const userId = payload.sub;
    if (!isString(userId) || userId.length === 0) {
      throw new AuthVerificationError('Auth token has no valid user id (sub claim)');
    }

    const expectedIssuer = this.expectedIssuer();
    if (!payload.iss || payload.iss !== expectedIssuer) {
      throw new AuthVerificationError(
        `Auth token issuer is invalid. Expected ${expectedIssuer}, got ${payload.iss ?? 'missing'}`,
      );
    }

    const aud = payload.aud;
    if (aud !== undefined && this.jwtAudience !== undefined) {
      const expected = new Set(toStrings(this.jwtAudience));
      const actual = new Set(toStrings(aud));
      for (const a of actual) {
        if (!expected.has(a)) {
          throw new AuthVerificationError('Auth token audience is not allowed');
        }
      }
    }

    const kid = header.kid;
    const publicKey = await this.getPublicKey(kid);
    if (!publicKey) {
      throw new AuthVerificationError(`Auth token public key not found for kid ${kid}`);
    }

    const signature = base64UrlDecode(trimmed.split('.')[2]);
    if (!signature) {
      throw new AuthVerificationError('Auth token has no signature');
    }

    const signedPayload = Buffer.from(trimmed.split('.')[0] + '.' + trimmed.split('.')[1]);

    const createdVerifier = createVerify('RSA-SHA256');
    createdVerifier.update(signedPayload);
    if (!createdVerifier.verify(publicKey, signature)) {
      throw new AuthVerificationError('Auth token signature is invalid');
    }

    return {
      userId,
      issuer: payload.iss,
      audience: aud ?? this.jwtAudience ?? '',
      subject: userId,
      expiresAt: exp,
      issuedAt: typeof iat === 'number' ? iat : undefined,
      notBefore: typeof nbf === 'number' ? nbf : undefined,
    };
  }

  private expectedIssuer(): string {
    if (this.jwtIssuer) {
      return this.jwtIssuer;
    }
    if (this.supabaseUrl) {
      return new URL('/auth/v1', this.supabaseUrl).href;
    }
    return 'supabase';
  }

  private async getPublicKey(kid: string): Promise<KeyObject | null> {
    if (this.jwkFetcher) {
      return this.jwkFetcher(kid);
    }

    const cached = this.jwksCache.get(kid);
    if (cached && Date.now() - cached.fetchedAt < this.jwksCacheMaxAgeMs) {
      return cached.key;
    }

    const jwks = await this.fetchJwks();
    const jwk = jwks.find((j) => j.kid === kid);
    if (!jwk) {
      return null;
    }

    const key = await createPublicKey({ key: jwk as JsonWebKey, format: 'jwk' });
    this.jwksCache.set(kid, { key, fetchedAt: Date.now() });
    return key;
  }

  private async fetchJwks(): Promise<JWK[]> {
    if (!this.supabaseUrl) {
      throw new AuthVerificationError('Supabase URL is not configured for JWT verification');
    }

    const jwksUrl = new URL('/auth/v1/jwks', this.supabaseUrl).href;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.jwksTimeoutMs);

    try {
      const body = await fetchJson(jwksUrl, controller.signal, this.jwksTimeoutMs);
      if (!Array.isArray(body)) {
        throw new AuthVerificationError('Supabase JWKS response is not a JSON array');
      }
      return body as JWK[];
    } finally {
      clearTimeout(timer);
    }
  }
}

interface DecodedJwt {
  header: JWTHeader | null;
  payload: JWPPayload | null;
}

interface JWTHeader {
  alg?: string;
  kid?: string;
  typ?: string;
}

interface JWPPayload {
  sub?: string;
  iss?: string;
  aud?: string | string[];
  exp?: number;
  nbf?: number;
  iat?: number;
  [key: string]: unknown;
}

interface JWK {
  kid?: string;
  kty?: string;
  use?: string;
  alg?: string;
  n?: string;
  e?: string;
}

function decodeJwt(token: string): DecodedJwt | null {
  const parts = token.split('.');
  if (parts.length !== 3) {
    return null;
  }

  try {
    const header = base64UrlDecodeJson(parts[0]);
    const payload = base64UrlDecodeJson(parts[1]);
    return {
      header: (header ?? null) as JWTHeader | null,
      payload: (payload ?? null) as JWPPayload | null,
    };
  } catch {
    return null;
  }
}

function base64UrlDecode(input: string): Buffer | null {
  try {
    let padded = input.replace(/-/g, '+').replace(/_/g, '/');
    while (padded.length % 4 !== 0) {
      padded += '=';
    }
    return Buffer.from(padded, 'base64');
  } catch {
    return null;
  }
}

function base64UrlDecodeJson(input: string): Record<string, unknown> | null {
  const buffer = base64UrlDecode(input);
  if (!buffer) {
    return null;
  }
  try {
    return JSON.parse(buffer.toString('utf8')) as Record<string, unknown>;
  } catch {
    return null;
  }
}

function isString(value: unknown): value is string {
  return typeof value === 'string';
}

function isFinite(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function toStrings(value: string | string[] | undefined): string[] {
  if (Array.isArray(value)) {
    return value.filter((v) => isString(v));
  }
  if (isString(value)) {
    return [value];
  }
  return [];
}

function fetchJson(url: string, signal: AbortSignal, timeoutMs: number): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const parsed = new URL(url);
    const client = parsed.protocol === 'https:' ? https : http;
    const request = client.request(
      {
        hostname: parsed.hostname,
        port: parsed.port,
        path: parsed.pathname + parsed.search,
        method: 'GET',
        headers: {
          Accept: 'application/json',
        },
        signal,
      },
      (response) => {
        if (response.statusCode !== 200) {
          reject(
            new AuthVerificationError(
              `Failed to fetch JWKS: ${response.statusCode} ${response.statusMessage}`,
            ),
          );
          return;
        }

        const chunks: Buffer[] = [];
        response.on('data', (chunk) => chunks.push(Buffer.from(chunk)));
        response.on('end', () => {
          try {
            resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
          } catch (error) {
            reject(new AuthVerificationError('JWKS response is not valid JSON'));
          }
        });
        response.on('error', (error) => reject(error));
      },
    );

    request.on('error', reject);
    request.setTimeout(timeoutMs, () => {
      request.destroy();
      reject(new AuthVerificationError('JWKS request timed out'));
    });

    request.end();
  });
}
