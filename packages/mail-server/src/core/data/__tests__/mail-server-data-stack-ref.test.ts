/**
 * DataStackRef imports the data sub-stack's tables and bucket by ARN. These tests pin what it
 * adds: each ARN lands on its own table, the bucket is exposed both raw and as the grant handle over
 * it, and the import creates nothing in the stack.
 */
import { Template }                                       from 'aws-cdk-lib/assertions';
import { App, BootstraplessSynthesizer, Stack }           from 'aws-cdk-lib';

import { DataAuditLogTable }                              from '../../../resources/tables/data-audit-log-table';
import { DataChangelogTable }                             from '../../../resources/tables/data-changelog-table';
import { DataConfigTable }                                from '../../../resources/tables/data-config-table';
import { DataItemTable }                                  from '../../../resources/tables/data-item-table';
import { DataMailFeedbackTable }                          from '../../../resources/tables/data-mail-feedback-table';
import { DataPatTable }                                   from '../../../resources/tables/data-pat-table';
import { DataStackRef, type MailServerDataStackRefProps } from '../mail-server-data-stack-ref';

const PROPS: MailServerDataStackRefProps = {
  configTableArn:       'arn:aws:dynamodb:us-west-2:111122223333:table/config',
  itemTableArn:         'arn:aws:dynamodb:us-west-2:111122223333:table/item',
  changelogTableArn:    'arn:aws:dynamodb:us-west-2:111122223333:table/changelog',
  auditLogTableArn:     'arn:aws:dynamodb:us-west-2:111122223333:table/audit-log',
  mailFeedbackTableArn: 'arn:aws:dynamodb:us-west-2:111122223333:table/mail-feedback',
  patTableArn:          'arn:aws:dynamodb:us-west-2:111122223333:table/pat',
  blobStoreArn:         'arn:aws:s3:::blob-store',
};

function synthRef(): { stack: Stack; ref: DataStackRef; template: Template } {
  const stack = new Stack(new App(), 'test-stack', { synthesizer: new BootstraplessSynthesizer() });
  const ref   = new DataStackRef(stack, 'data-ref', PROPS);
  return { stack, ref, template: Template.fromStack(stack) };
}

describe('MailboxDataStackRef', () => {
  it('imports each table from its own ARN', () => {
    const { stack, ref } = synthRef();

    expect(stack.resolve(ref.configTable.tableArn)).toBe(PROPS.configTableArn);
    expect(stack.resolve(ref.itemTable.tableArn)).toBe(PROPS.itemTableArn);
    expect(stack.resolve(ref.changelogTable.tableArn)).toBe(PROPS.changelogTableArn);
    expect(stack.resolve(ref.auditLogTable.tableArn)).toBe(PROPS.auditLogTableArn);
    expect(stack.resolve(ref.mailFeedbackTable.tableArn)).toBe(PROPS.mailFeedbackTableArn);
    expect(stack.resolve(ref.patTable.tableArn)).toBe(PROPS.patTableArn);
  });

  it('wraps each table in the handle class for its kind', () => {
    const { ref } = synthRef();

    expect(ref.configTable).toBeInstanceOf(DataConfigTable);
    expect(ref.itemTable).toBeInstanceOf(DataItemTable);
    expect(ref.changelogTable).toBeInstanceOf(DataChangelogTable);
    expect(ref.auditLogTable).toBeInstanceOf(DataAuditLogTable);
    expect(ref.mailFeedbackTable).toBeInstanceOf(DataMailFeedbackTable);
    expect(ref.patTable).toBeInstanceOf(DataPatTable);
  });

  it('exposes the blob store bucket raw and as the grant handle over that same bucket', () => {
    const { stack, ref } = synthRef();

    expect(stack.resolve(ref.blobStoreBucket.bucketArn)).toBe(PROPS.blobStoreArn);
    expect(stack.resolve(ref.blobStore.bucketName)).toBe('blob-store');
  });

  it('creates no table or bucket: the references only import what the data sub-stack owns', () => {
    const { template } = synthRef();

    template.resourceCountIs('AWS::DynamoDB::Table', 0);
    template.resourceCountIs('AWS::S3::Bucket', 0);
  });
});
