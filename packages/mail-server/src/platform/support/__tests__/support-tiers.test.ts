/**
 * Pins the action list of each support tier and of the enumeration-level actions. These lists are what
 * a support engineer can call in a customer account, so an added action widens access silently, and a
 * removed one breaks a diagnostic the support tooling relies on. Every list is compared exactly.
 */

import {
  ENUMERATION_AND_ACCOUNT_LEVEL_ACTIONS,
  SUPPORT_CONFIG_READ_TIER,
  SUPPORT_DIAG_TIER,
} from '../support-tiers';

describe('support tier actions', () => {
  it('gives the diagnostics tier only CloudWatch Logs and metrics actions', () => {
    expect(SUPPORT_DIAG_TIER.actions).toEqual([
      'logs:DescribeLogGroups',
      'logs:DescribeLogStreams',
      'logs:GetLogEvents',
      'logs:FilterLogEvents',
      'logs:GetLogGroupFields',
      'logs:StartQuery',
      'logs:GetQueryResults',
      'cloudwatch:GetMetricData',
      'cloudwatch:GetMetricStatistics',
      'cloudwatch:ListMetrics',
    ]);
  });

  it('gives the configuration-reading tier the diagnostics actions followed by its configuration reads', () => {
    expect(SUPPORT_CONFIG_READ_TIER.actions).toEqual([
      'logs:DescribeLogGroups',
      'logs:DescribeLogStreams',
      'logs:GetLogEvents',
      'logs:FilterLogEvents',
      'logs:GetLogGroupFields',
      'logs:StartQuery',
      'logs:GetQueryResults',
      'cloudwatch:GetMetricData',
      'cloudwatch:GetMetricStatistics',
      'cloudwatch:ListMetrics',
      'lambda:GetFunctionConfiguration',
      'lambda:ListFunctions',
      'lambda:ListVersionsByFunction',
      'lambda:ListAliases',
      'lambda:GetPolicy',
      'states:DescribeStateMachine',
      'states:ListStateMachines',
      'states:DescribeExecution',
      'states:ListExecutions',
      'states:GetExecutionHistory',
      'dynamodb:DescribeTable',
      'dynamodb:DescribeTimeToLive',
      'dynamodb:ListTables',
      'sqs:GetQueueAttributes',
      'sqs:ListQueues',
      'sqs:ListDeadLetterSourceQueues',
      'events:DescribeRule',
      'events:ListRules',
      'events:ListTargetsByRule',
      'ssm:GetParameter',
      'ssm:GetParameters',
      'ses:GetAccount',
      'ses:GetEmailIdentity',
      'ses:ListEmailIdentities',
      'ses:DescribeActiveReceiptRuleSet',
      'ses:GetConfigurationSetEventDestinations',
    ]);
  });

  it('lists exactly the enumeration and account-level actions that no resource tag condition can bind', () => {
    expect(ENUMERATION_AND_ACCOUNT_LEVEL_ACTIONS).toEqual([
      'logs:DescribeLogGroups',
      'cloudwatch:GetMetricData',
      'cloudwatch:GetMetricStatistics',
      'cloudwatch:ListMetrics',
      'lambda:ListFunctions',
      'lambda:ListVersionsByFunction',
      'lambda:ListAliases',
      'states:ListStateMachines',
      'states:ListExecutions',
      'dynamodb:ListTables',
      'sqs:ListQueues',
      'sqs:ListDeadLetterSourceQueues',
      'events:ListRules',
      'events:ListTargetsByRule',
      'ses:GetAccount',
      'ses:ListEmailIdentities',
    ]);
  });
});
