import { resourceLocalId } from '@shared/resourceIdentity'

export function ResourceLabel({ name, id }: { name: string; id?: string }) {
  const identifier = id && resourceLocalId(id)
  return <span className="ui-resource-label"><span>{name}</span>{identifier && identifier !== name && <small title={id}>{identifier}</small>}</span>
}
