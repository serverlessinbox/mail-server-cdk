import { InvalidInputError }                                                    from '@serverlessinbox/mail-server-addon-sdk';

import type { CreateIdpUserRequest, ListIdpGroupsRequest, ListIdpUsersRequest,
  SetIdpUserPasswordRequest }                                                   from './generated/idp_users_pb';

const MIN_PASSWORD_LENGTH           = 8;
const MIN_PAGE_SIZE                 = 1;
const MAX_PAGE_SIZE                 = 1000;
const MAX_GROUP_PAGE_SIZE           = 60;
const MAX_PAGE_TOKEN_LENGTH         = 2048;
const MAX_MAILBOX_LOCAL_PART_LENGTH = 64;
const MAILBOX_LOCAL_PART_PATTERN    = /^[a-zA-Z0-9.!#$%&'*+/=?^_`{|}~-]+$/;

/** A request that names one user. */
interface UserNamedRequest {
  readonly username: string;
}

/**
 * Rejects, as invalid input, a decoded IdP user request the API cannot act on. The shape of the body is decoded
 * by the service wrapper; authorization and existence of the user are not decided here.
 */
export class IdpUsersRequestValidator {
  public validateListIdpUsers(request: ListIdpUsersRequest): void {
    this.assertPage(request.pageSize, MAX_PAGE_SIZE, request.pageToken);
  }

  public validateListIdpGroups(request: ListIdpGroupsRequest): void {
    this.assertPage(request.pageSize, MAX_GROUP_PAGE_SIZE, request.pageToken);
  }

  public validateGetIdpUser(request: UserNamedRequest): void {
    this.assertHasUsername(request);
  }

  public validateCreateIdpUser(request: CreateIdpUserRequest): void {
    this.assertHasUsername(request);
    this.assertMailboxLocalPart(request.username);
    this.assertPassword(request.password);
  }

  public validateSetIdpUserEnabled(request: UserNamedRequest): void {
    this.assertHasUsername(request);
  }

  public validateSetIdpUserPassword(request: SetIdpUserPasswordRequest): void {
    this.assertHasUsername(request);
    this.assertPassword(request.password);
  }

  public validateDeleteIdpUser(request: UserNamedRequest): void {
    this.assertHasUsername(request);
  }

  private assertPage(pageSize: number | undefined, maxPageSize: number, pageToken: string | undefined): void {
    if (pageSize !== undefined) {
      if (!Number.isInteger(pageSize) || pageSize < MIN_PAGE_SIZE || pageSize > maxPageSize) {
        throw new InvalidInputError(`pageSize must be an integer between ${MIN_PAGE_SIZE} and ${maxPageSize}`);
      }
    }
    if (pageToken && pageToken.length > MAX_PAGE_TOKEN_LENGTH) {
      throw new InvalidInputError('pageToken too long');
    }
  }

  private assertHasUsername(request: UserNamedRequest): void {
    if (!request.username || request.username.trim().length === 0) {
      throw new InvalidInputError('Missing/invalid username');
    }
  }

  private assertMailboxLocalPart(username: string): void {
    if (username.length > MAX_MAILBOX_LOCAL_PART_LENGTH || !MAILBOX_LOCAL_PART_PATTERN.test(username)) {
      throw new InvalidInputError('username must be a mailbox local part of 1 to 64 characters');
    }
  }

  private assertPassword(password: string): void {
    if (!password || password.length < MIN_PASSWORD_LENGTH) {
      throw new InvalidInputError('Missing/invalid password');
    }
  }
}
