import { Grant }            from 'aws-cdk-lib/aws-iam';
import type { IGrantable }  from 'aws-cdk-lib/aws-iam';
import type { IHostedZone } from 'aws-cdk-lib/aws-route53';

/** The hosted zone as its dependants see it: the zone's id, and the permission to upsert its DKIM records. */
export interface IDnsZone {
  /** Id of the hosted zone. */
  readonly hostedZoneId: string;

  /** Allows the grantee to upsert DKIM CNAME records in this zone. */
  grantDkimRecordUpserts(grantee: IGrantable): void;
}

/**
 * The Route 53 hosted zone a mailbox is served from, behind {@link IDnsZone}: the zone's id and its
 * DKIM record grant, without exposing the CDK hosted zone. Not responsible for looking the zone up.
 */
export class DnsZone implements IDnsZone {
  public readonly hostedZoneId: string;

  private readonly hostedZoneArn: string;

  constructor(hostedZone: IHostedZone) {
    this.hostedZoneId  = hostedZone.hostedZoneId;
    this.hostedZoneArn = hostedZone.hostedZoneArn;
  }

  /** Scopes the grant to CNAME upserts of DKIM record names in this zone; every other name, type and action is refused. */
  public grantDkimRecordUpserts(grantee: IGrantable): void {
    Grant.addToPrincipal({
      grantee,
      actions:      ['route53:ChangeResourceRecordSets'],
      resourceArns: [this.hostedZoneArn],
      conditions:   {
        'ForAllValues:StringLike': {
          'route53:ChangeResourceRecordSetsNormalizedRecordNames': ['*._domainkey.*'],
        },
        'ForAllValues:StringEquals': {
          'route53:ChangeResourceRecordSetsRecordTypes': ['CNAME'],
          'route53:ChangeResourceRecordSetsActions':     ['UPSERT'],
        },
        Null: {
          'route53:ChangeResourceRecordSetsNormalizedRecordNames': false,
          'route53:ChangeResourceRecordSetsRecordTypes':           false,
          'route53:ChangeResourceRecordSetsActions':               false,
        },
      },
    });
  }
}
