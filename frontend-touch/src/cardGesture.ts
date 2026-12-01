import { list, obj, str, type Wire } from './wire.ts'

export type DropZone = 'asset' | 'event' | 'commit'

export function dropZone(choice: Wire, cardType?: string): DropZone | undefined {
  if (choice.tag !== 'TargetLabel' || obj(choice.target).tag !== 'CardIdTarget') return
  const messages = list(choice.messages).map((message) => str(obj(message).tag))
  if (messages.includes('SkillTestCommitCard')) return 'commit'
  if (messages.includes('InitiatePlayCardWithWindows') || messages.includes('InitiatePlayCard')) {
    if (cardType === 'asset' || cardType === 'event') return cardType
  }
}

export function gestureDirection(dx: number, dy: number, canDrag: boolean) {
  if (canDrag && dy <= -12 && -dy > Math.abs(dx) * 1.15) return 'drag'
  if (Math.hypot(dx, dy) >= 12) return 'cancel'
  return 'wait'
}
