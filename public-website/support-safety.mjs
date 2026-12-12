// Local, conservative checks for recognizable values accidentally pasted
// into a support message. Never return, log or retain the matching text.
export function supportWarning(value) {
  if (typeof value !== 'string' || value.length > 300) return 'Keep your message within 300 characters.';
  if (/\b127V-I1-[a-z0-9_-]{20,}/i.test(value) ||
      /\/(?:trial|join)(?:\.html)?(?:\?[^\s#]*)?#[^\s]{10,}/i.test(value) ||
      /\bhttps?:\/\/[^\s]+[?&](?:token|invite|invitation|ticket)=[^\s&]+/i.test(value)) {
    return 'Remove the private link or invitation code. Describe which step failed instead.';
  }
  if (/-----BEGIN (?:[A-Z0-9]+ )*PRIVATE KEY-----/i.test(value) ||
      /\botpauth:\/\//i.test(value) ||
      /\b(?:master[ _-]?)?(?:password|passphrase|secret[ _-]?key|account[ _-]?secret|recovery[ _-]?key|api[ _-]?key)\s*[:=]\s*["']?[^\s"']{4,}/i.test(value)) {
    return 'Remove the password or key. Support can help using the step and error description.';
  }
  if (/^\s*\d{3}[ -]?\d{3}\s*$/.test(value) ||
      /\b(?:one.time code|verification code|sign.in code|email code|otp)\s*(?:is|[:=])?\s*\d{3}[ -]?\d{3}\b/i.test(value)) {
    return 'Remove the one-time code. Tell us whether it arrived or expired.';
  }
  return '';
}
