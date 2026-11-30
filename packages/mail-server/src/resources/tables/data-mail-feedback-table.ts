import { ITable }                from 'aws-cdk-lib/aws-dynamodb';
import { Grant, IGrantable }     from 'aws-cdk-lib/aws-iam';

import { DataTable, IDataTable } from './data-tables';

/**
 * The mail feedback table's handle: the shared {@link IDataTable} grants plus the grant that records feedback.
 */
export interface IMailFeedbackTable extends IDataTable {
  /** Grants `grantee` `dynamodb:PutItem` on the table itself, to record a feedback row once. */
  grantRecordFeedback(grantee: IGrantable): void;
}

/**
 * Wraps the mail feedback table imported (by ARN) from the data sub-stack. Adds the feedback grant to the shared
 * {@link DataTable} grants. A plain class, not a construct: it adds no node of its own to the construct tree.
 */
export class DataMailFeedbackTable extends DataTable implements IMailFeedbackTable {
  constructor(table: ITable) {
    super(table);
  }

  public grantRecordFeedback(grantee: IGrantable): void {
    Grant.addToPrincipal({
      grantee,
      actions:      ['dynamodb:PutItem'],
      resourceArns: [this.tableArn],
    });
  }
}
