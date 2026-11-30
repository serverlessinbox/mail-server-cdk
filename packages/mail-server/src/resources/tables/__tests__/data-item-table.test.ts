/// <reference types="jest" />

/**
 * DataItemTable grant tests.
 *
 * Pin the DynamoDB actions, the table ARN and the leading-key condition that the push subscription prune grant renders,
 * and that it adds no KMS statement. A dropped `LeadingKeys` condition lets the prune delete rows outside the push
 * subscription and tenant count keys.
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
import { DataItemTable }                 from '../data-item-table';

/** One statement the grant renders, reduced to what the grant decides: actions, resources and conditions. */
interface AccessStatement {
  readonly actions:   string[];
  readonly resources: unknown[];
  readonly condition: unknown;
}

const TABLE_ARN = 'arn:aws:dynamodb:us-west-2:123456789012:table/item';

function createStack(): cdk.Stack {
  return new cdk.Stack(new App(), 'TestStack', {
    env:         { account: '123456789012', region: 'us-west-2' },
    synthesizer: new BootstraplessSynthesizer(),
  });
}

function summarise(statement: PolicyStatementJson): AccessStatement {
  return { actions: actionsOf(statement).sort(), resources: resourcesOf(statement), condition: statement.Condition };
}

/** The statements `grantPushSubscriptionPrune` renders on a fresh role. */
function grantedStatements(): AccessStatement[] {
  const stack = createStack();
  const table = Table.fromTableAttributes(stack, 'item-table', { tableArn: TABLE_ARN, grantIndexPermissions: true });
  const role  = new iam.Role(stack, 'grantee', { assumedBy: new iam.ServicePrincipal('lambda.amazonaws.com') });

  new DataItemTable(table).grantPushSubscriptionPrune(role);

  const template = Template.fromStack(stack);
  return statementsForRole(template, stack.getLogicalId(defaultCfnResource(role))).map(summarise);
}

describe('DataItemTable', () => {
  it('grantPushSubscriptionPrune updates and deletes only push subscription owner rows and the tenant push count row', () => {
    expect(grantedStatements()).toEqual([
      {
        actions:   ['dynamodb:DeleteItem', 'dynamodb:UpdateItem'],
        resources: [TABLE_ARN],
        condition: {
          'ForAllValues:StringLike': { 'dynamodb:LeadingKeys': ['TENANT#*#PUSH_SUB_OWNER#*', 'TENANT#*#PUSH_TENANT_COUNT'] },
        },
      },
    ]);
  });

  it('grantPushSubscriptionPrune adds no kms statement', () => {
    const kmsActions = grantedStatements()
      .flatMap((statement) => statement.actions)
      .filter((action) => action.startsWith('kms:'));

    expect(kmsActions).toEqual([]);
  });
});
