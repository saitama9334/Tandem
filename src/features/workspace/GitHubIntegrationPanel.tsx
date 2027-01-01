import { useEffect, useState } from 'react';
import type { GitHubAccountStatus, GitHubPullRequestSummary, GitHubRepositorySummary } from '@/types/models';
import { repositoryService } from '@/services';
import { Alert, Button, Input, Skeleton } from '@/components/ui';

interface Props {
  projectId: string;
  canManage: boolean;
}

export function GitHubIntegrationPanel({ projectId, canManage }: Props) {
  const [account, setAccount] = useState<GitHubAccountStatus | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [repos, setRepos] = useState<GitHubRepositorySummary[]>([]);
  const [selectedRepo, setSelectedRepo] = useState<GitHubRepositorySummary | null>(null);
  const [prs, setPrs] = useState<GitHubPullRequestSummary[]>([]);
  const [prTitle, setPrTitle] = useState('');
  const [prBody, setPrBody] = useState('');
  const [prHead, setPrHead] = useState('');
  const [prBase, setPrBase] = useState('');
  const [creating, setCreating] = useState(false);
  const [createError, setCreateError] = useState<string | null>(null);
  const [createSuccess, setCreateSuccess] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    setLoading(true);
    repositoryService.getGitHubAccountStatus().then((res) => {
      if (!active) return;
      setLoading(false);
      if (res.ok) setAccount(res.data);
      else setError(res.error.message);
    });
    return () => { active = false; };
  }, []);

  async function connectAccount() {
    setError(null);
    const res = await repositoryService.startGitHubOAuth();
    if (!res.ok) { setError(res.error.message); return; }
    window.location.href = res.data.authorizationUrl;
  }

  async function disconnectAccount() {
    const res = await repositoryService.disconnectGitHub();
    if (res.ok) setAccount({ connected: false });
    else setError(res.error.message);
  }

  async function loadRepos() {
    setError(null);
    const res = await repositoryService.listGitHubRepositories();
    if (res.ok) setRepos(res.data);
    else setError(res.error.message);
  }

  async function selectRepo(repo: GitHubRepositorySummary) {
    setSelectedRepo(repo);
    setPrBase(repo.defaultBranch);
    const res = await repositoryService.listGitHubPullRequests(repo.owner, repo.name, 'open');
    if (res.ok) setPrs(res.data);
  }

  async function connectRepoToProject() {
    if (!selectedRepo) return;
    setError(null);
    const res = await repositoryService.connectGitHubRepositoryToProject({
      projectId,
      owner: selectedRepo.owner,
      repo: selectedRepo.name,
    });
    if (res.ok) setError(null);
    else setError(res.error.message);
  }

  async function createPr() {
    if (!selectedRepo) return;
    setCreating(true);
    setCreateError(null);
    setCreateSuccess(null);
    const res = await repositoryService.createGitHubPullRequest({
      projectId,
      owner: selectedRepo.owner,
      repo: selectedRepo.name,
      title: prTitle,
      body: prBody,
      head: prHead,
      base: prBase,
    });
    setCreating(false);
    if (!res.ok) { setCreateError(res.error.message); return; }
    setCreateSuccess(`Created pull request #${res.data.number}`);
    setPrTitle(''); setPrBody(''); setPrHead('');
    const list = await repositoryService.listGitHubPullRequests(selectedRepo.owner, selectedRepo.name, 'open');
    if (list.ok) setPrs(list.data);
  }

  if (loading) return <Skeleton height={80} radius={10} />;

  if (!account?.connected) {
    return (
      <div className="prj-form">
        {error && <Alert tone="danger" title="GitHub">{error}</Alert>}
        <Alert tone="info" title="GitHub account">
          Connect a GitHub account to browse repositories and pull requests.
        </Alert>
        <Button onClick={() => void connectAccount()}>Connect GitHub account</Button>
      </div>
    );
  }

  return (
    <div className="prj-form">
      <Alert tone="info" title="GitHub account connected">
        <div className="prj-form" style={{ gap: 4 }}>
          <span>{account.login}</span>
          <Button size="sm" variant="secondary" onClick={() => void disconnectAccount()}>Disconnect</Button>
        </div>
      </Alert>
      {error && <Alert tone="danger" title="GitHub">{error}</Alert>}
      <div>
        <Button size="sm" variant="secondary" onClick={() => void loadRepos()}>Load repositories</Button>
      </div>
      {repos.length > 0 && (
        <div className="prj-form">
          <label className="ui-field__label">Repository</label>
          <select
            className="ui-input"
            value={selectedRepo?.fullName ?? ''}
            onChange={(e) => {
              const r = repos.find((x) => x.fullName === e.target.value);
              if (r) void selectRepo(r);
            }}
          >
            <option value="">Select a repository</option>
            {repos.map((r) => (
              <option key={r.id} value={r.fullName}>{r.fullName}</option>
            ))}
          </select>
        </div>
      )}
      {selectedRepo && (
        <>
          <Alert tone="info" title={selectedRepo.fullName}>
            Default branch: {selectedRepo.defaultBranch}
          </Alert>
          {canManage && (
            <Button size="sm" variant="secondary" onClick={() => void connectRepoToProject()}>
              Connect to this project
            </Button>
          )}
          <div className="prj-form">
            <h4>Pull requests</h4>
            {prs.length === 0 && <span>No open pull requests.</span>}
            {prs.map((pr) => (
              <Alert key={pr.number} tone="info" title={`#${pr.number} ${pr.title}`}>
                {pr.head} → {pr.base} · {pr.state}
              </Alert>
            ))}
          </div>
          <div className="prj-form">
            <h4>Create pull request</h4>
            {createError && <Alert tone="danger" title="Pull request">{createError}</Alert>}
            {createSuccess && <Alert tone="info" title="Pull request">{createSuccess}</Alert>}
            <Input label="Title" value={prTitle} onChange={(e) => setPrTitle(e.target.value)} />
            <Input label="Description" value={prBody} onChange={(e) => setPrBody(e.target.value)} />
            <Input label="Source branch" value={prHead} onChange={(e) => setPrHead(e.target.value)} />
            <Input label="Target branch" value={prBase} onChange={(e) => setPrBase(e.target.value)} />
            <Button loading={creating} onClick={() => void createPr()} disabled={!prTitle.trim() || !prHead.trim() || !prBase.trim()}>
              Create pull request
            </Button>
          </div>
        </>
      )}
    </div>
  );
}
