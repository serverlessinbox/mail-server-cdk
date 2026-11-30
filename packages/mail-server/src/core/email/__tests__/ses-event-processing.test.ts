/**
 * SesEventProcessing wires the SES configuration set, the notifications topic, the `ses-event-processor`
 * Lambda and its dead-letter queue. These tests pin the wiring this construct owns: SES publishes to the
 * topic through the configuration set, the topic invokes the Lambda, failed events go to the dead-letter
 * queue, and the state-change fan-out reaches the Lambda. A break here silently drops bounce and complaint
 * feedback.
 */
import { ArtifactZone, PinnedArtifactResolver }             from '@serverlessinbox/artifact-registry-cdk';
import type { IArtifactResolver }                           from '@serverlessinbox/artifact-registry-cdk';
import { Match, Template }                                  from 'aws-cdk-lib/assertions';
import { Table, AttributeType }                             from 'aws-cdk-lib/aws-dynamodb';
import { Bucket }                                           from 'aws-cdk-lib/aws-s3';
import * as cdk                                             from 'aws-cdk-lib';
import { App, BootstraplessSynthesizer }                    from 'aws-cdk-lib';

import type { IStateChangeFanout }                          from '../../../contracts/state-change-fanout';
import { DataBlobStore }                                    from '../../../resources/buckets/data-blob-store';
import { AuditEventsQueue }                                 from '../../../resources/queues/audit-events-queue';
import { DataChangelogTable }                               from '../../../resources/tables/data-changelog-table';
import { DataMailFeedbackTable }                            from '../../../resources/tables/data-mail-feedback-table';
import { DataTable }                                        from '../../../resources/tables/data-tables';
import { SesEventProcessing, type SesEventProcessingProps } from '../ses-event-processing';

function createStack(): cdk.Stack {
  return new cdk.Stack(new App(), 'TestStack', {
    env:         { account: '123456789012', region: 'us-west-2' },
    synthesizer: new BootstraplessSynthesizer(),
  });
}

function createProps(stack: cdk.Stack): SesEventProcessingProps {
  const artifactResolver: IArtifactResolver = new PinnedArtifactResolver({
    packages:         { 'mail-server-go': { version: '1.0.0', zone: ArtifactZone.REGIONAL } },
    location:         { bucketBase: 'test-artifacts', project: 'serverlessinbox' },
    deploymentRegion: stack.region,
  });
  const dataTable = (id: string) => new DataTable(new Table(stack, id, {
    partitionKey: { name: 'pk', type: AttributeType.STRING },
  }));

  return {
    itemTable:         dataTable('item-table'),
    changelogTable:    new DataChangelogTable(new Table(stack, 'changelog-table', { partitionKey: { name: 'pk', type: AttributeType.STRING } })),
    mailFeedbackTable: new DataMailFeedbackTable(new Table(stack, 'mail-feedback-table', { partitionKey: { name: 'pk', type: AttributeType.STRING } })),
    configTable:       dataTable('config-table'),
    blobStore:         new DataBlobStore(new Bucket(stack, 'blob-store')),
    auditEventsQueue:  new AuditEventsQueue(stack, 'audit-events-queue', { encryption: { kind: 'aws-managed' } }),
    artifactResolver,
    queueEncryption: { kind: 'aws-managed' },
  };
}

describe('SesEventProcessing', () => {
  it('publishes the configuration set\'s events to the notifications topic', () => {
    const stack = createStack();
    new SesEventProcessing(stack, 'ses-event-processing', createProps(stack));

    const template = Template.fromStack(stack);

    const [topicId]     = Object.keys(template.findResources('AWS::SNS::Topic'));
    const [configSetId] = Object.keys(template.findResources('AWS::SES::ConfigurationSet'));
    template.hasResourceProperties('AWS::SES::ConfigurationSetEventDestination', {
      ConfigurationSetName: { Ref: configSetId },
      EventDestination:     Match.objectLike({
        Enabled:        true,
        SnsDestination: { TopicARN: { Ref: topicId } },
      }),
    });
  });

  it('exposes the name of the configuration set it creates', () => {
    const stack = createStack();
    const sut   = new SesEventProcessing(stack, 'ses-event-processing', createProps(stack));

    const template = Template.fromStack(stack);

    const [configSetId] = Object.keys(template.findResources('AWS::SES::ConfigurationSet'));
    expect(stack.resolve(sut.sesConfigSetName)).toEqual({ Ref: configSetId });
  });

  it('subscribes the Lambda to the notifications topic, with no queue or event source mapping between them', () => {
    const stack = createStack();
    new SesEventProcessing(stack, 'ses-event-processing', createProps(stack));

    const template   = Template.fromStack(stack);
    const [topicId]  = Object.keys(template.findResources('AWS::SNS::Topic'));
    const [lambdaId] = Object.keys(template.findResources('AWS::Lambda::Function'));
    template.resourceCountIs('AWS::SNS::Subscription', 1);
    template.hasResourceProperties('AWS::SNS::Subscription', {
      Protocol: 'lambda',
      TopicArn: { Ref: topicId },
      Endpoint: { 'Fn::GetAtt': [lambdaId, 'Arn'] },
    });
    template.resourceCountIs('AWS::Lambda::EventSourceMapping', 0);
  });

  it('sends failed events to the dead-letter queue at its existing construct path and logical ID', () => {
    const stack = createStack();
    new SesEventProcessing(stack, 'ses-event-processing', createProps(stack));

    const template = Template.fromStack(stack);
    const dlqNode  = stack.node.findAll().find((node) => node.node.path === 'TestStack/ses-event-processing/ses-event-queue-dlq');
    if (dlqNode?.node.defaultChild === undefined) {
      throw new Error('no dead-letter queue at TestStack/ses-event-processing/ses-event-queue-dlq');
    }
    const dlqLogicalId = stack.getLogicalId(dlqNode.node.defaultChild as cdk.CfnResource);

    expect(Object.keys(template.findResources('AWS::SQS::Queue'))).toContain(dlqLogicalId);
    template.hasResourceProperties('AWS::Lambda::EventInvokeConfig', {
      DestinationConfig: { OnFailure: { Destination: { 'Fn::GetAtt': [dlqLogicalId, 'Arn'] } } },
    });
  });

  it('enableStateChangeFanout sets the state-change fan-out function name on the processor Lambda', () => {
    const stack                                 = createStack();
    const sut                                   = new SesEventProcessing(stack, 'ses-event-processing', createProps(stack));
    const stateChangeFanout: IStateChangeFanout = {
      functionName: 'fanout-function',
      grantInvoke:  () => undefined,
    };

    sut.enableStateChangeFanout(stateChangeFanout);

    const template = Template.fromStack(stack);
    template.resourceCountIs('AWS::Lambda::Function', 1);
    template.hasResourceProperties('AWS::Lambda::Function', {
      Environment: {
        Variables: Match.objectLike({ WEBSOCKET_BROADCAST_FUNCTION_NAME: 'fanout-function' }),
      },
    });
  });
});
