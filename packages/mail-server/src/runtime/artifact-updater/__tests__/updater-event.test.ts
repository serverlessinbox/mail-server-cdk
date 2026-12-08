/// <reference types="jest" />

/**
 * Pins how the updater tells a CloudFormation request from every other event. A CloudFormation request carries
 * many fields beyond the ones the schema lists, so a schema that rejected the extras would send every real
 * request down the scheduled path and run an update cycle instead of answering it. A request the schema does
 * not recognise is also run as a scheduled event, so every field a request variant must carry is pinned.
 */

import { isCfnTriggerEvent, readRunId }        from '../updater-event';

import { deployEndTriggerEvent, httpApiEvent } from './updater-helpers';

const CANONICAL_RUN_ID = '0b7f3c2e-9a41-4d8e-8f6b-2c5a1e9d7b30';

/** A copy of the event without the given field, so a test can leave out exactly the field it pins. */
function withoutField(event: object, field: string): object {
  return Object.fromEntries(Object.entries(event).filter(([key]) => key !== field));
}

describe('isCfnTriggerEvent', () => {
  it.each(['Create', 'Update', 'Delete'] as const)('accepts a full %s request from CloudFormation', (requestType) => {
    expect(isCfnTriggerEvent(deployEndTriggerEvent(requestType))).toBe(true);
  });

  it.each(['ServiceToken', 'ResponseURL', 'StackId', 'RequestId', 'LogicalResourceId', 'ResourceType', 'ResourceProperties', 'RequestType'])(
    'rejects a request without %s',
    (field) => {
      expect(isCfnTriggerEvent(withoutField(deployEndTriggerEvent('Create'), field))).toBe(false);
    },
  );

  it.each([
    { requestType: 'Update', field: 'PhysicalResourceId' },
    { requestType: 'Update', field: 'OldResourceProperties' },
    { requestType: 'Delete', field: 'PhysicalResourceId' },
  ] as const)('rejects a $requestType request without $field', ({ requestType, field }) => {
    expect(isCfnTriggerEvent(withoutField(deployEndTriggerEvent(requestType), field))).toBe(false);
  });

  it('rejects a request whose type is none CloudFormation sends', () => {
    expect(isCfnTriggerEvent({ ...deployEndTriggerEvent('Create'), RequestType: 'Replace' })).toBe(false);
  });

  it.each([
    { event: 'an HTTP API request', value: httpApiEvent('POST', '/artifact-updates/trigger') },
    { event: 'a scheduled event', value: { source: 'aws.events' } },
    { event: 'an empty event', value: {} },
  ])('rejects $event', ({ value }) => {
    expect(isCfnTriggerEvent(value)).toBe(false);
  });
});

/**
 * Pins which run ids the updater reads from an event. Only a canonical lowercase UUID is recorded; any other
 * value is no run id at all, and reading one never throws, because the updater must start its run either way.
 */
describe('readRunId', () => {
  it('returns a canonical run id as it is given', () => {
    expect(readRunId({ runId: CANONICAL_RUN_ID })).toBe(CANONICAL_RUN_ID);
  });

  it.each([
    { value: {}, description: 'an event without runId' },
    { value: null, description: 'null' },
    { value: 'x', description: 'a string' },
    { value: { runId: 5 }, description: 'a non-string runId' },
    { value: { runId: CANONICAL_RUN_ID.toUpperCase() }, description: 'an uppercase UUID' },
    { value: { runId: CANONICAL_RUN_ID.replace(/-/g, '') }, description: 'a UUID without hyphens' },
    { value: { runId: `${CANONICAL_RUN_ID}\n` }, description: 'a UUID with a trailing newline' },
    { value: { runId: `${CANONICAL_RUN_ID}0` }, description: 'a 37-character string' },
    { value: { runId: 'x'.repeat(10_000) }, description: 'a 10 000-character string' },
    { value: { source: 'aws.events' }, description: 'a scheduled event' },
  ])('returns undefined for $description, and does not throw', ({ value }) => {
    expect(readRunId(value)).toBeUndefined();
  });
});
