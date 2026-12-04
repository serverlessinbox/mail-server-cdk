import { BaseQueue, type QueueEncryptionChoice } from '@serverlessinbox/mail-server-cdk-shared';
import { Grant, type IGrantable }                from 'aws-cdk-lib/aws-iam';
import { Aws, Duration, Fn }                     from 'aws-cdk-lib';
import { Construct }                             from 'constructs';

/** Inputs of {@link DeadLetterQueue}. */
export interface DeadLetterQueueProps {
  /** The encryption of the queue. */
  readonly encryption: QueueEncryptionChoice;
}

/**
 * What an administrator may do with the messages that wait in a dead-letter queue. Each grant is one
 * purpose and holds exactly the actions that purpose needs; a purpose that reads message bodies adds
 * `kms:Decrypt` on a customer-managed key.
 */
export interface IDeadLetterQueueAdmin {
  /** The queue's URL, for the administrator's environment variable. */
  readonly queueUrl: string;

  /**
   * Reads message bodies from the queue and raises each received message's receive count; callers never
   * return or log a body. Granted for sampling metadata and for replay.
   */
  grantSample(grantee: IGrantable): void;

  /** Starts, lists and cancels a message move task from the queue and deletes the messages it moved. Used together with `grantSample`. */
  grantRedrive(grantee: IGrantable): void;

  /** Empties the queue; reads its counts and its move tasks first. Grants no key action. */
  grantPurge(grantee: IGrantable): void;

  /** Deletes messages from the queue, singly or in a batch. */
  grantDelete(grantee: IGrantable): void;
}

/**
 * A queue that keeps the messages another queue or an event source failed to process, for 14 days, created
 * beside the queue it serves. Besides the send and consume grants of its base class, it grants an
 * administrator the four purposes {@link IDeadLetterQueueAdmin} names.
 *
 * Not responsible for the redrive policy of the queue it serves.
 */
export class DeadLetterQueue extends BaseQueue implements IDeadLetterQueueAdmin {
  constructor(scope: Construct, id: string, props: DeadLetterQueueProps) {
    super(scope, id, {
      encryption:      props.encryption,
      retentionPeriod: Duration.days(14),
    });
  }

  public grantSample(grantee: IGrantable): void {
    Grant.addToPrincipal({
      grantee,
      actions:      ['sqs:GetQueueAttributes', 'sqs:ReceiveMessage', 'sqs:ListDeadLetterSourceQueues'],
      resourceArns: [this.queueArn],
    });
    this.grantKeyDecrypt(grantee);
  }

  public grantRedrive(grantee: IGrantable): void {
    Grant.addToPrincipal({
      grantee,
      actions:      ['sqs:StartMessageMoveTask', 'sqs:ListMessageMoveTasks', 'sqs:CancelMessageMoveTask', 'sqs:DeleteMessage'],
      resourceArns: [this.queueArn],
    });
    this.grantKeyDecrypt(grantee);
  }

  public grantPurge(grantee: IGrantable): Grant {
    return Grant.addToPrincipal({
      grantee,
      actions:      ['sqs:PurgeQueue', 'sqs:ListMessageMoveTasks', 'sqs:GetQueueAttributes'],
      resourceArns: [this.queueArn],
    });
  }

  public grantDelete(grantee: IGrantable): void {
    Grant.addToPrincipal({
      grantee,
      actions:      ['sqs:DeleteMessage'],
      resourceArns: [this.queueArn],
    });
    this.grantKeyDecrypt(grantee);
  }

  /** `kms:Decrypt` on the customer-managed key, only when SQS acts for this queue; nothing for a queue without one. */
  private grantKeyDecrypt(grantee: IGrantable): void {
    if (!this.encryptionMasterKey) {
      return;
    }

    Grant.addToPrincipal({
      grantee,
      actions:      ['kms:Decrypt'],
      resourceArns: [this.encryptionMasterKey.keyArn],
      conditions:   {
        StringEquals: {
          'kms:ViaService':                    Fn.join('', ['sqs.', Aws.REGION, '.amazonaws.com']),
          'kms:EncryptionContext:aws:sqs:arn': this.queueArn,
        },
      },
    });
  }
}
