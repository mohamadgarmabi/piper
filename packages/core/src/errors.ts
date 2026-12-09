/** Exit codes shared by the CLI and executors. */
export const ExitCode = {
  Ok: 0,
  Error: 1,
  Usage: 2,
  PolicyViolation: 3,
  IntegrityFailure: 4,
  ResolutionFailure: 5,
  ConfigInvalid: 6,
} as const;

export type ExitCodeValue = (typeof ExitCode)[keyof typeof ExitCode];

export class PiperError extends Error {
  constructor(
    message: string,
    readonly code: ExitCodeValue = ExitCode.Error,
    /** Optional hint telling the user what to do next. */
    readonly hint?: string,
  ) {
    super(message);
    this.name = new.target.name;
  }
}

export class ConfigError extends PiperError {
  constructor(readonly issues: string[]) {
    super(`Invalid piper.json:\n${issues.map((i) => `  - ${i}`).join('\n')}`, ExitCode.ConfigInvalid);
  }
}

export class ResolutionError extends PiperError {
  constructor(message: string, hint?: string) {
    super(message, ExitCode.ResolutionFailure, hint);
  }
}

export class IntegrityError extends PiperError {
  constructor(message: string) {
    super(message, ExitCode.IntegrityFailure, 'The store may have been modified by hand. Re-release the package or restore .piper/store from version control.');
  }
}

export class PolicyError extends PiperError {
  constructor(message: string, hint?: string) {
    super(message, ExitCode.PolicyViolation, hint);
  }
}
