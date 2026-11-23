/**
 * SesEventTopic: the SNS topic SES publishes its notifications to, and the Lambda subscription that delivers
 * them. The topic's own statements are its display name and its topic resource; SES authorizes publishing
 * through the configuration set's event destination, so no topic policy is asserted here. A break in the
 * subscription silently stops bounce and complaint feedback from reaching the processor.
 */

import { Template }                                  from 'aws-cdk-lib/assertions';
import { Code, Function as LambdaFunction, Runtime } from 'aws-cdk-lib/aws-lambda';
import type { CfnResource }                          from 'aws-cdk-lib';
import { App, BootstraplessSynthesizer, Stack }      from 'aws-cdk-lib';

import { SesEventTopic }                             from '../ses-event-topic';

function createStack(): Stack {
  return new Stack(new App(), 'TestStack', {
    env:         { account: '123456789012', region: 'us-west-2' },
    synthesizer: new BootstraplessSynthesizer(),
  });
}

describe('SesEventTopic', () => {
  it('defines one SNS topic with the mailbox display name', () => {
    const stack = createStack();
    new SesEventTopic(stack, 'ses-event-topic');

    const template = Template.fromStack(stack);
    template.resourceCountIs('AWS::SNS::Topic', 1);
    template.hasResourceProperties('AWS::SNS::Topic', { DisplayName: 'Mailbox SES Notifications' });
  });

  it('subscribes a function with a Lambda subscription and an invoke permission sourced from the topic', () => {
    const stack     = createStack();
    const topic     = new SesEventTopic(stack, 'ses-event-topic');
    const processor = new LambdaFunction(stack, 'processor', {
      runtime: Runtime.NODEJS_20_X,
      handler: 'index.handler',
      code:    Code.fromInline('exports.handler = async () => undefined;'),
    });

    topic.addLambdaSubscription(processor);

    const template   = Template.fromStack(stack);
    const topicId    = stack.getLogicalId(topic.node.defaultChild as CfnResource);
    const functionId = stack.getLogicalId(processor.node.defaultChild as CfnResource);

    template.resourceCountIs('AWS::SNS::Subscription', 1);
    template.hasResourceProperties('AWS::SNS::Subscription', {
      Protocol: 'lambda',
      TopicArn: { Ref: topicId },
      Endpoint: { 'Fn::GetAtt': [functionId, 'Arn'] },
    });
    template.hasResourceProperties('AWS::Lambda::Permission', {
      Action:    'lambda:InvokeFunction',
      Principal: 'sns.amazonaws.com',
      SourceArn: { Ref: topicId },
    });
    template.resourceCountIs('AWS::SNS::TopicPolicy', 0);
  });
});
