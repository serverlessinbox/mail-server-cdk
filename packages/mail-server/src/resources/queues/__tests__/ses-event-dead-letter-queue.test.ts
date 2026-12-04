/**
 * SesEventDeadLetterQueue: the queue that keeps the SES events the processor fails. These tests pin its
 * retention and the actions its grantSend renders for a producer, for each encryption choice. A break here
 * either drops failed bounce or complaint events early, or grants a producer more than it sends with.
 */

import { actionsOf, statementsForResource, statementsForRole } from '@serverlessinbox/mail-server-cdk-shared/cdk-test-support';
import type { PolicyStatementJson }                            from '@serverlessinbox/mail-server-cdk-shared/cdk-test-support';
import type { QueueEncryptionChoice }                          from '@serverlessinbox/mail-server-cdk-shared';
import { Template }                                            from 'aws-cdk-lib/assertions';
import { CfnRole, Role, ServicePrincipal }                     from 'aws-cdk-lib/aws-iam';
import * as kms                                                from 'aws-cdk-lib/aws-kms';
import * as cdk                                                from 'aws-cdk-lib';
import { App, BootstraplessSynthesizer }                       from 'aws-cdk-lib';

import { defaultCfnResource }                                  from '../../../utils/cfn-resource';
import { DeadLetterQueue }                                     from '../dead-letter-queue';
import { SesEventDeadLetterQueue }                             from '../ses-event-dead-letter-queue';

import { plainQueueLogicalId }                                 from './queue-helpers';

interface RenderedGrant {
  readonly template:       Template;
  readonly statements:     PolicyStatementJson[];
  readonly queueLogicalId: string;
}

function createStack(): cdk.Stack {
  return new cdk.Stack(new App(), 'TestStack', {
    env:         { account: '123456789012', region: 'us-west-2' },
    synthesizer: new BootstraplessSynthesizer(),
  });
}

/** Grants a producer role `grantSend` on the dead-letter queue and returns the statements the role receives. */
function renderGrantSend(stack: cdk.Stack, encryption: QueueEncryptionChoice): RenderedGrant {
  const queue    = new SesEventDeadLetterQueue(stack, 'ses-event-queue-dlq', { encryption });
  const producer = new Role(stack, 'producer', { assumedBy: new ServicePrincipal('lambda.amazonaws.com') });

  queue.grantSend(producer);

  const template = Template.fromStack(stack);
  return {
    template,
    statements:     statementsForRole(template, stack.getLogicalId(producer.node.defaultChild as CfnRole)),
    queueLogicalId: stack.getLogicalId(queue.node.defaultChild as cdk.CfnResource),
  };
}

describe('SesEventDeadLetterQueue', () => {
  it('keeps failed events for 14 days', () => {
    const stack = createStack();
    renderGrantSend(stack, { kind: 'aws-managed' });

    const template = Template.fromStack(stack);
    template.resourceCountIs('AWS::SQS::Queue', 1);
    template.hasResourceProperties('AWS::SQS::Queue', { MessageRetentionPeriod: 14 * 24 * 60 * 60 });
  });

  it('is an administrable dead-letter queue at the ID a plain queue had', () => {
    const stack = createStack();
    const queue = new SesEventDeadLetterQueue(stack, 'ses-event-queue-dlq', { encryption: { kind: 'aws-managed' } });

    expect(queue).toBeInstanceOf(DeadLetterQueue);
    expect(stack.getLogicalId(defaultCfnResource(queue))).toBe(plainQueueLogicalId('ses-event-queue-dlq'));
  });

  it('grants a producer only sqs:SendMessage on its own queue for the aws-managed choice', () => {
    const { statements, template, queueLogicalId } = renderGrantSend(createStack(), { kind: 'aws-managed' });

    expect(statements.flatMap(actionsOf).sort()).toEqual(['sqs:SendMessage']);
    expect(statementsForResource(template, { 'Fn::GetAtt': [queueLogicalId, 'Arn'] })).toHaveLength(1);
  });

  it('grants a producer only sqs:SendMessage on its own queue for the unencrypted choice', () => {
    const { statements } = renderGrantSend(createStack(), { kind: 'unencrypted' });

    expect(statements.flatMap(actionsOf).sort()).toEqual(['sqs:SendMessage']);
  });

  it('adds only the two key actions a producer needs on the customer-managed key for the kms choice', () => {
    const stack                    = createStack();
    const key                      = new kms.Key(stack, 'TestKey');
    const { statements, template } = renderGrantSend(stack, { kind: 'kms', key });

    expect(statements.flatMap(actionsOf).sort()).toEqual(['kms:Decrypt', 'kms:GenerateDataKey*', 'sqs:SendMessage']);
    expect(statementsForResource(template, { 'Fn::GetAtt': [stack.getLogicalId(key.node.defaultChild as cdk.CfnResource), 'Arn'] })).toHaveLength(1);
  });
});
