/// <reference types="jest" />

/**
 * JobsSection tests: the composition of the mail-import plane. The section builds the runner under its own id, wires
 * the auth key store table and the data tables into it, and hands it the state-change fan-out. The runner's own
 * settings are tested in its own file; the expiry sweeper is built by the expiry section.
 */

import { ArtifactZone, PinnedArtifactResolver } from '@serverlessinbox/artifact-registry-cdk';
import { Template }                             from 'aws-cdk-lib/assertions';
import { AttributeType, Table }                 from 'aws-cdk-lib/aws-dynamodb';
import * as cdk                                 from 'aws-cdk-lib';
import { App, BootstraplessSynthesizer }        from 'aws-cdk-lib';

import { resourcesOfType }                      from '../../../__tests__/iam-test-helpers';
import { fakeDataBlobStore }                    from '../../../resources/lambdas/__tests__/lambda-wrapper-fakes';
import { AuthKeyStoreTable }                    from '../../../resources/tables/auth-key-store-table';
import { DataChangelogTable }                   from '../../../resources/tables/data-changelog-table';
import { DataTable }                            from '../../../resources/tables/data-tables';
import { JobsSection, type JobsSectionProps }   from '../jobs-section';

interface FunctionProperties {
  readonly Environment: { readonly Variables: Record<string, string> };
}

function createStack(): cdk.Stack {
  return new cdk.Stack(new App(), 'TestStack', {
    env:         { account: '123456789012', region: 'us-west-2' },
    synthesizer: new BootstraplessSynthesizer(),
  });
}

function resolverFor(stack: cdk.Stack): PinnedArtifactResolver {
  return new PinnedArtifactResolver({
    packages: {
      'mail-server-cdk': { version: '1.0.0', zone: ArtifactZone.REGIONAL },
      'mail-server-go':  { version: '1.0.0', zone: ArtifactZone.REGIONAL },
    },
    location:         { bucketBase: 'test-artifacts', project: 'serverlessinbox' },
    deploymentRegion: stack.region,
  });
}

function dataTable(stack: cdk.Stack, id: string): DataTable {
  return new DataTable(new Table(stack, id, {
    partitionKey: { name: 'pk', type: AttributeType.STRING },
    sortKey:      { name: 'sk', type: AttributeType.STRING },
  }));
}

function sectionProps(stack: cdk.Stack, authKeyStoreTable: AuthKeyStoreTable): JobsSectionProps {
  return {
    artifactResolver: resolverFor(stack),
    data:             {
      itemTable:      dataTable(stack, 'item-table'),
      configTable:    dataTable(stack, 'config-table'),
      changelogTable: new DataChangelogTable(new Table(stack, 'changelog-table', {
        partitionKey: { name: 'pk', type: AttributeType.STRING },
        sortKey:      { name: 'sk', type: AttributeType.STRING },
      })),
      blobStore: fakeDataBlobStore('blob-store'),
    },
    auth: { authKeyStoreTable },
  };
}

/** The one Lambda function whose environment carries `marker`, read from the template. */
function functionWith(template: Template, marker: string): FunctionProperties {
  const functions = resourcesOfType<FunctionProperties>(template, 'AWS::Lambda::Function')
    .filter((properties) => marker in properties.Environment.Variables);
  expect(functions).toHaveLength(1);
  return functions[0];
}

describe('JobsSection', () => {
  it('exposes the runner through its narrow interface', () => {
    const stack   = createStack();
    const section = new JobsSection(stack, 'jobs', sectionProps(stack, new AuthKeyStoreTable(stack, 'auth-key-store')));

    expect(section.mailImportRunner.functionName).toBeDefined();
  });

  it('keeps the runner under the section by its id', () => {
    const stack   = createStack();
    const section = new JobsSection(stack, 'jobs', sectionProps(stack, new AuthKeyStoreTable(stack, 'auth-key-store')));

    expect(section.node.tryFindChild('mail-import-runner')).toBeDefined();
  });

  it('gives the runner the auth key store table it was passed', () => {
    const stack = createStack();
    new JobsSection(stack, 'jobs', sectionProps(stack, new AuthKeyStoreTable(stack, 'auth-key-store')));

    const runner = functionWith(Template.fromStack(stack), 'IMPORT_MESSAGES_PER_SECOND');
    expect(runner.Environment.Variables.AUTH_KEY_STORE_TABLE_NAME).toBeDefined();
  });

  it('enables WebSocket push on the runner: the state-change fan-out is in its environment and the runner is granted the invoke', () => {
    const stack       = createStack();
    const section     = new JobsSection(stack, 'jobs', sectionProps(stack, new AuthKeyStoreTable(stack, 'auth-key-store')));
    const grantInvoke = jest.fn();

    section.enableStateChangeFanout({ functionName: 'fanout-function', grantInvoke });

    const runner = functionWith(Template.fromStack(stack), 'IMPORT_MESSAGES_PER_SECOND');
    expect(runner.Environment.Variables.WEBSOCKET_BROADCAST_FUNCTION_NAME).toBe('fanout-function');
    expect(grantInvoke).toHaveBeenCalledTimes(1);
    expect(grantInvoke).toHaveBeenCalledWith(section.mailImportRunner);
  });
});
