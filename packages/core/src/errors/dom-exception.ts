/** A DOMException — also one from another realm (an iframe), which `instanceof` misses. */
export function isDomException(e: unknown): e is DOMException {
  return (typeof DOMException !== 'undefined' && e instanceof DOMException)
    || (typeof e === 'object' && e !== null && Object.prototype.toString.call(e) === '[object DOMException]');
}
