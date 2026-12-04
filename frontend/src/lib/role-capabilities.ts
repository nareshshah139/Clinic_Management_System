export const ROLES = ['OWNER', 'ADMIN', 'MANAGER', 'DOCTOR', 'NURSE', 'RECEPTION', 'PHARMACIST', 'ACCOUNTANT'] as const;
export type Role = (typeof ROLES)[number];

export type Capability =
  | 'dashboard' | 'patients' | 'appointments' | 'visits' | 'procedures' | 'rooms'
  | 'pharmacy-desk' | 'pharmacy-counter' | 'pharmacy-sales' | 'pharmacy-reports' | 'inventory'
  | 'billing' | 'reports' | 'users' | 'fees' | 'audit-logs' | 'inbox' | 'patient-export';

/**
 * What each role may open, read by the sidebar and the home dashboard.
 * backend/src/shared/access/role-capabilities.spec.ts fails when a role holds a capability
 * whose first server read the guards refuse that role.
 */
export const ROLE_CAPABILITIES: Readonly<Record<Role, readonly Capability[]>> = {
  OWNER: [
    'dashboard', 'inbox', 'patients', 'appointments', 'visits', 'procedures', 'rooms', 'pharmacy-desk', 'pharmacy-counter',
    'pharmacy-sales', 'inventory', 'pharmacy-reports', 'billing', 'reports', 'users', 'fees', 'audit-logs', 'patient-export',
  ],
  ADMIN: [
    'dashboard', 'inbox', 'patients', 'appointments', 'visits', 'procedures', 'rooms', 'pharmacy-desk', 'pharmacy-counter',
    'pharmacy-sales', 'inventory', 'pharmacy-reports', 'billing', 'reports', 'users', 'fees', 'audit-logs', 'patient-export',
  ],
  MANAGER: [
    'dashboard', 'inbox', 'patients', 'appointments', 'visits', 'procedures', 'pharmacy-desk', 'pharmacy-counter',
    'inventory', 'pharmacy-reports', 'reports', 'users', 'patient-export',
  ],
  DOCTOR: [
    'dashboard', 'inbox', 'patients', 'appointments', 'visits', 'procedures', 'rooms', 'pharmacy-desk', 'pharmacy-counter',
    'pharmacy-sales', 'inventory', 'pharmacy-reports', 'billing', 'reports', 'patient-export',
  ],
  NURSE: ['dashboard', 'inbox', 'patients', 'appointments', 'visits', 'rooms'],
  RECEPTION: [
    'dashboard', 'inbox', 'patients', 'appointments', 'rooms', 'pharmacy-desk', 'pharmacy-counter', 'inventory', 'billing',
  ],
  PHARMACIST: ['dashboard', 'inbox', 'pharmacy-desk', 'pharmacy-counter', 'pharmacy-sales', 'inventory', 'pharmacy-reports'],
  ACCOUNTANT: ['dashboard', 'inbox', 'pharmacy-reports'],
};

export const can = (role: string | null | undefined, capability: Capability): boolean =>
  (ROLES as readonly string[]).includes(role ?? '') && ROLE_CAPABILITIES[role as Role].includes(capability);

export const rolesWith = (capability: Capability): Role[] => ROLES.filter((role) => can(role, capability));

const MANAGER_RANK = new Map<string, number>([['OWNER', 3], ['ADMIN', 2], ['DOCTOR', 1]]);

export const canManageRole = (actor: string | null | undefined, target: string): boolean =>
  actor === 'OWNER' || (MANAGER_RANK.get(actor ?? '') ?? 0) > (MANAGER_RANK.get(target) ?? 0);
