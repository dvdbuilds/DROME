export function isValidDisplayName(value: unknown): boolean;
export function getSuggestedDisplayName(user: unknown): string;
export function getDisplayNameFallback(user?: unknown): string;
export function getCurrentUserProfile(): Promise<any>;
export function getOrCreateUserProfile(): Promise<any>;
export function updateUserProfile(options?: {
  displayName?: string | null;
  username?: string | null;
  avatarUrl?: string | null;
}): Promise<any>;
export function ensureDisplayName(): Promise<any>;
