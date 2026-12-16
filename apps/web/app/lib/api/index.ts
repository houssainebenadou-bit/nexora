/**
 * API entry point. Types live in ./types, transport in ./client,
 * payload normalizers in ./normalize and endpoint methods in
 * ./endpoints-*; this module assembles the public `api` object and
 * re-exports the public surface so existing imports from
 * "../lib/api" keep working unchanged.
 */
import { adminEndpoints } from "./endpoints-admin";
import { coreEndpoints } from "./endpoints-core";
import { financeEndpoints } from "./endpoints-finance";
import { operationsEndpoints } from "./endpoints-operations";

export * from "./types";
export {
  ApiError,
  canManage,
  canWrite,
  errorMessage,
  isOwner,
  refreshSession,
  setAccessToken,
  setSessionHandlers,
} from "./client";

export const api = {
  ...coreEndpoints,
  ...operationsEndpoints,
  ...financeEndpoints,
  ...adminEndpoints,
};
