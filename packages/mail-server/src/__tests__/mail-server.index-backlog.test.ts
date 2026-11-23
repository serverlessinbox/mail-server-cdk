/// <reference types="jest" />

/**
 * MailServer-level wiring of the search indexer into the JMAP API. The indexer is built by the search section and
 * reaches the JMAP API through the endpoints, so this synthesizes the full MailServer and checks both links: the JMAP
 * API function names the indexer in its environment, and its role may invoke that one function. Removing either link
 * from the MailServer turns these tests red.
 */

import { actionsOf, resourcesOf, statementsForRole }     from '@serverlessinbox/mail-server-cdk-shared/cdk-test-support';
import { Match, Template }                               from 'aws-cdk-lib/assertions';
import * as cdk                                          from 'aws-cdk-lib';
import { App, BootstraplessSynthesizer }                 from 'aws-cdk-lib';

import { MailServer }                                    from '../mail-server';

import { createMockAuthProvider, TEST_ARTIFACT_CONTEXT } from './mail-server-helpers';

interface FunctionResource {
  readonly Properties: {
    readonly Environment: { readonly Variables: Record<string, unknown> };
    readonly Role:        { readonly 'Fn::GetAtt': [string, string] };
  };
}

function synthesize(): Template {
  const app = new App({
    context: { 'serverlessinbox:artifacts': TEST_ARTIFACT_CONTEXT },
  });
  const stack = new cdk.Stack(app, 'TestMailboxIndexBacklog', {
    env:         { account: '123456789012', region: 'us-west-2' },
    synthesizer: new BootstraplessSynthesizer(),
  });

  new MailServer(stack, 'mailbox', {
    authProvider: createMockAuthProvider(),
  });

  return Template.fromStack(stack);
}

/** The functions whose environment holds the variable; the indexer is the only one that sets INDEX_BUCKET_NAME. */
function functionsWithVariable(template: Template, name: string): Record<string, FunctionResource> {
  return template.findResources('AWS::Lambda::Function', {
    Properties: { Environment: { Variables: { [name]: Match.anyValue() } } },
  }) as Record<string, FunctionResource>;
}

describe('Mailbox search indexer invoked by the JMAP API', () => {
  it('names the indexer function in the JMAP API environment', () => {
    const template   = synthesize();
    const indexerIds = Object.keys(functionsWithVariable(template, 'INDEX_BUCKET_NAME'));
    const jmapApis   = Object.values(functionsWithVariable(template, 'TANTIVY_INDEXER_FUNCTION_NAME'));

    expect(indexerIds).toHaveLength(1);
    expect(jmapApis).toHaveLength(1);
    expect(jmapApis[0].Properties.Environment.Variables.TANTIVY_INDEXER_FUNCTION_NAME).toEqual({ Ref: indexerIds[0] });
  });

  it('lets the JMAP API role invoke the indexer function', () => {
    const template        = synthesize();
    const indexerId       = Object.keys(functionsWithVariable(template, 'INDEX_BUCKET_NAME'))[0];
    const jmapApi         = Object.values(functionsWithVariable(template, 'TANTIVY_INDEXER_FUNCTION_NAME'))[0];
    const roleId          = jmapApi.Properties.Role['Fn::GetAtt'][0];
    const invokeResources = statementsForRole(template, roleId)
      .filter((statement) => actionsOf(statement).includes('lambda:InvokeFunction'))
      .map((statement) => resourcesOf(statement));

    expect(invokeResources).toContainEqual(expect.arrayContaining([{ 'Fn::GetAtt': [indexerId, 'Arn'] }]));
  });
});
