/**
 * Error types for the Tandem Git foundation.
 *
 * Each error carries a stable machine-readable `code` so HTTP handlers in later
 * phases can map failures to responses without parsing messages.
 */
export class GitError extends Error {
  constructor(
    message: string,
    readonly code: string,
  ) {
    super(message);
    this.name = 'GitError';
  }
}

/** Caller supplied an invalid project id, name, branch, remote or URL. */
export class GitInputError extends GitError {
  constructor(message: string) {
    super(message, 'invalid_input');
    this.name = 'GitInputError';
  }
}

/** The verified user is not allowed to perform this repository action. */
export class GitAuthorizationError extends GitError {
  constructor(message: string) {
    super(message, 'forbidden');
    this.name = 'GitAuthorizationError';
  }
}

/** No repository exists for the project. */
export class RepositoryNotFoundError extends GitError {
  constructor(message = 'Repository not found') {
    super(message, 'not_found');
    this.name = 'RepositoryNotFoundError';
  }
}

/** A repository already exists for the project. */
export class RepositoryExistsError extends GitError {
  constructor(message = 'A repository already exists for this project') {
    super(message, 'exists');
    this.name = 'RepositoryExistsError';
  }
}

/** Stored repository data is missing, corrupt or not a Git repository. */
export class InvalidRepositoryError extends GitError {
  constructor(message: string) {
    super(message, 'invalid_repository');
    this.name = 'InvalidRepositoryError';
  }
}

/** The repository conflicts with existing project content. */
export class RepositoryConflictError extends GitError {
  constructor(
    message: string,
    readonly conflicts: string[],
  ) {
    super(message, 'conflict');
    this.name = 'RepositoryConflictError';
  }
}

/** The import process failed safely and was cleaned up. */
export class RepositoryImportError extends GitError {
  constructor(message: string) {
    super(message, 'import_failed');
    this.name = 'RepositoryImportError';
  }
}

/** A Git command failed. Arguments are never passed through a shell. */
export class GitCommandError extends GitError {
  constructor(
    message: string,
    readonly exitCode: number | null,
    readonly stderr: string,
  ) {
    super(message, 'git_command_failed');
    this.name = 'GitCommandError';
  }
}
