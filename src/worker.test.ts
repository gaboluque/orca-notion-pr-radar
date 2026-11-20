import { assert, mockHost, mountWorker, test } from 'orca/testing'
import * as main from './worker'

test('unknown api route answers 404 through the panel request', async () => {
  const host = mockHost({})
  const worker = await mountWorker(main, { host })
  const res = (await worker.request('api', { method: 'GET', path: '/api/nope', query: {} })) as { status: number }
  assert.equal(res.status, 404)
  assert.deepEqual(worker.refusals, [])
  await worker.deactivate()
})
