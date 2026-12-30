import { useCallback, useEffect, useState } from 'react';
import type { Project } from '@/types/models';
import { projectService } from '@/services';

export interface ProjectsState {
  status: 'loading' | 'ready' | 'error';
  projects: Project[];
  error: string | null;
  reload: () => Promise<void>;
}

/** Load the projects the signed-in user can access. Row Level Security filters the rows. */
export function useProjects(): ProjectsState {
  const [status, setStatus] = useState<'loading' | 'ready' | 'error'>('loading');
  const [projects, setProjects] = useState<Project[]>([]);
  const [error, setError] = useState<string | null>(null);

  const reload = useCallback(async () => {
    setStatus('loading');
    setError(null);
    const result = await projectService.list();
    if (result.ok) {
      setProjects(result.data);
      setStatus('ready');
    } else {
      setProjects([]);
      setError(result.error.message);
      setStatus('error');
    }
  }, []);

  useEffect(() => {
    void reload();
  }, [reload]);

  return { status, projects, error, reload };
}
