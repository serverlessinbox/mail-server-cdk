import type { IArtifactResolver }                                               from '@serverlessinbox/artifact-registry-cdk';
import { GoLambda, PipelineLogGroup, ServerlessInboxTagKeys, StackIdentity,
  rootStackRequestTagConditions }                                               from '@serverlessinbox/mail-server-cdk-shared';
import type { RootStack, VendorLink }                                           from '@serverlessinbox/mail-server-cdk-shared';
import { PolicyStatement, Effect }                                              from 'aws-cdk-lib/aws-iam';
import { Aws, Duration }                                                        from 'aws-cdk-lib';
import { Construct }                                                            from 'constructs';

import type { ILicenseRefresher }                                               from '../../contracts/license-refresher';
import type { IStateChangeFanout, IStateChangeSource }                          from '../../contracts/state-change-fanout';
import type { IDataBlobStore }                                                  from '../buckets/data-blob-store';
import type { IAuditEventsQueue }                                               from '../queues/audit-events-queue';
import type { IDeadLetterQueueAdmin }                                           from '../queues/dead-letter-queue';
import type { IEmailProcessingQueue }                                           from '../queues/email-processing-queue';
import type { IEmailSendingQueue }                                              from '../queues/email-sending-queue';
import type { IChangelogTable }                                                 from '../tables/data-changelog-table';
import type { IPatTable }                                                       from '../tables/data-pat-table';
import type { IDataTable }                                                      from '../tables/data-tables';
import type { IMailLogTable }                                                   from '../tables/mail-log-table';

import type { IIdentityProvisioner }                                            from './identity-provisioner-lambda';
import type { ISesEventReplayTarget }                                           from './ses-event-processor-lambda';

/**
 * The failed-message queues the admin API administers, plus the inbound-mail source queue it resends
 * into. All seven are always present, so they travel together in a single composite.
 */
export interface AdminApiFailedMessages {
  readonly inboundMail:       IDeadLetterQueueAdmin;
  readonly inboundMailSource: IEmailProcessingQueue;
  readonly outboundMail:      IDeadLetterQueueAdmin;
  readonly auditEvents:       IDeadLetterQueueAdmin;
  readonly sesEvents:         IDeadLetterQueueAdmin;
  readonly searchIndexing:    IDeadLetterQueueAdmin;
  readonly sesEventReplay:    ISesEventReplayTarget;
}

/**
 * The tables, queues, bucket, identity provisioner and SES and vendor settings the admin-api Lambda
 * is wired to. The caller creates every resource here; this type only passes them through.
 */
export interface AdminApiLambdaProps {
  readonly configTable:       IDataTable;
  readonly itemTable:         IDataTable;
  readonly auditLogTable:     IDataTable;
  readonly changelogTable:    IChangelogTable;
  readonly mailFeedbackTable: IDataTable;
  readonly mailLogTable:      IMailLogTable;
  /** The personal access token table; the offboarding the admin API runs revokes the principal's tokens. */
  readonly patTable:             IPatTable;
  readonly blobStore:            IDataBlobStore;
  readonly emailSubmissionQueue: IEmailSendingQueue;
  readonly auditEventsQueue:     IAuditEventsQueue;
  readonly artifactResolver:     IArtifactResolver;
  readonly identityProvisioner:  IIdentityProvisioner;
  /** Name of the SES receipt rule set. */
  readonly sesRuleSetName: string;
  /** SES configuration set name for outbound email tracking. */
  readonly sesConfigSetName: string;
  /** System sender email address (e.g. noreply@example.com). Used for sending system emails. */
  readonly systemSenderAddress: string;
  /** The vendor accounts that scope the execute-api:Invoke permission and the tag key that identifies this stack's resources (set as STACK_IDENTITY_TAG_KEY, used in the ses:TagResource condition). */
  readonly vendorLink: VendorLink;
  /** The failed-message queues and the SES event replay target the admin API administers. */
  readonly failedMessages: AdminApiFailedMessages;
  /** The license refresher the admin API may invoke. Absent, the admin API has neither its function name nor the invoke grant. */
  readonly licenseRefresher?: ILicenseRefresher;
}

/**
 * The admin-api Lambda and its role. The role holds every grant the admin API needs, as named
 * grant methods. The fan-out function name is not part of construction; `enableStateChangeFanout`
 * sets it together with its invoke grant.
 */
export class AdminApiLambda extends GoLambda implements IStateChangeSource {
  constructor(scope: Construct, id: string, props: AdminApiLambdaProps) {
    super(scope, id, {
      lambdaId:         'admin-api',
      pipeline:         'admin',
      artifactResolver: props.artifactResolver,
      memorySize:       640,
      timeout:          Duration.seconds(30),
      environment:      {
        CONFIG_TABLE_NAME:                         props.configTable.tableName,
        ITEM_TABLE_NAME:                           props.itemTable.tableName,
        AUDIT_LOG_TABLE_NAME:                      props.auditLogTable.tableName,
        AUDIT_EVENTS_QUEUE_URL:                    props.auditEventsQueue.queueUrl,
        CHANGELOG_TABLE_NAME:                      props.changelogTable.tableName,
        MAIL_FEEDBACK_TABLE_NAME:                  props.mailFeedbackTable.tableName,
        MAIL_LOG_TABLE_NAME:                       props.mailLogTable.tableName,
        PAT_TABLE_NAME:                            props.patTable.tableName,
        BLOB_STORE_NAME:                           props.blobStore.bucketName,
        EMAIL_SUBMISSION_QUEUE_URL:                props.emailSubmissionQueue.queueUrl,
        SES_CONFIG_SET_NAME:                       props.sesConfigSetName,
        IDENTITY_PROVISIONER_FUNCTION_NAME:        props.identityProvisioner.functionName,
        SYSTEM_SENDER_ADDRESS:                     props.systemSenderAddress,
        STACK_IDENTITY_TAG_VALUE:                  Aws.STACK_NAME,
        STACK_IDENTITY_TAG_KEY:                    props.vendorLink.stackIdentityTagKey,
        ROOT_STACK_ID:                             StackIdentity.guid,
        SES_RULE_SET_NAME:                         props.sesRuleSetName,
        SES_EVENT_PROCESSOR_FUNCTION_NAME:         props.failedMessages.sesEventReplay.functionName,
        FAILED_MESSAGES_INBOUND_QUEUE_URL:         props.failedMessages.inboundMail.queueUrl,
        FAILED_MESSAGES_SENDING_QUEUE_URL:         props.failedMessages.outboundMail.queueUrl,
        FAILED_MESSAGES_AUDIT_QUEUE_URL:           props.failedMessages.auditEvents.queueUrl,
        FAILED_MESSAGES_SES_EVENTS_QUEUE_URL:      props.failedMessages.sesEvents.queueUrl,
        FAILED_MESSAGES_SEARCH_INDEXING_QUEUE_URL: props.failedMessages.searchIndexing.queueUrl,
        ...(props.licenseRefresher ? { LICENSE_REFRESHER_FUNCTION_NAME: props.licenseRefresher.functionName } : {}),
      },
    });

    this.grantStatusAccess();
    this.grantMetricAndQueryResultReads();
    this.grantLogQueries();
    this.grantTagDiscovery();
    this.grantSesIdentityManagement();
    this.grantSesIdentityStackTagging(props.vendorLink.stackIdentityTagKey);
    this.grantSesSending(props.sesConfigSetName);
    this.grantSesAccountReads();
    this.grantSesAccountWrites();
    this.grantDkimAndDmarcRecordWrites();
    this.grantApexRecordWrites();
    this.grantHostedZoneRecordListing();
    this.grantHostedZoneLookup();
    this.denyAcmeChallengeRecordWrites();
    this.grantServiceQuotasAccess();
    this.grantLicenseApiAccess(props.vendorLink.vendorAccountIds);
    this.grantSesReceivingAccess();

    props.auditLogTable.grantRead(this);
    props.mailFeedbackTable.grantRead(this);
    props.mailLogTable.grantRead(this);

    props.configTable.grantReadWrite(this);
    props.itemTable.grantReadWrite(this);
    props.itemTable.grantBatchWrite(this);
    props.changelogTable.grantRecordChanges(this);
    props.patTable.grantPatRevokeForPrincipal(this);

    props.auditEventsQueue.grantSend(this);

    props.blobStore.grantEmailBlobReadWriteDelete(this);
    props.blobStore.grantContactBlobDelete(this);
    props.blobStore.grantSieveBlobDelete(this);
    props.emailSubmissionQueue.grantSend(this);

    props.identityProvisioner.grantInvoke(this);
    props.licenseRefresher?.grantInvoke(this);

    this.grantFailedMessageHandling(props.failedMessages);
  }

  public enableStateChangeFanout(stateChangeFanout: IStateChangeFanout): void {
    this.addEnvironment('WEBSOCKET_BROADCAST_FUNCTION_NAME', stateChangeFanout.functionName);
    stateChangeFanout.grantInvoke(this);
  }

  /** Grants the sampling, redrive, purge and delete actions on each failed-message queue, and the replay of failed SES events. */
  private grantFailedMessageHandling(failed: AdminApiFailedMessages): void {
    failed.inboundMail.grantSample(this);
    failed.inboundMail.grantRedrive(this);
    failed.inboundMail.grantPurge(this);
    failed.inboundMailSource.grantSend(this);

    failed.outboundMail.grantSample(this);
    failed.outboundMail.grantRedrive(this);
    failed.outboundMail.grantPurge(this);

    failed.auditEvents.grantSample(this);
    failed.auditEvents.grantRedrive(this);
    failed.auditEvents.grantPurge(this);

    failed.sesEvents.grantSample(this);
    failed.sesEvents.grantDelete(this);
    failed.sesEvents.grantPurge(this);
    failed.sesEventReplay.grantReplay(this);

    failed.searchIndexing.grantSample(this);
    failed.searchIndexing.grantPurge(this);
  }

  private grantStatusAccess(): void {
    this.addToRolePolicy(new PolicyStatement({
      actions:   ['lambda:GetAccountSettings', 'sts:GetCallerIdentity'],
      resources: ['*'],
    }));
  }

  /** Lets the admin dashboard read its metrics and log query results. Both actions are granted on `*`. */
  private grantMetricAndQueryResultReads(): void {
    this.addToRolePolicy(new PolicyStatement({
      actions:   ['cloudwatch:GetMetricData', 'logs:GetQueryResults'],
      resources: ['*'],
    }));
  }

  /** Lets the admin dashboard run log queries against the pipeline log groups of this stack. */
  private grantLogQueries(): void {
    PipelineLogGroup.grantQueryOnStack(this, this);
  }

  /** Read-only enumeration that cannot be scoped; the monitoring service filters the results by the stack's tag. */
  private grantTagDiscovery(): void {
    this.addToRolePolicy(new PolicyStatement({
      actions:   ['tag:GetResources'],
      resources: ['*'],
    }));
  }

  private grantSesIdentityManagement(): void {
    this.addToRolePolicy(new PolicyStatement({
      actions: [
        'ses:CreateEmailIdentity',
        'ses:GetEmailIdentity',
        'ses:DeleteEmailIdentity',
        'ses:PutEmailIdentityDkimSigningAttributes',
      ],
      resources: [`arn:${Aws.PARTITION}:ses:${Aws.REGION}:${Aws.ACCOUNT_ID}:identity/*`],
    }));
  }

  private grantSesIdentityStackTagging(stackIdentityTagKey: string): void {
    // CreateEmailIdentity is called with a Tags parameter (the Go provisioner stamps the
    // stack-identity tag on create), which AWS co-authorizes against ses:TagResource. The
    // identity doesn't exist yet at that point, so aws:ResourceTag can't gate this — it would
    // always deny. Gate on aws:RequestTag (the tag being written) instead, and constrain
    // aws:TagKeys so this role can't ride along to write an unrelated tag key.
    const rootStack: RootStack = { name: Aws.STACK_NAME, id: StackIdentity.guid };
    for (const conditions of rootStackRequestTagConditions(rootStack)) {
      this.addToRolePolicy(new PolicyStatement({
        actions:    ['ses:TagResource'],
        resources:  [`arn:${Aws.PARTITION}:ses:${Aws.REGION}:${Aws.ACCOUNT_ID}:identity/*`],
        conditions: {
          ...conditions,
          'ForAllValues:StringEquals': {
            'aws:TagKeys': [stackIdentityTagKey, ServerlessInboxTagKeys.rootStackId],
          },
        },
      }));
    }
  }

  private grantSesSending(sesConfigSetName: string): void {
    // SendEmail authorizes against the configuration-set resource as well as the identity
    // resource (it does not bind only to `identity`), so both ARNs must be granted.
    this.addToRolePolicy(new PolicyStatement({
      actions:   ['ses:SendEmail'],
      resources: [
        `arn:${Aws.PARTITION}:ses:${Aws.REGION}:${Aws.ACCOUNT_ID}:identity/*`,
        `arn:${Aws.PARTITION}:ses:${Aws.REGION}:${Aws.ACCOUNT_ID}:configuration-set/${sesConfigSetName}`,
      ],
    }));
  }

  /** Account-level actions have no resource binding, so they stay on `*`. */
  private grantSesAccountReads(): void {
    this.addToRolePolicy(new PolicyStatement({
      actions:   ['ses:GetAccount', 'ses:GetSendStatistics', 'ses:ListEmailIdentities'],
      resources: ['*'],
    }));
  }

  /** Account-level actions have no resource binding, so they stay on `*`. */
  private grantSesAccountWrites(): void {
    this.addToRolePolicy(new PolicyStatement({
      actions:   ['ses:PutAccountDetails'],
      resources: ['*'],
    }));
  }

  /**
   * Scoping on the Route53 record grants is enforced entirely by condition keys; the
   * hostedzone/* resource ARN is semantically equivalent to * for this action.
   */
  private grantDkimAndDmarcRecordWrites(): void {
    this.addToRolePolicy(new PolicyStatement({
      actions:    ['route53:ChangeResourceRecordSets'],
      resources:  [`arn:${Aws.PARTITION}:route53:::hostedzone/*`],
      conditions: {
        'ForAllValues:StringLike': {
          'route53:ChangeResourceRecordSetsNormalizedRecordNames': ['*._domainkey.*', '_dmarc.*'],
        },
        'ForAllValues:StringEquals': {
          'route53:ChangeResourceRecordSetsRecordTypes': ['CNAME', 'TXT'],
          'route53:ChangeResourceRecordSetsActions':     ['UPSERT', 'DELETE'],
        },
        Null: {
          'route53:ChangeResourceRecordSetsNormalizedRecordNames': false,
          'route53:ChangeResourceRecordSetsRecordTypes':           false,
          'route53:ChangeResourceRecordSetsActions':               false,
        },
      },
    }));
  }

  /**
   * Constrains record type and action but deliberately not record name: domains are added after
   * bootstrap, so the set of zones and apex names is open, and a name condition would break
   * multi-domain support.
   */
  private grantApexRecordWrites(): void {
    this.addToRolePolicy(new PolicyStatement({
      actions:    ['route53:ChangeResourceRecordSets'],
      resources:  [`arn:${Aws.PARTITION}:route53:::hostedzone/*`],
      conditions: {
        'ForAllValues:StringEquals': {
          'route53:ChangeResourceRecordSetsRecordTypes': ['MX', 'TXT'],
          'route53:ChangeResourceRecordSetsActions':     ['UPSERT', 'DELETE'],
        },
        Null: {
          'route53:ChangeResourceRecordSetsRecordTypes': false,
          'route53:ChangeResourceRecordSetsActions':     false,
        },
      },
    }));
  }

  private grantHostedZoneRecordListing(): void {
    this.addToRolePolicy(new PolicyStatement({
      actions:   ['route53:ListResourceRecordSets'],
      resources: [`arn:${Aws.PARTITION}:route53:::hostedzone/*`],
    }));
  }

  /** Listing hosted zones has no resource ARN binding. */
  private grantHostedZoneLookup(): void {
    this.addToRolePolicy(new PolicyStatement({
      actions:   ['route53:ListHostedZonesByName'],
      resources: ['*'],
    }));
  }

  /** Prevents certificate issuance for arbitrary domains by denying ACME challenge writes in every zone. */
  private denyAcmeChallengeRecordWrites(): void {
    this.addToRolePolicy(new PolicyStatement({
      effect:     Effect.DENY,
      actions:    ['route53:ChangeResourceRecordSets'],
      resources:  ['*'],
      conditions: {
        'ForAnyValue:StringLike': {
          'route53:ChangeResourceRecordSetsNormalizedRecordNames': ['_acme-challenge.*'],
        },
      },
    }));
  }

  /** Account-level actions have no resource binding, so they stay on `*`. */
  private grantServiceQuotasAccess(): void {
    this.addToRolePolicy(new PolicyStatement({
      actions:   ['servicequotas:ListServiceQuotas', 'servicequotas:RequestServiceQuotaIncrease'],
      resources: ['*'],
    }));
  }

  private grantLicenseApiAccess(vendorAccountIds: string[]): void {
    // Required for SigV4-signed cross-account calls to the license API (API Gateway IAM auth).
    // ApiId/Stage/Region stay wildcarded: the vendor's API ID is random and its stage name is a
    // vendor deploy detail this repo does not own.
    this.addToRolePolicy(new PolicyStatement({
      actions:   ['execute-api:Invoke'],
      resources: vendorAccountIds.flatMap((accountId) => [
        `arn:${Aws.PARTITION}:execute-api:*:${accountId}:*/*/POST/grant-resource`,
        `arn:${Aws.PARTITION}:execute-api:*:${accountId}:*/*/POST/revoke-resource`,
      ]),
    }));
  }

  /** Account-level action with no resource binding, so it stays on `*`. */
  private grantSesReceivingAccess(): void {
    this.addToRolePolicy(new PolicyStatement({
      actions:   ['ses:DescribeActiveReceiptRuleSet'],
      resources: ['*'],
    }));
  }
}
