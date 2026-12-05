import type { IArtifactResolver }                           from '@serverlessinbox/artifact-registry-cdk';
import { ComponentDescription, type QueueEncryptionChoice } from '@serverlessinbox/mail-server-cdk-shared';
import { Construct }                                        from 'constructs';

import type { IDataBlobStore }                              from '../../resources/buckets/data-blob-store';
import { TantivyIndexerLambda, type ITantivyIndexer }       from '../../resources/lambdas/tantivy-indexer-lambda';
import type { IDeadLetterQueueAdmin }                       from '../../resources/queues/dead-letter-queue';
import { TantivyIndexingScheduleDlq }                       from '../../resources/queues/tantivy-indexing-schedule-dlq';
import type { IChangelogTable }                             from '../../resources/tables/data-changelog-table';
import type { IDataTable }                                  from '../../resources/tables/data-tables';

/** Props of {@link TantivySearch}: the stores the indexer reads and writes, and the code of its Lambda. */
export interface TantivySearchProps {
  readonly indexBucket:      IDataBlobStore;
  readonly itemTable:        IDataTable;
  readonly configTable:      IDataTable;
  readonly changelogTable:   IChangelogTable;
  readonly artifactResolver: IArtifactResolver;

  /** The encryption of the tantivy indexing schedule's dead-letter queue. */
  readonly queueEncryption: QueueEncryptionChoice;
}

/** The full-text search infrastructure: the Lambda that builds the search index, and the dead-letter queue of its schedule. */
export class TantivySearch extends Construct {
  /** The indexer function, as the interface other constructs use to invoke it. */
  public readonly indexer: ITantivyIndexer;
  /** Administration of the indexing runs that failed on the indexing schedule's dead-letter queue. */
  public readonly failedSearchIndexing: IDeadLetterQueueAdmin;

  constructor(scope: Construct, id: string, props: TantivySearchProps) {
    super(scope, id);
    ComponentDescription.describe(this, 'Full-text search — Tantivy (Rust) indexer Lambdas maintaining a search index in S3.');

    const indexingScheduleDlq = new TantivyIndexingScheduleDlq(this, 'tantivy-indexing-schedule-dlq', {
      encryption: props.queueEncryption,
    });

    const indexer = new TantivyIndexerLambda(this, 'tantivy-indexer', {
      indexBucket:      props.indexBucket,
      itemTable:        props.itemTable,
      configTable:      props.configTable,
      changelogTable:   props.changelogTable,
      artifactResolver: props.artifactResolver,
      indexingScheduleDlq,
    });

    this.indexer              = indexer;
    this.failedSearchIndexing = indexingScheduleDlq;
  }
}
