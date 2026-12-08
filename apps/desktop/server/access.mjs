// The desktop main process supplies this per-instance token to local requests.
export function authorizeRequest(headers, host, token) {
  return headers.host === host
    && headers['x-d01-session'] === token
    && (headers.origin === undefined || headers.origin === 'http://' + host)
    && headers['sec-fetch-site'] !== 'cross-site'
}
