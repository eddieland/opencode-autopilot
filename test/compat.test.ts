import assert from 'node:assert/strict'
import { test } from 'node:test'

import { requireHost } from '../src/compat.ts'

test('check stable host version before registering the plugin', () => {
  for (const version of ['2.6.7', 'v2.6.7', '2.6.10', '2.10.0', '2.6.7+local']) {
    requireHost(version)
  }
  for (const version of [undefined, '', '1.9.9', '2.5.99', '2.6.6', '2.6.7-rc.0', '3.0.0', '2.7']) {
    assert.throws(() => requireHost(version), /2\.6\.7/u)
  }
})
