export function ownerSetupCode(input) {
  if (typeof input !== 'string' || input.length > 256) return null;
  const code = input.replace(/[ \t\r\n]/g, '');
  return /^127V-B1-[A-Za-z0-9_-]{43}$/.test(code) ? code : null;
}
