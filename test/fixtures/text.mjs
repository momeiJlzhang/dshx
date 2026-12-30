export function clean(text) {
  return String(text ?? '').replace(/\x1B\[[0-?]*[ -/]*[@-~]/g, '')
    .replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/g, '')
    .replace(/\bsk-[\w-]{8,}/gi, '[redacted]')
    .replace(/((?:authorization|api[_-]?key|token|password)\s*["']?\s*[:=]\s*["']?(?:bearer )?)[^\s"',}]+/gi, '$1[redacted]')
}
