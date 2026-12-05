import type { IArtifactResolver }                      from '@serverlessinbox/artifact-registry-cdk';
import { GoLambda }                                    from '@serverlessinbox/mail-server-cdk-shared';
import { Grant }                                       from 'aws-cdk-lib/aws-iam';
import type { IGrantable }                             from 'aws-cdk-lib/aws-iam';
import { CfnEventInvokeConfig }                        from 'aws-cdk-lib/aws-lambda';
import { Duration }                                    from 'aws-cdk-lib';
import { Construct }                                   from 'constructs';

import type { IStateChangeFanout, IStateChangeSource } from '../../contracts/state-change-fanout';
import type { IDataBlobStore }                         from '../buckets/data-blob-store';
import type { IAuditEventsQueue }                      from '../queues/audit-events-queue';
import type { ISesEventDeadLetterQueue }               from '../queues/ses-event-dead-letter-queue';
import type { IChangelogTable }                        from '../tables/data-changelog-table';
import type { IMailFeedbackTable }                     from '../tables/data-mail-feedback-table';
import type { IDataTable }                             from '../tables/data-tables';
import type { ISesEventTopic }                         from '../topics/ses-event-topic';

/**
 * The tables, blob store, audit queue, SES topic and dead-letter queue the processor reads, writes and
 * notifies. The caller creates every resource here; this Lambda does not own them.
 */
export interface SesEventProcessorLambdaProps {
  readonly itemTable:         IDataTable;
  readonly changelogTable:    IChangelogTable;
  readonly mailFeedbackTable: IMailFeedbackTable;
  readonly configTable:       IDataTable;
  readonly blobStore:         IDataBlobStore;
  readonly auditEventsQueue:  IAuditEventsQueue;
  readonly topic:             ISesEventTopic;
  readonly deadLetterQueue:   ISesEventDeadLetterQueue;
  readonly artifactResolver:  IArtifactResolver;
}

/** The processor as a function a grantee may invoke to replay a failed SES event. */
export interface ISesEventReplayTarget {
  readonly functionName: string;
  /** Lets the grantee invoke this one function, and no other. */
  grantReplay(grantee: IGrantable): void;
}

/**
 * Invoked by the SES-notifications topic, one asynchronous invocation per notification. Its invoke
 * configuration retries a failed run twice and then sends the event to the dead-letter queue. Owns the
 * topic subscription, the invoke configuration and the send grant on the dead-letter queue; no other
 * construct wires this Lambda to them.
 */
export class SesEventProcessorLambda extends GoLambda implements IStateChangeSource, ISesEventReplayTarget {
  constructor(scope: Construct, id: string, props: SesEventProcessorLambdaProps) {
    super(scope, id, {
      lambdaId:         'sqs-ses-event-processor',
      pipeline:         'mail-out',
      artifactResolver: props.artifactResolver,
      timeout:          Duration.minutes(5),
      memorySize:       256,
      environment:      {
        ITEM_TABLE_NAME:          props.itemTable.tableName,
        CHANGELOG_TABLE_NAME:     props.changelogTable.tableName,
        MAIL_FEEDBACK_TABLE_NAME: props.mailFeedbackTable.tableName,
        CONFIG_TABLE_NAME:        props.configTable.tableName,
        BLOB_STORE_NAME:          props.blobStore.bucketName,
        AUDIT_EVENTS_QUEUE_URL:   props.auditEventsQueue.queueUrl,
        SES_EVENT_TOPIC_ARN:      props.topic.topicArn,
      },
    });

    props.itemTable.grantReadWrite(this);
    props.changelogTable.grantRecordChanges(this);
    props.mailFeedbackTable.grantRecordFeedback(this);
    props.configTable.grantReadWrite(this);
    props.blobStore.grantEmailBlobWrite(this);
    props.auditEventsQueue.grantSend(this);
    props.deadLetterQueue.grantSend(this);

    props.topic.addLambdaSubscription(this);

    new CfnEventInvokeConfig(this, 'event-invoke-config', {
      functionName:             this.functionName,
      qualifier:                '$LATEST',
      maximumRetryAttempts:     2,
      maximumEventAgeInSeconds: Duration.hours(6).toSeconds(),
      destinationConfig:        {
        onFailure: {
          destination: props.deadLetterQueue.queueArn,
        },
      },
    });
  }

  public grantReplay(grantee: IGrantable): void {
    Grant.addToPrincipal({ grantee, actions: ['lambda:InvokeFunction'], resourceArns: [this.functionArn] });
  }

  public enableStateChangeFanout(stateChangeFanout: IStateChangeFanout): void {
    this.addEnvironment('WEBSOCKET_BROADCAST_FUNCTION_NAME', stateChangeFanout.functionName);
    stateChangeFanout.grantInvoke(this);
  }
}
