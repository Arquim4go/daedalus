export function localMediaUrl(filePath: string): string {
  const encoded = encodeURIComponent(filePath)
  const isWindows = typeof navigator !== 'undefined' && /Windows/i.test(navigator.userAgent)
  return isWindows
    ? `http://daedalus-media.localhost/media?path=${encoded}`
    : `daedalus-media://localhost/media?path=${encoded}`
}
