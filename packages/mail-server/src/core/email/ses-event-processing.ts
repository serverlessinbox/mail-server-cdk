import type { IArtifactResolver }                                   from '@serverlessinbox/artifact-registry-cdk';
import { ComponentDescription, type QueueEncryptionChoice }         from '@serverlessinbox/mail-server-cdk-shared';
import { CfnConfigurationSet, CfnConfigurationSetEventDestination } from 'aws-cdk-lib/aws-ses';
import { Construct }                                                from 'constructs';

import type { IStateChangeFanout, IStateChangeSource }              from '../../contracts/state-change-fanout';
import type { IDataBlobStore }                                      from '../../resources/buckets/data-blob-store';
import { SesEventProcessorLambda, type ISesEventReplayTarget }      from '../../resources/lambdas/ses-event-processor-lambda';
import type { IAuditEventsQueue }                                   from '../../resources/queues/audit-events-queue';
import type { IDeadLetterQueueAdmin }                               from '../../resources/queues/dead-letter-queue';
import { SesEventDeadLetterQueue }                                  from '../../resources/queues/ses-event-dead-letter-queue';
import type { IChangelogTable }                                     from '../../resources/tables/data-changelog-table';
import type { IMailFeedbackTable }                                  from '../../resources/tables/data-mail-feedback-table';
import type { IDataTable }                                          from '../../resources/tables/data-tables';
import { SesEventTopic }                                            from '../../resources/topics/ses-event-topic';

/** Props of {@link SesEventProcessing}. */
export interface SesEventProcessingProps {
  readonly itemTable:         IDataTable;
  readonly changelogTable:    IChangelogTable;
  readonly mailFeedbackTable: IMailFeedbackTable;
  readonly configTable:       IDataTable;
  readonly blobStore:         IDataBlobStore;
  readonly auditEventsQueue:  IAuditEventsQueue;
  readonly artifactResolver:  IArtifactResolver;

  /** The encryption of the dead-letter queue that keeps failed SES events. */
  readonly queueEncryption: QueueEncryptionChoice;
}

/**
 * SES event processing: an SES configuration set publishing bounce, complaint, delivery, send,
 * reject and delivery-delay events to an SNS topic, the topic invoking the Lambda that handles them,
 * and a dead-letter queue that keeps the events the Lambda fails.
 */
export class SesEventProcessing extends Construct {
  public readonly sesConfigSetName: string;
  /** Administration of the SES events that failed in the processor. */
  public readonly failedSesEvents: IDeadLetterQueueAdmin;
  /** The processor function, as the handle the admin API replays failed events through. */
  public readonly sesEventReplay: ISesEventReplayTarget;
  private readonly stateChangeSource: IStateChangeSource;

  constructor(scope: Construct, id: string, props: SesEventProcessingProps) {
    super(scope, id);
    ComponentDescription.describe(this, 'Handles SES delivery, bounce and complaint notifications and records sender feedback.');

    const sesEventTopic = new SesEventTopic(this, 'ses-notifications-topic');

    const sesEventDeadLetterQueue = new SesEventDeadLetterQueue(this, 'ses-event-queue-dlq', {
      encryption: props.queueEncryption,
    });

    const cfnConfigSet    = new CfnConfigurationSet(this, 'ses-configuration-set', {});
    this.sesConfigSetName = cfnConfigSet.ref;

    new CfnConfigurationSetEventDestination(this, 'ses-notification-destination', {
      configurationSetName: this.sesConfigSetName,
      eventDestination:     {
        snsDestination: {
          topicArn: sesEventTopic.topicArn,
        },
        enabled:            true,
        matchingEventTypes: [
          'bounce',
          'complaint',
          'delivery',
          'send',
          'reject',
          'DELIVERY_DELAY',
        ],
      },
    });

    const sesEventProcessor = new SesEventProcessorLambda(this, 'ses-event-processor', {
      itemTable:         props.itemTable,
      changelogTable:    props.changelogTable,
      mailFeedbackTable: props.mailFeedbackTable,
      configTable:       props.configTable,
      blobStore:         props.blobStore,
      auditEventsQueue:  props.auditEventsQueue,
      topic:             sesEventTopic,
      deadLetterQueue:   sesEventDeadLetterQueue,
      artifactResolver:  props.artifactResolver,
    });
    this.stateChangeSource = sesEventProcessor;
    this.sesEventReplay    = sesEventProcessor;
    this.failedSesEvents   = sesEventDeadLetterQueue;
  }

  public enableStateChangeFanout(stateChangeFanout: IStateChangeFanout): void {
    this.stateChangeSource.enableStateChangeFanout(stateChangeFanout);
  }
}
