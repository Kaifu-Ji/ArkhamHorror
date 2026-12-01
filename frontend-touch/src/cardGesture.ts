import { list, obj, str, tag, type Wire } from './wire.ts'
export type DropZone = 'asset' | 'event' | 'commit' | 'mulligan' | 'discard' | 'use'
export const dropLabels: Record<DropZone, string> = {
  asset: '打出到支援区', event: '打出事件', commit: '投入检定', mulligan: '更换起手牌', discard: '弃置', use: '使用此卡',
}

export function choiceMessageTags(choice: Wire): string[] {
  function messageTags(value: unknown): string[] {
    if (Array.isArray(value)) return value.flatMap(messageTags)
    const message = obj(value)
    return message.tag ? [str(message.tag), ...messageTags(message.contents)] : []
  }
  return messageTags(list(choice.messages))
}

// The caller resolves the choice to the actual card; message tags describe the drop, not its legality.
export function dropZone(choice: Wire, cardType?: string): DropZone {
  const messages = choiceMessageTags(choice)
  if (messages.some((name) => name.includes('Mulligan'))) return 'mulligan'
  if (messages.some((name) => /^(?:SkillTest)?Commit(?:Card|Skill)/.test(name))) return 'commit'
  if (messages.some((name) => /PlayCard/.test(name))) {
    if (cardType === 'asset' || cardType === 'event') return cardType
  }
  if (messages.some((name) => /DiscardCard|DiscardFromHand/.test(name))) return 'discard'
  return 'use'
}

export function selectable(choice: Wire) {
  return !['InvalidLabel', 'Info'].includes(tag(choice))
}

export function fanPose(index: number, count: number) {
  const position = count <= 1 ? 0 : (2 * index / (count - 1)) - 1
  const spread = Math.min(1, (count - 1) / 4)
  return { '--fan-angle': `${position * spread * 11}deg`, '--fan-offset': `${position ** 2 * spread * 17}px` }
}

export function gestureDirection(dx: number, dy: number, canDrag: boolean) {
  if (canDrag && dy <= -12 && -dy > Math.abs(dx) * 1.15) return 'drag'
  if (Math.hypot(dx, dy) >= 12) return 'cancel'
  return 'wait'
}
