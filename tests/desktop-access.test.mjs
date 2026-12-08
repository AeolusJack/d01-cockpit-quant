import test from 'node:test'
import assert from 'node:assert/strict'
import { allowsDesktopRequest } from '../apps/desktop/server/access.mjs'

test('desktop controls require both the private window credential and local origin', () => {
  const host = '127.0.0.1:12345'
  const headers = { host, 'x-d01-window': 'fixture' }
  assert.equal(allowsDesktopRequest(headers, host, 'fixture'), true)
  for (const override of [{ host: 'arbitrary.invalid' }, { origin: 'null' }, { origin: 'https://example.invalid' }, { 'sec-fetch-site': 'cross-site' }, { 'x-d01-window': undefined }]) {
    assert.equal(allowsDesktopRequest({ ...headers, ...override }, host, 'fixture'), false)
  }
})
