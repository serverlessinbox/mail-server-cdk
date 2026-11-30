import { ITable }                from 'aws-cdk-lib/aws-dynamodb';
import { Grant, IGrantable }     from 'aws-cdk-lib/aws-iam';

import { DataTable, IDataTable } from './data-tables';

/**
 * The item table's handle: the shared {@link IDataTable} grants plus the grant that prunes push subscription rows.
 */
export interface IItemTable extends IDataTable {
  /**
   * Grants `grantee` `dynamodb:UpdateItem` and `dynamodb:DeleteItem` on the table itself, only for push subscription
   * owner rows and the tenant push count row.
   */
  grantPushSubscriptionPrune(grantee: IGrantable): void;
}

/**
 * Wraps the item table imported (by ARN) from the data sub-stack. Adds the push subscription prune grant to the shared
 * {@link DataTable} grants. A plain class, not a construct: it adds no node of its own to the construct tree.
 */
export class DataItemTable extends DataTable implements IItemTable {
  constructor(table: ITable) {
    super(table);
  }

  public grantPushSubscriptionPrune(grantee: IGrantable): void {
    Grant.addToPrincipal({
      grantee,
      actions:      ['dynamodb:UpdateItem', 'dynamodb:DeleteItem'],
      resourceArns: [this.tableArn],
      conditions:   {
        'ForAllValues:StringLike': { 'dynamodb:LeadingKeys': ['TENANT#*#PUSH_SUB_OWNER#*', 'TENANT#*#PUSH_TENANT_COUNT'] },
      },
    });
  }
}
