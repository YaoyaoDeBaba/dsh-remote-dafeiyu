export class WebError extends Error {
  readonly status: number
  constructor(message: string, status = 0) {
    super(message)
    this.name = 'WebError'
    this.status = status
  }
}

