// Hand-written stand-in for `@t3tools/contracts/settings` (threadSort only needs
// these two literal unions; vendoring settings.ts would drag in far more). Not synced.
export type SidebarProjectSortOrder = "updated_at" | "created_at" | "manual";
export type SidebarThreadSortOrder = "updated_at" | "created_at";
