/**
 * @canvas-drop/shared — cross-cutting types, schemas, and utilities shared
 * across the server, dashboard, and SDK.
 */
export const VERSION = "0.0.0";

export * from "./brand/avatar.js";
export * from "./brand/brand.js";
export * from "./brand/contrast.js";
export * from "./brand/logo.js";
export * from "./brand/skins.js";
export * from "./brand/tokens.js";
export * from "./canvas/access-mode.js";
export * from "./canvas/chat-view.js";
export * from "./canvas/check-local-references.js";
export * from "./canvas/compare.js";
export * from "./canvas/draft-text.js";
export * from "./canvas/file-review.js";
export * from "./canvas/publication-status.js";
export * from "./canvas/search-text.js";
export * from "./canvas/share-status.js";
export * from "./canvas/slug-policy.js";
export * from "./canvas/structured-review.js";
export * from "./canvas/tags.js";
export * from "./capabilities/index.js";
export * from "./capabilities/policies.js";
export * from "./capabilities/runtime.js";
export {
  AUTH_MODES,
  type AuthMode,
  type Config,
  ConfigError,
  loadConfig,
  presentEnvVars,
} from "./config/env.js";
export * from "./tenancy/domain.js";
