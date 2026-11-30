import type { IArtifactResolver } from '@serverlessinbox/artifact-registry-cdk';
import { GoLambda }               from '@serverlessinbox/mail-server-cdk-shared';
import type { IGrantable }        from 'aws-cdk-lib/aws-iam';
import type { IQueue }            from 'aws-cdk-lib/aws-sqs';
import { Duration }               from 'aws-cdk-lib';
import { Construct }              from 'constructs';

import type { IDataBlobStore }    from '../buckets/data-blob-store';
import { SearchIndexingSchedule } from '../events/search-indexing-schedule';
import type { IChangelogTable }   from '../tables/data-changelog-table';
import type { IDataTable }        from '../tables/data-tables';

/** The search indexer's physical name, and the grant that allows invoking it to index one account. */
export interface ITantivyIndexer {
  /** The function's physical name. */
  readonly functionName: string;

  /** Grants `grantee` permission to invoke the indexer. */
  grantInvoke(grantee: IGrantable): void;
}

/**
 * The index bucket the indexer writes, the tables it reads, the artifact resolver for its code and the
 * dead-letter queue its schedule uses. The caller creates every resource here.
 */
export interface TantivyIndexerLambdaProps {
  readonly indexBucket:         IDataBlobStore;
  readonly itemTable:           IDataTable;
  readonly configTable:         IDataTable;
  readonly changelogTable:      IChangelogTable;
  readonly artifactResolver:    IArtifactResolver;
  readonly indexingScheduleDlq: IQueue;
}

/** The Go Lambda that indexes mailbox items into the search index bucket on a schedule. */
export class TantivyIndexerLambda extends GoLambda implements ITantivyIndexer {
  constructor(scope: Construct, id: string, props: TantivyIndexerLambdaProps) {
    super(scope, id, {
      lambdaId:         'tantivy-indexer',
      pipeline:         'mail-in',
      artifactResolver: props.artifactResolver,
      timeout:          Duration.minutes(5),
      memorySize:       2048,
      environment:      {
        INDEX_BUCKET_NAME:    props.indexBucket.bucketName,
        ITEM_TABLE_NAME:      props.itemTable.tableName,
        CONFIG_TABLE_NAME:    props.configTable.tableName,
        CHANGELOG_TABLE_NAME: props.changelogTable.tableName,
      },
    });

    props.indexBucket.grantSearchIndexReadWrite(this);
    props.indexBucket.grantEmailBlobRead(this);
    props.itemTable.grantRead(this);
    props.configTable.grantRead(this);
    props.changelogTable.grantReadChanges(this);

    new SearchIndexingSchedule(this, 'indexing-schedule', { target: this, deadLetterQueue: props.indexingScheduleDlq });
  }
}
