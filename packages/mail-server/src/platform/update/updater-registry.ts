import * as cdk                     from 'aws-cdk-lib';
import type { IConstruct }          from 'constructs';

import type { UpdaterRegistration } from './updater-registration';

/**
 * The updaters of one stack, keyed by the artifact resolver each was built for. The stack-update addon finds
 * the updater behind the resolver it was given, so the Updates service can start it.
 *
 * One instance per stack, kept on the stack's node under a global symbol: every copy of this package reads
 * the same instance. Read it with {@link UpdaterRegistry.of}.
 */
export class UpdaterRegistry {
  private static readonly registryKey = Symbol.for('@serverlessinbox/updater-registry');

  private readonly registrations = new Map<object, UpdaterRegistration>();

  private constructor() {}

  /**
   * Returns the registry of the stack that contains `scope`, creating it on first use.
   *
   * @param scope The construct whose stack holds the registry.
   */
  public static of(scope: IConstruct): UpdaterRegistry {
    const node              = cdk.Stack.of(scope).node;
    const existing: unknown = Reflect.get(node, UpdaterRegistry.registryKey);
    if (isUpdaterRegistry(existing)) {
      return existing;
    }
    const created = new UpdaterRegistry();
    Object.defineProperty(node, UpdaterRegistry.registryKey, { value: created, enumerable: false, configurable: true });
    return created;
  }

  /**
   * Records the updater that `resolver` stands for. The AutoUpdater registers itself once.
   *
   * @param resolver The artifact resolver the updater was built for.
   * @param registration The updater function and its status parameters.
   */
  public register(resolver: object, registration: UpdaterRegistration): void {
    this.registrations.set(resolver, registration);
  }

  /**
   * Returns the updater registered for `resolver`, or `undefined` when `resolver` is not an AutoUpdater of this stack.
   *
   * @param resolver The artifact resolver the addon was given.
   */
  public find(resolver: object): UpdaterRegistration | undefined {
    return this.registrations.get(resolver);
  }
}

/** True when a stack node holds the registry this class stored under its key. */
function isUpdaterRegistry(candidate: unknown): candidate is UpdaterRegistry {
  return candidate instanceof UpdaterRegistry;
}
