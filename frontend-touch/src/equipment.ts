import { list, obj, str } from './wire.ts'

const slots = [
  ['HandSlot', '手部', 2], ['ArcaneSlot', '法术', 2], ['BodySlot', '身体', 1],
  ['AllySlot', '盟友', 1], ['AccessorySlot', '饰品', 1],
] as const

export function equipmentSlots(value: unknown) {
  const contents = new Map(list(value).map((entry) => {
    const [key, positions] = list(entry)
    return [str(key), list(positions)]
  }))
  return slots.flatMap(([slot, label, count]) => {
    const positions = contents.get(slot) ?? []
    return Array.from({ length: Math.max(count, positions.length) }, (_, index) => ({
      key: `${slot}-${index}`, label, assets: list(obj(positions[index]).assets).map(str).filter(Boolean),
    }))
  })
}
