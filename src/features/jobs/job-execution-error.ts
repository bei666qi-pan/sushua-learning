const executionErrorBrand=Symbol.for('sushua.job.execution-error');
export class JobExecutionError extends Error {
  readonly code: string;
  readonly retryable: boolean;
  readonly retryAfterMs: number;

  // Worker ESM imports and handler CommonJS imports may load separate class
  // constructors. An immutable brand keeps the execution policy recognizable.
  static [Symbol.hasInstance](value:unknown):boolean {
    if(!(value instanceof Error)||Object.getOwnPropertyDescriptor(value,executionErrorBrand)?.value!==true)return false;
    const error=value as Error & {code?:unknown;retryable?:unknown;retryAfterMs?:unknown};
    return typeof error.code==='string'&&/^[a-z][a-z0-9_.-]{0,119}$/.test(error.code)
      &&typeof error.retryable==='boolean'&&typeof error.retryAfterMs==='number'
      &&Number.isInteger(error.retryAfterMs)&&error.retryAfterMs>=1&&error.retryAfterMs<=3_600_000;
  }

  constructor(code: string, input: { retryable: boolean; retryAfterMs?: number }) {
    if (!/^[a-z][a-z0-9_.-]{0,119}$/.test(code)) throw new Error("invalid_job_execution_error_code");
    const retryAfterMs = input.retryAfterMs ?? 1_000;
    if (!Number.isInteger(retryAfterMs) || retryAfterMs < 1 || retryAfterMs > 3_600_000) {
      throw new Error("invalid_job_retry_delay");
    }
    super(code);
    this.name = "JobExecutionError";
    this.code = code;
    this.retryable = input.retryable;
    this.retryAfterMs = retryAfterMs;
    Object.defineProperty(this,executionErrorBrand,{value:true});
  }
}
