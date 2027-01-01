import { useEffect, useState } from 'react';
import { Play, Square, Terminal as TerminalIcon, Eye } from 'lucide-react';
import type { Project } from '@/types/models';
import { executionService } from '@/services/execution/executionService';
import { Alert, Badge, Button } from '@/components/ui';

interface Props { project: Project; files: Array<{ path: string; content: string }>; }

export function ExecutionPanel({ project, files }: Props) {
  const canEdit = project.role !== 'viewer';
  const [runtime, setRuntime] = useState<string>('detecting');
  const [execId, setExecId] = useState<string | null>(null);
  const [status, setStatus] = useState<string>('idle');
  const [logs, setLogs] = useState<string>('');
  const [previewUrl] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    (async () => {
      const r = await executionService.detect(project.id, files);
      if (!active) return;
      if (r.ok) {
        const det = (r.data as { detection?: { runtime?: string } }).detection;
        setRuntime(det?.runtime ?? 'unknown');
      } else {
        setRuntime('unknown');
      }
    })();
    return () => { active = false; };
  }, [project.id, files]);

  async function handleRun() {
    if (!canEdit || busy) return;
    setBusy(true); setError(null); setLogs('');
    const created = await executionService.createSession(project.id, runtime === 'unknown' ? 'node' : runtime);
    if (!created.ok) { setError(created.error.message); setBusy(false); return; }
    const sid = (created.data as { session: { id: string } }).session.id;
    setExecId(sid);
    const runRes = await executionService.run(sid, runtime === 'python' ? ['python', 'main.py'] : runtime === 'php' ? ['php', '-S', '127.0.0.1:8000'] : ['npm', 'run', 'dev'], '.');
    setBusy(false);
    if (!runRes.ok) { setError(runRes.error.message); return; }
    const s = (runRes.data as { session: { status: string; logs: string } }).session;
    setStatus(s.status); setLogs(s.logs);
  }

  async function handleStop() {
    if (!execId) return;
    await executionService.stop(execId);
    setStatus('stopped');
  }

  return (
    <div className="prj-form">
      <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
        <Badge tone="outline">Runtime: {runtime}</Badge>
        <Badge tone="outline">Status: {status}</Badge>
        {canEdit ? (
          <>
            <Button size="sm" iconLeft={<Play size={13} />} loading={busy} onClick={() => void handleRun()} disabled={busy || status === 'running'}>
              Run
            </Button>
            <Button size="sm" variant="secondary" iconLeft={<Square size={13} />} onClick={() => void handleStop()} disabled={!execId || status !== 'running'}>
              Stop
            </Button>
          </>
        ) : (
          <span>Read-only: running is disabled.</span>
        )}
      </div>
      {error && <Alert tone="danger" title="Execution failed">{error}</Alert>}
      <div>
        <h3 style={{ display: 'flex', alignItems: 'center', gap: 6 }}><TerminalIcon size={14} /> Output</h3>
        <pre className="mono" style={{ maxHeight: 240, overflow: 'auto', background: 'var(--surface-2, #111)', padding: 8, borderRadius: 8, fontSize: 12 }}>
          {logs || 'No output yet.'}
        </pre>
      </div>
      {previewUrl && (
        <div>
          <h3 style={{ display: 'flex', alignItems: 'center', gap: 6 }}><Eye size={14} /> Preview</h3>
          <iframe src={previewUrl} title="preview" style={{ width: '100%', height: 360, border: '1px solid #333', borderRadius: 8 }} />
        </div>
      )}
      {!executionService.isAvailable() && (
        <Alert tone="info" title="Execution server not configured">
          Set VITE_COLLABORATION_URL to enable execution.
        </Alert>
      )}
    </div>
  );
}