/// <reference types="jest" />

/**
 * DataConfigTable grant tests.
 *
 * Pin the DynamoDB action, resource ARN and conditions that each config grant renders, and that no grant adds a KMS
 * statement. A widened grant lets a Lambda write config rows it is not listed for; a dropped `LeadingKeys`,
 * `Attributes` or `ReturnValues` condition lets it write other attributes or other item kinds. Each read and read-write
 * grant omits `BatchGetItem`, because the config table is never batch-read.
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
import { DataConfigTable }               from '../data-config-table';
import type { IConfigTable }             from '../data-config-table';

/** One statement the grant renders, reduced to what the grant decides: actions, resources and conditions. */
interface AccessStatement {
  readonly actions:   string[];
  readonly resources: unknown[];
  readonly condition: unknown;
}

type GrantMethod = Exclude<keyof IConfigTable, 'tableName' | 'tableArn'>;

const TABLE_ARN = 'arn:aws:dynamodb:us-west-2:123456789012:table/config';

const GRANT_METHODS: readonly GrantMethod[] = [
  'grantRead',
  'grantReadWrite',
  'grantActiveSieveScriptUpdate',
  'grantLicenseRefresh',
  'grantActivationWrite',
  'grantActivationRead',
];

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
  const table = Table.fromTableAttributes(stack, 'config-table', { tableArn: TABLE_ARN, grantIndexPermissions: true });
  const role  = new iam.Role(stack, 'grantee', { assumedBy: new iam.ServicePrincipal('lambda.amazonaws.com') });

  new DataConfigTable(table)[method](role);

  const template = Template.fromStack(stack);
  return statementsForRole(template, stack.getLogicalId(defaultCfnResource(role))).map(summarise);
}

describe('DataConfigTable', () => {
  it('grantRead reads and queries the table and its indexes, without batch reads', () => {
    expect(grantedStatements('grantRead')).toEqual([
      {
        actions:   ['dynamodb:GetItem', 'dynamodb:Query'],
        resources: [TABLE_ARN, `${TABLE_ARN}/index/*`],
        condition: undefined,
      },
    ]);
  });

  it('grantReadWrite reads, writes and queries the table and its indexes, without batch reads', () => {
    expect(grantedStatements('grantReadWrite')).toEqual([
      {
        actions:   ['dynamodb:DeleteItem', 'dynamodb:GetItem', 'dynamodb:PutItem', 'dynamodb:Query', 'dynamodb:UpdateItem'],
        resources: [TABLE_ARN, `${TABLE_ARN}/index/*`],
        condition: undefined,
      },
    ]);
  });

  it('grantActiveSieveScriptUpdate updates only the active Sieve script pointer on account items', () => {
    expect(grantedStatements('grantActiveSieveScriptUpdate')).toEqual([
      {
        actions:   ['dynamodb:UpdateItem'],
        resources: [TABLE_ARN],
        condition: {
          'ForAllValues:StringLike':   { 'dynamodb:LeadingKeys': ['TENANT#*#ACCOUNT#*'] },
          'ForAllValues:StringEquals': {
            'dynamodb:Attributes':   ['pk', 'sk', 'activeSieveScriptId'],
            'dynamodb:ReturnValues': ['NONE'],
          },
        },
      },
    ]);
  });

  it('grantLicenseRefresh reads and writes only the license and instance-stats rows, with no index, query, delete or batch read', () => {
    expect(grantedStatements('grantLicenseRefresh')).toEqual([
      {
        actions:   ['dynamodb:GetItem', 'dynamodb:PutItem', 'dynamodb:UpdateItem'],
        resources: [TABLE_ARN],
        condition: {
          'ForAllValues:StringLike': { 'dynamodb:LeadingKeys': ['LICENSE', 'INSTANCE#STATS'] },
        },
      },
    ]);
  });

  it('grantActivationWrite adds accountIds to a month row of the activation key only, with no read, put or delete', () => {
    expect(grantedStatements('grantActivationWrite')).toEqual([
      {
        actions:   ['dynamodb:UpdateItem'],
        resources: [TABLE_ARN],
        condition: {
          'ForAllValues:StringLike':   { 'dynamodb:LeadingKeys': ['INSTANCE#ACTIVATION'] },
          'ForAllValues:StringEquals': {
            'dynamodb:Attributes':   ['pk', 'sk', 'accountIds'],
            'dynamodb:ReturnValues': ['NONE'],
          },
        },
      },
    ]);
  });

  it('grantActivationRead reads a month row of the activation key only, with no index, query or write', () => {
    expect(grantedStatements('grantActivationRead')).toEqual([
      {
        actions:   ['dynamodb:GetItem'],
        resources: [TABLE_ARN],
        condition: {
          'ForAllValues:StringLike': { 'dynamodb:LeadingKeys': ['INSTANCE#ACTIVATION'] },
        },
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
