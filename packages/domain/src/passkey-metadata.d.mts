export const PASSKEY_META: string;
export const PASSKEY_KEY: string;
export const EXTERNAL_SITE_CLASSICAL_PASSKEYS_ENABLED: boolean;
export const NATIVE_PASSKEY_PICKER_ENABLED: boolean;
export const CLASSICAL_DEVICE_AUTH_ENABLED: boolean;
export type PasskeyMetadata = ({ version: 1; algorithm: -7 } | { version: 2; algorithm: -49 }) & { rpId: string; origin: string; credentialId: string; userHandle: string; username: string; displayName: string; signCount: 0 };
export function encode(bytes: Uint8Array | ArrayBuffer): string;
export function decode(value: string, min?: number, max?: number): Uint8Array;
export function readMetadata(fields: { id: string; type: string; value: string }[], policy?: { allowClassical?: boolean }): PasskeyMetadata | null;
