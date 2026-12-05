/// <reference types="jest" />

/**
 * SesEventProcessorLambda: the names it hands the Go handler, the grants it requests for itself, its
 * subscription to the SES notifications topic, and its asynchronous invoke configuration (the retries and
 * the dead-letter destination). The statement each grant renders is pinned by the resource that owns it.
 */

import { Match, Template }                                                      from 'aws-cdk-lib/assertions';
import { Role, ServicePrincipal }                                               from 'aws-cdk-lib/aws-iam';
import type { Grant, IGrantable }                                               from 'aws-cdk-lib/aws-iam';

import type { IStateChangeFanout }                                              from '../../../contracts/state-change-fanout';
import type { ISesEventDeadLetterQueue }                                        from '../../queues/ses-event-dead-letter-queue';
import type { ISesEventTopic }                                                  from '../../topics/ses-event-topic';
import { SesEventProcessorLambda }                                              from '../ses-event-processor-lambda';

import { expectGrantedOnceTo, fakeChangelogTable, fakeDataBlobStore,
  fakeDataTable, fakeMailFeedbackTable, fakeQueue }                             from './lambda-wrapper-fakes';
import { arrangeWrapperStack, onlyLambdaOf }                                    from './lambda-wrapper-helpers';

const DEAD_LETTER_QUEUE_ARN = 'arn:fake:ses-event-dead-letter-queue';
const TOPIC_ARN             = 'arn:fake:ses-notifications-topic';

function synthesize() {
  const { stack, artifactResolver }               = arrangeWrapperStack();
  const itemTable                                 = fakeDataTable('item-table');
  const changelogTable                            = fakeChangelogTable('changelog-table');
  const mailFeedbackTable                         = fakeMailFeedbackTable('mail-feedback-table');
  const configTable                               = fakeDataTable('config-table');
  const blobStore                                 = fakeDataBlobStore('blob-store');
  const auditEventsQueue                          = fakeQueue('audit-events');
  const topic: ISesEventTopic                     = { topicArn: TOPIC_ARN, addLambdaSubscription: jest.fn() };
  const deadLetterGrantSend                       = jest.fn<Grant, [IGrantable]>();
  const deadLetterQueue: ISesEventDeadLetterQueue = { queueArn: DEAD_LETTER_QUEUE_ARN, grantSend: deadLetterGrantSend };
  const lambda                                    = new SesEventProcessorLambda(stack, 'ses-event-processor', {
    itemTable,
    changelogTable,
    mailFeedbackTable,
    configTable,
    blobStore,
    auditEventsQueue,
    topic,
    deadLetterQueue,
    artifactResolver,
  });

  return { lambda, stack, itemTable, changelogTable, mailFeedbackTable, configTable, blobStore, auditEventsQueue, topic, deadLetterGrantSend };
}

describe('SesEventProcessorLambda', () => {
  it('passes the table names, the blob store name, the audit queue URL and the topic ARN to the handler', () => {
    const { stack } = synthesize();

    expect(onlyLambdaOf(Template.fromStack(stack)).environment).toMatchObject({
      ITEM_TABLE_NAME:          'item-table',
      CHANGELOG_TABLE_NAME:     'changelog-table',
      MAIL_FEEDBACK_TABLE_NAME: 'mail-feedback-table',
      CONFIG_TABLE_NAME:        'config-table',
      BLOB_STORE_NAME:          'blob-store',
      AUDIT_EVENTS_QUEUE_URL:   'https://sqs.fake/audit-events',
      SES_EVENT_TOPIC_ARN:      TOPIC_ARN,
    });
  });

  it('requests read-write on the item and config tables for itself', () => {
    const { lambda, itemTable, configTable } = synthesize();

    expectGrantedOnceTo(itemTable.grantReadWrite, lambda);
    expectGrantedOnceTo(configTable.grantReadWrite, lambda);
  });

  it('requests the change-recording grant on the changelog table for itself', () => {
    const { lambda, changelogTable } = synthesize();

    expectGrantedOnceTo(changelogTable.grantRecordChanges, lambda);
  });

  it('requests the feedback-recording grant on the mail-feedback table for itself', () => {
    const { lambda, mailFeedbackTable } = synthesize();

    expectGrantedOnceTo(mailFeedbackTable.grantRecordFeedback, lambda);
  });

  it('requests email-blob write on the blob store for itself', () => {
    const { lambda, blobStore } = synthesize();

    expectGrantedOnceTo(blobStore.grantEmailBlobWrite, lambda);
  });

  it('requests send on the audit-events queue and on the dead-letter queue for itself', () => {
    const { lambda, auditEventsQueue, deadLetterGrantSend } = synthesize();

    expectGrantedOnceTo(auditEventsQueue.grantSend, lambda);
    expect(deadLetterGrantSend).toHaveBeenCalledTimes(1);
    expect(deadLetterGrantSend).toHaveBeenCalledWith(lambda);
  });

  it('subscribes itself to the SES notifications topic', () => {
    const { lambda, topic } = synthesize();

    expect(topic.addLambdaSubscription).toHaveBeenCalledTimes(1);
    expect(topic.addLambdaSubscription).toHaveBeenCalledWith(lambda);
  });

  it('retries a failed event twice and sends it to the dead-letter queue, with no event source mapping', () => {
    const { stack } = synthesize();
    const template  = Template.fromStack(stack);

    template.resourceCountIs('AWS::Lambda::EventInvokeConfig', 1);
    template.hasResourceProperties('AWS::Lambda::EventInvokeConfig', {
      Qualifier:                '$LATEST',
      MaximumRetryAttempts:     2,
      MaximumEventAgeInSeconds: 6 * 60 * 60,
      DestinationConfig:        { OnFailure: { Destination: DEAD_LETTER_QUEUE_ARN } },
    });
    template.resourceCountIs('AWS::Lambda::EventSourceMapping', 0);
  });

  it('grantReplay gives a grantee lambda:InvokeFunction on the processor ARN alone, with no version or alias resource', () => {
    const { lambda, stack } = synthesize();
    const grantee           = new Role(stack, 'replayer', { assumedBy: new ServicePrincipal('lambda.amazonaws.com') });

    const processorArn: unknown = stack.resolve(lambda.functionArn);
    const granteeName: unknown  = stack.resolve(grantee.roleName);

    lambda.grantReplay(grantee);

    Template.fromStack(stack).hasResourceProperties('AWS::IAM::Policy', {
      PolicyDocument: {
        Statement: Match.arrayEquals([
          { Effect: 'Allow', Action: 'lambda:InvokeFunction', Resource: processorArn },
        ]),
      },
      Roles: [granteeName],
    });
  });

  it('enableStateChangeFanout sets WEBSOCKET_BROADCAST_FUNCTION_NAME and lets the state-change fan-out grant itself invokable', () => {
    const { lambda, stack }                     = synthesize();
    const stateChangeFanout: IStateChangeFanout = { functionName: 'fanout-function', grantInvoke: jest.fn() };

    lambda.enableStateChangeFanout(stateChangeFanout);

    expect(onlyLambdaOf(Template.fromStack(stack)).environment).toMatchObject({ WEBSOCKET_BROADCAST_FUNCTION_NAME: 'fanout-function' });
    expect(stateChangeFanout.grantInvoke).toHaveBeenCalledWith(lambda);
  });
});
