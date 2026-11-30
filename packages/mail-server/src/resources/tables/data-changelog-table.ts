import { ITable }                from 'aws-cdk-lib/aws-dynamodb';
import { Grant, IGrantable }     from 'aws-cdk-lib/aws-iam';

import { DataTable, IDataTable } from './data-tables';

/**
 * The changelog table's handle: the shared {@link IDataTable} grants plus the grants that record and read changes.
 */
export interface IChangelogTable extends IDataTable {
  /** Grants `grantee` the reads and writes that recording a change performs on the table itself: `GetItem`, `PutItem`, `UpdateItem`, `Query`. */
  grantRecordChanges(grantee: IGrantable): void;

  /** Grants `grantee` the reads that read recorded changes from the table itself: `GetItem` and `Query`. */
  grantReadChanges(grantee: IGrantable): void;
}

/**
 * Wraps the changelog table imported (by ARN) from the data sub-stack. Adds the change grants to the shared
 * {@link DataTable} grants. A plain class, not a construct: it adds no node of its own to the construct tree.
 */
export class DataChangelogTable extends DataTable implements IChangelogTable {
  constructor(table: ITable) {
    super(table);
  }

  public grantRecordChanges(grantee: IGrantable): void {
    Grant.addToPrincipal({
      grantee,
      actions:      ['dynamodb:GetItem', 'dynamodb:PutItem', 'dynamodb:UpdateItem', 'dynamodb:Query'],
      resourceArns: [this.tableArn],
    });
  }

  public grantReadChanges(grantee: IGrantable): void {
    Grant.addToPrincipal({
      grantee,
      actions:      ['dynamodb:GetItem', 'dynamodb:Query'],
      resourceArns: [this.tableArn],
    });
  }
}
