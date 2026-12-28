// Vendored from t3code c3a330d834 — packages/client-runtime/src/device/hubAccess.ts
// (MIT) https://github.com/pingdotgg/t3code — do not edit; run vendor/t3code/sync.ts

export interface DeviceHubAccess {
  readonly httpBase: string;
  readonly wsBase: string;
  readonly query: Readonly<Record<string, string>>;
  readonly credentials: boolean;
}

export const withDeviceHubQuery = (url: string, access: DeviceHubAccess): string => {
  const entries = Object.entries(access.query);
  if (entries.length === 0) return url;
  const separator = url.includes("?") ? "&" : "?";
  return `${url}${separator}${new URLSearchParams(entries).toString()}`;
};
