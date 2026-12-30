/**
 * Wraps a function so that calls wait their turn. For work that needs a lot of memory: on a
 * small server, two at once could run out, and they share one processor so neither would
 * finish any sooner.
 */
export function oneAtATime<A extends unknown[], R>(work: (...args: A) => Promise<R>): (...args: A) => Promise<R> {
  let last: Promise<unknown> = Promise.resolve()
  return (...args) => {
    const result = last.then(() => work(...args))
    last = result.catch(() => {})   // a failed call must not hold up the next one
    return result
  }
}
