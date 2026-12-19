/**
 * Solid Ten Sign: an OAuth refusal, in the words of the OAuth standards (RFC 6749, 7591).
 * `error` is the standard code a program reads; `description` is for the person who debugs it.
 */
export class AgentOAuthError extends Error {
  constructor(
    public readonly error:
      | 'invalid_request'
      | 'invalid_client'
      | 'invalid_grant'
      | 'invalid_target'
      | 'unsupported_grant_type'
      | 'invalid_redirect_uri'
      | 'invalid_client_metadata'
      | 'access_denied',
    public readonly description: string,
    public readonly status: 400 | 401 | 403 = 400,
  ) {
    super(description);
  }

  toBody() {
    return { error: this.error, error_description: this.description };
  }
}
