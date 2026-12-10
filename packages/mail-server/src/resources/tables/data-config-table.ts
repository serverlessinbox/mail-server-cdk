import { ITable }                from 'aws-cdk-lib/aws-dynamodb';
import { Grant, IGrantable }     from 'aws-cdk-lib/aws-iam';

import { DataTable, IDataTable } from './data-tables';

/**
 * The config table's handle: the shared {@link IDataTable} grants plus the grants only the config table needs.
 */
export interface IConfigTable extends IDataTable {
  /**
   * Grants `grantee` `dynamodb:UpdateItem` on account items only, to set or clear the `activeSieveScriptId` pointer.
   * The item key must match the account key shape; the only attributes that may be written are the key attributes
   * and the pointer; `ReturnValues` must be `NONE`. No read, put or delete is granted here.
   */
  grantActiveSieveScriptUpdate(grantee: IGrantable): void;

  /**
   * Grants `grantee` `dynamodb:GetItem`, `dynamodb:PutItem` and `dynamodb:UpdateItem` on the license and instance-stats
   * rows only, to read and write the stored license and its stats. No index, query, delete or batch read is granted here.
   */
  grantLicenseRefresh(grantee: IGrantable): void;

  /**
   * Grants `grantee` `dynamodb:UpdateItem` on the activation waiting-set rows only, to add opaque account ids to a month's
   * set. The item key must be the install-wide activation key; the only attributes that may be written are the key attributes
   * and `accountIds`; `ReturnValues` must be `NONE`. No read, put or delete is granted here.
   */
  grantActivationWrite(grantee: IGrantable): void;

  /**
   * Grants `grantee` `dynamodb:GetItem` on the activation waiting-set rows only, to read a month's set. No index, query,
   * write or delete is granted here.
   */
  grantActivationRead(grantee: IGrantable): void;
}

/**
 * Wraps the config table imported (by ARN) from the data sub-stack. Adds the config-only grants to the shared
 * {@link DataTable} grants and narrows its read and read-write grants. A plain class, not a construct: it adds no node
 * of its own to the construct tree.
 */
export class DataConfigTable extends DataTable implements IConfigTable {
  constructor(table: ITable) {
    super(table);
  }

  /** Omits `dynamodb:BatchGetItem`: the config table is never batch-read. */
  public grantRead(grantee: IGrantable): void {
    Grant.addToPrincipal({
      grantee,
      actions:      ['dynamodb:GetItem', 'dynamodb:Query'],
      resourceArns: [this.tableArn, `${this.tableArn}/index/*`],
    });
  }

  /** Omits `dynamodb:BatchGetItem`: the config table is never batch-read. */
  public grantReadWrite(grantee: IGrantable): void {
    Grant.addToPrincipal({
      grantee,
      actions:      ['dynamodb:GetItem', 'dynamodb:Query', 'dynamodb:PutItem', 'dynamodb:UpdateItem', 'dynamodb:DeleteItem'],
      resourceArns: [this.tableArn, `${this.tableArn}/index/*`],
    });
  }

  public grantActiveSieveScriptUpdate(grantee: IGrantable): void {
    Grant.addToPrincipal({
      grantee,
      actions:      ['dynamodb:UpdateItem'],
      resourceArns: [this.tableArn],
      conditions:   {
        'ForAllValues:StringLike':   { 'dynamodb:LeadingKeys': ['TENANT#*#ACCOUNT#*'] },
        'ForAllValues:StringEquals': {
          'dynamodb:Attributes':   ['pk', 'sk', 'activeSieveScriptId'],
          'dynamodb:ReturnValues': ['NONE'],
        },
      },
    });
  }

  public grantLicenseRefresh(grantee: IGrantable): void {
    Grant.addToPrincipal({
      grantee,
      actions:      ['dynamodb:GetItem', 'dynamodb:PutItem', 'dynamodb:UpdateItem'],
      resourceArns: [this.tableArn],
      conditions:   {
        'ForAllValues:StringLike': { 'dynamodb:LeadingKeys': ['LICENSE', 'INSTANCE#STATS'] },
      },
    });
  }

  public grantActivationWrite(grantee: IGrantable): void {
    Grant.addToPrincipal({
      grantee,
      actions:      ['dynamodb:UpdateItem'],
      resourceArns: [this.tableArn],
      conditions:   {
        'ForAllValues:StringLike':   { 'dynamodb:LeadingKeys': ['INSTANCE#ACTIVATION'] },
        'ForAllValues:StringEquals': {
          'dynamodb:Attributes':   ['pk', 'sk', 'accountIds'],
          'dynamodb:ReturnValues': ['NONE'],
        },
      },
    });
  }

  public grantActivationRead(grantee: IGrantable): void {
    Grant.addToPrincipal({
      grantee,
      actions:      ['dynamodb:GetItem'],
      resourceArns: [this.tableArn],
      conditions:   {
        'ForAllValues:StringLike': { 'dynamodb:LeadingKeys': ['INSTANCE#ACTIVATION'] },
      },
    });
  }
}
