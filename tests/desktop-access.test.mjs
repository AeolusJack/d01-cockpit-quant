import test from 'node:test'
import assert from 'node:assert/strict'
import { authorizeRequest } from '../apps/desktop/server/access.mjs'

test('desktop routes require this instance and a matching browser origin', () => {
  const host = '127.0.0.1:33000'
  const headers = { host, origin: 'http://' + host, 'x-d01-session': 'fixture' }
  assert.equal(authorizeRequest(headers, host, 'fixture'), true)
  for (const invalid of [{ host: 'other' }, { origin: 'null' }, { 'x-d01-session': undefined }, { 'sec-fetch-site': 'cross-site' }]) {
    assert.equal(authorizeRequest({ ...headers, ...invalid }, host, 'fixture'), false)
  }
})
