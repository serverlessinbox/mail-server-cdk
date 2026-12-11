/// <reference types="jest" />

/**
 * AdminApiLambda wrapper tests.
 *
 * Pins the IAM scope of every statement the wrapper grants: identity-management SES actions on
 * the identity ARN pattern, ses:SendEmail (which binds to both the identity and configuration-set
 * resource types) on both ARNs, account-level actions on '*', Route53 writes limited by condition
 * keys, and execute-api:Invoke limited to exact method and path on the vendor account. A widened
 * statement stays green in synth and tsc, so these assertions are the only guard.
 *
 * The environment variable names are literals on purpose: the Lambda runtime reads them, so a
 * rename in the wrapper must fail here.
 */

import { ServerlessInboxTagKeys, StackIdentity, VENDOR_ACCOUNT_ID }             from '@serverlessinbox/mail-server-cdk-shared';
import { Match, Template }                                                      from 'aws-cdk-lib/assertions';
import { Table, AttributeType, TableEncryption }                                from 'aws-cdk-lib/aws-dynamodb';
import { Function as LambdaFunction }                                           from 'aws-cdk-lib/aws-lambda';
import { Bucket }                                                               from 'aws-cdk-lib/aws-s3';
import type * as cdk                                                            from 'aws-cdk-lib';

import type { ILicenseRefresher }                                               from '../../../contracts/license-refresher';
import type { IStateChangeFanout }                                              from '../../../contracts/state-change-fanout';
import { DataBlobStore }                                                        from '../../buckets/data-blob-store';
import { AuditEventsQueue }                                                     from '../../queues/audit-events-queue';
import { DeadLetterQueue }                                                      from '../../queues/dead-letter-queue';
import { EmailProcessingQueue }                                                 from '../../queues/email-processing-queue';
import { EmailSendingQueue }                                                    from '../../queues/email-sending-queue';
import { DataChangelogTable }                                                   from '../../tables/data-changelog-table';
import { DataTable }                                                            from '../../tables/data-tables';
import { MailLogTable }                                                         from '../../tables/mail-log-table';
import { AdminApiLambda, type AdminApiFailedMessages,
  type AdminApiLambdaProps }                                                    from '../admin-api-lambda';

import { expectGrantedOnceTo, fakePatTable }                                    from './lambda-wrapper-fakes';
import { arrangeWrapperStack, onlyLambdaOf }                                    from './lambda-wrapper-helpers';

/** The actions a dead-letter queue's sample, redrive and purge grants add up to. */
const SAMPLE_REDRIVE_PURGE = [
  'sqs:CancelMessageMoveTask', 'sqs:DeleteMessage', 'sqs:GetQueueAttributes', 'sqs:ListDeadLetterSourceQueues',
  'sqs:ListMessageMoveTasks', 'sqs:PurgeQueue', 'sqs:ReceiveMessage', 'sqs:StartMessageMoveTask',
];

/** The actions the sample, delete and purge grants of the SES events queue add up to. */
const SAMPLE_DELETE_PURGE = [
  'sqs:DeleteMessage', 'sqs:GetQueueAttributes', 'sqs:ListDeadLetterSourceQueues', 'sqs:ListMessageMoveTasks',
  'sqs:PurgeQueue', 'sqs:ReceiveMessage',
];

/** The actions the sample and purge grants of the search-indexing queue add up to. */
const SAMPLE_PURGE = ['sqs:GetQueueAttributes', 'sqs:ListDeadLetterSourceQueues', 'sqs:ListMessageMoveTasks', 'sqs:PurgeQueue', 'sqs:ReceiveMessage'];

/** One statement of a rendered IAM policy document, as the assertions read it. */
interface PolicyStatementShape {
  readonly Action:   string | string[];
  readonly Resource: unknown;
}

/** An `AWS::IAM::Policy` resource as the template carries it. */
interface PolicyResourceShape {
  readonly Properties: { readonly PolicyDocument: { readonly Statement: PolicyStatementShape[] } };
}

/** An `AWS::IAM::ManagedPolicy` resource: the roles it is attached to. */
interface ManagedPolicyResourceShape {
  readonly Properties: { readonly Roles: unknown };
}

/** An `AWS::IAM::Role` resource: the managed policies attached to it, when it has any. */
interface RoleResourceShape {
  readonly Properties: { readonly ManagedPolicyArns?: unknown };
}

/** An `AWS::Lambda::Function` resource: the role it runs as. */
interface LambdaFunctionResourceShape {
  readonly Properties: { readonly Role: { readonly 'Fn::GetAtt': [string, string] } };
}

function rootStackIdOf(stack: cdk.Stack): unknown {
  return stack.resolve(StackIdentity.guid);
}

describe('AdminApiLambda IAM scoping', () => {
  let stack: cdk.Stack;
  let lambda: AdminApiLambda;
  let patTable: ReturnType<typeof fakePatTable>;
  let itemTableArnOf: unknown;
  let changelogTableArnOf: unknown;
  let failed: AdminApiFailedMessages;
  let baseProps: AdminApiLambdaProps;

  beforeEach(() => {
    patTable          = fakePatTable('pat-table');
    const arrangement = arrangeWrapperStack();
    stack             = arrangement.stack;

    const configTable = new DataTable(new Table(stack, 'config-table', {
      partitionKey: { name: 'pk', type: AttributeType.STRING },
    }));
    const itemTable = new DataTable(new Table(stack, 'item-table', {
      partitionKey: { name: 'pk', type: AttributeType.STRING },
    }));
    const auditLogTable = new DataTable(new Table(stack, 'audit-log-table', {
      partitionKey: { name: 'pk', type: AttributeType.STRING },
    }));
    const changelogTable = new DataChangelogTable(new Table(stack, 'changelog-table', {
      partitionKey: { name: 'pk', type: AttributeType.STRING },
    }));
    const mailFeedbackTable = new DataTable(new Table(stack, 'mail-feedback-table', {
      partitionKey: { name: 'pk', type: AttributeType.STRING },
    }));
    const blobStore                   = new DataBlobStore(new Bucket(stack, 'blob-store'));
    const emailSubmissionQueue        = new EmailSendingQueue(stack, 'email-submission-queue', { encryption: { kind: 'aws-managed' } });
    const auditEventsQueue            = new AuditEventsQueue(stack, 'audit-events-queue', { encryption: { kind: 'aws-managed' } });
    const identityProvisionerFunction = LambdaFunction.fromFunctionArn(
      stack,
      'identity-provisioner-ref',
      'arn:aws:lambda:us-west-2:123456789012:function:identity-provisioner',
    );

    itemTableArnOf      = stack.resolve(itemTable.tableArn);
    changelogTableArnOf = stack.resolve(changelogTable.tableArn);

    const processor = LambdaFunction.fromFunctionArn(
      stack,
      'ses-event-processor-ref',
      'arn:aws:lambda:us-west-2:123456789012:function:ses-event-processor',
    );
    failed = {
      inboundMail:       new DeadLetterQueue(stack, 'failed-inbound-mail', { encryption: { kind: 'aws-managed' } }),
      inboundMailSource: new EmailProcessingQueue(stack, 'email-processing-queue', { encryption: { kind: 'aws-managed' } }),
      outboundMail:      new DeadLetterQueue(stack, 'failed-outbound-mail', { encryption: { kind: 'aws-managed' } }),
      auditEvents:       new DeadLetterQueue(stack, 'failed-audit-events', { encryption: { kind: 'aws-managed' } }),
      sesEvents:         new DeadLetterQueue(stack, 'failed-ses-events', { encryption: { kind: 'aws-managed' } }),
      searchIndexing:    new DeadLetterQueue(stack, 'failed-search-indexing', { encryption: { kind: 'aws-managed' } }),
      sesEventReplay:    {
        functionName: 'ses-event-processor',
        grantReplay:  (grantee) => processor.grantInvoke(grantee),
      },
    };

    baseProps = {
      configTable,
      itemTable,
      auditLogTable,
      changelogTable,
      mailFeedbackTable,
      mailLogTable: new MailLogTable(stack, 'mail-log-table', { encryption: TableEncryption.AWS_MANAGED }),
      patTable,
      blobStore,
      emailSubmissionQueue,
      auditEventsQueue,
      artifactResolver:    arrangement.artifactResolver,
      identityProvisioner: identityProvisionerFunction,
      sesRuleSetName:      'test-rule-set',
      sesConfigSetName:    'test-config-set',
      systemSenderAddress: 'noreply@example.com',
      vendorLink:          { vendorAccountIds: [VENDOR_ACCOUNT_ID], stackIdentityTagKey: ServerlessInboxTagKeys.rootStack },
      failedMessages:      failed,
    };
    lambda = new AdminApiLambda(stack, 'admin-api', baseProps);
  });

  /** The ARN a queue's URL token resolves to, as a grant renders it in the template. */
  function queueArnOf(queueUrl: string): unknown {
    return { 'Fn::GetAtt': [(stack.resolve(queueUrl) as { Ref: string }).Ref, 'Arn'] }; // conversion: boundary: a resolved queue URL token is a Ref in the template
  }

  /** The logical ID of the role the admin API Lambda runs as. */
  function adminApiRoleIdOf(template: Template): string {
    const functions = template.findResources('AWS::Lambda::Function') as Record<string, LambdaFunctionResourceShape>; // conversion: boundary: synthesized template JSON read by the assertion

    return functions[onlyLambdaOf(template).logicalId].Properties.Role['Fn::GetAtt'][0];
  }

  /** The `Ref` the template gives a queue's URL, as the environment carries it. */
  function refTo(queueUrl: string): { Ref: string } {
    return { Ref: (stack.resolve(queueUrl) as { Ref: string }).Ref }; // conversion: boundary: a resolved queue URL token is a Ref in the template
  }

  /** Every statement of every policy document in the template, inline or managed. */
  function statementsOf(template: Template): PolicyStatementShape[] {
    const inline  = template.findResources('AWS::IAM::Policy') as Record<string, PolicyResourceShape>; // conversion: boundary: synthesized template JSON read by the assertion
    const managed = template.findResources('AWS::IAM::ManagedPolicy') as Record<string, PolicyResourceShape>; // conversion: boundary: synthesized template JSON read by the assertion

    return [...Object.values(inline), ...Object.values(managed)]
      .flatMap((policy) => [...policy.Properties.PolicyDocument.Statement]);
  }

  /** The sorted, de-duplicated actions the role holds on one resource. */
  function actionsOn(template: Template, resource: unknown): string[] {
    const actions = statementsOf(template)
      .filter((statement) => [statement.Resource].flat().some((candidate) => JSON.stringify(candidate) === JSON.stringify(resource)))
      .flatMap((statement) => [statement.Action].flat());

    return [...new Set(actions)].sort();
  }

  it('passes the six failed-message variables, each resolving to the queue or processor it names', () => {
    expect(onlyLambdaOf(Template.fromStack(stack)).environment).toMatchObject({
      FAILED_MESSAGES_INBOUND_QUEUE_URL:         refTo(failed.inboundMail.queueUrl),
      FAILED_MESSAGES_SENDING_QUEUE_URL:         refTo(failed.outboundMail.queueUrl),
      FAILED_MESSAGES_AUDIT_QUEUE_URL:           refTo(failed.auditEvents.queueUrl),
      FAILED_MESSAGES_SES_EVENTS_QUEUE_URL:      refTo(failed.sesEvents.queueUrl),
      FAILED_MESSAGES_SEARCH_INDEXING_QUEUE_URL: refTo(failed.searchIndexing.queueUrl),
      SES_EVENT_PROCESSOR_FUNCTION_NAME:         'ses-event-processor',
    });
  });

  it('grants each dead-letter queue the actions of the operations the admin API runs on it', () => {
    const template = Template.fromStack(stack);

    expect(actionsOn(template, queueArnOf(failed.inboundMail.queueUrl))).toEqual(SAMPLE_REDRIVE_PURGE);
    expect(actionsOn(template, queueArnOf(failed.outboundMail.queueUrl))).toEqual(SAMPLE_REDRIVE_PURGE);
    expect(actionsOn(template, queueArnOf(failed.auditEvents.queueUrl))).toEqual(SAMPLE_REDRIVE_PURGE);
    expect(actionsOn(template, queueArnOf(failed.sesEvents.queueUrl))).toEqual(SAMPLE_DELETE_PURGE);
    expect(actionsOn(template, queueArnOf(failed.searchIndexing.queueUrl))).toEqual(SAMPLE_PURGE);
  });

  it('grants sqs:SendMessage on the incoming-mail source queue and nothing else there', () => {
    const template = Template.fromStack(stack);

    expect(actionsOn(template, stack.resolve(failed.inboundMailSource.queueArn))).toEqual(['sqs:SendMessage']);
  });

  it('invokes the SES event processor through lambda:InvokeFunction on its ARN alone', () => {
    const template = Template.fromStack(stack);

    expect(actionsOn(template, 'arn:aws:lambda:us-west-2:123456789012:function:ses-event-processor')).toEqual(['lambda:InvokeFunction']);
  });

  it('grants sqs:PurgeQueue on exactly the five dead-letter queues', () => {
    const template     = Template.fromStack(stack);
    const purgeTargets = statementsOf(template)
      .filter((statement) => [statement.Action].flat().includes('sqs:PurgeQueue'))
      .flatMap((statement) => [statement.Resource].flat());

    expect(purgeTargets).toHaveLength(5);
    expect(purgeTargets).toEqual(expect.arrayContaining([
      queueArnOf(failed.inboundMail.queueUrl),
      queueArnOf(failed.outboundMail.queueUrl),
      queueArnOf(failed.auditEvents.queueUrl),
      queueArnOf(failed.sesEvents.queueUrl),
      queueArnOf(failed.searchIndexing.queueUrl),
    ]));
  });

  it('grants sqs:StartMessageMoveTask on exactly three queues: inbound mail, outbound mail and audit events', () => {
    const template    = Template.fromStack(stack);
    const moveTargets = statementsOf(template)
      .filter((statement) => [statement.Action].flat().includes('sqs:StartMessageMoveTask'))
      .flatMap((statement) => [statement.Resource].flat());

    expect(moveTargets).toHaveLength(3);
    expect(moveTargets).toEqual(expect.arrayContaining([
      queueArnOf(failed.inboundMail.queueUrl),
      queueArnOf(failed.outboundMail.queueUrl),
      queueArnOf(failed.auditEvents.queueUrl),
    ]));
  });

  it('scopes identity-management SES actions to the identity ARN pattern only', () => {
    const template = Template.fromStack(stack);
    template.hasResourceProperties('AWS::IAM::Policy', {
      PolicyDocument: {
        Statement: Match.arrayWith([
          Match.objectLike({
            Action: [
              'ses:CreateEmailIdentity',
              'ses:GetEmailIdentity',
              'ses:DeleteEmailIdentity',
              'ses:PutEmailIdentityDkimSigningAttributes',
            ],
            Resource: {
              'Fn::Join': [
                '',
                ['arn:', { Ref: 'AWS::Partition' }, ':ses:', { Ref: 'AWS::Region' }, ':', { Ref: 'AWS::AccountId' }, ':identity/*'],
              ],
            },
          }),
        ]),
      },
    });
  });

  it('scopes ses:TagResource to its own pair of statements: a request carrying the root stack id, or only its name', () => {
    const template    = Template.fromStack(stack);
    const rootStackId = rootStackIdOf(stack);
    const identityArn = {
      'Fn::Join': ['', ['arn:', { Ref: 'AWS::Partition' }, ':ses:', { Ref: 'AWS::Region' }, ':', { Ref: 'AWS::AccountId' }, ':identity/*']],
    };
    const tagKeys    = { 'aws:TagKeys': [ServerlessInboxTagKeys.rootStack, ServerlessInboxTagKeys.rootStackId] };
    const conditions = [
      Match.objectEquals({
        StringEquals:                { [`aws:RequestTag/${ServerlessInboxTagKeys.rootStackId}`]: rootStackId },
        'ForAllValues:StringEquals': tagKeys,
      }),
      Match.objectEquals({
        StringEquals:                { [`aws:RequestTag/${ServerlessInboxTagKeys.rootStack}`]: { Ref: 'AWS::StackName' } },
        Null:                        { [`aws:RequestTag/${ServerlessInboxTagKeys.rootStackId}`]: 'true' },
        'ForAllValues:StringEquals': tagKeys,
      }),
    ];
    for (const Condition of conditions) {
      template.hasResourceProperties('AWS::IAM::Policy', {
        PolicyDocument: {
          Statement: Match.arrayWith([
            Match.objectLike({ Action: 'ses:TagResource', Resource: identityArn, Condition }),
          ]),
        },
      });
    }
  });

  it('lets the admin API enumerate resources by tag', () => {
    Template.fromStack(stack).hasResourceProperties('AWS::IAM::Policy', {
      PolicyDocument: {
        Statement: Match.arrayWith([
          Match.objectLike({ Action: 'tag:GetResources', Effect: 'Allow', Resource: '*' }),
        ]),
      },
    });
  });

  it('deletes sieve scripts under the sieve prefix and lists that prefix', () => {
    Template.fromStack(stack).hasResourceProperties('AWS::IAM::Policy', {
      PolicyDocument: {
        Statement: Match.arrayWith([
          Match.objectEquals({
            Action:   's3:DeleteObject',
            Effect:   'Allow',
            Resource: { 'Fn::Join': ['', [Match.anyValue(), '/tenants/*/accounts/*/sieve/*']] },
          }),
          Match.objectLike({
            Action:    's3:ListBucket',
            Condition: { StringLike: { 's3:prefix': 'tenants/*/accounts/*/sieve/*' } },
            Effect:    'Allow',
          }),
        ]),
      },
    });
  });

  it('reads, writes and deletes email blobs under the email prefix and lists that prefix', () => {
    Template.fromStack(stack).hasResourceProperties('AWS::IAM::Policy', {
      PolicyDocument: {
        Statement: Match.arrayWith([
          Match.objectEquals({
            Action:   ['s3:GetObject', 's3:PutObject', 's3:DeleteObject'],
            Effect:   'Allow',
            Resource: { 'Fn::Join': ['', [Match.anyValue(), '/tenants/*/accounts/*/emails/*']] },
          }),
          Match.objectLike({
            Action:    's3:ListBucket',
            Condition: { StringLike: { 's3:prefix': 'tenants/*/accounts/*/emails/*' } },
            Effect:    'Allow',
          }),
        ]),
      },
    });
  });

  it('deletes contact blobs under the contact prefix and lists that prefix, with no read or write on it', () => {
    const template = Template.fromStack(stack);
    template.hasResourceProperties('AWS::IAM::Policy', {
      PolicyDocument: {
        Statement: Match.arrayWith([
          Match.objectEquals({
            Action:   's3:DeleteObject',
            Effect:   'Allow',
            Resource: { 'Fn::Join': ['', [Match.anyValue(), '/tenants/*/accounts/*/contacts/*']] },
          }),
          Match.objectLike({
            Action:    's3:ListBucket',
            Condition: { StringLike: { 's3:prefix': 'tenants/*/accounts/*/contacts/*' } },
            Effect:    'Allow',
          }),
        ]),
      },
    });
    const contactObjectActions = statementsOf(template)
      .filter((statement) => JSON.stringify(statement.Resource).includes('/tenants/*/accounts/*/contacts/*'))
      .flatMap((statement) => [statement.Action].flat());

    expect(contactObjectActions).toEqual(['s3:DeleteObject']);
  });

  it('sets PAT_TABLE_NAME and requests the principal-revoke grant on the token table for itself', () => {
    Template.fromStack(stack).hasResourceProperties('AWS::Lambda::Function', {
      Environment: { Variables: Match.objectLike({ PAT_TABLE_NAME: 'pat-table' }) },
    });
    expectGrantedOnceTo(patTable.grantPatRevokeForPrincipal, lambda);
  });

  it('sets ROOT_STACK_ID to the stack guid', () => {
    Template.fromStack(stack).hasResourceProperties('AWS::Lambda::Function', {
      Environment: { Variables: Match.objectLike({ ROOT_STACK_ID: rootStackIdOf(stack) }) },
    });
  });

  it('scopes ses:SendEmail to its own statement covering both the identity and configuration-set ARNs', () => {
    const template = Template.fromStack(stack);
    template.hasResourceProperties('AWS::IAM::Policy', {
      PolicyDocument: {
        Statement: Match.arrayWith([
          Match.objectLike({
            Action:   'ses:SendEmail',
            Resource: [
              {
                'Fn::Join': [
                  '',
                  ['arn:', { Ref: 'AWS::Partition' }, ':ses:', { Ref: 'AWS::Region' }, ':', { Ref: 'AWS::AccountId' }, ':identity/*'],
                ],
              },
              {
                'Fn::Join': [
                  '',
                  [
                    'arn:', { Ref: 'AWS::Partition' }, ':ses:',
                    { Ref: 'AWS::Region' },
                    ':',
                    { Ref: 'AWS::AccountId' },
                    ':configuration-set/test-config-set',
                  ],
                ],
              },
            ],
          }),
        ]),
      },
    });
  });

  it('leaves account-level SES actions on a wildcard resource', () => {
    const template = Template.fromStack(stack);
    template.hasResourceProperties('AWS::IAM::Policy', {
      PolicyDocument: {
        Statement: Match.arrayWith([
          Match.objectLike({
            Action: Match.arrayWith([
              'ses:GetAccount',
              'ses:GetSendStatistics',
              'ses:ListEmailIdentities',
            ]),
            Resource: '*',
          }),
        ]),
      },
    });
  });

  it('grants ses:PutAccountDetails on a wildcard resource', () => {
    const template = Template.fromStack(stack);
    template.hasResourceProperties('AWS::IAM::Policy', {
      PolicyDocument: {
        Statement: Match.arrayWith([
          Match.objectLike({
            Action:   'ses:PutAccountDetails',
            Resource: '*',
          }),
        ]),
      },
    });
  });

  it('scopes execute-api:Invoke to exactly grant-resource and revoke-resource on the vendor account', () => {
    const template = Template.fromStack(stack);
    template.hasResourceProperties('AWS::IAM::Policy', {
      PolicyDocument: {
        Statement: Match.arrayWith([
          Match.objectLike({
            Action:   'execute-api:Invoke',
            Resource: [
              { 'Fn::Join': ['', ['arn:', { Ref: 'AWS::Partition' }, `:execute-api:*:${VENDOR_ACCOUNT_ID}:*/*/POST/grant-resource`]] },
              { 'Fn::Join': ['', ['arn:', { Ref: 'AWS::Partition' }, `:execute-api:*:${VENDOR_ACCOUNT_ID}:*/*/POST/revoke-resource`]] },
            ],
          }),
        ]),
      },
    });
  });

  it('sets SYSTEM_SENDER_ADDRESS to the system sender address prop', () => {
    Template.fromStack(stack).hasResourceProperties('AWS::Lambda::Function', {
      Environment: { Variables: Match.objectLike({ SYSTEM_SENDER_ADDRESS: 'noreply@example.com' }) },
    });
  });

  it('sets SES_RULE_SET_NAME and grants ses:DescribeActiveReceiptRuleSet on a wildcard resource', () => {
    const template = Template.fromStack(stack);
    template.hasResourceProperties('AWS::Lambda::Function', {
      Environment: { Variables: Match.objectLike({ SES_RULE_SET_NAME: 'test-rule-set' }) },
    });
    template.hasResourceProperties('AWS::IAM::Policy', {
      PolicyDocument: {
        Statement: Match.arrayWith([
          Match.objectLike({ Action: 'ses:DescribeActiveReceiptRuleSet', Resource: '*' }),
        ]),
      },
    });
  });

  it('enableStateChangeFanout sets WEBSOCKET_BROADCAST_FUNCTION_NAME and lets the state-change fan-out grant itself invokable', () => {
    const stateChangeFanout: IStateChangeFanout = { functionName: 'fanout-function', grantInvoke: jest.fn() };

    lambda.enableStateChangeFanout(stateChangeFanout);

    Template.fromStack(stack).hasResourceProperties('AWS::Lambda::Function', {
      Environment: { Variables: Match.objectLike({ WEBSOCKET_BROADCAST_FUNCTION_NAME: 'fanout-function' }) },
    });
    expect(stateChangeFanout.grantInvoke).toHaveBeenCalledWith(lambda);
  });

  it('given a licenseRefresher prop, sets LICENSE_REFRESHER_FUNCTION_NAME and lets the license refresher grant the lambda invokable', () => {
    const licenseRefresher: ILicenseRefresher = { functionName: 'refresher-function', grantInvoke: jest.fn() };

    const withRefresher = new AdminApiLambda(stack, 'admin-api-with-refresher', { ...baseProps, licenseRefresher });

    Template.fromStack(stack).hasResourceProperties('AWS::Lambda::Function', {
      Environment: { Variables: Match.objectLike({ LICENSE_REFRESHER_FUNCTION_NAME: 'refresher-function' }) },
    });
    expect(licenseRefresher.grantInvoke).toHaveBeenCalledWith(withRefresher);
  });

  it('without a licenseRefresher prop, sets no LICENSE_REFRESHER_FUNCTION_NAME on any function', () => {
    Template.fromStack(stack).resourcePropertiesCountIs('AWS::Lambda::Function', {
      Environment: { Variables: Match.objectLike({ LICENSE_REFRESHER_FUNCTION_NAME: Match.anyValue() }) },
    }, 0);
  });

  it('sets STACK_IDENTITY_TAG_VALUE to the deploy-time stack name', () => {
    const template = Template.fromStack(stack);
    template.hasResourceProperties('AWS::Lambda::Function', {
      Environment: {
        Variables: Match.objectLike({
          STACK_IDENTITY_TAG_VALUE: { Ref: 'AWS::StackName' },
        }),
      },
    });
  });

  it('sets STACK_IDENTITY_TAG_KEY to ServerlessInboxTagKeys.rootStack', () => {
    const template = Template.fromStack(stack);
    template.hasResourceProperties('AWS::Lambda::Function', {
      Environment: {
        Variables: Match.objectLike({
          STACK_IDENTITY_TAG_KEY: ServerlessInboxTagKeys.rootStack,
        }),
      },
    });
  });

  it('scopes underscore-prefixed Route53 records (DKIM, DMARC) with record-name conditions', () => {
    const template = Template.fromStack(stack);
    template.hasResourceProperties('AWS::IAM::Policy', {
      PolicyDocument: {
        Statement: Match.arrayWith([
          Match.objectLike({
            Action:    'route53:ChangeResourceRecordSets',
            Resource:  { 'Fn::Join': ['', ['arn:', { Ref: 'AWS::Partition' }, ':route53:::hostedzone/*']] },
            Condition: Match.objectLike({
              'ForAllValues:StringLike': Match.objectLike({
                'route53:ChangeResourceRecordSetsNormalizedRecordNames': ['*._domainkey.*', '_dmarc.*'],
              }),
            }),
          }),
        ]),
      },
    });
  });

  it('restricts underscore-prefixed Route53 records to CNAME and TXT types', () => {
    const template = Template.fromStack(stack);
    template.hasResourceProperties('AWS::IAM::Policy', {
      PolicyDocument: {
        Statement: Match.arrayWith([
          Match.objectLike({
            Action:    'route53:ChangeResourceRecordSets',
            Condition: Match.objectLike({
              'ForAllValues:StringLike': Match.objectLike({
                'route53:ChangeResourceRecordSetsNormalizedRecordNames': ['*._domainkey.*', '_dmarc.*'],
              }),
              'ForAllValues:StringEquals': Match.objectLike({
                'route53:ChangeResourceRecordSetsRecordTypes': ['CNAME', 'TXT'],
              }),
            }),
          }),
        ]),
      },
    });
  });

  it('restricts Route53 ChangeResourceRecordSets to UPSERT and DELETE actions only', () => {
    const template = Template.fromStack(stack);
    template.hasResourceProperties('AWS::IAM::Policy', {
      PolicyDocument: {
        Statement: Match.arrayWith([
          Match.objectLike({
            Action:    'route53:ChangeResourceRecordSets',
            Condition: Match.objectLike({
              'ForAllValues:StringEquals': Match.objectLike({
                'route53:ChangeResourceRecordSetsActions': ['UPSERT', 'DELETE'],
              }),
            }),
          }),
        ]),
      },
    });
  });

  it('includes an explicit deny for ACME challenge records', () => {
    const template = Template.fromStack(stack);
    template.hasResourceProperties('AWS::IAM::Policy', {
      PolicyDocument: {
        Statement: Match.arrayWith([
          Match.objectLike({
            Effect:    'Deny',
            Action:    'route53:ChangeResourceRecordSets',
            Resource:  '*',
            Condition: Match.objectLike({
              'ForAnyValue:StringLike': Match.objectLike({
                'route53:ChangeResourceRecordSetsNormalizedRecordNames': ['_acme-challenge.*'],
              }),
            }),
          }),
        ]),
      },
    });
  });

  it('scopes apex Route53 records (MX, SPF) to type conditions without name prefix restrictions', () => {
    const template = Template.fromStack(stack);
    template.hasResourceProperties('AWS::IAM::Policy', {
      PolicyDocument: {
        Statement: Match.arrayWith([
          Match.objectLike({
            Action:    'route53:ChangeResourceRecordSets',
            Resource:  { 'Fn::Join': ['', ['arn:', { Ref: 'AWS::Partition' }, ':route53:::hostedzone/*']] },
            Condition: Match.objectLike({
              'ForAllValues:StringEquals': Match.objectLike({
                'route53:ChangeResourceRecordSetsRecordTypes': ['MX', 'TXT'],
              }),
            }),
          }),
        ]),
      },
    });
  });

  it('scopes ListResourceRecordSets to hosted zone resources', () => {
    const template = Template.fromStack(stack);
    template.hasResourceProperties('AWS::IAM::Policy', {
      PolicyDocument: {
        Statement: Match.arrayWith([
          Match.objectLike({
            Action:   'route53:ListResourceRecordSets',
            Resource: { 'Fn::Join': ['', ['arn:', { Ref: 'AWS::Partition' }, ':route53:::hostedzone/*']] },
          }),
        ]),
      },
    });
  });

  it('grants the changelog table exactly the actions that record a change, with no delete', () => {
    Template.fromStack(stack).hasResourceProperties('AWS::IAM::Policy', {
      PolicyDocument: {
        Statement: Match.arrayWith([
          Match.objectEquals({
            Action:   ['dynamodb:GetItem', 'dynamodb:PutItem', 'dynamodb:UpdateItem', 'dynamodb:Query'],
            Effect:   'Allow',
            Resource: changelogTableArnOf,
          }),
        ]),
      },
    });
  });

  it('grants batch write on the item table only', () => {
    Template.fromStack(stack).hasResourceProperties('AWS::IAM::Policy', {
      PolicyDocument: {
        Statement: Match.arrayWith([
          Match.objectEquals({
            Action:   'dynamodb:BatchWriteItem',
            Effect:   'Allow',
            Resource: itemTableArnOf,
          }),
        ]),
      },
    });
  });

  it('starts queries on the pipeline log groups of this stack with one statement, on the stack-name prefix', () => {
    Template.fromStack(stack).hasResourceProperties('AWS::IAM::Policy', {
      PolicyDocument: {
        Statement: Match.arrayWith([
          Match.objectEquals({
            Action:   'logs:StartQuery',
            Effect:   'Allow',
            Resource: [
              { 'Fn::Join': ['', ['arn:', { Ref: 'AWS::Partition' }, ':logs:', { Ref: 'AWS::Region' }, ':', { Ref: 'AWS::AccountId' }, ':log-group:/serverlessinbox/', { Ref: 'AWS::StackName' }, '/*']] },
              { 'Fn::Join': ['', ['arn:', { Ref: 'AWS::Partition' }, ':logs:', { Ref: 'AWS::Region' }, ':', { Ref: 'AWS::AccountId' }, ':log-group:/serverlessinbox/', { Ref: 'AWS::StackName' }, '/*:*']] },
            ],
          }),
        ]),
      },
    });
  });

  it('attaches only its overflow managed policies to the admin API role, and only the default logging policy as an AWS-managed one', () => {
    const template = Template.fromStack(stack);
    const roleId   = adminApiRoleIdOf(template);
    const managed  = Object.values(template.findResources('AWS::IAM::ManagedPolicy') as Record<string, ManagedPolicyResourceShape>); // conversion: boundary: synthesized template JSON read by the assertion
    const roles    = template.findResources('AWS::IAM::Role') as Record<string, RoleResourceShape>; // conversion: boundary: synthesized template JSON read by the assertion

    expect(managed.length).toBeGreaterThan(0);
    for (const policy of managed) {
      expect(policy.Properties.Roles).toEqual([{ Ref: roleId }]);
    }
    expect(roles[roleId].Properties.ManagedPolicyArns).toEqual([{
      'Fn::Join': ['', ['arn:', { Ref: 'AWS::Partition' }, ':iam::aws:policy/service-role/AWSLambdaBasicExecutionRole']],
    }]);
  });

  it('grants cloudwatch:GetMetricData and logs:GetQueryResults on a wildcard resource', () => {
    Template.fromStack(stack).hasResourceProperties('AWS::IAM::Policy', {
      PolicyDocument: {
        Statement: Match.arrayWith([
          Match.objectEquals({
            Action:   ['cloudwatch:GetMetricData', 'logs:GetQueryResults'],
            Effect:   'Allow',
            Resource: '*',
          }),
        ]),
      },
    });
  });

  it('scopes ListHostedZonesByName to wildcard resource', () => {
    const template = Template.fromStack(stack);
    template.hasResourceProperties('AWS::IAM::Policy', {
      PolicyDocument: {
        Statement: Match.arrayWith([
          Match.objectLike({
            Action:   'route53:ListHostedZonesByName',
            Resource: '*',
          }),
        ]),
      },
    });
  });
});
