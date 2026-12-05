import type { IArtifactResolver, RegistryLocation, ResolvedArtifact }        from '@serverlessinbox/artifact-registry-cdk';
import { ServerlessInboxTagKeys, StackIdentity }                             from '@serverlessinbox/mail-server-cdk-shared';
import * as iam                                                              from 'aws-cdk-lib/aws-iam';
import * as lambda                                                           from 'aws-cdk-lib/aws-lambda';
import { Aws, Duration, Fn, Tags }                                           from 'aws-cdk-lib';
import * as cdk                                                              from 'aws-cdk-lib';
import { Construct, IConstruct }                                             from 'constructs';

import { Granularity }                                                       from '../../contracts/granularity';
import type { IUiContentDeployTarget, IUiContentUpdater }                    from '../../contracts/ui-content-updater';
import type { IAdminApiAddon, AdminApiAddonContext, IAdminApiAddonProvider } from '../../core/apis/addons';
import { createMailServerPinnedResolver }                                    from '../../mail-server-pinned-resolver';
import { ArtifactUpdaterLambda }                                             from '../../resources/lambdas/artifact-updater-lambda';

import { DEFAULT_DIST_TAG }                                                  from './default-dist-tag';
import { TrackedUpdateTriggers }                                             from './tracked-update-triggers';
import { UpdaterRegistry }                                                   from './updater-registry';
import { UpdaterStatusParameters }                                           from './updater-status-parameters';

/**
 * Settings of the {@link AutoUpdater}: which release line to follow, how tightly, and how often
 * the scheduled check runs.
 */
export interface AutoUpdaterProps {
  /**
   * The release line (dist-tag) the updater follows, for example `'stable'`. The updater reads
   * the release pointer published for this tag and moves deployed artifacts to the version it
   * names.
   *
   * @default 'stable'
   */
  readonly distTag?: string;

  /**
   * How the updater follows new releases. With {@link Granularity.PINNED} the post-deploy trigger
   * and the schedule are not created, and the updater only runs when started from the Updates service.
   *
   * @default Granularity.MINOR
   */
  readonly granularity?: Granularity;

  /**
   * How often the updater checks for newer releases. Ignored when `granularity` is `'pinned'`,
   * because the schedule is not created then.
   *
   * @default Duration.hours(6)
   */
  readonly updateInterval?: Duration;
}

/**
 * An artifact resolver that also keeps the deployed MailServer up to date. Pass it as
 * `MailServerProps.artifactResolver`.
 *
 * Artifact lookups (`resolve`, `getUrl`, `getArn`, `getVersion`) are answered by the pinned
 * resolver built from the artifact versions shipped with the package. In addition the construct
 * provisions an artifact-updater Lambda that finds this stack's tagged Lambdas, UI distributions
 * and edge function and moves them to newer releases of `distTag`, within the bounds of
 * `granularity`.
 *
 * Unless `granularity` is `'pinned'`, the updater runs after each deploy and on a schedule. The
 * updater Lambda exists in every mode. The stack-update addon starts it through the Updates service
 * (`TriggerSelfUpdate`) when this construct is passed to that addon's `artifactResolver` argument.
 */
export class AutoUpdater extends Construct implements IArtifactResolver, IAdminApiAddonProvider, iam.IGrantable, IUiContentUpdater {
  /**
   * The IAM principal of the updater Lambda's role. The updater writes to resources it does not
   * create, such as a UI bucket; grant this principal on the target resource itself, scoped to
   * that resource's own ARN.
   *
   * Do not scope such a grant by tag: for S3 object writes `aws:ResourceTag` reads the
   * still-untagged object at write time, and `s3:BucketTag` is not honored for `PutObject` even
   * though it is listed as a supported condition key on the S3 `object` resource type.
   */
  public readonly grantPrincipal: iam.IPrincipal;

  /**
   * The artifact registry location (bucket base and project) this resolver reads from, taken
   * from the pinned resolver it delegates to. Pass it to anything that must read from the same
   * registry as the rest of the MailServer.
   */
  public readonly location: RegistryLocation;

  private readonly pinned: IArtifactResolver;
  private readonly updaterFunction: lambda.IFunction;
  private readonly statusParameters: UpdaterStatusParameters;
  private readonly trackedTriggers: TrackedUpdateTriggers;

  constructor(scope: Construct, id: string, props: AutoUpdaterProps = {}) {
    super(scope, id);
    this.pinned   = createMailServerPinnedResolver(this);
    this.location = this.pinned.location;

    const granularity = props.granularity ?? Granularity.MINOR;

    // False for 'pinned': the tracked triggers are then not created, while the updater Lambda stays.
    const isTracking = new cdk.CfnCondition(this, 'is-tracking', {
      expression: Fn.conditionNot(Fn.conditionEquals(granularity, Granularity.PINNED)),
    });

    this.statusParameters = new UpdaterStatusParameters(this, 'status', { mode: granularity });

    // The updater Lambda exists under 'pinned' too, so it stays invocable from the admin API.
    const updater = new ArtifactUpdaterLambda(this, 'artifact-updater', {
      artifactResolver:   this.pinned,
      artifactBucketBase: this.location.bucketBase,
      distTag:            props.distTag ?? DEFAULT_DIST_TAG,
      granularity,
      rootStackTagValue: Aws.STACK_NAME,
      rootStackId:       StackIdentity.guid,
      updateInterval:    props.updateInterval ?? Duration.hours(6),
      isTracking,
      lastRunParameter: this.statusParameters.lastRunParameter,
    });
    this.updaterFunction = updater;
    UpdaterRegistry.of(this).register(this, {
      updaterFunction:  this.updaterFunction,
      modeParameter:    this.statusParameters.modeParameter,
      lastRunParameter: this.statusParameters.lastRunParameter,
    });
    this.grantPrincipal = updater.grantPrincipal;
    this.excludeFromAutoUpdate(updater);

    this.trackedTriggers = new TrackedUpdateTriggers(this, 'tracked-update-triggers', {
      updater,
      isTracking,
    });
  }

  /**
   * Resolves an artifact object to its bucket, key and version, as the pinned resolver does.
   *
   * @param packageName The registry package that publishes the artifact.
   * @param objectPath The object's path within that package.
   */
  resolve(packageName: string, objectPath: string): ResolvedArtifact {
    return this.pinned.resolve(packageName, objectPath);
  }

  /**
   * Returns the HTTPS URL of an artifact object, as the pinned resolver does.
   *
   * @param packageName The registry package that publishes the artifact.
   * @param objectPath The object's path within that package.
   */
  getUrl(packageName: string, objectPath: string): string {
    return this.pinned.getUrl(packageName, objectPath);
  }

  /**
   * Returns the S3 ARN of an artifact object, for IAM policies that must reach it, as the pinned
   * resolver does.
   *
   * @param packageName The registry package that publishes the artifact.
   * @param objectPath The object's path within that package.
   */
  getArn(packageName: string, objectPath: string): string {
    return this.pinned.getArn(packageName, objectPath);
  }

  /**
   * Returns the version a package resolves to, as the pinned resolver does.
   *
   * @param packageName The registry package whose version is requested.
   */
  getVersion(packageName: string): string {
    return this.pinned.getVersion(packageName);
  }

  /**
   * Returns no admin API addons. The updater is not mounted on the admin API: the stack-update addon
   * starts it through the Updates service, which finds it by this construct (see the class comment).
   *
   * @param _scope Unused: no addon is created.
   * @param _ctx Unused: no addon is created.
   */
  createAdminApiAddons(_scope: Construct, _ctx: AdminApiAddonContext): IAdminApiAddon[] {
    return [];
  }

  /**
   * Makes the post-deploy update trigger wait until `dependency` and its whole subtree have
   * finished deploying, for example a sub-stack or resource group the updater would otherwise
   * scan too early. Call it once per dependency.
   *
   * The trigger exists only when `granularity` is not `'pinned'`.
   *
   * @param dependency The construct whose deployment must complete before the trigger fires.
   */
  addDeployEndDependency(dependency: IConstruct): void {
    this.trackedTriggers.waitFor(dependency);
  }

  /**
   * Gives the updater's role write access to the content of `ui`, so the updater can deploy the
   * UI's release content on updates.
   *
   * @param ui The UI whose content bucket the updater writes to.
   */
  enableUiContentUpdate(ui: IUiContentDeployTarget): void {
    ui.grantContentDeploy(this);
  }

  private excludeFromAutoUpdate(updater: lambda.IFunction): void {
    Tags.of(updater).add(ServerlessInboxTagKeys.autoUpdateType, 'none');
  }
}
