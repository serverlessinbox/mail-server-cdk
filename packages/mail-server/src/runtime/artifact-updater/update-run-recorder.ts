import { PutParameterCommand, type SSMClient } from '@aws-sdk/client-ssm';
import { CaughtError, type LoggerBuffer }      from '@serverlessinbox/mail-server-cdk-shared/lambda-runtime';

/** The resource-update counts of one update cycle; a type alias so it is accepted as log data. */
export type UpdateRunCounts = {
  readonly attempted: number;
  readonly failed:    number;
};

/** The identity of one update run: the canonical UUID that names it and the ISO 8601 time it started. */
export type UpdateRunIdentity = {
  readonly runId:     string;
  readonly startedAt: string;
};

/** The record written to the last-run parameter after each update cycle; `error` is present only for a failed cycle. */
interface UpdateRunRecord {
  readonly runId:      string;
  readonly startedAt:  string;
  readonly finishedAt: string;
  readonly outcome:    'succeeded' | 'failed';
  readonly attempted:  number;
  readonly failed:     number;
  readonly error?:     string;
}

/** The most characters of a failure message the record keeps. */
const MAX_ERROR_LENGTH = 256;

/**
 * Writes the outcome of each update cycle to the last-run parameter, so the stack update Lambda can report it.
 * A write that fails is logged and swallowed: the record is status, and a cycle's result does not depend on it.
 */
export class UpdateRunRecorder {
  private readonly ssm: SSMClient;
  private readonly parameterName: string;
  private readonly logger: LoggerBuffer;

  constructor(ssm: SSMClient, parameterName: string, logger: LoggerBuffer) {
    this.ssm           = ssm;
    this.parameterName = parameterName;
    this.logger        = logger;
  }

  /** Records a cycle that finished without throwing. */
  public async recordSucceeded(counts: UpdateRunCounts, identity: UpdateRunIdentity): Promise<void> {
    await this.write({
      runId:      identity.runId,
      startedAt:  identity.startedAt,
      finishedAt: new Date().toISOString(),
      outcome:    'succeeded',
      attempted:  counts.attempted,
      failed:     counts.failed,
    });
  }

  /** Records a cycle that threw, with the first characters of the failure message. */
  public async recordFailed(thrown: unknown, counts: UpdateRunCounts, identity: UpdateRunIdentity): Promise<void> {
    await this.write({
      runId:      identity.runId,
      startedAt:  identity.startedAt,
      finishedAt: new Date().toISOString(),
      outcome:    'failed',
      attempted:  counts.attempted,
      failed:     counts.failed,
      error:      CaughtError.readableMessage(thrown).slice(0, MAX_ERROR_LENGTH),
    });
  }

  private async write(record: UpdateRunRecord): Promise<void> {
    try {
      await this.ssm.send(new PutParameterCommand({
        Name:      this.parameterName,
        Type:      'String',
        Overwrite: true,
        Value:     JSON.stringify(record),
      }));
    } catch (thrown) {
      this.logger.warn('could not record the update run', { error: CaughtError.readableMessage(thrown) });
    }
  }
}
