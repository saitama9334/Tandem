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

/** The repository has no commits yet, so branch operations are unavailable. */
export class RepositoryEmptyError extends GitError {
  constructor(message = 'This repository has no commits yet.') {
    super(message, 'empty_repository');
    this.name = 'RepositoryEmptyError';
  }
}

/** The requested branch does not exist. */
export class BranchNotFoundError extends GitError {
  constructor(message = 'Branch not found') {
    super(message, 'branch_not_found');
    this.name = 'BranchNotFoundError';
  }
}

/** A branch with the same name, or a conflicting name prefix, already exists. */
export class BranchExistsError extends GitError {
  constructor(message = 'A branch with this name already exists') {
    super(message, 'branch_exists');
    this.name = 'BranchExistsError';
  }
}

/** The branch is protected from this operation (default or current branch). */
export class BranchProtectedError extends GitError {
  constructor(message: string, code = 'branch_protected') {
    super(message, code);
    this.name = 'BranchProtectedError';
  }
}

/** One path where a branch switch would overwrite uncommitted workspace changes. */
export interface BranchSwitchConflict {
  readonly path: string;
  readonly reason: string;
}

/** Switching branches would overwrite or lose local workspace changes. */
export class BranchSwitchConflictError extends GitError {
  constructor(
    message: string,
    readonly conflicts: BranchSwitchConflict[],
  ) {
    super(message, 'switch_conflict');
    this.name = 'BranchSwitchConflictError';
  }
}

/** A Git branch operation failed safely. */
export class BranchOperationError extends GitError {
  constructor(message: string) {
    super(message, 'branch_operation_failed');
    this.name = 'BranchOperationError';
  }
}

/** Workspace synchronization failed and was rolled back. */
export class WorkspaceSyncError extends GitError {
  constructor(message: string, code = 'sync_failed') {
    super(message, code);
    this.name = 'WorkspaceSyncError';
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
