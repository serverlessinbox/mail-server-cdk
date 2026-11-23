import type { IArtifactResolver }                      from '@serverlessinbox/artifact-registry-cdk';
import { GoLambda }                                    from '@serverlessinbox/mail-server-cdk-shared';
import { type IGrantable, Policy, PolicyStatement }    from 'aws-cdk-lib/aws-iam';
import { Duration }                                    from 'aws-cdk-lib';
import { Construct }                                   from 'constructs';

import type { IStateChangeFanout, IStateChangeSource } from '../../contracts/state-change-fanout';
import type { IDataBlobStore }                         from '../buckets/data-blob-store';
import type { IAuthKeyStoreTable }                     from '../tables/auth-key-store-table';
import type { IDataTable }                             from '../tables/data-tables';

/** The mail-import runner's physical name, and the grant that allows invoking it. */
export interface IMailImportRunner {
  /** The function's physical name. */
  readonly functionName: string;

  /** Grants `grantee` permission to invoke the runner, which serves connection inspects and starts imports. */
  grantInvoke(grantee: IGrantable): void;
}

/** The tables, blob store and artifact resolver the mail-import runner is wired to. The caller creates every resource here. */
export interface MailImportRunnerLambdaProps {
  readonly artifactResolver:  IArtifactResolver;
  readonly itemTable:         IDataTable;
  readonly configTable:       IDataTable;
  readonly changelogTable:    IDataTable;
  readonly blobStore:         IDataBlobStore;
  readonly authKeyStoreTable: IAuthKeyStoreTable;
}

/**
 * The mail-import runner: runs one batch of an import job per invocation and invokes itself for the next batch
 * while the job has work left. It also serves the synchronous connection inspect. It grants itself its tables,
 * the blob write, the connection private key and its own invoke.
 */
export class MailImportRunnerLambda extends GoLambda implements IMailImportRunner, IStateChangeSource {
  constructor(scope: Construct, id: string, props: MailImportRunnerLambdaProps) {
    super(scope, id, {
      lambdaId:                     'mail-import-runner',
      pipeline:                     'mail-in',
      artifactResolver:             props.artifactResolver,
      timeout:                      Duration.minutes(5),
      memorySize:                   1024,
      reservedConcurrentExecutions: 3,
      retryAttempts:                2,
      maxEventAge:                  Duration.hours(1),
      environment:                  {
        ITEM_TABLE_NAME:            props.itemTable.tableName,
        CONFIG_TABLE_NAME:          props.configTable.tableName,
        CHANGELOG_TABLE_NAME:       props.changelogTable.tableName,
        BLOB_STORE_NAME:            props.blobStore.bucketName,
        AUTH_KEY_STORE_TABLE_NAME:  props.authKeyStoreTable.tableName,
        IMPORT_MESSAGES_PER_SECOND: '5',
      },
    });

    props.itemTable.grantReadWrite(this);
    props.configTable.grantRead(this);
    props.changelogTable.grantReadWrite(this);
    props.blobStore.grantEmailBlobWrite(this);
    props.authKeyStoreTable.grantReadConnectionPrivateKey(this);
    this.grantSelfInvoke();
  }

  public enableStateChangeFanout(stateChangeFanout: IStateChangeFanout): void {
    this.addEnvironment('WEBSOCKET_BROADCAST_FUNCTION_NAME', stateChangeFanout.functionName);
    stateChangeFanout.grantInvoke(this);
  }

  /**
   * Lets the runner invoke itself for the next batch. The statement sits in its own policy on the function's own
   * ARN, not in `grantInvoke(this)`: that would land in the role's default policy, which the function depends on,
   * and the dependency would close a cycle.
   */
  private grantSelfInvoke(): void {
    if (!this.role) {
      throw new Error('MailImportRunnerLambda.grantSelfInvoke: Lambda has no execution role to grant on');
    }

    new Policy(this, 'self-invoke-policy', {
      roles:      [this.role],
      statements: [new PolicyStatement({ actions: ['lambda:InvokeFunction'], resources: [this.functionArn] })],
    });
  }
}
