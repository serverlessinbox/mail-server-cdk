/**
 * StackUpdateApiLambda: the variables the Go handler reads by name, the grants it requests for itself, and the
 * statements it adds itself: change sets on the root stack, the release objects of the template and package
 * kinds in the registry project, and tag discovery. With an auto-updater it also reads the updater's two status
 * parameters and may invoke the updater. The collaborators render no policy here, so the role's statements
 * equal that set exactly: a widened statement lets the Lambda change more than the root stack, a narrowed one
 * breaks the update flow where only a deploy shows it, and any further statement fails the equality.
 */

import { Template }                                                             from 'aws-cdk-lib/assertions';
import * as lambda                                                              from 'aws-cdk-lib/aws-lambda';
import * as ssm                                                                 from 'aws-cdk-lib/aws-ssm';
import type { Stack }                                                           from 'aws-cdk-lib';

import type { UpdaterRegistration }                                             from '../../../platform/update/updater-registration';
import { StackUpdateApiLambda }                                                 from '../stack-update-api-lambda';

import { expectGrantedOnceTo, fakeDataTable, fakeQueue,
  fakeTemplateVersionParam }                                                    from './lambda-wrapper-fakes';
import { arrangeWrapperStack, onlyLambdaOf }                                    from './lambda-wrapper-helpers';

const ROOT_STACK_ARN = 'arn:aws:cloudformation:us-west-2:123456789012:stack/root/id';

function newUpdater(stack: Stack): UpdaterRegistration {
  return {
    updaterFunction:  lambda.Function.fromFunctionArn(stack, 'updater', 'arn:aws:lambda:us-west-2:123456789012:function:artifact-updater'),
    modeParameter:    ssm.StringParameter.fromStringParameterName(stack, 'mode', '/updater/mode'),
    lastRunParameter: ssm.StringParameter.fromStringParameterName(stack, 'last-run', '/updater/last-run'),
  };
}

function synthesize(withUpdater: boolean) {
  const { stack, artifactResolver } = arrangeWrapperStack();
  const configTable                 = fakeDataTable('config-table');
  const auditEventsQueue            = fakeQueue('audit-events');
  const templateVersionParam        = fakeTemplateVersionParam('template-version-param');
  const lambdaConstruct             = new StackUpdateApiLambda(stack, 'stack-update-api', {
    rootStackArn: ROOT_STACK_ARN,
    configTable,
    artifactResolver,
    templateVersionParam,
    pointerBucket:       'pointer-bucket',
    pointerKey:          'serverlessinbox/templates/mailbox-standard/releases/stable.json',
    templateUrlTemplate: 'https://pointer-bucket.s3.us-west-2.amazonaws.com/template-{version}',
    auditEventsQueue,
    artifactBucketBase: 'test-artifacts',
    artifactProject:    'serverlessinbox',
    artifactDistTag:    'stable',
    ...(withUpdater ? { updater: newUpdater(stack) } : {}),
  });

  return { lambda: lambdaConstruct, configTable, auditEventsQueue, templateVersionParam, ...onlyLambdaOf(Template.fromStack(stack)) };
}

describe('StackUpdateApiLambda', () => {
  it('passes the root stack, pointer, template URL, registry location and resource names to the handler by name', () => {
    expect(synthesize(false).environment).toMatchObject({
      ROOT_STACK_ARN:              ROOT_STACK_ARN,
      CONFIG_TABLE_NAME:           'config-table',
      TEMPLATE_VERSION_PARAM_NAME: 'template-version-param',
      POINTER_BUCKET:              'pointer-bucket',
      POINTER_KEY:                 'serverlessinbox/templates/mailbox-standard/releases/stable.json',
      TEMPLATE_URL_TEMPLATE:       'https://pointer-bucket.s3.us-west-2.amazonaws.com/template-{version}',
      AUDIT_EVENTS_QUEUE_URL:      'https://sqs.fake/audit-events',
      ARTIFACT_BUCKET_BASE:        'test-artifacts',
      ARTIFACT_PROJECT:            'serverlessinbox',
      ARTIFACT_DIST_TAG:           'stable',
    });
  });

  it('requests read on the config table, send on the audit-events queue and read on the template-version parameter for itself', () => {
    const { lambda: lambdaConstruct, configTable, auditEventsQueue, templateVersionParam } = synthesize(false);

    expectGrantedOnceTo(configTable.grantRead, lambdaConstruct);
    expectGrantedOnceTo(auditEventsQueue.grantSend, lambdaConstruct);
    expectGrantedOnceTo(templateVersionParam.grantRead, lambdaConstruct);
  });

  it('adds exactly four statements: change sets on the root stack, the template and package release objects of the registry project in every region, and tag discovery', () => {
    expect(synthesize(false).statements).toEqual([
      {
        Action: [
          'cloudformation:CreateChangeSet',
          'cloudformation:DescribeChangeSet',
          'cloudformation:DeleteChangeSet',
          'cloudformation:ListChangeSets',
          'cloudformation:DescribeStacks',
          'cloudformation:DescribeStackEvents',
          'cloudformation:GetTemplate',
        ],
        Effect:   'Allow',
        Resource: ROOT_STACK_ARN,
      },
      {
        Action:   's3:GetObject',
        Effect:   'Allow',
        Resource: 'arn:aws:s3:::test-artifacts-*/serverlessinbox/templates/*/releases/*',
      },
      {
        Action:   's3:GetObject',
        Effect:   'Allow',
        Resource: 'arn:aws:s3:::test-artifacts-*/serverlessinbox/packages/*/releases/*',
      },
      {
        Action:   'tag:GetResources',
        Effect:   'Allow',
        Resource: '*',
      },
    ]);
  });

  it('without an updater, leaves the updater variables out and gives the role no invoke or status statement', () => {
    const { environment, statements } = synthesize(false);

    expect(environment).not.toHaveProperty('ARTIFACT_UPDATER_FUNCTION_NAME');
    expect(environment).not.toHaveProperty('UPDATER_MODE_PARAMETER');
    expect(environment).not.toHaveProperty('UPDATER_LAST_RUN_PARAMETER');
    expect(statements.some((statement) => statement.Action === 'lambda:InvokeFunction')).toBe(false);
    expect(statements.some((statement) => statement.Action === 'ssm:GetParameter')).toBe(false);
  });

  it('with an updater, passes the updater names to the handler by name', () => {
    expect(synthesize(true).environment).toMatchObject({
      ARTIFACT_UPDATER_FUNCTION_NAME: 'artifact-updater',
      UPDATER_MODE_PARAMETER:         '/updater/mode',
      UPDATER_LAST_RUN_PARAMETER:     '/updater/last-run',
    });
  });

  it('with an updater, lets the role invoke the updater and read the two status parameters', () => {
    const { statements } = synthesize(true);

    expect(statements).toContainEqual(expect.objectContaining({ Action: 'lambda:InvokeFunction' }));
    expect(statements).toContainEqual(expect.objectContaining({ Action: 'ssm:GetParameter' }));
  });
});
