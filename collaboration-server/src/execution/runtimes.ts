import type {
  RuntimeAdapter,
  RuntimeDetection,
  RuntimeKind,
} from './types.js';

interface ProjectFile {
  path: string;
  content: string;
}

function findFile(files: ProjectFile[], name: string): ProjectFile | undefined {
  const lower = name.toLowerCase();
  return files.find((f) => f.path.toLowerCase() === lower || f.path.toLowerCase().endsWith('/' + lower));
}

function parseJson(content: string): Record<string, unknown> | null {
  try {
    const parsed = JSON.parse(content);
    if (typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
    return null;
  } catch {
    return null;
  }
}

export class NodeRuntimeAdapter implements RuntimeAdapter {
  readonly runtime: RuntimeKind = 'node';

  detect(files: ProjectFile[]): RuntimeDetection {
    const pkg = findFile(files, 'package.json');
    const tsconfig = findFile(files, 'tsconfig.json');
    const viteConfig = files.find((f) => /vite\.config\.(js|ts|mjs|cjs)$/.test(f.path.toLowerCase()));
    const reasons: string[] = [];
    let confidence = 0;
    if (pkg) {
      confidence += 0.6;
      reasons.push('package.json present');
    }
    if (tsconfig) {
      confidence += 0.15;
      reasons.push('tsconfig.json present');
    }
    if (viteConfig) {
      confidence += 0.15;
      reasons.push('Vite config present');
    }
    const pkgJson = pkg ? parseJson(pkg.content) : null;
    const scripts = (pkgJson?.scripts as Record<string, unknown> | undefined) ?? {};
    const hasDev = typeof scripts.dev === 'string';
    const hasStart = typeof scripts.start === 'string';
    const hasTest = typeof scripts.test === 'string';
    const hasBuild = typeof scripts.build === 'string';
    if (hasDev) reasons.push('npm run dev script');
    if (hasStart) reasons.push('npm start script');
    if (hasTest) reasons.push('npm test script');
    if (hasBuild) reasons.push('npm run build script');

    const entrypoint = this.pickEntrypoint(files, pkgJson);
    const installCommand = pkg ? ['npm', 'install'] : null;
    const runCommand = hasStart ? ['npm', 'start'] : entrypoint ? ['node', entrypoint] : null;
    const devCommand = hasDev ? ['npm', 'run', 'dev'] : null;
    const testCommand = hasTest ? ['npm', 'test'] : null;

    return {
      runtime: 'node',
      confidence: Math.min(1, confidence),
      reasons,
      entrypoint,
      installCommand,
      runCommand,
      devCommand,
      testCommand,
    };
  }

  private pickEntrypoint(files: ProjectFile[], pkgJson: Record<string, unknown> | null): string | null {
    const main = typeof pkgJson?.main === 'string' ? pkgJson.main : null;
    if (main) return main;
    const candidates = ['index.js', 'index.ts', 'src/index.js', 'src/index.ts', 'app.js', 'server.js', 'main.js'];
    for (const c of candidates) {
      if (files.some((f) => f.path.toLowerCase() === c || f.path.toLowerCase().endsWith('/' + c))) return c;
    }
    return null;
  }

  getInstallCommand(d: RuntimeDetection): string[] | null {
    return d.installCommand;
  }
  getRunCommand(d: RuntimeDetection): string[] | null {
    return d.runCommand;
  }
  getDevCommand(d: RuntimeDetection): string[] | null {
    return d.devCommand;
  }
  getTestCommand(d: RuntimeDetection): string[] | null {
    return d.testCommand;
  }
  isReady(output: string): boolean {
    const lower = output.toLowerCase();
    return (
      lower.includes('listening on') ||
      lower.includes('ready in') ||
      lower.includes('server running') ||
      lower.includes('started server') ||
      lower.includes('localhost:') ||
      lower.includes('127.0.0.1:')
    );
  }
}

export class PythonRuntimeAdapter implements RuntimeAdapter {
  readonly runtime: RuntimeKind = 'python';

  detect(files: ProjectFile[]): RuntimeDetection {
    const req = findFile(files, 'requirements.txt');
    const pyproject = findFile(files, 'pyproject.toml');
    const setupPy = findFile(files, 'setup.py');
    const pipfile = findFile(files, 'Pipfile');
    const reasons: string[] = [];
    let confidence = 0;
    if (req) {
      confidence += 0.5;
      reasons.push('requirements.txt present');
    }
    if (pyproject) {
      confidence += 0.5;
      reasons.push('pyproject.toml present');
    }
    if (setupPy) {
      confidence += 0.3;
      reasons.push('setup.py present');
    }
    if (pipfile) {
      confidence += 0.3;
      reasons.push('Pipfile present');
    }
    const pyFiles = files.filter((f) => f.path.toLowerCase().endsWith('.py'));
    if (pyFiles.length > 0) {
      confidence += 0.2;
      reasons.push(`${pyFiles.length} Python files`);
    }
    if (confidence === 0) confidence = 0;

    const entrypoint = this.pickEntrypoint(pyFiles);
    const installCommand = req
      ? ['pip', 'install', '-r', 'requirements.txt']
      : pyproject
        ? ['pip', 'install', '-e', '.']
        : null;
    const runCommand = entrypoint ? ['python', entrypoint] : null;
    const devCommand = null;
    const testCommand = files.some((f) => f.path.toLowerCase().includes('test'))
      ? ['python', '-m', 'pytest']
      : null;

    return {
      runtime: 'python',
      confidence: Math.min(1, confidence),
      reasons,
      entrypoint,
      installCommand,
      runCommand,
      devCommand,
      testCommand,
    };
  }

  private pickEntrypoint(pyFiles: ProjectFile[]): string | null {
    const candidates = ['main.py', 'app.py', 'manage.py', 'run.py', 'server.py', 'wsgi.py', 'asgi.py'];
    for (const c of candidates) {
      const found = pyFiles.find((f) => f.path.toLowerCase().endsWith('/' + c) || f.path.toLowerCase() === c);
      if (found) return found.path;
    }
    if (pyFiles.length === 1) return pyFiles[0].path;
    return null;
  }

  getInstallCommand(d: RuntimeDetection): string[] | null {
    return d.installCommand;
  }
  getRunCommand(d: RuntimeDetection): string[] | null {
    return d.runCommand;
  }
  getDevCommand(d: RuntimeDetection): string[] | null {
    return d.devCommand;
  }
  getTestCommand(d: RuntimeDetection): string[] | null {
    return d.testCommand;
  }
  isReady(output: string): boolean {
    const lower = output.toLowerCase();
    return (
      lower.includes('running on') ||
      lower.includes('started server') ||
      lower.includes('listening') ||
      lower.includes('serving on')
    );
  }
}

export class PhpRuntimeAdapter implements RuntimeAdapter {
  readonly runtime: RuntimeKind = 'php';

  detect(files: ProjectFile[]): RuntimeDetection {
    const composer = findFile(files, 'composer.json');
    const indexPhp = files.find((f) => f.path.toLowerCase().endsWith('index.php'));
    const artisan = findFile(files, 'artisan');
    const reasons: string[] = [];
    let confidence = 0;
    if (composer) {
      confidence += 0.5;
      reasons.push('composer.json present');
    }
    if (indexPhp) {
      confidence += 0.3;
      reasons.push('index.php present');
    }
    if (artisan) {
      confidence += 0.4;
      reasons.push('Laravel artisan present');
    }
    const phpFiles = files.filter((f) => f.path.toLowerCase().endsWith('.php'));
    if (phpFiles.length > 0) {
      confidence += 0.2;
      reasons.push(`${phpFiles.length} PHP files`);
    }

    const isLaravel = !!artisan;
    const installCommand = composer ? ['composer', 'install'] : null;
    const runCommand = isLaravel
      ? ['php', 'artisan', 'serve']
      : indexPhp
        ? ['php', '-S', '127.0.0.1:8000', '-t', '.']
        : null;
    const devCommand = runCommand;
    const testCommand = files.some((f) => f.path.toLowerCase().includes('phpunit'))
      ? ['vendor/bin/phpunit']
      : null;

    return {
      runtime: 'php',
      confidence: Math.min(1, confidence),
      reasons,
      entrypoint: indexPhp ? indexPhp.path : null,
      installCommand,
      runCommand,
      devCommand,
      testCommand,
    };
  }

  getInstallCommand(d: RuntimeDetection): string[] | null {
    return d.installCommand;
  }
  getRunCommand(d: RuntimeDetection): string[] | null {
    return d.runCommand;
  }
  getDevCommand(d: RuntimeDetection): string[] | null {
    return d.devCommand;
  }
  getTestCommand(d: RuntimeDetection): string[] | null {
    return d.testCommand;
  }
  isReady(output: string): boolean {
    const lower = output.toLowerCase();
    return (
      lower.includes('started') ||
      lower.includes('listening') ||
      lower.includes('development server') ||
      lower.includes('server running')
    );
  }
}

export function detectRuntime(files: ProjectFile[]): RuntimeDetection {
  const adapters = [new NodeRuntimeAdapter(), new PythonRuntimeAdapter(), new PhpRuntimeAdapter()];
  const results = adapters.map((a) => a.detect(files));
  results.sort((a, b) => b.confidence - a.confidence);
  if (results[0].confidence <= 0) {
    return {
      runtime: 'unknown',
      confidence: 0,
      reasons: ['no known runtime markers'],
      entrypoint: null,
      installCommand: null,
      runCommand: null,
      devCommand: null,
      testCommand: null,
    };
  }
  return results[0];
}

export function getAdapter(runtime: RuntimeKind): RuntimeAdapter | null {
  switch (runtime) {
    case 'node':
      return new NodeRuntimeAdapter();
    case 'python':
      return new PythonRuntimeAdapter();
    case 'php':
      return new PhpRuntimeAdapter();
    default:
      return null;
  }
}