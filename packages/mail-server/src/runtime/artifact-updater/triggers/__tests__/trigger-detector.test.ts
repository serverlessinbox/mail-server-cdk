/// <reference types="jest" />

/**
 * Pins how events are routed to triggers: a CloudFormation request to the CFN trigger, anything else to the
 * scheduled trigger; and that each detection logs which trigger fired, outside the buffered logger. A misrouted
 * event would run the wrong work for the invoker. The builder is faked, so what the detector returns is exactly
 * what it asked the builder for.
 */

import { ParentStackStatus }                                                    from '@serverlessinbox/mail-server-cdk-shared/lambda-runtime';

import {
  badConfigCycle,
  deployEndTriggerEvent,
  fakeCloudFormationClient,
  fakeLambdaContext,
}                                                                               from '../../__tests__/updater-helpers';
import { CfnTrigger }                                                           from '../cfn-trigger';
import { ScheduledTrigger }                                                     from '../scheduled-trigger';
import { TriggerDetector, type TriggerBuilder }                                 from '../trigger-detector';

describe('TriggerDetector', () => {
  const context          = fakeLambdaContext();
  const cfnEvent         = deployEndTriggerEvent('Create');
  const cfnTrigger       = new CfnTrigger(cfnEvent, context, badConfigCycle, new ParentStackStatus(fakeCloudFormationClient()), undefined, 'artifact-updater');
  const scheduledTrigger = new ScheduledTrigger(badConfigCycle, undefined);

  const builder: jest.Mocked<TriggerBuilder> = {
    cfnTrigger:       jest.fn().mockReturnValue(cfnTrigger),
    scheduledTrigger: jest.fn().mockReturnValue(scheduledTrigger),
  };
  const detector = new TriggerDetector(builder);

  beforeEach(() => {
    jest.clearAllMocks();
    jest.spyOn(console, 'info').mockImplementation(() => undefined);
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('has the CFN trigger built for a CloudFormation request, and logs it', () => {
    const trigger = detector.detect(cfnEvent, context);

    expect(trigger).toBe(cfnTrigger);
    expect(builder.cfnTrigger).toHaveBeenCalledWith(cfnEvent, context);
    expect(console.info).toHaveBeenCalledWith('artifact-updater dispatch', { mode: 'cfn-custom-resource' });
  });

  it('has the scheduled trigger built for any other event, and logs it', () => {
    const trigger = detector.detect({}, context);

    expect(trigger).toBe(scheduledTrigger);
    expect(builder.cfnTrigger).not.toHaveBeenCalled();
    expect(builder.scheduledTrigger).toHaveBeenCalledWith(undefined);
    expect(console.info).toHaveBeenCalledWith('artifact-updater dispatch', { mode: 'eventbridge-or-self-invoke', runId: undefined });
  });

  it('builds the scheduled trigger with the run id of a scheduled event carrying a canonical one', () => {
    const runId = '0b7f3c2e-9a41-4d8e-8f6b-2c5a1e9d7b30';

    detector.detect({ runId }, context);

    expect(builder.scheduledTrigger).toHaveBeenCalledWith(runId);
  });

  it('builds the scheduled trigger with no run id when the event carries a malformed one', () => {
    detector.detect({ runId: '0B7F3C2E-9A41-4D8E-8F6B-2C5A1E9D7B30' }, context);

    expect(builder.scheduledTrigger).toHaveBeenCalledWith(undefined);
  });
});
