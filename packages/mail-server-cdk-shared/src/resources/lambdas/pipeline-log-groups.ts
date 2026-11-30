import { Grant, IGrantable }          from 'aws-cdk-lib/aws-iam';
import * as logs                      from 'aws-cdk-lib/aws-logs';
import { RetentionDays }              from 'aws-cdk-lib/aws-logs';
import * as cdk                       from 'aws-cdk-lib';
import { Aws, Fn }                    from 'aws-cdk-lib';
import type { Construct, IConstruct } from 'constructs';

import { StackIdentity }              from '../../naming/stack-identity';
import { KitSingletonKind }           from '../../singletons/kit-singleton-kind';
import { KitSingleton }               from '../../singletons/kit-singleton';
import { getOrCreateSharedGroup }     from '../../tagging/shared-group';

import type { Pipeline }              from './pipelines';

/**
 * The CloudWatch log group of a pipeline: a `logs.ILogGroup` plus `groupLevelArn`, the log group's ARN
 * in log-group format, which IAM statements list next to `logGroupArn` for log-group-level actions.
 */
export interface IPipelineLogGroup extends logs.ILogGroup {
  /** The log group's ARN without the trailing `:*` that `logGroupArn` carries. */
  readonly groupLevelArn: string;
}

/** Log retention, settable per pipeline. */
const PIPELINE_RETENTION: Record<Pipeline, RetentionDays> = {
  infra:      RetentionDays.ONE_MONTH,
  'mail-in':  RetentionDays.ONE_MONTH,
  'mail-out': RetentionDays.ONE_MONTH,
  jmap:       RetentionDays.ONE_MONTH,
  admin:      RetentionDays.ONE_MONTH,
  audit:      RetentionDays.ONE_MONTH,
};

/**
 * Removal policy, settable per pipeline. The infra group is RETAIN on every operation, because
 * RETAIN_ON_UPDATE_OR_DELETE deletes the group when the first create fails, and what was written to it
 * must survive that failure.
 */
const PIPELINE_REMOVAL_POLICY: Record<Pipeline, cdk.RemovalPolicy> = {
  infra:      cdk.RemovalPolicy.RETAIN,
  'mail-in':  cdk.RemovalPolicy.RETAIN_ON_UPDATE_OR_DELETE,
  'mail-out': cdk.RemovalPolicy.RETAIN_ON_UPDATE_OR_DELETE,
  jmap:       cdk.RemovalPolicy.RETAIN_ON_UPDATE_OR_DELETE,
  admin:      cdk.RemovalPolicy.RETAIN_ON_UPDATE_OR_DELETE,
  audit:      cdk.RemovalPolicy.RETAIN_ON_UPDATE_OR_DELETE,
};

/**
 * The CloudWatch log group of a pipeline, one per (stack, pipeline), created through `getOrCreate`.
 * Writing needs no method of its own: the inherited `grantWrite()` grants exactly
 * `logs:CreateLogStream` + `logs:PutLogEvents`.
 */
export class PipelineLogGroup extends logs.LogGroup implements IPipelineLogGroup {
  public constructor(scope: Construct, id: string, props?: logs.LogGroupProps) {
    super(scope, id, props);
    KitSingleton.mark(this, KitSingletonKind.PIPELINE_LOG_GROUP);
  }

  /**
   * Get-or-create the one shared CloudWatch log group for a given pipeline, within the Stack that
   * `scope` belongs to.
   *
   * Name: `/serverlessinbox/<stackName>/<pipeline>-<stackGuidPrefix>`. Derived from (stack, pipeline)
   * — never from a construct's logical id — so a construct moving in the tree doesn't rename the
   * group, and the GUID suffix keeps a delete-and-recreate of the stack from colliding with a
   * `RETAIN`ed orphan of the same name.
   *
   * Returns the same PipelineLogGroup instance for repeated calls with the same (stack, pipeline) pair.
   */
  static getOrCreate(scope: Construct, pipeline: Pipeline): IPipelineLogGroup {
    const shared  = getOrCreateSharedGroup(cdk.Stack.of(scope));
    const childId = `log-group-${pipeline}`;

    const existing = shared.node.tryFindChild(childId);
    if (existing) {
      return PipelineLogGroup.requirePipelineLogGroup(existing, childId);
    }

    return new PipelineLogGroup(shared, childId, {
      logGroupName:  PipelineLogGroup.logGroupNameFor(pipeline),
      retention:     PIPELINE_RETENTION[pipeline],
      removalPolicy: PIPELINE_REMOVAL_POLICY[pipeline],
    });
  }

  /**
   * Grants `grantee` `logs:StartQuery` on the pipeline log groups of the stack that `scope` belongs to.
   * Every pipeline group name starts with `/serverlessinbox/<stackName>/`, so one statement covers them.
   */
  public static grantQueryOnStack(scope: Construct, grantee: IGrantable): void {
    const groupPrefixArn = cdk.Stack.of(scope).formatArn({
      service:      'logs',
      resource:     'log-group',
      resourceName: `/serverlessinbox/${Aws.STACK_NAME}/*`,
      arnFormat:    cdk.ArnFormat.COLON_RESOURCE_NAME,
      region:       Aws.REGION,
      account:      Aws.ACCOUNT_ID,
    });

    Grant.addToPrincipal({
      grantee,
      actions:      ['logs:StartQuery'],
      resourceArns: [groupPrefixArn, `${groupPrefixArn}:*`],
    });
  }

  public get groupLevelArn(): string {
    return cdk.Stack.of(this).formatArn({
      service:      'logs',
      resource:     'log-group',
      resourceName: this.logGroupName,
      arnFormat:    cdk.ArnFormat.COLON_RESOURCE_NAME,
      region:       Aws.REGION,
      account:      Aws.ACCOUNT_ID,
    });
  }

  private static requirePipelineLogGroup(existing: IConstruct, childId: string): PipelineLogGroup {
    if (!KitSingleton.isKind<PipelineLogGroup>(existing, KitSingletonKind.PIPELINE_LOG_GROUP)) {
      throw new Error(
        `Expected PipelineLogGroup at ${childId}, but found ${existing.constructor.name}. ` +
        'This indicates a construct tree collision — a different resource was placed at this location.'
      );
    }

    return existing;
  }

  private static logGroupNameFor(pipeline: Pipeline): string {
    return Fn.join('', ['/serverlessinbox/', Aws.STACK_NAME, '/', pipeline, '-', StackIdentity.guidPrefix]);
  }
}
