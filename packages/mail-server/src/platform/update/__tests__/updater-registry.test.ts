/**
 * UpdaterRegistry: how the stack-update addon finds the AutoUpdater behind its artifact resolver. A resolver
 * registered in a stack is found through that stack's registry, a resolver never registered is not found, and a
 * second stack holds its own registry.
 */

import * as ssm                            from 'aws-cdk-lib/aws-ssm';
import type { Stack }                      from 'aws-cdk-lib';

import { newInlineFunction, newTestStack } from '../../__tests__/platform-helpers';
import type { UpdaterRegistration }        from '../updater-registration';
import { UpdaterRegistry }                 from '../updater-registry';

function registrationIn(stack: Stack): UpdaterRegistration {
  return {
    updaterFunction:  newInlineFunction(stack, 'updater'),
    modeParameter:    ssm.StringParameter.fromStringParameterName(stack, 'mode', '/updater/mode'),
    lastRunParameter: ssm.StringParameter.fromStringParameterName(stack, 'last-run', '/updater/last-run'),
  };
}

describe('UpdaterRegistry', () => {
  it('finds the updater registered for a resolver in the same stack', () => {
    const stack        = newTestStack('TestStack');
    const resolver     = {};
    const registration = registrationIn(stack);

    UpdaterRegistry.of(stack).register(resolver, registration);

    expect(UpdaterRegistry.of(stack).find(resolver)).toBe(registration);
  });

  it('finds no updater for a resolver that was never registered', () => {
    const stack = newTestStack('TestStack');

    UpdaterRegistry.of(stack).register({}, registrationIn(stack));

    expect(UpdaterRegistry.of(stack).find({})).toBeUndefined();
  });

  it('finds no updater for a registered resolver in a different stack', () => {
    const stack      = newTestStack('TestStack');
    const otherStack = newTestStack('OtherStack');
    const resolver   = {};

    UpdaterRegistry.of(stack).register(resolver, registrationIn(stack));

    expect(UpdaterRegistry.of(otherStack).find(resolver)).toBeUndefined();
  });
});
