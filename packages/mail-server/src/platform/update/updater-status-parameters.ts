import * as ssm             from 'aws-cdk-lib/aws-ssm';
import { Construct }        from 'constructs';

import type { Granularity } from '../../contracts/granularity';

/** Inputs of the updater status parameters. */
export interface UpdaterStatusParametersProps {
  /** The granularity the updater follows, stored as the value of the mode parameter. */
  readonly mode: Granularity;
}

/**
 * The two standard SSM string parameters that hold the artifact updater's status: `mode`, the granularity fixed
 * at synth, and `last-run`, the record of the latest update cycle. `last-run` begins with the value `{}`; the
 * updater overwrites its value after every cycle, and a template update does not reset it.
 *
 * The parameters have no explicit names: CloudFormation derives each physical name from its logical ID.
 */
export class UpdaterStatusParameters extends Construct {
  /** The granularity the updater follows, as the template holds it. */
  public readonly modeParameter: ssm.StringParameter;
  /** The record of the latest update cycle, written by the updater. */
  public readonly lastRunParameter: ssm.StringParameter;

  constructor(scope: Construct, id: string, props: UpdaterStatusParametersProps) {
    super(scope, id);

    this.modeParameter = new ssm.StringParameter(this, 'mode', {
      stringValue: props.mode,
      tier:        ssm.ParameterTier.STANDARD,
    });
    this.lastRunParameter = new ssm.StringParameter(this, 'last-run', {
      stringValue: '{}',
      tier:        ssm.ParameterTier.STANDARD,
    });
  }
}
