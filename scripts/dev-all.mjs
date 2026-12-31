import { spawn } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { createServer } from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const collabDir = path.join(root, 'collaboration-server');
const collabMain = path.join(collabDir, 'dist', 'main.js');
const frontendEntry = path.join(root, 'node_modules', 'vite', 'bin', 'vite.js');

const FRONTEND_PORT = 5173;
const COLLAB_PORT = 1234;

function loadEnvFile(filePath) {
  if (!existsSync(filePath)) return;
  const lines = readFileSync(filePath, 'utf8').split(/\r?\n/);
  for (const raw of lines) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq < 0) continue;
    const key = line.slice(0, eq).trim();
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) continue;
    let value = line.slice(eq + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    if (!(key in process.env)) process.env[key] = value;
  }
}

// Load .env then .env.local (local wins for unset keys).
loadEnvFile(path.join(root, '.env'));
loadEnvFile(path.join(root, '.env.local'));

// Ensure the collab server has sane local defaults.
if (!process.env.HOST || process.env.HOST === 'localhost') process.env.HOST = '127.0.0.1';
if (!process.env.PORT || process.env.PORT === '0') process.env.PORT = String(COLLAB_PORT);

function portInUse(port, host = '127.0.0.1') {
  return new Promise((resolve) => {
    const socket = createServer();
    socket.once('error', () => resolve(true));
    socket.listen(port, host, () => {
      socket.close(() => resolve(false));
    });
  });
}

function prefixStream(stream, label) {
  let buffer = '';
  stream.on('data', (chunk) => {
    buffer += chunk.toString();
    const lines = buffer.split(/\r?\n/);
    buffer = lines.pop() ?? '';
    for (const line of lines) {
      if (line.length > 0) process.stdout.write(`[${label}] ${line}\n`);
    }
  });
  stream.on('end', () => {
    if (buffer.length > 0) process.stdout.write(`[${label}] ${buffer}\n`);
  });
}

const children = [];
let shuttingDown = false;

function killChild(child) {
  return new Promise((resolve) => {
    if (child.exitCode !== null || child.signalCode !== null) {
      resolve();
      return;
    }
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      resolve();
    };
    child.once('exit', finish);
    try {
      child.kill('SIGTERM');
    } catch {
      // Fall through to forced kill.
    }
    setTimeout(() => {
      if (child.exitCode === null && child.signalCode === null) {
        try {
          child.kill();
        } catch {
          // Ignore.
        }
      }
    }, 3000);
    setTimeout(finish, 4000);
  });
}

async function shutdown(code = 0) {
  if (shuttingDown) return;
  shuttingDown = true;
  await Promise.all(children.map(killChild));
  process.exit(code);
}

process.on('SIGINT', () => void shutdown(0));
process.on('SIGTERM', () => void shutdown(0));

async function runBuildIfNeeded() {
  if (existsSync(collabMain)) return;
  console.log('[collab] dist/main.js not found; building collaboration server...');
  await new Promise((resolve, reject) => {
    const build = spawn('npm', ['run', 'build'], {
      cwd: collabDir,
      env: process.env,
      stdio: 'inherit',
      shell: true,
    });
    build.on('exit', (code) => {
      if (code === 0) resolve();
      else reject(new Error(`collaboration server build failed with code ${code}`));
    });
  });
}

async function main() {
  if (await portInUse(FRONTEND_PORT)) {
    console.error(`[dev:all] Frontend port ${FRONTEND_PORT} is already in use. Stop the other process first.`);
    process.exit(1);
  }
  if (await portInUse(COLLAB_PORT)) {
    console.error(`[dev:all] Collaboration port ${COLLAB_PORT} is already in use. Stop the other process first.`);
    process.exit(1);
  }

  try {
    await runBuildIfNeeded();
  } catch (error) {
    console.error(`[dev:all] ${error.message}`);
    process.exit(1);
  }

  // Frontend
  const frontend = spawn(process.execPath, [frontendEntry], {
    cwd: root,
    env: process.env,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  children.push(frontend);
  prefixStream(frontend.stdout, 'frontend');
  prefixStream(frontend.stderr, 'frontend');
  frontend.on('exit', (code) => {
    if (!shuttingDown) {
      console.error(`[frontend] exited with code ${code ?? 0}`);
      void shutdown(code ?? 1);
    }
  });
  console.log(`[dev:all] Starting frontend on http://127.0.0.1:${FRONTEND_PORT}`);

  // Collaboration server
  const collabEnv = { ...process.env, PORT: String(COLLAB_PORT), HOST: '127.0.0.1' };
  const collab = spawn(process.execPath, [collabMain], {
    cwd: collabDir,
    env: collabEnv,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  children.push(collab);
  prefixStream(collab.stdout, 'collab');
  prefixStream(collab.stderr, 'collab');
  collab.on('exit', (code) => {
    if (!shuttingDown) {
      console.error(`[collab] exited with code ${code ?? 0}`);
      void shutdown(code ?? 1);
    }
  });
  console.log(`[dev:all] Starting collaboration server on ws://127.0.0.1:${COLLAB_PORT}`);

  console.log('[dev:all] Press Ctrl+C to stop both services.');
}

void main();
