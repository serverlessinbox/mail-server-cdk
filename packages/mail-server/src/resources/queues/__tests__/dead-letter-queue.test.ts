/**
 * DeadLetterQueue pins what it adds to a base queue: 14 day retention and the four administrator grants. Each
 * grant must hold exactly its own actions on exactly this queue, and the key action only for the customer-managed
 * key and only when SQS acts for this queue. A grant that is wider reaches other queues or other operations on a
 * queue that holds failed mail; a key action without its conditions lets the holder decrypt anything under the key.
 */
import { actionsOf, resourcesOf, statementsForRole } from '@serverlessinbox/mail-server-cdk-shared/cdk-test-support';
import type { PolicyStatementJson }                  from '@serverlessinbox/mail-server-cdk-shared/cdk-test-support';
import type { QueueEncryptionChoice }                from '@serverlessinbox/mail-server-cdk-shared';
import { Template }                                  from 'aws-cdk-lib/assertions';
import { Role, ServicePrincipal }                    from 'aws-cdk-lib/aws-iam';
import * as kms                                      from 'aws-cdk-lib/aws-kms';
import { Stack }                                     from 'aws-cdk-lib';

import { defaultCfnResource }                        from '../../../utils/cfn-resource';
import { DeadLetterQueue }                           from '../dead-letter-queue';

import { createStack, plainQueueLogicalId }          from './queue-helpers';

type GrantMethod = 'grantSample' | 'grantRedrive' | 'grantPurge' | 'grantDelete';

interface RenderedGrant {
  readonly statements: PolicyStatementJson[];
  readonly queueArn:   unknown;
  readonly keyArn:     unknown;
}

/** Grants a role one purpose on a dead-letter queue and returns the statements the role receives. */
function renderGrant(method: GrantMethod, encryption: (stack: Stack) => QueueEncryptionChoice): RenderedGrant {
  const stack   = createStack();
  const choice  = encryption(stack);
  const queue   = new DeadLetterQueue(stack, 'dlq', { encryption: choice });
  const grantee = new Role(stack, 'admin', { assumedBy: new ServicePrincipal('lambda.amazonaws.com') });

  queue[method](grantee);

  const template = Template.fromStack(stack);

  return {
    statements: statementsForRole(template, stack.getLogicalId(defaultCfnResource(grantee))),
    queueArn:   { 'Fn::GetAtt': [stack.getLogicalId(defaultCfnResource(queue)), 'Arn'] },
    keyArn:     choice.kind === 'kms' ? stack.resolve(choice.key.keyArn) : undefined,
  };
}

function managed(): QueueEncryptionChoice {
  return { kind: 'aws-managed' };
}

function unencrypted(): QueueEncryptionChoice {
  return { kind: 'unencrypted' };
}

function customerKey(stack: Stack): QueueEncryptionChoice {
  return { kind: 'kms', key: new kms.Key(stack, 'TestKey') };
}

function queueStatements(rendered: RenderedGrant): PolicyStatementJson[] {
  return rendered.statements.filter((statement) => actionsOf(statement).every((action) => action.startsWith('sqs:')));
}

function keyStatements(rendered: RenderedGrant): PolicyStatementJson[] {
  return rendered.statements.filter((statement) => actionsOf(statement).some((action) => action.startsWith('kms:')));
}

describe('DeadLetterQueue', () => {
  it('keeps failed messages for 14 days', () => {
    const stack = createStack();
    new DeadLetterQueue(stack, 'dlq', { encryption: managed() });

    Template.fromStack(stack).hasResourceProperties('AWS::SQS::Queue', { MessageRetentionPeriod: 14 * 24 * 60 * 60 });
  });

  it('keeps the logical ID a plain queue gets at the same path', () => {
    const stack = createStack();
    const queue = new DeadLetterQueue(stack, 'some-queue-dlq', { encryption: managed() });

    expect(stack.getLogicalId(defaultCfnResource(queue))).toBe(plainQueueLogicalId('some-queue-dlq'));
  });

  describe.each<[GrantMethod, string[], boolean]>([
    ['grantSample', ['sqs:GetQueueAttributes', 'sqs:ListDeadLetterSourceQueues', 'sqs:ReceiveMessage'], true],
    ['grantRedrive', ['sqs:CancelMessageMoveTask', 'sqs:DeleteMessage', 'sqs:ListMessageMoveTasks', 'sqs:StartMessageMoveTask'], true],
    ['grantPurge', ['sqs:GetQueueAttributes', 'sqs:ListMessageMoveTasks', 'sqs:PurgeQueue'], false],
    ['grantDelete', ['sqs:DeleteMessage'], true],
  ])('%s', (method, expectedActions, decryptsWithKey) => {
    it('grants exactly its queue actions on this queue only', () => {
      const rendered = renderGrant(method, managed);
      const granted  = queueStatements(rendered);

      expect(rendered.statements).toHaveLength(1);
      expect(granted).toHaveLength(1);
      expect(actionsOf(granted[0]).sort()).toEqual(expectedActions);
      expect(resourcesOf(granted[0])).toEqual([rendered.queueArn]);
    });

    it(`${decryptsWithKey ? 'adds only kms:Decrypt on the key, bound to SQS acting for this queue' : 'adds no key action'} on a customer-managed key`, () => {
      const rendered = renderGrant(method, customerKey);
      const keyed    = keyStatements(rendered);

      if (!decryptsWithKey) {
        expect(keyed).toHaveLength(0);
        expect(rendered.statements).toHaveLength(1);
        return;
      }

      expect(keyed).toHaveLength(1);
      expect(actionsOf(keyed[0])).toEqual(['kms:Decrypt']);
      expect(resourcesOf(keyed[0])).toEqual([rendered.keyArn]);
      expect(keyed[0].Condition).toEqual({
        StringEquals: {
          'kms:ViaService':                    { 'Fn::Join': ['', ['sqs.', { Ref: 'AWS::Region' }, '.amazonaws.com']] },
          'kms:EncryptionContext:aws:sqs:arn': rendered.queueArn,
        },
      });
    });
  });

  it('adds no key statement for a queue without a customer-managed key', () => {
    expect(keyStatements(renderGrant('grantSample', unencrypted))).toHaveLength(0);
    expect(keyStatements(renderGrant('grantDelete', managed))).toHaveLength(0);
  });
});
