import rows from './alamein-colliders.json'
import ids from './alamein-entity-ids.json'
import wing from './alamein-registration.json'

// Keep the V8 export intact for baseline experiments and old recording labels.
// Only the display aircraft's wing differs in the registered campus.
if (rows[wing.row]?.id !== wing.name || ids[wing.row] !== wing.baseEntityId) {
  throw new Error('Alamein wing registration does not match the baseline')
}
export const alameinSource = rows.map((row, index) => index === wing.row
  ? { ...row, center: wing.center, size: wing.size }
  : row)
export const alameinEntityIds = ids.map((id, index) => index === wing.row ? wing.entityId : id)
