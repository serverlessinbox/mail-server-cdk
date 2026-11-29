/// <reference types="jest" />

/**
 * An account keeps 10 unreserved executions, so a reservation fails the deploy on accounts with a low limit.
 */

import { Template }                                      from 'aws-cdk-lib/assertions';
import * as cdk                                          from 'aws-cdk-lib';
import { App, BootstraplessSynthesizer }                 from 'aws-cdk-lib';

import { MailServer }                                    from '../mail-server';

import { createMockAuthProvider, TEST_ARTIFACT_CONTEXT } from './mail-server-helpers';

interface FunctionProperties {
  readonly ReservedConcurrentExecutions?: unknown;
}

interface FunctionResource {
  readonly Properties?: FunctionProperties;
}

function synthesizeMailServerTemplate(): Template {
  const app   = new App({ context: { 'serverlessinbox:artifacts': TEST_ARTIFACT_CONTEXT } });
  const stack = new cdk.Stack(app, 'TestNoReservedConcurrency', {
    env:         { account: '123456789012', region: 'us-west-2' },
    synthesizer: new BootstraplessSynthesizer(),
  });
  new MailServer(stack, 'mailbox', { authProvider: createMockAuthProvider() });
  return Template.fromStack(stack);
}

describe('MailServer template', () => {
  it('reserves no concurrency on any Lambda function', () => {
    const functions = Object.entries<FunctionResource>(synthesizeMailServerTemplate().findResources('AWS::Lambda::Function'));

    expect(functions.length).toBeGreaterThan(0);
    const reserved = functions
      .filter(([, resource]) => resource.Properties?.ReservedConcurrentExecutions !== undefined)
      .map(([logicalId]) => logicalId);
    expect(reserved).toEqual([]);
  });
});
