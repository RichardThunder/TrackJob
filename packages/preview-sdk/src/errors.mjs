export class PreviewSdkError extends Error {
  constructor(message, code, details = {}) {
    super(message);
    this.name = new.target.name;
    this.code = code;
    this.details = details;
  }
}

export class BrowserControlInterrupted extends PreviewSdkError {
  constructor({
    message = "Browser control changed. Refresh the snapshot before trying again.",
    reason = "interrupted",
  } = {}) {
    super(message, "CONTROL_INTERRUPTED", { reason });
    this.reason = reason;
  }
}
export class BrowserSessionPausedError extends PreviewSdkError {
  constructor(message = "Browser session is paused awaiting human resume") {
    super(message, "SESSION_PAUSED");
  }
}
export class BrowserSessionNotFoundError extends PreviewSdkError {
  constructor(id) {
    super("Browser session not found", "SESSION_NOT_FOUND", { id });
  }
}
export class BrowserPolicyError extends PreviewSdkError {
  constructor(message, details) {
    super(message, "POLICY_VIOLATION", details);
  }
}
export class BrowserActionError extends PreviewSdkError {
  constructor(message, code = "ACTION_FAILED", details) {
    super(message, code, details);
  }
}
export class BrowserInvalidInputError extends PreviewSdkError {
  constructor(message) {
    super(message, "INVALID_INPUT");
  }
}
