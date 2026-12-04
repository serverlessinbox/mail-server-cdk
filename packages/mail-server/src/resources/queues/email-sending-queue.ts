import { BaseQueue, type QueueEncryptionChoice }       from '@serverlessinbox/mail-server-cdk-shared';
import type { IGrantable }                             from 'aws-cdk-lib/aws-iam';
import { Duration }                                    from 'aws-cdk-lib';
import { Construct }                                   from 'constructs';

import { DeadLetterQueue, type IDeadLetterQueueAdmin } from './dead-letter-queue';

/** Props of {@link EmailSendingQueue}. */
export interface EmailSendingQueueProps {
  /** The encryption of the queue and its DLQ. */
  readonly encryption: QueueEncryptionChoice;
}

/**
 * Send-only access to the email-submissions queue, without exposing the underlying SQS queue
 * construct. A holder can enqueue a submission and build its own `EMAIL_SUBMISSION_QUEUE_URL`
 * environment variable from `queueUrl`; it cannot consume from the queue.
 */
export interface IEmailSendingQueue {
  /** The queue's URL, for a sender's `EMAIL_SUBMISSION_QUEUE_URL` environment variable. */
  readonly queueUrl: string;

  /** The queue's ARN, needed to wire a consumer's own SQS event source mapping. */
  readonly queueArn: string;

  grantSend(grantee: IGrantable): void;
}

/** {@link IEmailSendingQueue} extended with consume access, for the queue's single consumer. */
export interface IEmailSendingQueueConsumer extends IEmailSendingQueue {
  grantConsume(grantee: IGrantable): void;
}

/**
 * SQS queue carrying email submissions to the consumer that sends them via SES, backed by a
 * dead-letter queue, created beside it, for submissions that exceed the maximum receive count.
 *
 * The visibility timeout must exceed the consumer's function timeout plus its event source batching
 * window, otherwise a message still being processed becomes visible and is delivered again.
 *
 * Not responsible for wiring the consumer's event source mapping.
 */
export class EmailSendingQueue extends BaseQueue implements IEmailSendingQueueConsumer {
  /** Administration of the messages that failed on this queue. */
  public readonly deadLetters: IDeadLetterQueueAdmin;

  constructor(scope: Construct, id: string, props: EmailSendingQueueProps) {
    const dlq = new DeadLetterQueue(scope, `${id}-dlq`, { encryption: props.encryption });

    super(scope, id, {
      encryption:        props.encryption,
      visibilityTimeout: Duration.minutes(6),
      deadLetterQueue:   {
        queue:           dlq,
        maxReceiveCount: 5,
      },
    });

    this.deadLetters = dlq;
  }
}
