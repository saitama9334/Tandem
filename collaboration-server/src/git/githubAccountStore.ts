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
}

interface PersistedAccount {
  userId: string;
  githubUserId: string;
  login: string;
  scopes: string[];
  connectedAt: string;
  updatedAt: string;
  token: string; // base64 iv:tag:ciphertext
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
  private cache: Map<string, PersistedAccount> | null = null;

  constructor(options: GitHubAccountStoreOptions) {
    this.root = path.resolve(options.storageRoot);
    this.filePath = path.join(this.root, 'github-accounts.json');
    const secret =
      options.encryptionKey && options.encryptionKey.trim() !== ''
        ? options.encryptionKey
        : process.env.GITHUB_TOKEN_ENCRYPTION_KEY?.trim() ||
          process.env.SUPABASE_SERVICE_ROLE_KEY?.trim() ||
          'tandem-dev-only-insecure-key';
    this.key = deriveKey(secret);
  }

  private async load(): Promise<Map<string, PersistedAccount>> {
    if (this.cache) return this.cache;
    try {
      const raw = await fs.readFile(this.filePath, 'utf8');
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
        for (const [userId, value] of Object.entries(parsed)) {
          if (typeof value === 'object' && value !== null) {
            map.set(userId, { ...(value as PersistedAccount), userId });
          }
        }
      }
      this.cache = map;
      return map;
    } catch {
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
    let token: string;
    try {
      token = decryptToken(record.token, this.key);
    } catch {
      return null;
    }
    return {
      userId: record.userId,
      githubUserId: record.githubUserId,
      login: record.login,
      scopes: record.scopes,
      connectedAt: record.connectedAt,
      updatedAt: record.updatedAt,
      accessToken: token,
    };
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
