import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { costWords, find, type ModelChoice } from '../src/fusebox/brainModels'

const m = (id: string, name: string, tried = false): ModelChoice => ({ id, name, tried, sees: true, message: null, leaves: null })

describe('what a message costs, in words', () => {
  it('rounds the way a person would', () => {
    assert.deepEqual([null, 0, 0.0005, 0.0013, 0.0139, 0.0774].map(costWords), ['cost not known', 'free', 'under 0.1¢ a message', 'about 0.1¢ a message', 'about 1¢ a message', 'about 8¢ a message'])
  })
})

describe('searching the models we have not tried', () => {
  const all = [m('a/one', 'Alpha One', true), m('qwen/qwen-4', 'Qwen: Qwen 4'), m('qwen/qwen-4-mini', 'Qwen: Qwen 4 Mini'), ...Array.from({ length: 30 }, (_, i) => m(`z/zed-${i}`, `Zed ${i}`))]
  it('by any words, in any order, and never the tried ones', () => {
    assert.deepEqual(find(all, 'mini  QWEN').map((x) => x.id), ['qwen/qwen-4-mini'])
    assert.deepEqual(find(all, 'alpha'), [])
    assert.deepEqual(find(all, '  '), [])
  })
  it('shows twenty at most', () => assert.equal(find(all, 'zed').length, 20))
})
