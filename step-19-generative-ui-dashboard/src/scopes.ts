// Step 16, instruction 3: per-tool scopes. Two scopes, granted at sign-in:
//   stockroom:read   every tool that only reads
//   stockroom:write  every tool that changes data
// A token without the scope gets a 403 (insufficient_scope) before the tool
// runs. Tools that don't say they are read-only count as writes, the same
// safe default src/rate-limit.ts uses.
import { requireScopes, type ScopeChallengeHandler } from "@modelcontextprotocol/server";

export const READ_SCOPE = "stockroom:read";
export const WRITE_SCOPE = "stockroom:write";

// The scopes the sign-in server may grant (its `scopes` option in src/auth.ts).
export const GRANTABLE_SCOPES = ["openid", "profile", "email", "offline_access", READ_SCOPE, WRITE_SCOPE] as const;

const READ_CHALLENGE = requireScopes(READ_SCOPE);
const WRITE_CHALLENGE = requireScopes(WRITE_SCOPE);

// The scope rule a tool gets from its own annotations.
export function scopeChallengeFor(annotations: { readOnlyHint?: boolean } | undefined): ScopeChallengeHandler {
  return annotations?.readOnlyHint === true ? READ_CHALLENGE : WRITE_CHALLENGE;
}
