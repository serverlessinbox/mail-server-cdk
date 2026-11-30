import type { IArtifactResolver }                                               from '@serverlessinbox/artifact-registry-cdk';
import type { ServerlessInboxDeployerType }                                     from '@serverlessinbox/mail-server-cdk-shared';
import { ArtifactObject, ComponentDescription, DeployedStack, DeployerInfra,
  StackIdentity, serverlessInboxSubStackTags }                                  from '@serverlessinbox/mail-server-cdk-shared';
import { IBucket }                                                              from 'aws-cdk-lib/aws-s3';
import { Aws, Stack }                                                           from 'aws-cdk-lib';
import { Construct }                                                            from 'constructs';

import { MAIL_SERVER_ARTIFACT_PACKAGE }                                         from '../../../contracts/mail-server-artifact-package';
import type { IDataBlobStore }                                                  from '../../../resources/buckets/data-blob-store';
import { DataDeployerWorkerLambda }                                             from '../../../resources/lambdas/mail-server-data-deployer-worker-lambda';
import type { IAuditLogTable }                                                  from '../../../resources/tables/data-audit-log-table';
import type { IChangelogTable }                                                 from '../../../resources/tables/data-changelog-table';
import type { IConfigTable }                                                    from '../../../resources/tables/data-config-table';
import type { IItemTable }                                                      from '../../../resources/tables/data-item-table';
import type { IMailFeedbackTable }                                              from '../../../resources/tables/data-mail-feedback-table';
import type { IPatTable }                                                       from '../../../resources/tables/data-pat-table';
import { DataStackRef }                                                         from '../mail-server-data-stack-ref';
import type { MailServerDataStackParameters }                                   from '../mail-server-data-stack';

import { DataOverrideResolver }                                                 from './mail-server-data-override-resolver';

/** Inputs of `DataDeployer`: the data stack's name and bucket-name base, and the tagging values. */
export interface MailServerDataDeployerProps {
  readonly artifactResolver: IArtifactResolver;
  /** The name of the data stack to deploy. */
  readonly dataStackName: string;
  /** S3-safe base for bucket names */
  readonly nameBase: string;
  /** Deployment mechanism label, resolved once by the composition root and threaded down for tagging. */
  readonly deployerType: ServerlessInboxDeployerType;
}

/**
 * Deploys the DataStack (DynamoDB tables + S3 bucket) via a CloudFormation
 * custom resource. The data stack is deployed in the same region as the mailbox stack.
 *
 * Exposes narrow per-table grant interfaces and an IBucket built from the ARNs returned in the
 * custom resource Data dict (i.e. the CloudFormation stack outputs), so that CDK can generate
 * correct IAM policy resource ARNs at deploy time. The raw CDK `ITable`s never leave
 * `DataStackRef`.
 */
export class DataDeployer extends Construct {
  private static readonly TEMPLATE_OBJECT = 'data-stack-template.json';

  public readonly configTable: IConfigTable;
  public readonly itemTable: IItemTable;
  public readonly changelogTable: IChangelogTable;
  public readonly auditLogTable: IAuditLogTable;
  public readonly mailFeedbackTable: IMailFeedbackTable;
  public readonly patTable: IPatTable;

  /** Grant-scoped handle to `blobStoreBucket`. Forwarded from `DataStackRef`. */
  public readonly blobStore: IDataBlobStore;

  /**
   * The raw imported bucket, forwarded from `DataStackRef`. Use it only where an actual
   * `IBucket` is required rather than grants on it, which `blobStore`'s grant-only surface cannot
   * provide; everything else should take `blobStore`.
   */
  public readonly blobStoreBucket: IBucket;

  constructor(scope: Construct, id: string, props: MailServerDataDeployerProps) {
    super(scope, id);
    ComponentDescription.describe(this, 'Provisions and retains the data tier (DynamoDB tables + S3 blob store) as a separate stack so mailbox data survives app-stack replacement.');

    const stack     = Stack.of(this);
    const dataStack = new DeployedStack(stack.formatArn({
      service:      'cloudformation',
      resource:     'stack',
      resourceName: `${props.dataStackName}/*`,
    }));

    const infra = new DeployerInfra(this, 'infra', {
      artifactResolver:       props.artifactResolver,
      stateMachineNamePrefix: 'mailbox-data-deployer-',
      deployedStackName:      'data',
      deployedStack:          dataStack,
      createWorker:           (workerScope: Construct, workerId: string) => new DataDeployerWorkerLambda(workerScope, workerId, {
        artifactResolver: props.artifactResolver,
        dataStack,
        dataStackName: props.dataStackName,
        template:      new ArtifactObject(props.artifactResolver, MAIL_SERVER_ARTIFACT_PACKAGE, DataDeployer.TEMPLATE_OBJECT),
        nameBase:      props.nameBase,
      }),
    });

    const parameters: MailServerDataStackParameters = {
      nameBase:     props.nameBase,
      rootStack:    Aws.STACK_NAME,
      rootStackId:  StackIdentity.guid,
      deployerType: props.deployerType,
    };

    const resource = infra.deployStack(this, 'resource', 'Custom::MailboxDataDeployer', {
      stackName:        props.dataStackName,
      templateUrl:      props.artifactResolver.getUrl(MAIL_SERVER_ARTIFACT_PACKAGE, DataDeployer.TEMPLATE_OBJECT),
      preserveOnDelete: true,
      parameters,
      tags: serverlessInboxSubStackTags({
        rootStack:   Aws.STACK_NAME,
        rootStackId: StackIdentity.guid,
        stack:       props.dataStackName,
      }),
    });

    // An operator-supplied SSM override replaces a table's ARN, provided the override table exists and is ACTIVE.
    const resolver = new DataOverrideResolver(this, 'override-resolver', {
      tableArns: {
        configTable:       resource.getAttString('configTableArn'),
        itemTable:         resource.getAttString('itemTableArn'),
        changelogTable:    resource.getAttString('changelogTableArn'),
        auditLogTable:     resource.getAttString('auditLogTableArn'),
        mailFeedbackTable: resource.getAttString('mailFeedbackTableArn'),
        patTable:          resource.getAttString('patTableArn'),
      },
      artifactResolver: props.artifactResolver,
    });
    resolver.node.addDependency(resource);

    const ref = new DataStackRef(this, 'ref', {
      configTableArn:       resolver.effectiveTableArn('configTable'),
      itemTableArn:         resolver.effectiveTableArn('itemTable'),
      changelogTableArn:    resolver.effectiveTableArn('changelogTable'),
      auditLogTableArn:     resolver.effectiveTableArn('auditLogTable'),
      mailFeedbackTableArn: resolver.effectiveTableArn('mailFeedbackTable'),
      patTableArn:          resolver.effectiveTableArn('patTable'),
      blobStoreArn:         resource.getAttString('blobStoreArn'),
    });

    this.configTable       = ref.configTable;
    this.itemTable         = ref.itemTable;
    this.changelogTable    = ref.changelogTable;
    this.auditLogTable     = ref.auditLogTable;
    this.mailFeedbackTable = ref.mailFeedbackTable;
    this.patTable          = ref.patTable;
    this.blobStore         = ref.blobStore;
    this.blobStoreBucket   = ref.blobStoreBucket;
  }
}
