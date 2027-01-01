import { useEffect, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { repositoryService } from '@/services';

export function GitHubOAuthCallbackPage() {
  const [searchParams] = useSearchParams();
  const navigate = useNavigate();
  const [status, setStatus] = useState<'working' | 'error'>('working');
  const [message, setMessage] = useState('Connecting your GitHub account...');

  useEffect(() => {
    const code = searchParams.get('code');
    const state = searchParams.get('state');
    if (!code || !state) {
      setStatus('error');
      setMessage('Missing GitHub authorization code or state.');
      return;
    }
    repositoryService.completeGitHubOAuth(code, state).then((res) => {
      if (res.ok) {
        navigate('/projects', { replace: true });
      } else {
        setStatus('error');
        setMessage(res.error.message);
      }
    });
  }, [searchParams, navigate]);

  return (
    <div className="auth__page">
      <div className="auth__card">
        <h1 className="auth__title">GitHub</h1>
        <p className="auth__subtitle">{message}</p>
        {status === 'error' && (
          <button className="ui-button ui-button--primary" onClick={() => navigate('/projects', { replace: true })}>
            Back to projects
          </button>
        )}
      </div>
    </div>
  );
}
