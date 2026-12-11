/// <reference types="jest" />

/**
 * MailServer: the license refresher is invoked by the admin API alone, and no role reaches the usage or activation rows.
 *
 * The walk runs over the full stack's IAM statements and Lambda environments. The admin API carries the refresher's
 * function name and an invoke grant on that exact function; the JMAP API carries neither. A grant that widens the invoke
 * to a second role, or that gives any role the usage or activation rows of the config table, fails here and in no other test.
 */

import { Template }                                      from 'aws-cdk-lib/assertions';
import * as cdk                                          from 'aws-cdk-lib';
import { App, BootstraplessSynthesizer }                 from 'aws-cdk-lib';

import { MailServer }                                    from '../mail-server';
import { AutoUpdater }                                   from '../platform/update/auto-updater';

import { CloudFormationResource, isResourceOfType }      from './iam-test-helpers';
import { createMockAuthProvider, TEST_ARTIFACT_CONTEXT } from './mail-server-helpers';

const REFRESHER_ENVIRONMENT_NAME = 'LICENSE_REFRESHER_FUNCTION_NAME';
const INVOKE_ACTION              = 'lambda:InvokeFunction';
const FORBIDDEN_LEADING_KEYS     = ['INSTANCE#USAGE', 'INSTANCE#ACTIVATION'];

/** One statement of the template as the walk reads it. */
interface TemplateStatement {
  readonly Action?:    string | string[];
  readonly Resource?:  unknown;
  readonly Condition?: unknown;
}

/** A statement and the logical IDs of the roles it is attached to. */
interface AttachedStatement {
  readonly roleIds:   string[];
  readonly statement: TemplateStatement;
}

function functionIdOf(resources: Record<string, CloudFormationResource>, serviceName: string): string {
  const match = Object.entries(resources).find(([, resource]) => {
    const environment = resource.Properties?.Environment as { Variables?: Record<string, unknown> } | undefined;
    return isResourceOfType(resource, 'AWS::Lambda::Function') && environment?.Variables?.SERVICE_NAME === serviceName;
  });
  if (!match) {
    throw new Error(`No Lambda function whose SERVICE_NAME is "${serviceName}"`);
  }
  return match[0];
}

function environmentOf(resources: Record<string, CloudFormationResource>, functionId: string): Record<string, unknown> {
  const environment = resources[functionId].Properties?.Environment as { Variables?: Record<string, unknown> } | undefined;
  return environment?.Variables ?? {};
}

function roleIdOf(resources: Record<string, CloudFormationResource>, functionId: string): string {
  const role = resources[functionId].Properties?.Role as { 'Fn::GetAtt'?: [string, string] } | undefined;
  if (!role?.['Fn::GetAtt']) {
    throw new Error(`Function ${functionId} has no role reference`);
  }
  return role['Fn::GetAtt'][0];
}

function statementsOf(document: unknown): TemplateStatement[] {
  return (document as { Statement?: TemplateStatement[] } | undefined)?.Statement ?? [];
}

/** The roles a policy is attached to: those it names, and those that list it under their managed policies. */
function rolesAttachingPolicy(resources: Record<string, CloudFormationResource>, policyId: string, namedRoles: string[]): string[] {
  const listingRoles = Object.entries(resources)
    .filter(([, resource]) => isResourceOfType(resource, 'AWS::IAM::Role'))
    .filter(([, role]) => ((role.Properties?.ManagedPolicyArns ?? []) as { Ref?: string }[]).some((arn) => arn.Ref === policyId))
    .map(([roleId]) => roleId);
  return [...namedRoles, ...listingRoles];
}

function attachedStatements(resources: Record<string, CloudFormationResource>): AttachedStatement[] {
  const attached: AttachedStatement[] = [];
  for (const [logicalId, resource] of Object.entries(resources)) {
    if (isResourceOfType(resource, 'AWS::IAM::Policy') || isResourceOfType(resource, 'AWS::IAM::ManagedPolicy')) {
      const namedRoles = ((resource.Properties?.Roles ?? []) as { Ref?: string }[]).map((role) => role.Ref ?? '');
      const roleIds    = rolesAttachingPolicy(resources, logicalId, namedRoles);
      for (const statement of statementsOf(resource.Properties?.PolicyDocument)) {
        attached.push({ roleIds, statement });
      }
    }
    if (isResourceOfType(resource, 'AWS::IAM::Role')) {
      const policies = (resource.Properties?.Policies ?? []) as { PolicyDocument?: unknown }[];
      for (const policy of policies) {
        for (const statement of statementsOf(policy.PolicyDocument)) {
          attached.push({ roleIds: [logicalId], statement });
        }
      }
    }
  }
  return attached;
}

function actionsOf(statement: TemplateStatement): string[] {
  return [statement.Action ?? []].flat();
}

/** The resources a grant on exactly the function `functionId` renders: its ARN and its `:*` qualified ARN, as CDK writes them. */
function exactFunctionResources(functionId: string): unknown[] {
  return [
    { 'Fn::GetAtt': [functionId, 'Arn'] },
    { 'Fn::Join': ['', [{ 'Fn::GetAtt': [functionId, 'Arn'] }, ':*']] },
  ];
}

/** The role IDs holding an invoke on exactly the function `functionId`; a wildcard or another function never matches. */
function invokeRoleIds(resources: Record<string, CloudFormationResource>, functionId: string): string[] {
  const exactResources = JSON.stringify(exactFunctionResources(functionId));
  const roleIds        = attachedStatements(resources)
    .filter(({ statement }) => actionsOf(statement).includes(INVOKE_ACTION) && JSON.stringify([statement.Resource].flat()) === exactResources)
    .flatMap(({ roleIds: attachedRoleIds }) => attachedRoleIds);
  return [...new Set(roleIds)].sort();
}

function buildStack(stackId: string): cdk.Stack {
  const app = new App({ context: { 'serverlessinbox:artifacts': TEST_ARTIFACT_CONTEXT } });
  return new cdk.Stack(app, stackId, {
    env:         { account: '123456789012', region: 'us-west-2' },
    synthesizer: new BootstraplessSynthesizer(),
  });
}

describe('Mailbox license refresher access (full stack walk)', () => {
  let resources:   Record<string, CloudFormationResource>;
  let refresherId: string;
  let adminId:     string;
  let jmapId:      string;

  beforeAll(() => {
    const stack = buildStack('TestLicenseRefreshAccess');
    new MailServer(stack, 'mailbox', {
      authProvider:     createMockAuthProvider(),
      artifactResolver: new AutoUpdater(stack, 'auto-updater'),
    });

    resources   = Template.fromStack(stack).toJSON().Resources as Record<string, CloudFormationResource>; // conversion: boundary: synthesized template JSON, typed as any
    refresherId = functionIdOf(resources, 'license-refresher');
    adminId     = functionIdOf(resources, 'admin-api');
    jmapId      = functionIdOf(resources, 'jmap-api');
  });

  it('gives the admin API the refresher function name as a reference to the refresher', () => {
    expect(environmentOf(resources, adminId)[REFRESHER_ENVIRONMENT_NAME]).toEqual({ Ref: refresherId });
  });

  it('grants the admin API role an invoke on the refresher function itself', () => {
    expect(invokeRoleIds(resources, refresherId)).toContain(roleIdOf(resources, adminId));
  });

  it('grants the invoke on the refresher to the admin API role and to no other role', () => {
    expect(invokeRoleIds(resources, refresherId)).toEqual([roleIdOf(resources, adminId)]);
  });

  it('gives the JMAP API neither the refresher function name nor an invoke on the refresher', () => {
    expect(environmentOf(resources, jmapId)).not.toHaveProperty(REFRESHER_ENVIRONMENT_NAME);
    expect(invokeRoleIds(resources, refresherId)).not.toContain(roleIdOf(resources, jmapId));
  });

  it('gives no statement in the stack a dynamodb:LeadingKeys value of the usage or activation rows', () => {
    const forbidden = attachedStatements(resources)
      .filter(({ statement }) => {
        const conditionText = JSON.stringify(statement.Condition ?? {});
        return FORBIDDEN_LEADING_KEYS.some((leadingKey) => conditionText.includes(leadingKey));
      });

    expect(forbidden).toEqual([]);
  });
});
