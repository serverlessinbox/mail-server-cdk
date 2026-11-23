import { BaseQueue, type QueueEncryptionChoice } from '@serverlessinbox/mail-server-cdk-shared';
import type { Grant, IGrantable }                from 'aws-cdk-lib/aws-iam';
import { Duration }                              from 'aws-cdk-lib';
import { Construct }                             from 'constructs';

/** Inputs of {@link SesEventDeadLetterQueue}. */
export interface SesEventDeadLetterQueueProps {
  /** The encryption of the queue. */
  readonly encryption: QueueEncryptionChoice;
}

/**
 * Lets a holder send failed SES events to this queue, without exposing the underlying SQS queue construct.
 * It cannot consume.
 */
export interface ISesEventDeadLetterQueue {
  /** The queue's ARN, the on-failure destination of the processor Lambda. */
  readonly queueArn: string;

  /** Grants `sqs:SendMessage` on this queue, plus the key actions on a customer-managed key. */
  grantSend(grantee: IGrantable): Grant;
}

/**
 * Dead-letter queue of the SES event processor. It keeps the SES events the processor fails after its
 * asynchronous retries, for 14 days, encrypted as its `encryption` prop says.
 *
 * Not responsible for the processor's invoke configuration; the processor wires its own.
 */
export class SesEventDeadLetterQueue extends BaseQueue implements ISesEventDeadLetterQueue {
  constructor(scope: Construct, id: string, props: SesEventDeadLetterQueueProps) {
    super(scope, id, {
      encryption:      props.encryption,
      retentionPeriod: Duration.days(14),
    });
  }
}
