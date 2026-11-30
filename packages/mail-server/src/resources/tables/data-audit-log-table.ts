import { ITable }                from 'aws-cdk-lib/aws-dynamodb';
import { Grant, IGrantable }     from 'aws-cdk-lib/aws-iam';

import { DataTable, IDataTable } from './data-tables';

/**
 * The audit log table's handle: the shared {@link IDataTable} grants plus the grant that appends an audit row.
 */
export interface IAuditLogTable extends IDataTable {
  /** Grants `grantee` `dynamodb:PutItem` on the table itself, to append an audit row. Audit rows are never updated or deleted. */
  grantAppend(grantee: IGrantable): void;
}

/**
 * Wraps the audit log table imported (by ARN) from the data sub-stack. Adds the append grant to the shared
 * {@link DataTable} grants. A plain class, not a construct: it adds no node of its own to the construct tree.
 */
export class DataAuditLogTable extends DataTable implements IAuditLogTable {
  constructor(table: ITable) {
    super(table);
  }

  public grantAppend(grantee: IGrantable): void {
    Grant.addToPrincipal({
      grantee,
      actions:      ['dynamodb:PutItem'],
      resourceArns: [this.tableArn],
    });
  }
}
