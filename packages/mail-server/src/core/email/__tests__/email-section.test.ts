/**
 * EmailSection takes over the `email` group node. These tests pin what the section owns: the
 * component tag its subtree carries, the children it places at fixed ids (their paths are part of
 * every resource's logical ID, so a rename replaces deployed resources) and the state-change fan-out to
 * the Lambdas that record changelog state.
 */
import { ArtifactZone, PinnedArtifactResolver }        from '@serverlessinbox/artifact-registry-cdk';
import { ServerlessInboxTagKeys }                      from '@serverlessinbox/mail-server-cdk-shared';
import { Match, Template }                             from 'aws-cdk-lib/assertions';
import { Table, AttributeType, TableEncryption }       from 'aws-cdk-lib/aws-dynamodb';
import { Bucket }                                      from 'aws-cdk-lib/aws-s3';
import { CfnResource, TagManager }                     from 'aws-cdk-lib';
import type { Stack }                                  from 'aws-cdk-lib';

import { newDeployerTestStack, TEST_ARTIFACT_VERSION } from '../../../__tests__/deployer-test-helpers';
import type { IStateChangeFanout }                     from '../../../contracts/state-change-fanout';
import { DataBlobStore }                               from '../../../resources/buckets/data-blob-store';
import { AuditEventsQueue }                            from '../../../resources/queues/audit-events-queue';
import { DataChangelogTable }                          from '../../../resources/tables/data-changelog-table';
import { DataMailFeedbackTable }                       from '../../../resources/tables/data-mail-feedback-table';
import { DataTable }                                   from '../../../resources/tables/data-tables';
import { EmailSection }                                from '../email-section';

function newSection(stack: Stack): EmailSection {
  const dataTable = (id: string) => new DataTable(new Table(stack, id, {
    partitionKey: { name: 'pk', type: AttributeType.STRING },
  }));
  const bucket = new Bucket(stack, 'blob-store');

  return new EmailSection(stack, 'email', {
    artifactResolver: new PinnedArtifactResolver({
      packages:         { 'mail-server-go': { version: TEST_ARTIFACT_VERSION, zone: ArtifactZone.REGIONAL } },
      location:         { bucketBase: 'test-artifacts', project: 'serverlessinbox' },
      deploymentRegion: stack.region,
    }),
    data: {
      configTable:       dataTable('config-table'),
      itemTable:         dataTable('item-table'),
      changelogTable:    new DataChangelogTable(new Table(stack, 'changelog-table', { partitionKey: { name: 'pk', type: AttributeType.STRING } })),
      mailFeedbackTable: new DataMailFeedbackTable(new Table(stack, 'mail-feedback-table', { partitionKey: { name: 'pk', type: AttributeType.STRING } })),
      blobStore:         new DataBlobStore(bucket),
      blobStoreBucket:   bucket,
      auditEventsQueue:  new AuditEventsQueue(stack, 'audit-events-queue', { encryption: { kind: 'aws-managed' } }),
    },
    dynamoTables:        { encryption: TableEncryption.AWS_MANAGED },
    queueEncryption:     { kind: 'aws-managed' },
    systemSenderAddress: 'noreply@example.test',
  });
}

function refOf(stack: Stack, token: string): string {
  return (stack.resolve(token) as { Ref: string }).Ref;
}

function componentTagsUnder(section: EmailSection): string[] {
  return section.node.findAll()
    .filter((child): child is CfnResource => CfnResource.isCfnResource(child) && TagManager.isTaggable(child))
    .map((resource) => TagManager.isTaggable(resource) ? resource.tags.tagValues()[ServerlessInboxTagKeys.component] : '');
}

describe('EmailSection', () => {
  it('tags every taggable resource under it with the email component', () => {
    const { stack } = newDeployerTestStack();
    const section   = newSection(stack);

    Template.fromStack(stack);

    const tags = componentTagsUnder(section);
    expect(tags.length).toBeGreaterThan(0);
    expect(new Set(tags)).toEqual(new Set(['email']));
  });

  it('keeps its children at the ids the group node used', () => {
    const { stack } = newDeployerTestStack();

    const section = newSection(stack);

    for (const childId of ['ses-event-processing', 'email-sending', 'ses-rules', 'email-processor-lambda']) {
      expect(section.node.tryFindChild(childId)).toBeDefined();
    }
  });

  it('enableStateChangeFanout reaches the three Lambdas that record changelog state', () => {
    const { stack }                             = newDeployerTestStack();
    const section                               = newSection(stack);
    const stateChangeFanout: IStateChangeFanout = {
      functionName: 'fanout-function',
      grantInvoke:  () => undefined,
    };

    section.enableStateChangeFanout(stateChangeFanout);

    const publishing = Template.fromStack(stack).findResources('AWS::Lambda::Function', {
      Properties: {
        Environment: { Variables: Match.objectLike({ WEBSOCKET_BROADCAST_FUNCTION_NAME: 'fanout-function' }) },
      },
    });
    expect(Object.keys(publishing)).toHaveLength(3);
  });

  it('exposes the dead-letter queue each inbound and outbound queue redrives to, and the queue it belongs to', () => {
    const { stack } = newDeployerTestStack();
    const section   = newSection(stack);
    const template  = Template.fromStack(stack);

    const redrivingTo = (deadLetterUrl: string): string[] => Object.keys(template.findResources('AWS::SQS::Queue', {
      Properties: { RedrivePolicy: { deadLetterTargetArn: { 'Fn::GetAtt': [refOf(stack, deadLetterUrl), 'Arn'] } } },
    }));

    expect(redrivingTo(section.failedInboundMail.queueUrl)).toEqual([refOf(stack, section.processingQueue.queueUrl)]);
    expect(redrivingTo(section.failedOutboundMail.queueUrl)).toEqual([refOf(stack, section.submissionQueue.queueUrl)]);
  });

  it('exposes as its failed SES events the dead-letter queue the processor sends failed runs to', () => {
    const { stack } = newDeployerTestStack();
    const section   = newSection(stack);

    expect(Object.keys(Template.fromStack(stack).findResources('AWS::Lambda::EventInvokeConfig', {
      Properties: { DestinationConfig: { OnFailure: { Destination: { 'Fn::GetAtt': [refOf(stack, section.failedSesEvents.queueUrl), 'Arn'] } } } },
    }))).toHaveLength(1);
  });

  it('exposes as its SES event replay the processor function', () => {
    const { stack } = newDeployerTestStack();
    const section   = newSection(stack);

    expect(Object.keys(Template.fromStack(stack).findResources('AWS::Lambda::Function', {
      Properties: { Environment: { Variables: Match.objectLike({ SES_EVENT_TOPIC_ARN: Match.anyValue() }) } },
    }))).toContain(refOf(stack, section.sesEventReplay.functionName));
  });
});
