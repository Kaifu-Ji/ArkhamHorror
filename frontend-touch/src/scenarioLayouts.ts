const layouts: Record<string, Record<string, readonly [number, number]>> = {
  '01104': { '01111': [-1, 0], '01112': [0, 0], '01113': [0, -1], '01114': [0, 1], '01115': [1, 0] },
}

export function mapCoordinates(scenario: string, codes: string[]) {
  const layout = layouts[scenario.replace(/^c/, '')]
  const known = codes.map((code) => layout?.[code])
  if (known.length && known.every((point) => point !== undefined)) {
    const xs = known.map(([x]) => x), ys = known.map(([, y]) => y)
    const centerX = (Math.min(...xs) + Math.max(...xs)) / 2
    const centerY = (Math.min(...ys) + Math.max(...ys)) / 2
    return known.map(([x, y]) => ({ x: (x - centerX) * 224, y: (y - centerY) * 193 }))
  }
  const columns = Math.min(4, Math.max(1, Math.ceil(Math.sqrt(codes.length))))
  return codes.map((_, index) => {
    const row = Math.floor(index / columns), rowLength = Math.min(columns, codes.length - row * columns)
    return { x: (index % columns - (rowLength - 1) / 2) * 224, y: (row - (Math.ceil(codes.length / columns) - 1) / 2) * 193 }
  })
}
