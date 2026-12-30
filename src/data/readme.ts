import type { ProjectFile } from '@/types/models';

/**
 * Starter README content used when a project row is created in PostgreSQL
 * (the database trigger inserts the first file). Kept for reference and
 * as an editor default.
 */
export function createReadmeFile(projectId: string, name: string, description: string): ProjectFile {
  const now = new Date().toISOString();
  return {
    id: `${projectId}-readme`,
    path: 'README.md',
    language: 'Markdown',
    content: `# ${name}\n\n${description || 'A new project.'}\n\nThis project lives in PostgreSQL. Edit files, create folders and save changes in the workspace.\n`,
    revision: 1,
    updatedAt: now,
  };
}
