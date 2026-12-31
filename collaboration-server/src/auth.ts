import { createPublicKey, createVerify, KeyObject, JsonWebKey } from 'node:crypto';
import http from 'node:http';
import https from 'node:https';
import { URL } from 'node:url';

/**
 * JWT verification for the Tandem collaboration server.
 *
 * This module verifies Supabase-issued access tokens and extracts the
 * authenticated user identity. It does not grant authorization by itself;
 * authorization is handled by the authorization module.
 *
 * Design notes:
 * - The server trusts only verified JWTs, never raw client identity claims.
 * - Supported algorithms: RS256, ES256, ES384, ES512. The algorithm in the
 *   token header must match the fetched JWK type and declared algorithm.
 * - Tandem's Supabase project signs access tokens with ES256 and publishes
 *   its keys at `${SUPABASE_URL}/auth/v1/.well-known/jwks.json`. The older
 *   `/auth/v1/jwks` path is tried only as a fallback.
 * - Keys are cached. When a token names a key id that is not in the cache,
 *   the JWKS is fetched again, so key rotation works without a restart.
 * - Verification fails closed: missing configuration, fetch failures, unknown
 *   keys and unsupported algorithms all reject the token.
 * - Raw access tokens are never logged.
 *
 * Required environment variables for production verification:
 * - SUPABASE_URL: project URL used to fetch JWKS and validate issuer.
 * - SUPABASE_JWT_AUDIENCE (optional): expected aud claim (Supabase uses
 *   "authenticated").
 * - SUPABASE_JWT_ISSUER (optional override): expected iss claim.
 */

export type JwtAlgorithm = 'RS256' | 'ES256' | 'ES384' | 'ES512';

const supportedAlgorithms: ReadonlySet<string> = new Set<JwtAlgorithm>([
  'RS256',
  'ES256',
  'ES384',
  'ES512',
]);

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
   * Optional expected audience. If provided, the token must contain an aud
   * claim and every audience value must be allowed. Production wiring sets
   * this to "authenticated" by default.
   */
  jwtAudience?: string | string[];

  /**
   * Optional override for the JWKS URL. Defaults to the Supabase asymmetric
   * key endpoint `${supabaseUrl}/auth/v1/.well-known/jwks.json`.
   */
  jwksUrl?: string;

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

  /**
   * Test hook: replaces the JWKS HTTP request and returns raw JWK entries.
   */
  jwksFetcher?: (url: string) => Promise<JWK[]>;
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

interface CachedKey {
  key: KeyObject;
  alg?: string;
  kty?: string;
}

interface JwksCache {
  fetchedAt: number;
  keys: Map<string, CachedKey>;
}

class JwksHttpError extends Error {
  constructor(
    message: string,
    readonly statusCode: number,
  ) {
    super(message);
    this.name = 'JwksHttpError';
  }
}

export async function createAuth(options: AuthOptions = {}): Promise<Auth> {
  return new Auth(options);
}

export class Auth {
  private readonly supabaseUrl: string | undefined;
  private readonly jwtIssuer: string | undefined;
  private readonly jwtAudience: string | string[] | undefined;
  private readonly jwksUrl: string | undefined;
  private readonly clockSkewSeconds: number;
  private readonly jwksTimeoutMs: number;
  private readonly jwksCacheMaxAgeMs: number;
  private readonly jwkFetcher?: (kid: string) => Promise<KeyObject | null>;
  private readonly jwksFetcher?: (url: string) => Promise<JWK[]>;

  private jwksCache: JwksCache | null = null;

  constructor(options: AuthOptions = {}) {
    this.supabaseUrl = options.supabaseUrl?.replace(/\/+$/, '');
    this.jwtIssuer = options.jwtIssuer;
    this.jwtAudience = options.jwtAudience;
    this.jwksUrl = options.jwksUrl;
    this.clockSkewSeconds = options.clockSkewSeconds ?? 60;
    this.jwksTimeoutMs = options.jwksTimeoutMs ?? 5000;
    this.jwksCacheMaxAgeMs = options.jwksCacheMaxAgeMs ?? defaultCacheMaxAgeMs;
    this.jwkFetcher = options.jwkFetcher;
    this.jwksFetcher = options.jwksFetcher;
  }

  /**
   * Verify a JWT and return the verified identity.
   */
  async verify(token: string): Promise<VerifiedJwt> {
    const trimmed = token.trim();
    if (!trimmed) {
      throw new AuthVerificationError('Auth token is empty');
    }

    const parts = trimmed.split('.');
    if (parts.length !== 3) {
      throw new AuthVerificationError('Auth token is not a valid JWT');
    }
    const [headerPart, payloadPart, signaturePart] = parts;

    const header = base64UrlDecodeJson(headerPart) as unknown as JWTHeader | null;
    const payload = base64UrlDecodeJson(payloadPart) as unknown as JWPPayload | null;

    if (!header || !payload) {
      throw new AuthVerificationError('Auth token has missing header or payload');
    }

    if (!isString(header.alg)) {
      throw new AuthVerificationError('Auth token header has no algorithm');
    }

    if (!supportedAlgorithms.has(header.alg)) {
      throw new AuthVerificationError(`Auth token algorithm is not supported: ${header.alg}`);
    }
    const algorithm = header.alg as JwtAlgorithm;

    if (!isString(header.kid) || header.kid.length === 0) {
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
    if (this.jwtAudience !== undefined) {
      const expected = new Set(toStrings(this.jwtAudience));
      const actual = toStrings(aud);
      if (actual.length === 0) {
        throw new AuthVerificationError('Auth token has no audience claim');
      }
      for (const a of actual) {
        if (!expected.has(a)) {
          throw new AuthVerificationError('Auth token audience is not allowed');
        }
      }
    }

    const kid = header.kid;
    const publicKey = await this.getPublicKey(kid, algorithm);
    if (!publicKey) {
      throw new AuthVerificationError(`Auth token public key not found for kid ${kid}`);
    }

    const signature = base64UrlDecode(signaturePart);
    if (!signature || signature.length === 0) {
      throw new AuthVerificationError('Auth token has no signature');
    }

    const signedPayload = Buffer.from(headerPart + '.' + payloadPart);

    if (!verifySignature(algorithm, publicKey, signedPayload, signature)) {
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
      return `${this.supabaseUrl}/auth/v1`;
    }
    return 'supabase';
  }

  private async getPublicKey(kid: string, algorithm: JwtAlgorithm): Promise<KeyObject | null> {
    if (this.jwkFetcher) {
      return this.jwkFetcher(kid);
    }

    const fresh = this.jwksCache !== null && Date.now() - this.jwksCache.fetchedAt < this.jwksCacheMaxAgeMs;
    if (fresh && this.jwksCache) {
      const cached = this.jwksCache.keys.get(kid);
      if (cached) {
        return resolveKey(cached, algorithm);
      }
      // Unknown key id while the cache is fresh: fetch again so rotated keys
      // work immediately. If the fresh JWKS still has no such key, fail.
      const refreshed = await this.refreshJwks();
      const found = refreshed.keys.get(kid);
      return found ? resolveKey(found, algorithm) : null;
    }

    const refreshed = await this.refreshJwks();
    const found = refreshed.keys.get(kid);
    return found ? resolveKey(found, algorithm) : null;
  }

  private async refreshJwks(): Promise<JwksCache> {
    const jwks = await this.fetchJwks();
    const keys = new Map<string, CachedKey>();
    for (const jwk of jwks) {
      if (!isString(jwk.kid) || jwk.kid.length === 0) {
        continue;
      }
      if (jwk.use !== undefined && jwk.use !== 'sig') {
        continue;
      }
      try {
        const key = createPublicKey({ key: jwk as JsonWebKey, format: 'jwk' });
        keys.set(jwk.kid, { key, alg: jwk.alg, kty: jwk.kty });
      } catch {
        // Skip malformed key entries instead of trusting them.
      }
    }
    const cache: JwksCache = { fetchedAt: Date.now(), keys };
    this.jwksCache = cache;
    return cache;
  }

  private async fetchJwks(): Promise<JWK[]> {
    const primaryUrl = this.jwksUrl ?? this.primaryJwksUrl();
    if (this.jwksFetcher && primaryUrl) {
      return this.jwksFetcher(primaryUrl);
    }

    if (!primaryUrl) {
      throw new AuthVerificationError('Supabase URL is not configured for JWT verification');
    }

    try {
      return await this.requestJwks(primaryUrl);
    } catch (error) {
      if (error instanceof JwksHttpError && error.statusCode === 404 && !this.jwksUrl && this.supabaseUrl) {
        return this.requestJwks(`${this.supabaseUrl}/auth/v1/jwks`);
      }
      throw error;
    }
  }

  private primaryJwksUrl(): string | undefined {
    if (this.jwksUrl) {
      return this.jwksUrl;
    }
    if (this.supabaseUrl) {
      return `${this.supabaseUrl}/auth/v1/.well-known/jwks.json`;
    }
    return undefined;
  }

  private async requestJwks(url: string): Promise<JWK[]> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.jwksTimeoutMs);
    try {
      const body = await fetchJson(url, controller.signal, this.jwksTimeoutMs);
      const keys = Array.isArray(body)
        ? body
        : isObject(body) && Array.isArray((body as { keys?: unknown }).keys)
          ? ((body as { keys: unknown[] }).keys)
          : null;
      if (!keys) {
        throw new AuthVerificationError('Supabase JWKS response has no keys array');
      }
      return keys.filter(isObject) as unknown as JWK[];
    } finally {
      clearTimeout(timer);
    }
  }
}

function resolveKey(cached: CachedKey, algorithm: JwtAlgorithm): KeyObject {
  if (cached.alg !== undefined && cached.alg !== algorithm) {
    throw new AuthVerificationError(
      `Auth token algorithm ${algorithm} does not match key algorithm ${cached.alg}`,
    );
  }
  const expectsRsa = algorithm.startsWith('RS');
  if (cached.kty !== undefined) {
    if (expectsRsa && cached.kty !== 'RSA') {
      throw new AuthVerificationError('Auth token key type does not match RSA algorithm');
    }
    if (!expectsRsa && cached.kty !== 'EC') {
      throw new AuthVerificationError('Auth token key type does not match EC algorithm');
    }
  }
  return cached.key;
}

function verifySignature(
  algorithm: JwtAlgorithm,
  publicKey: KeyObject,
  data: Buffer,
  signature: Buffer,
): boolean {
  const nodeAlgorithm =
    algorithm === 'RS256'
      ? 'RSA-SHA256'
      : algorithm === 'ES256'
        ? 'SHA256'
        : algorithm === 'ES384'
          ? 'SHA384'
          : 'SHA512';
  const verifier = createVerify(nodeAlgorithm);
  verifier.update(data);
  verifier.end();
  if (algorithm === 'RS256') {
    return verifier.verify(publicKey, signature);
  }
  // JWS ECDSA signatures are raw R||S, not ASN.1 DER.
  return verifier.verify({ key: publicKey, dsaEncoding: 'ieee-p1363' }, signature);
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
  crv?: string;
  x?: string;
  y?: string;
  n?: string;
  e?: string;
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

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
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
            new JwksHttpError(
              `Failed to fetch JWKS: ${response.statusCode} ${response.statusMessage ?? ''}`.trim(),
              response.statusCode ?? 0,
            ),
          );
          return;
        }

        const chunks: Buffer[] = [];
        response.on('data', (chunk) => chunks.push(Buffer.from(chunk)));
        response.on('end', () => {
          try {
            resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
          } catch {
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
