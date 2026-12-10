import type { IGrantable } from 'aws-cdk-lib/aws-iam';

/** The capability to invoke the license refresher, without exposing the refresher Lambda itself. */
export interface ILicenseRefresher {
  readonly functionName: string;
  grantInvoke(grantee: IGrantable): void;
}

/** A Lambda that may invoke the license refresher; its own enable method sets the function name and the invoke grant. */
export interface ILicenseActivationSource {
  enableLicenseActivation(licenseRefresher: ILicenseRefresher): void;
}
