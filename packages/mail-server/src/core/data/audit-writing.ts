import type { IArtifactResolver }                           from '@serverlessinbox/artifact-registry-cdk';
import { ComponentDescription, type QueueEncryptionChoice } from '@serverlessinbox/mail-server-cdk-shared';
import { Construct }                                        from 'constructs';

import { AuditWriterLambda }                                from '../../resources/lambdas/audit-writer-lambda';
import { AuditEventsQueue, type IAuditEventsQueue }         from '../../resources/queues/audit-events-queue';
import type { IDeadLetterQueueAdmin }                       from '../../resources/queues/dead-letter-queue';
import type { IAuditLogTable }                              from '../../resources/tables/data-audit-log-table';

/** Props of {@link AuditWriting}: the table the audit events end up in and the code of the writer. */
export interface AuditWritingProps {
  readonly auditLogTable:    IAuditLogTable;
  readonly artifactResolver: IArtifactResolver;

  /** The encryption of the audit-events queue. */
  readonly queueEncryption: QueueEncryptionChoice;
}

/**
 * The audit pipeline: a queue that buffers audit events and the Lambda that writes them to the audit
 * log table. It hands out the queue as a send-only handle.
 */
export class AuditWriting extends Construct {
  /** Send-only handle to the audit-events queue; grant methods only, no raw SQS object. */
  public readonly auditEventsQueue: IAuditEventsQueue;

  /** Administration of the audit events that failed on the queue. */
  public readonly failedAuditEvents: IDeadLetterQueueAdmin;

  constructor(scope: Construct, id: string, props: AuditWritingProps) {
    super(scope, id);
    ComponentDescription.describe(this, 'Audit logging pipeline — buffers audit events via SQS and writes them to the audit DynamoDB table.');

    const auditEventsQueue = new AuditEventsQueue(this, 'audit-events-queue', {
      encryption: props.queueEncryption,
    });
    this.auditEventsQueue  = auditEventsQueue;
    this.failedAuditEvents = auditEventsQueue.deadLetters;

    new AuditWriterLambda(this, 'audit-writer', {
      auditLogTable: props.auditLogTable,
      auditEventsQueue,
      artifactResolver: props.artifactResolver,
    });
  }
}
