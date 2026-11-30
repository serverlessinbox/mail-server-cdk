/// <reference types="jest" />

/**
 * DataChangelogTable grant tests.
 *
 * Pin the DynamoDB actions and the table ARN each changelog grant renders, with no index ARN and no KMS statement.
 * A widened grant lets a Lambda rewrite change rows it does not record; a dropped action fails the change tracker at run time.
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
import { DataChangelogTable }            from '../data-changelog-table';

/** One statement the grant renders, reduced to what the grant decides: actions, resources and conditions. */
interface AccessStatement {
  readonly actions:   string[];
  readonly resources: unknown[];
  readonly condition: unknown;
}

type GrantMethod = 'grantRecordChanges' | 'grantReadChanges';

const TABLE_ARN = 'arn:aws:dynamodb:us-west-2:123456789012:table/changelog';

const GRANT_METHODS: readonly GrantMethod[] = ['grantRecordChanges', 'grantReadChanges'];

function createStack(): cdk.Stack {
  return new cdk.Stack(new App(), 'TestStack', {
    env:         { account: '123456789012', region: 'us-west-2' },
    synthesizer: new BootstraplessSynthesizer(),
  });
}

function summarise(statement: PolicyStatementJson): AccessStatement {
  return { actions: actionsOf(statement).sort(), resources: resourcesOf(statement), condition: statement.Condition };
}

/** The statements one grant of `method` renders on a fresh role. */
function grantedStatements(method: GrantMethod): AccessStatement[] {
  const stack = createStack();
  const table = Table.fromTableAttributes(stack, 'changelog-table', { tableArn: TABLE_ARN, grantIndexPermissions: true });
  const role  = new iam.Role(stack, 'grantee', { assumedBy: new iam.ServicePrincipal('lambda.amazonaws.com') });

  new DataChangelogTable(table)[method](role);

  const template = Template.fromStack(stack);
  return statementsForRole(template, stack.getLogicalId(defaultCfnResource(role))).map(summarise);
}

describe('DataChangelogTable', () => {
  it('grantRecordChanges reads, writes and queries the changelog table itself and no index', () => {
    expect(grantedStatements('grantRecordChanges')).toEqual([
      {
        actions:   ['dynamodb:GetItem', 'dynamodb:PutItem', 'dynamodb:Query', 'dynamodb:UpdateItem'],
        resources: [TABLE_ARN],
        condition: undefined,
      },
    ]);
  });

  it('grantReadChanges reads and queries the changelog table itself and no index', () => {
    expect(grantedStatements('grantReadChanges')).toEqual([
      {
        actions:   ['dynamodb:GetItem', 'dynamodb:Query'],
        resources: [TABLE_ARN],
        condition: undefined,
      },
    ]);
  });

  it.each(GRANT_METHODS)('%s adds no kms statement', (method) => {
    const kmsActions = grantedStatements(method)
      .flatMap((statement) => statement.actions)
      .filter((action) => action.startsWith('kms:'));

    expect(kmsActions).toEqual([]);
  });
});
