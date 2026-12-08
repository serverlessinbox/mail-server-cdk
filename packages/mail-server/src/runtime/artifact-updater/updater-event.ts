import * as t from 'typanion';

const isResourceProperties = t.isPartial({ ServiceToken: t.isString() });

const cfnRequestFields = {
  ServiceToken:       t.isString(),
  ResponseURL:        t.isString(),
  StackId:            t.isString(),
  RequestId:          t.isString(),
  LogicalResourceId:  t.isString(),
  ResourceType:       t.isString(),
  ResourceProperties: isResourceProperties,
};

const isCreateRequest = t.isPartial({ RequestType: t.isLiteral('Create'), ...cfnRequestFields });
const isUpdateRequest = t.isPartial({
  RequestType: t.isLiteral('Update'),
  ...cfnRequestFields,
  PhysicalResourceId:    t.isString(),
  OldResourceProperties: isResourceProperties,
});
const isDeleteRequest = t.isPartial({
  RequestType: t.isLiteral('Delete'),
  ...cfnRequestFields,
  PhysicalResourceId: t.isString(),
});

/**
 * Whether the event is a CloudFormation custom-resource request: one of the three request variants with every
 * field CloudFormation sends for it. CloudFormation's contract allows more fields than the schema lists, so
 * unlisted fields are accepted; a request without a listed field is not recognised and would be run as a
 * scheduled event.
 */
export const isCfnTriggerEvent = t.isOneOf([isCreateRequest, isUpdateRequest, isDeleteRequest]);

/** A canonical lowercase UUID, 36 characters with hyphens: the only form of run id the updater records. */
const CANONICAL_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

const isRunIdEvent = t.isPartial({ runId: t.cascade(t.isString(), [t.matchesRegExp(CANONICAL_UUID)]) });

/**
 * The `runId` of an event, or `undefined` when the event carries none or one that is not a canonical UUID.
 * Never throws: an event of any other shape simply has no run id.
 */
export function readRunId(event: unknown): string | undefined {
  if (!isRunIdEvent(event)) {
    return undefined;
  }
  return event.runId;
}
