import type { DiagnosticLogEvent } from '../shared/feedback'

export const ERROR_LOG_CAPACITY = 200

export class ErrorLogRingBuffer {
  private readonly events: Array<DiagnosticLogEvent | undefined>
  private readonly capacity: number
  private nextIndex = 0
  private eventCount = 0

  constructor(capacity = ERROR_LOG_CAPACITY) {
    if (!Number.isInteger(capacity) || capacity < 1) {
      throw new RangeError('Error log capacity must be a positive integer.')
    }
    this.capacity = capacity
    this.events = new Array(capacity)
  }

  add(
    level: DiagnosticLogEvent['level'],
    source: string,
    message: string,
    timestamp = new Date().toISOString()
  ): void {
    this.events[this.nextIndex] = { timestamp, level, source, message }
    this.nextIndex = (this.nextIndex + 1) % this.capacity
    this.eventCount = Math.min(this.eventCount + 1, this.capacity)
  }

  getRecent(): DiagnosticLogEvent[] {
    const firstIndex = (this.nextIndex - this.eventCount + this.capacity) % this.capacity
    return Array.from({ length: this.eventCount }, (_, index) => {
      const event = this.events[(firstIndex + index) % this.capacity]
      if (!event) throw new Error('Error log ring buffer is inconsistent.')
      return { ...event }
    })
  }
}

export const errorLog = new ErrorLogRingBuffer()
