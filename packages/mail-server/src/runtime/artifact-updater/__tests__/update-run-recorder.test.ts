/// <reference types="jest" />

/**
 * Pins what the updater writes to the last-run parameter after a cycle: the outcome, the counts, the time, and a
 * failure message kept to 256 characters. A write that fails must not fail the cycle, so the rejection path is
 * pinned too; loosening it would let a status write break a cycle whose updates all worked.
 */

import { PutParameterCommand, SSMClient }     from '@aws-sdk/client-ssm';
import { LoggerBuffer }                       from '@serverlessinbox/mail-server-cdk-shared/lambda-runtime';
import { mockClient }                         from 'aws-sdk-client-mock';

import { UpdateRunRecorder }                  from '../update-run-recorder';

import { parseRecordedRun, type RecordedRun } from './updater-helpers';

const PARAMETER_NAME = 'artifact-updater-last-run';
const IDENTITY       = { runId: '0b7f3c2e-9a41-4d8e-8f6b-2c5a1e9d7b30', startedAt: '2026-12-08T10:00:00.000Z' };

describe('UpdateRunRecorder', () => {
  const ssmMock = mockClient(SSMClient);

  beforeEach(() => {
    ssmMock.reset();
    ssmMock.on(PutParameterCommand).resolves({});
    jest.spyOn(console, 'warn').mockImplementation(() => undefined);
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  function recorder(): UpdateRunRecorder {
    return new UpdateRunRecorder(new SSMClient({ region: 'us-east-1' }), PARAMETER_NAME, new LoggerBuffer(undefined, 'debug'));
  }

  /** The value of the one parameter write the recorder made. */
  function writtenRecord(): RecordedRun {
    const calls = ssmMock.commandCalls(PutParameterCommand);
    expect(calls).toHaveLength(1);
    return parseRecordedRun(calls[0].args[0].input.Value);
  }

  it('overwrites the last-run parameter with a string value', async () => {
    await recorder().recordSucceeded({ attempted: 0, failed: 0 }, IDENTITY);

    expect(ssmMock.commandCalls(PutParameterCommand)[0].args[0].input).toMatchObject({
      Name:      PARAMETER_NAME,
      Type:      'String',
      Overwrite: true,
    });
  });

  it('writes a succeeded record with the counts and an ISO 8601 finish time', async () => {
    await recorder().recordSucceeded({ attempted: 3, failed: 1 }, IDENTITY);

    const record = writtenRecord();
    expect(record).toMatchObject({ outcome: 'succeeded', attempted: 3, failed: 1 });
    expect(new Date(record.finishedAt).toISOString()).toBe(record.finishedAt);
    expect(record).not.toHaveProperty('error');
  });

  it('writes the run id and start time of the run into the one record', async () => {
    await recorder().recordSucceeded({ attempted: 0, failed: 0 }, IDENTITY);

    expect(writtenRecord()).toMatchObject({ runId: IDENTITY.runId, startedAt: IDENTITY.startedAt });
  });

  it('writes a failed record with the failure message, the run id and start time', async () => {
    await recorder().recordFailed(new Error('ThrottlingException'), { attempted: 2, failed: 2 }, IDENTITY);

    expect(writtenRecord()).toMatchObject({
      outcome: 'failed', attempted: 2, failed: 2, error: 'ThrottlingException', runId: IDENTITY.runId, startedAt: IDENTITY.startedAt,
    });
  });

  it('keeps only the first 256 characters of a failure message', async () => {
    const longMessage = 'x'.repeat(300);

    await recorder().recordFailed(new Error(longMessage), { attempted: 0, failed: 0 }, IDENTITY);

    expect(writtenRecord().error).toBe('x'.repeat(256));
  });

  it('does not throw when the write is rejected, and logs a warning', async () => {
    ssmMock.on(PutParameterCommand).rejects(new Error('AccessDeniedException'));

    await expect(recorder().recordSucceeded({ attempted: 0, failed: 0 }, IDENTITY)).resolves.toBeUndefined();

    expect(console.warn).toHaveBeenCalledWith('could not record the update run', { error: 'AccessDeniedException' });
  });
});
