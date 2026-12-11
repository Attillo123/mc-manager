// Internal finite-query coordination. No HTTP route or ownership switch is
// enabled by this foundation; the entire shared group must move together.
export function consoleMessage(raw: string): string {
  return raw.replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, '')
    .replace(/^(?:\[\d{2}:\d{2}:\d{2}\] \[Server thread\/INFO\]: |\[\d{2}:\d{2}:\d{2} INFO\]: )?/, '')
    .replace(/^System chat: /, '')
}
function splitLines(text: string): string[] {
  if (!text) return []
  const lines = text.split(/\r\n|[\n\r\v\f\x1c-\x1e\x85\u2028\u2029]/)
  if (lines.at(-1) === '') lines.pop()
  return lines
}
function overlap(baseline: string, output: string): number {
  const prefix = new Array<number>(output.length).fill(0)
  for (let i = 1; i < output.length; i++) {
    let size = prefix[i - 1]
    while (size && output[i] !== output[size]) size = prefix[size - 1]
    if (output[i] === output[size]) size++
    prefix[i] = size
  }
  let size = 0
  for (const char of baseline.split('')) {
    while (size && (size === output.length || char !== output[size])) size = prefix[size - 1]
    if (char === output[size]) size++
  }
  return size
}
export function newLogLines(baseline: string, output: string): string[] {
  if (!output || output === baseline) return []
  let size: number
  if (output.startsWith(baseline)) size = baseline.length
  else {
    const intact = output.replace(/^\ufffd+/, '')
    if (!intact) return []
    size = overlap(baseline, intact)
    const lines = baseline.match(/[^\r\n\v\f\x1c-\x1e\x85\u2028\u2029]*(?:\r\n|[\n\r\v\f\x1c-\x1e\x85\u2028\u2029]|$)/g)?.filter(Boolean) ?? []
    let anchor = 0, found = false
    for (const line of lines.reverse()) {
      anchor += line.length
      if (line.replace(/[\r\n]+$/, '')) { found = true; break }
    }
    if (!found || size < anchor) return []
    size += output.length - intact.length
  }
  const lines = splitLines(output.slice(size))
  return baseline && !/[\r\n]$/.test(baseline) ? lines.slice(1) : lines
}
export function parsePlayers(lines: string[]): { players: { name: string }[]; count: number; maximum: number } | null {
  for (const raw of [...lines].reverse()) {
    const match = /^There are (\d+) of a max of (\d+) players online:\s*(.*)$/i.exec(consoleMessage(raw))
    if (!match) continue
    const count = Number(match[1]), maximum = Number(match[2])
    const names = match[3].split(',').map(name => name.trim()).filter(Boolean)
    if (count !== names.length || count > maximum || new Set(names).size !== names.length || names.some(name => !/^[A-Za-z0-9_]{3,16}$/.test(name))) continue
    return { players: names.map(name => ({ name })), count, maximum }
  }
  return null
}
export function parseWhitelist(line: string): string[] | null {
  if (line === 'There are no whitelisted players') return []
  const match = /^There are (\d+) whitelisted player(?:\(s\)|s)?:\s*(.*)$/.exec(line)
  if (!match) return null
  const names = match[2].split(',').map(name => name.trim()).filter(Boolean)
  return Number(match[1]) === names.length && new Set(names).size === names.length && names.every(name => /^[A-Za-z0-9_]{3,16}$/.test(name)) ? names : null
}
export function whitelistEnabled(text: string): boolean | null {
  let value: string | undefined
  for (const raw of splitLines(text)) {
    const line = raw.trim()
    if (line.startsWith('#') || line.startsWith('!')) continue
    const match = /^white-list\s*[=:]\s*(.*)$/.exec(line)
    if (match) value = match[1].trim()
  }
  return value === 'true' ? true : value === 'false' ? false : null
}
export interface QueryTransport { outputLog(signal?: AbortSignal): Promise<string>; send(command: string, signal?: AbortSignal): Promise<void> }
export class ConsoleCoordinator {
  private tails = new Map<string, Promise<unknown>>()
  async exclusive<T>(identity: readonly [string, string, string], operation: () => Promise<T>): Promise<T> {
    const key = JSON.stringify(identity)
    const next = (this.tails.get(key) ?? Promise.resolve()).then(operation)
    const settled = next.catch(() => {})
    this.tails.set(key, settled)
    try { return await next } finally { if (this.tails.get(key) === settled) this.tails.delete(key) }
  }
  // The caller selects the fixed command/parser and decides the original
  // route-specific null/error response. Delivery errors always propagate.
  async query<T>(identity: readonly [string, string, string], transport: QueryTransport, command: string, parser: (line: string) => T | null, timeoutMs = 6000, intervalMs = 300, options: { wholeRequest?: boolean; oldestFirst?: boolean } = {}): Promise<T | null> {
    const started = Date.now()
    const overall = options.wholeRequest ? AbortSignal.timeout(timeoutMs) : undefined
    return this.exclusive(identity, async () => {
      if (overall?.aborted) return null
      let baseline: string
      try {
        baseline = await transport.outputLog(overall)
        if (overall?.aborted) return null
        await transport.send(command, overall)
      } catch (error) { if (overall?.aborted) return null; throw error }
      const deadline = options.wholeRequest ? started + timeoutMs : Date.now() + timeoutMs
      const signal = overall ?? AbortSignal.timeout(timeoutMs)
      while (Date.now() < deadline) {
        let output: string
        try { output = await transport.outputLog(signal) }
        catch (error) { if (signal.aborted) return null; throw error }
        if (Date.now() >= deadline) return null
        const lines = newLogLines(baseline, output)
        for (const raw of options.oldestFirst ? lines : lines.reverse()) {
          const value = parser(consoleMessage(raw))
          if (value !== null) return value
        }
        await new Promise(resolve => setTimeout(resolve, Math.min(intervalMs, Math.max(0, deadline - Date.now()))))
      }
      return null
    })
  }
}
