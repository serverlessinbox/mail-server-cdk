import type { IFunction }        from 'aws-cdk-lib/aws-lambda';
import type { IStringParameter } from 'aws-cdk-lib/aws-ssm';

/**
 * What the Updates service needs to start the auto-updater and read its status: the updater function and
 * the two status parameters the updater keeps.
 */
export interface UpdaterRegistration {
  readonly updaterFunction:  IFunction;
  readonly modeParameter:    IStringParameter;
  readonly lastRunParameter: IStringParameter;
}
