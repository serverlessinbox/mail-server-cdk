/// <reference types="jest" />

/**
 * DataTable grant tests.
 *
 * Pin the exact DynamoDB actions each grant hands out. The read and write grants cover the table and
 * its indexes but never `Scan` or PartiQL; the batch-write grant covers the table ARN only. A
 * regression widens the access of every Lambda that reads or writes a data table.
 */

import { Match, Template }               from 'aws-cdk-lib/assertions';
import { AttributeType, Table }          from 'aws-cdk-lib/aws-dynamodb';
import * as iam                          from 'aws-cdk-lib/aws-iam';
import * as cdk                          from 'aws-cdk-lib';
import { App, BootstraplessSynthesizer } from 'aws-cdk-lib';

import { defaultCfnResource }            from '../../../utils/cfn-resource';
import { DataTable }                     from '../data-tables';

type GrantMethod = 'grantRead' | 'grantReadWrite' | 'grantBatchWrite';

/** The template renders a one-element list as its scalar, so the expected statement is written the same way. */
function singleOrList<T>(values: T[]): T | T[] {
  return values.length === 1 ? values[0] : values;
}

/**
 * Asserts the single statement a role holds after `method` is granted on a data table, on the table
 * ARN and, when `withIndexes` is set, its index ARNs too.
 */
function expectGrantedStatement(method: GrantMethod, actions: string[], withIndexes = true): void {
  const stack = new cdk.Stack(new App(), 'TestStack', {
    env:         { account: '123456789012', region: 'us-west-2' },
    synthesizer: new BootstraplessSynthesizer(),
  });
  const table = new Table(stack, 'Table', { partitionKey: { name: 'pk', type: AttributeType.STRING } });
  const role  = new iam.Role(stack, 'TestRole', { assumedBy: new iam.ServicePrincipal('lambda.amazonaws.com') });

  new DataTable(table)[method](role);

  const tableArn = { 'Fn::GetAtt': [stack.getLogicalId(defaultCfnResource(table)), 'Arn'] };

  const resources = withIndexes ? [tableArn, { 'Fn::Join': ['', [tableArn, '/index/*']] }] : [tableArn];

  Template.fromStack(stack).hasResourceProperties('AWS::IAM::Policy', {
    Roles:          Match.arrayWith([{ Ref: stack.getLogicalId(defaultCfnResource(role)) }]),
    PolicyDocument: {
      Statement: Match.arrayEquals([
        Match.objectEquals({
          Action:   singleOrList(actions),
          Effect:   'Allow',
          Resource: singleOrList(resources),
        }),
      ]),
    },
  });
}

describe('DataTable', () => {
  it('grantRead grants exactly the read actions on the table and its indexes', () => {
    expectGrantedStatement('grantRead', ['dynamodb:GetItem', 'dynamodb:BatchGetItem', 'dynamodb:Query']);
  });

  it('grantReadWrite grants exactly the read and write actions on the table and its indexes', () => {
    expectGrantedStatement('grantReadWrite', [
      'dynamodb:GetItem',
      'dynamodb:BatchGetItem',
      'dynamodb:Query',
      'dynamodb:PutItem',
      'dynamodb:UpdateItem',
      'dynamodb:DeleteItem',
    ]);
  });

  it('grantBatchWrite grants exactly dynamodb:BatchWriteItem on the table ARN and not its indexes', () => {
    expectGrantedStatement('grantBatchWrite', ['dynamodb:BatchWriteItem'], false);
  });
});
