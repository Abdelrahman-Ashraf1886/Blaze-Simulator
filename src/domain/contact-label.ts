import alameinSource from './alamein-colliders.json'
import alameinEntityIds from './alamein-entity-ids.json'

const names = new Map(alameinEntityIds.map((id, index) => [`obstacle:${id}`, `obstacle:${alameinSource[index]!.id}`]))

/** Show the readable collider name in place of a stable Alamein entity ID. */
export const contactLabel = (partner: string): string => names.get(partner) ?? partner
