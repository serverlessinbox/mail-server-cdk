/// <reference types="jest" />

/**
 * Pins the two status parameters the artifact updater leaves for the stack update Lambda: the mode the updater
 * follows, fixed at synth, and the last-run record, which begins with the value `{}`. Both are standard-tier string
 * parameters rendered into the template, so they survive a quick-create deploy.
 */

import { Template }                from 'aws-cdk-lib/assertions';
import { Stack }                   from 'aws-cdk-lib';

import { Granularity }             from '../../../contracts/granularity';
import { UpdaterStatusParameters } from '../updater-status-parameters';

describe('UpdaterStatusParameters', () => {
  const stack = new Stack();
  new UpdaterStatusParameters(stack, 'status', { mode: Granularity.MINOR });
  const template = Template.fromStack(stack);

  it('renders two standard string parameters', () => {
    template.resourceCountIs('AWS::SSM::Parameter', 2);
    template.allResourcesProperties('AWS::SSM::Parameter', {
      Type: 'String',
      Tier: 'Standard',
    });
  });

  it('holds the granularity the updater follows as the mode', () => {
    template.hasResourceProperties('AWS::SSM::Parameter', {
      Value: 'minor',
    });
  });

  it('starts the last-run record as an empty object', () => {
    template.hasResourceProperties('AWS::SSM::Parameter', {
      Value: '{}',
    });
  });
});
