import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import type { GitHubAccountRecord, GitHubPublicAccount } from './githubTypes.js';

/**
 * Secure server-side storage for GitHub account connections.
 *
 * Tokens are never written in plaintext. Each token is encrypted with
 * AES-256-GCM using a key derived from the configured secret. The store file
 * contains only encrypted token material plus non-secret account metadata.
 */

export interface GitHubAccountStoreOptions {
  storageRoot: string;
  encryptionKey?: string;
  /** Optional previous key used only to decrypt records during rotation. */
  previousEncryptionKey?: string;
}

interface PersistedAccount {
  userId: string;
  githubUserId: string;
  login: string;
  scopes: string[];
  connectedAt: string;
  updatedAt: string;
  token: string; // base64 iv:tag:ciphertext
  /** Key version used to encrypt the token, for rotation tracking. */
  keyVersion?: number;
}

const DEV_ONLY_KEY = 'tandem-dev-only-insecure-key';

function isProduction(): boolean {
  return process.env.NODE_ENV === 'production';
}

function deriveKey(secret: string): Buffer {
  return crypto.createHash('sha256').update(secret, 'utf8').digest();
}

function encryptToken(plaintext: string, key: Buffer): string {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const ciphertext = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return Buffer.concat([iv, tag, ciphertext]).toString('base64');
}

function decryptToken(payload: string, key: Buffer): string {
  const raw = Buffer.from(payload, 'base64');
  if (raw.length < 12 + 16 + 1) throw new Error('invalid_token_payload');
  const iv = raw.subarray(0, 12);
  const tag = raw.subarray(12, 28);
  const ciphertext = raw.subarray(28);
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
  decipher.setAuthTag(tag);
  const plaintext = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
  return plaintext.toString('utf8');
}

export class GitHubAccountStore {
  readonly root: string;
  private readonly filePath: string;
  private readonly key: Buffer;
  private readonly previousKey: Buffer | null;
  private readonly keyVersion: number;
  private cache: Map<string, PersistedAccount> | null = null;

  constructor(options: GitHubAccountStoreOptions) {
    this.root = path.resolve(options.storageRoot);
    this.filePath = path.join(this.root, 'github-accounts.json');

    const envKey = process.env.GITHUB_TOKEN_ENCRYPTION_KEY?.trim();
    const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY?.trim();
    const provided = options.encryptionKey?.trim();
    const secret = provided && provided.length > 0 ? provided : envKey;

    if (!secret) {
      if (isProduction()) {
        throw new Error('GITHUB_TOKEN_ENCRYPTION_KEY is required in production');
      }
      // Development-only fallback. Never accepted in production.
      this.key = deriveKey(DEV_ONLY_KEY);
    } else {
      if (isProduction()) {
        if (secret === DEV_ONLY_KEY) {
          throw new Error('Development encryption key is not allowed in production');
        }
        if (serviceKey && secret === serviceKey) {
          throw new Error('SUPABASE_SERVICE_ROLE_KEY must not be used as the GitHub token encryption key');
        }
        if (secret.length < 16) {
          throw new Error('GITHUB_TOKEN_ENCRYPTION_KEY is too short');
        }
      }
      this.key = deriveKey(secret);
    }

    const previousSecret =
      options.previousEncryptionKey?.trim() || process.env.GITHUB_TOKEN_ENCRYPTION_KEY_OLD?.trim();
    this.previousKey = previousSecret ? deriveKey(previousSecret) : null;
    this.keyVersion = this.previousKey ? 2 : 1;
  }

  private async load(): Promise<Map<string, PersistedAccount>> {
    if (this.cache) return this.cache;
    let raw: string;
    try {
      raw = await fs.readFile(this.filePath, 'utf8');
    } catch {
      this.cache = new Map();
      return this.cache;
    }
    try {
      const parsed = JSON.parse(raw) as unknown;
      const map = new Map<string, PersistedAccount>();
      if (Array.isArray(parsed)) {
        for (const item of parsed) {
          if (typeof item === 'object' && item !== null && 'userId' in item) {
            const record = item as PersistedAccount;
            map.set(record.userId, record);
          }
        }
      } else if (typeof parsed === 'object' && parsed !== null) {
        for (const [userId, value] of Object.entries(parsed as Record<string, unknown>)) {
          if (typeof value === 'object' && value !== null) {
            map.set(userId, { ...(value as PersistedAccount), userId });
          }
        }
      }
      this.cache = map;
      return map;
    } catch {
      // Corrupt staging/metadata: quarantine the file and start empty so the
      // server can recover instead of crashing on every read.
      try {
        await fs.rename(this.filePath, `${this.filePath}.corrupt-${Date.now()}`);
      } catch {
        // Best effort.
      }
      this.cache = new Map();
      return this.cache;
    }
  }

  private async save(map: Map<string, PersistedAccount>): Promise<void> {
    await fs.mkdir(this.root, { recursive: true });
    const obj: Record<string, PersistedAccount> = {};
    for (const [userId, record] of map) obj[userId] = record;
    await fs.writeFile(this.filePath, JSON.stringify(obj, null, 2), 'utf8');
    this.cache = map;
  }

  async get(userId: string): Promise<GitHubAccountRecord | null> {
    const map = await this.load();
    const record = map.get(userId);
    if (!record) return null;
    let token: string | null = null;
    let usedPrevious = false;
    try {
      token = decryptToken(record.token, this.key);
    } catch {
      if (this.previousKey) {
        try {
          token = decryptToken(record.token, this.previousKey);
          usedPrevious = true;
        } catch {
          token = null;
        }
      }
    }
    if (token === null) return null;

    const result: GitHubAccountRecord = {
      userId: record.userId,
      githubUserId: record.githubUserId,
      login: record.login,
      scopes: record.scopes,
      connectedAt: record.connectedAt,
      updatedAt: record.updatedAt,
      accessToken: token,
    };

    // Re-encrypt with the current key when a rotation is in progress.
    if (usedPrevious) {
      try {
        await this.put({ ...result, updatedAt: result.updatedAt });
      } catch {
        // Best effort; the record remains readable with the previous key.
      }
    }
    return result;
  }

  async put(record: GitHubAccountRecord): Promise<void> {
    const map = await this.load();
    const encrypted = encryptToken(record.accessToken, this.key);
    map.set(record.userId, {
      userId: record.userId,
      githubUserId: record.githubUserId,
      login: record.login,
      scopes: [...record.scopes],
      connectedAt: record.connectedAt,
      updatedAt: record.updatedAt,
      token: encrypted,
      keyVersion: this.keyVersion,
    });
    await this.save(map);
  }

  async delete(userId: string): Promise<void> {
    const map = await this.load();
    map.delete(userId);
    await this.save(map);
  }

  async publicStatus(userId: string): Promise<GitHubPublicAccount> {
    const map = await this.load();
    const record = map.get(userId);
    if (!record) return { connected: false };
    return {
      connected: true,
      githubUserId: record.githubUserId,
      login: record.login,
      scopes: record.scopes,
      connectedAt: record.connectedAt,
      updatedAt: record.updatedAt,
    };
  }
}
