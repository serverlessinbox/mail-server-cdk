import * as iam                    from 'aws-cdk-lib/aws-iam';
import { Aws }                     from 'aws-cdk-lib';
import type { Construct }          from 'constructs';

import type { IAuthKeyStoreTable } from '../tables/auth-key-store-table';
import type { IPatTable }          from '../tables/data-pat-table';

/** Inputs of `EdgeFunctionRole`: the tables it reads and the shared log group it writes to. */
export interface EdgeFunctionRoleProps {
  /** Auth key store the function reads with `GetItem`; no other table is granted. */
  readonly authKeyStoreTable: IAuthKeyStoreTable;

  /** Personal access token table the function reads token rows from with `GetItem`; no other access is granted. */
  readonly patTable: IPatTable;

  /** Shared log group the function writes its logs to; log writes are granted to it in every region of the account. */
  readonly logGroupName: string;
}

/**
 * Lambda@Edge execution role of the jmap-blob-download function. Replicas keep running for about four
 * hours after the function is deleted, but on cached credentials, so they do not need the role to outlive
 * the stack. On a replacement CloudFormation creates the new role before deleting the old one, and updates
 * the edge function with the new ARN in the same operation.
 *
 * Owns its grants: reads of the JWKS and HMAC items in the auth key store, reads of personal access token lookup rows, and log writes to the configured
 * shared log group.
 */
export class EdgeFunctionRole extends iam.Role {
  constructor(scope: Construct, id: string, props: EdgeFunctionRoleProps) {
    super(scope, id, {
      assumedBy: new iam.CompositePrincipal(
        new iam.ServicePrincipal('lambda.amazonaws.com'),
        new iam.ServicePrincipal('edgelambda.amazonaws.com'),
      ),
      description: `Serverless Inbox Mailbox: jmap-blob-download Lambda@Edge role (${Aws.STACK_NAME})`,
    });

    this.grantAuthKeyStoreReads(props.authKeyStoreTable);
    this.grantPatLookupRows(props.patTable);
    this.grantConfiguredGroupLogs(props.logGroupName);
  }

  private grantAuthKeyStoreReads(authKeyStoreTable: IAuthKeyStoreTable): void {
    authKeyStoreTable.grantReadJwks(this);
    authKeyStoreTable.grantReadHmac(this);
  }

  private grantPatLookupRows(patTable: IPatTable): void {
    patTable.grantPatEdgeLookup(this);
  }

  /** Log writes to the shared log group named by `logGroupName`, in every region of the account. */
  private grantConfiguredGroupLogs(logGroupName: string): void {
    const configuredLogGroupArn = `arn:${Aws.PARTITION}:logs:*:${Aws.ACCOUNT_ID}:log-group:${logGroupName}`;

    this.addToPrincipalPolicy(new iam.PolicyStatement({
      actions:   ['logs:CreateLogGroup'],
      resources: [configuredLogGroupArn],
    }));
    this.addToPrincipalPolicy(new iam.PolicyStatement({
      actions:   ['logs:CreateLogStream', 'logs:PutLogEvents'],
      resources: [`${configuredLogGroupArn}:*`],
    }));
  }
}
