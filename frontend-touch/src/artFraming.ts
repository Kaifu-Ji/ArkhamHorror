const frames: Record<string, string> = {
  asset: '50% 24%', event: '50% 29%', skill: '50% 31%',
  location: '50% 26%', enemy: '50% 26%', investigator: '19% 46%', treachery: '50% 29%',
}

export function artPosition(type: string | undefined) {
  return frames[type ?? ''] ?? '50% 27%'
}
