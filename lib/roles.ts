export const staffRoles = ["mod", "dev"] as const;
export const managedRoles = ["owner", ...staffRoles] as const;
export const roleLabels = { owner: "Owner", mod: "Mod", dev: "Dev" } as const;

export function isOwner(roles: readonly string[] | undefined): boolean {
  return roles?.includes("owner") ?? false;
}

export function canModerate(roles: readonly string[] | undefined): boolean {
  return isOwner(roles) || roles?.some((role) => staffRoles.some((staff) => staff === role)) === true;
}

export function namedRoles(roles: readonly string[] | undefined): string[] {
  return (["owner", ...staffRoles] as const).filter((role) => roles?.includes(role)).map((role) => roleLabels[role]);
}

export function replaceStaffRoles(existing: readonly string[] | undefined, requested: readonly FormDataEntryValue[]): string[] | null {
  if (requested.some((role) => !staffRoles.some((allowed) => allowed === role))) return null;
  return [...(existing ?? []).filter((role) => !staffRoles.some((staff) => staff === role)),
    ...staffRoles.filter((role) => requested.includes(role))];
}

export function replaceManagedRoles(existing: readonly string[] | undefined, requested: readonly FormDataEntryValue[]): string[] | null {
  if (requested.some((role) => !managedRoles.some((allowed) => allowed === role))) return null;
  return [...(existing ?? []).filter((role) => !managedRoles.some((managed) => managed === role)),
    ...managedRoles.filter((role) => requested.includes(role))];
}
