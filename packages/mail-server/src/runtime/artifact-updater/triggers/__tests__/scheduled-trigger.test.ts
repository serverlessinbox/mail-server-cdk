/// <reference types="jest" />

/**
 * Pins the scheduled trigger's own part: the caller of a scheduled run or self-invoke sees every failure, so a
 * cycle that cannot be built because the configuration failed to load is thrown without running anything, and
 * `answerFailure` throws what it is given. That a built cycle is run is the pass-through of the trigger and is
 * not pinned here. The update cycle is faked because it reads and writes AWS.
 */

import { BAD_CONFIG_ERROR, badConfigCycle, newUpdateCycle } from '../../__tests__/updater-helpers';
import { UpdateCycle }                                      from '../../update-cycle';
import { ScheduledTrigger }                                 from '../scheduled-trigger';

jest.mock('../../update-cycle');

describe('ScheduledTrigger', () => {
  const cycleRuns = () => jest.mocked(UpdateCycle.prototype.run);

  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('throws the configuration error, and runs nothing, when the cycle cannot be built', async () => {
    await expect(new ScheduledTrigger(badConfigCycle, undefined).handle()).rejects.toThrow(BAD_CONFIG_ERROR);

    expect(cycleRuns()).not.toHaveBeenCalled();
  });

  it('hands its run id to the cycle it runs', async () => {
    const runId = '0b7f3c2e-9a41-4d8e-8f6b-2c5a1e9d7b30';

    await new ScheduledTrigger(newUpdateCycle, runId).handle();

    expect(cycleRuns()).toHaveBeenCalledWith(runId);
  });

  it('answers a failure by throwing it unchanged', () => {
    const failure = new Error('boom');

    expect(() => new ScheduledTrigger(newUpdateCycle, undefined).answerFailure(failure)).toThrow(failure);
  });
});
