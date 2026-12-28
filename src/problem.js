export function defaultCode(status) {
  return (
    {
      400: 'INVALID_REQUEST',
      401: 'AUTHENTICATION_REQUIRED',
      403: 'ACCESS_DENIED',
      404: 'NOT_FOUND',
      409: 'CONFLICT',
      410: 'CURSOR_EXPIRED',
      413: 'PAYLOAD_TOO_LARGE',
      415: 'UNSUPPORTED_MEDIA_TYPE',
      429: 'CAPACITY_EXCEEDED',
      502: 'PROVIDER_ERROR',
      503: 'PROVIDER_UNAVAILABLE',
    }[status] ?? 'SERVER_ERROR'
  )
}
export class Problem extends Error {
  constructor(statusCode, message, code = defaultCode(statusCode), retryAfterSeconds) {
    super(message)
    Object.assign(this, { statusCode, code, retryAfterSeconds })
  }
}
