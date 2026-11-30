/// <reference types="jest" />

/**
 * DataAuditLogTable grant tests.
 *
 * Pin the DynamoDB action and the table ARN that the append grant renders, with no index ARN and no KMS statement.
 * The append grant carries only PutItem: a widened grant lets a writer update or delete the audit trail it writes.
 */

import {
  actionsOf,
  resourcesOf,
  statementsForRole,
  type PolicyStatementJson,
}                                        from '@serverlessinbox/mail-server-cdk-shared/cdk-test-support';
import { Template }                      from 'aws-cdk-lib/assertions';
import { Table }                         from 'aws-cdk-lib/aws-dynamodb';
import * as iam                          from 'aws-cdk-lib/aws-iam';
import * as cdk                          from 'aws-cdk-lib';
import { App, BootstraplessSynthesizer } from 'aws-cdk-lib';

import { defaultCfnResource }            from '../../../utils/cfn-resource';
import { DataAuditLogTable }             from '../data-audit-log-table';

/** One statement the grant renders, reduced to what the grant decides: actions, resources and conditions. */
interface AccessStatement {
  readonly actions:   string[];
  readonly resources: unknown[];
  readonly condition: unknown;
}

const TABLE_ARN = 'arn:aws:dynamodb:us-west-2:123456789012:table/audit-log';

function createStack(): cdk.Stack {
  return new cdk.Stack(new App(), 'TestStack', {
    env:         { account: '123456789012', region: 'us-west-2' },
    synthesizer: new BootstraplessSynthesizer(),
  });
}

function summarise(statement: PolicyStatementJson): AccessStatement {
  return { actions: actionsOf(statement).sort(), resources: resourcesOf(statement), condition: statement.Condition };
}

/** The statements `grantAppend` renders on a fresh role. */
function grantedStatements(): AccessStatement[] {
  const stack = createStack();
  const table = Table.fromTableAttributes(stack, 'audit-log-table', { tableArn: TABLE_ARN, grantIndexPermissions: true });
  const role  = new iam.Role(stack, 'grantee', { assumedBy: new iam.ServicePrincipal('lambda.amazonaws.com') });

  new DataAuditLogTable(table).grantAppend(role);

  const template = Template.fromStack(stack);
  return statementsForRole(template, stack.getLogicalId(defaultCfnResource(role))).map(summarise);
}

describe('DataAuditLogTable', () => {
  it('grantAppend puts an audit row on the table itself and nothing else', () => {
    expect(grantedStatements()).toEqual([
      {
        actions:   ['dynamodb:PutItem'],
        resources: [TABLE_ARN],
        condition: undefined,
      },
    ]);
  });

  it('grantAppend adds no kms statement', () => {
    const kmsActions = grantedStatements()
      .flatMap((statement) => statement.actions)
      .filter((action) => action.startsWith('kms:'));

    expect(kmsActions).toEqual([]);
  });
});
