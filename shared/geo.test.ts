import assert from 'node:assert/strict'
import { test } from 'node:test'
import { distancesFrom, HERE_METERS, metersBetween, nearestHall } from './geo.ts'
import { hallById, HALLS } from './halls.ts'

test('measures real distances', () => {
  // One degree of latitude is about 111.2 km anywhere.
  assert.ok(Math.abs(metersBetween(38, -76, 39, -76) - 111_195) < 50)
  assert.equal(metersBetween(38.99, -76.94, 38.99, -76.94), 0)

  // South Campus to Yahentamitsi is a bit under 900 m as the crow flies.
  const south = hallById('south')
  const yahentamitsi = hallById('yahentamitsi')
  const apart = metersBetween(south.lat, south.lng, yahentamitsi.lat, yahentamitsi.lng)
  assert.ok(apart > 850 && apart < 920, `${apart}`)
})

test('standing at a hall puts you there', () => {
  for (const hall of HALLS) {
    const distances = distancesFrom(hall.lat, hall.lng)
    assert.ok(distances[hall.id] < 1)
    assert.equal(nearestHall(distances)?.id, hall.id)
  }
})

test('the halls are far enough apart that "here" is never two places', () => {
  for (const a of HALLS) {
    for (const b of HALLS) {
      if (a === b) continue
      assert.ok(metersBetween(a.lat, a.lng, b.lat, b.lng) > 2 * HERE_METERS, `${a.id} ${b.id}`)
    }
  }
})

test('between the two north campus halls, the closer one wins', () => {
  // About 110 m from Yahentamitsi and 340 m from 251 North.
  const distances = distancesFrom(38.9914, -76.9459)
  assert.equal(nearestHall(distances)?.id, 'yahentamitsi')
})

test('off campus is not near any hall', () => {
  // More than a kilometer east of South Campus.
  assert.equal(nearestHall(distancesFrom(38.9781, -76.9282)), null)
})
