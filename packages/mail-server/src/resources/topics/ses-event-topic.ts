import type { IFunction }     from 'aws-cdk-lib/aws-lambda';
import { LambdaSubscription } from 'aws-cdk-lib/aws-sns-subscriptions';
import { Topic }              from 'aws-cdk-lib/aws-sns';
import { Construct }          from 'constructs';

/**
 * Identity of the SES-notifications SNS topic. The ARN is used for the SES configuration-set event
 * destination, and a Lambda subscribes through `addLambdaSubscription`. No IAM grant is exposed: SES
 * authorizes publishing through the configuration set.
 */
export interface ISesEventTopic {
  readonly topicArn: string;

  /** Subscribes the function, which the topic then invokes once per notification. */
  addLambdaSubscription(target: IFunction): void;
}

/**
 * SNS topic SES publishes bounce/complaint/delivery/send/reject notifications to. SES authorizes
 * publishing to this topic through the configuration-set event destination, not an IAM grant.
 *
 * Extends CDK's `Topic` directly, rather than wrapping one as a child, because this topic has no
 * explicit `topicName`: CloudFormation derives its physical name from the topic resource's own
 * logical ID. A wrapping construct would insert an extra node in front of it, moving that logical
 * ID (and therefore the deployed topic's identity) the moment this class was introduced.
 *
 * Not responsible for the SES configuration set or for choosing the subscriber; `SesEventProcessing`
 * wires those around this topic.
 */
export class SesEventTopic extends Topic implements ISesEventTopic {
  constructor(scope: Construct, id: string) {
    super(scope, id, {
      displayName: 'Mailbox SES Notifications',
    });
  }

  public addLambdaSubscription(target: IFunction): void {
    this.addSubscription(new LambdaSubscription(target));
  }
}
