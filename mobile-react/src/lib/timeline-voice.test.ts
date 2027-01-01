import { strict as assert } from 'node:assert'
import test from 'node:test'
import type { Event } from '../types'
import { projectTimeline, rowText } from './timeline'

const event = (seq: number, type: string, fields: Partial<Event> = {}): Event => ({
  seq, type, id: 'test-' + seq, ts: new Date(seq * 1000).toISOString(), session_id: 'chat', ...fields
})

test('voice lines are independent of the active run and retain role and occurrence on reopen', () => {
  const records = [
    event(1, 'turn_started', { run_id: 'work', prompt: 'Work' }),
    event(2, 'voice_transcript', { voice_role: 'user', text: 'Hello' }),
    event(3, 'voice_transcript', { voice_role: 'assistant', text: 'Hello' }),
    event(4, 'voice_transcript', { voice_role: 'user', text: 'Hello' }),
    event(5, 'voice_transcript', { text: 'invalid speaker' }),
  ]
  for (const rows of [projectTimeline(records, []), projectTimeline(JSON.parse(JSON.stringify(records)), [])]) {
    assert.deepEqual(rows.filter(r => r.kind === 'message').map(r => [r.role, rowText(r)]),
      [['user', 'Work'], ['user', 'Hello'], ['assistant', 'Hello'], ['user', 'Hello']])
  }
})
