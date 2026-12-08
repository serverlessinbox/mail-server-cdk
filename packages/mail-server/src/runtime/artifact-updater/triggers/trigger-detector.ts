import type { CloudFormationCustomResourceEvent, Context } from 'aws-lambda';

import { isCfnTriggerEvent, readRunId }                    from '../updater-event';

import type { CfnTrigger }                                 from './cfn-trigger';
import type { ScheduledTrigger }                           from './scheduled-trigger';
import type { UpdaterTrigger }                             from './updater-trigger';

/** What the detector builds the trigger of an event with: one builder per trigger. */
export interface TriggerBuilder {
  cfnTrigger(event: CloudFormationCustomResourceEvent, context: Context): CfnTrigger;
  scheduledTrigger(runId: string | undefined): ScheduledTrigger;
}

/**
 * Tells which trigger an event belongs to and has it built. A CloudFormation request is recognised by its shape;
 * every other event, which the updater does not read, is the scheduled run or the start from the Updates service.
 */
export class TriggerDetector {
  private readonly builder: TriggerBuilder;

  constructor(builder: TriggerBuilder) {
    this.builder = builder;
  }

  public detect(event: unknown, context: Context): UpdaterTrigger<void> {
    // Every invocation states which trigger fired; this line is part of no outcome-dependent trace, so it bypasses the buffer.
    if (isCfnTriggerEvent(event)) {
      console.info('artifact-updater dispatch', { mode: 'cfn-custom-resource' });
      return this.builder.cfnTrigger(event, context);
    }

    const runId = readRunId(event);
    console.info('artifact-updater dispatch', { mode: 'eventbridge-or-self-invoke', runId });
    return this.builder.scheduledTrigger(runId);
  }
}
