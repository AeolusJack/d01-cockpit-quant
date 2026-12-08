export function allowsDesktopRequest(headers, host, windowToken) {
  return headers.host === host && headers['x-d01-window'] === windowToken
    && (!headers.origin || headers.origin === 'http://' + host)
    && headers['sec-fetch-site'] !== 'cross-site'
}
