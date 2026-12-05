import type { IArtifactResolver }     from '@serverlessinbox/artifact-registry-cdk';
import { buildReleasePointerKey }     from '@serverlessinbox/artifact-registry/artifact-key';
import { buildArtifactArn }           from '@serverlessinbox/artifact-registry/resolution';
import { GoLambda }                   from '@serverlessinbox/mail-server-cdk-shared';
import { Grant, PolicyStatement }     from 'aws-cdk-lib/aws-iam';
import { Duration }                   from 'aws-cdk-lib';
import { Construct }                  from 'constructs';

import type { ITemplateVersionParam } from '../../contracts/template-version-param';
import type { UpdaterRegistration }   from '../../platform/update/updater-registration';
import type { IAuditEventsQueue }     from '../queues/audit-events-queue';
import type { IDataTable }            from '../tables/data-tables';

/**
 * The root stack, config table, template location and audit queue the stack-update API works against.
 * It does not create the root stack or the template artifacts; the caller supplies their names and
 * references.
 */
export interface StackUpdateApiLambdaProps {
  readonly rootStackArn:     string;
  readonly configTable:      IDataTable;
  readonly artifactResolver: IArtifactResolver;
  /** The parameter holding the deployed template version; the Lambda reads it and grants itself read access. */
  readonly templateVersionParam: ITemplateVersionParam;
  readonly pointerBucket:        string;
  readonly pointerKey:           string;
  readonly templateUrlTemplate:  string;
  readonly auditEventsQueue:     IAuditEventsQueue;
  /** The registry bucket base the release objects are read from. */
  readonly artifactBucketBase: string;
  /** The registry project the release objects are read from. */
  readonly artifactProject: string;
  /** The release line (dist-tag) the release objects are read for. */
  readonly artifactDistTag: string;
  /** The auto-updater the Updates service starts and reads the status of; absent when the resolver is not an AutoUpdater. */
  readonly updater?: UpdaterRegistration;
}

/**
 * StackUpdate Lambda for human-gated CloudFormation ChangeSet operations
 * against the root stack.
 *
 * Prepares CloudFormation ChangeSets and reads template artifacts from S3. It does not execute
 * ChangeSets or manage stack rollback: those are performed manually in the AWS console under the
 * operator's own credentials.
 */
export class StackUpdateApiLambda extends GoLambda {
  constructor(scope: Construct, id: string, props: StackUpdateApiLambdaProps) {
    super(scope, id, {
      lambdaId:         'stack-update-api',
      pipeline:         'infra',
      artifactResolver: props.artifactResolver,
      timeout:          Duration.seconds(30),
      memorySize:       256,
      environment:      {
        ROOT_STACK_ARN:              props.rootStackArn,
        CONFIG_TABLE_NAME:           props.configTable.tableName,
        TEMPLATE_VERSION_PARAM_NAME: props.templateVersionParam.parameterName,
        POINTER_BUCKET:              props.pointerBucket,
        POINTER_KEY:                 props.pointerKey,
        TEMPLATE_URL_TEMPLATE:       props.templateUrlTemplate,
        AUDIT_EVENTS_QUEUE_URL:      props.auditEventsQueue.queueUrl,
        ARTIFACT_BUCKET_BASE:        props.artifactBucketBase,
        ARTIFACT_PROJECT:            props.artifactProject,
        ARTIFACT_DIST_TAG:           props.artifactDistTag,
        ...(props.updater ? {
          ARTIFACT_UPDATER_FUNCTION_NAME: props.updater.updaterFunction.functionName,
          UPDATER_MODE_PARAMETER:         props.updater.modeParameter.parameterName,
          UPDATER_LAST_RUN_PARAMETER:     props.updater.lastRunParameter.parameterName,
        } : {}),
      },
    });

    this.grantRootStackChangeSets(props.rootStackArn);
    this.grantTemplateArtifactRead(props.artifactResolver);
    this.grantReleaseObjectRead(props.artifactResolver, 'package');
    this.grantTagDiscovery();
    props.configTable.grantRead(this);
    props.auditEventsQueue.grantSend(this);
    props.templateVersionParam.grantRead(this);
    if (props.updater) {
      this.grantUpdaterStatusRead(props.updater);
      props.updater.updaterFunction.grantInvoke(this);
    }
  }

  private grantTagDiscovery(): void {
    // GetResources is read-only enumeration and cannot be scoped.
    this.addToRolePolicy(
      new PolicyStatement({
        actions:   ['tag:GetResources'],
        resources: ['*'],
      }),
    );
  }

  private grantUpdaterStatusRead(updater: UpdaterRegistration): void {
    Grant.addToPrincipal({
      grantee:      this,
      actions:      ['ssm:GetParameter'],
      resourceArns: [updater.modeParameter.parameterArn, updater.lastRunParameter.parameterArn],
    });
  }


  private grantRootStackChangeSets(rootStackArn: string): void {
    this.addToRolePolicy(
      new PolicyStatement({
        actions: [
          'cloudformation:CreateChangeSet',
          'cloudformation:DescribeChangeSet',
          'cloudformation:DeleteChangeSet',
          'cloudformation:ListChangeSets',
          'cloudformation:DescribeStacks',
          'cloudformation:DescribeStackEvents',
          'cloudformation:GetTemplate',
        ],
        resources: [rootStackArn],
      }),
    );
  }

  private grantTemplateArtifactRead(artifactResolver: IArtifactResolver): void {
    this.grantReleaseObjectRead(artifactResolver, 'template');
  }

  private grantReleaseObjectRead(artifactResolver: IArtifactResolver, objectKind: 'template' | 'package'): void {
    const { bucketBase, project } = artifactResolver.location;
    const bucketInEveryRegion     = `${bucketBase}-*`;

    // A release pointer key ends in `<distTag>.json`; without the extension the pattern matches every
    // object under `releases/`: the pointers and the versioned objects of that kind.
    const releaseObjectKeys = buildReleasePointerKey(objectKind, '*', { project, distTag: '*' }).replace(/\.json$/, '');

    this.addToRolePolicy(
      new PolicyStatement({
        actions:   ['s3:GetObject'],
        resources: [buildArtifactArn(bucketInEveryRegion, releaseObjectKeys)],
      }),
    );
  }
}
