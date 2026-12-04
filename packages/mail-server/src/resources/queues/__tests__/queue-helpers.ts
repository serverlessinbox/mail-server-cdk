import { BaseQueue }                            from '@serverlessinbox/mail-server-cdk-shared';
import { App, BootstraplessSynthesizer, Stack } from 'aws-cdk-lib';

import { defaultCfnResource }                   from '../../../utils/cfn-resource';

/** A stack in a fixed account and region, so the queue tests do not depend on the caller's environment. */
export function createStack(): Stack {
  return new Stack(new App(), 'TestStack', {
    env:         { account: '123456789012', region: 'us-west-2' },
    synthesizer: new BootstraplessSynthesizer(),
  });
}

/**
 * The logical ID a plain base queue gets at the top of a stack under `id`. A dead-letter queue created at the same
 * path must keep it, or CloudFormation replaces the live queue.
 */
export function plainQueueLogicalId(id: string): string {
  const stack = createStack();
  new BaseQueue(stack, id, { encryption: { kind: 'aws-managed' } });

  return stack.getLogicalId(defaultCfnResource(stack.node.findChild(id)));
}
