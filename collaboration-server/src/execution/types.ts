export type RuntimeKind = 'node' | 'python' | 'php' | 'unknown';

export type ExecutionStatus =
  | 'idle'
  | 'detecting'
  | 'installing'
  | 'running'
  | 'ready'
  | 'failed'
  | 'stopped'
  | 'timed_out';

export interface ExecutionLimits {
  timeoutMs: number;
  maxLogBytes: number;
  maxMemoryBytes?: number;
  maxCpuPercent?: number;
  maxProcesses?: number;
  maxDiskBytes?: number;
}

export interface ExecutionRequest {
  projectId: string;
  userId: string;
  accessToken: string;
  kind: 'run' | 'test' | 'build' | 'dev-server';
  command?: string[];
  env?: Record<string, string>;
  cwd?: string;
}

export interface ExecutionSession {
  id: string;
  projectId: string;
  userId: string;
  runtime: RuntimeKind;
  status: ExecutionStatus;
  createdAt: number;
  startedAt: number | null;
  finishedAt: number | null;
  exitCode: number | null;
  error: string | null;
  logs: string;
  pid: number | null;
  previewUrl: string | null;
  previewPort: number | null;
}

export interface RuntimeDetection {
  runtime: RuntimeKind;
  confidence: number;
  reasons: string[];
  entrypoint: string | null;
  installCommand: string[] | null;
  runCommand: string[] | null;
  devCommand: string[] | null;
  testCommand: string[] | null;
}

export interface SandboxExecutionOptions {
  cwd: string;
  env: Record<string, string>;
  timeoutMs: number;
  maxLogBytes: number;
  onStdout?: (chunk: string) => void;
  onStderr?: (chunk: string) => void;
}

export interface SandboxExecutionResult {
  exitCode: number | null;
  signal: string | null;
  timedOut: boolean;
  stdout: string;
  stderr: string;
}

export interface SandboxProvider {
  readonly name: string;
  readonly isolated: boolean;
  isAvailable(): boolean;
  execute(command: string[], options: SandboxExecutionOptions): Promise<SandboxExecutionResult>;
  spawnInteractive(
    command: string[],
    options: SandboxExecutionOptions,
  ): Promise<{ pid: number; write: (data: string) => void; kill: () => void } | null>;
  cleanup(): Promise<void>;
}

export interface RuntimeAdapter {
  readonly runtime: RuntimeKind;
  detect(files: Array<{ path: string; content: string }>): RuntimeDetection;
  getInstallCommand(detection: RuntimeDetection): string[] | null;
  getRunCommand(detection: RuntimeDetection): string[] | null;
  getDevCommand(detection: RuntimeDetection): string[] | null;
  getTestCommand(detection: RuntimeDetection): string[] | null;
  isReady(output: string): boolean;
}

export interface TerminalSession {
  id: string;
  projectId: string;
  userId: string;
  createdAt: number;
  status: 'open' | 'closed';
  output: string;
  pid: number | null;
}

export interface PreviewSession {
  id: string;
  executionSessionId: string;
  projectId: string;
  port: number;
  url: string;
  status: 'starting' | 'ready' | 'failed' | 'stopped';
  startedAt: number;
  error: string | null;
}