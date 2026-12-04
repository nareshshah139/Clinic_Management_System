import { FEE_EDITOR_ROLES } from '@/components/appointments/appointment-billing-view';
import { APPOINTMENT_READ_ROLES, ROOM_READ_ROLES } from '@/lib/appointment-access';
import { PHARMACY_SALES_ROLES } from '@/lib/pharmacy-access';
import { ROLES, can, canManageRole, rolesWith } from '@/lib/role-capabilities';

describe('the role capability table', () => {
  it.each([
    ['appointments', APPOINTMENT_READ_ROLES],
    ['rooms', ROOM_READ_ROLES],
    ['pharmacy-sales', PHARMACY_SALES_ROLES],
    ['fees', FEE_EDITOR_ROLES],
  ] as const)('opens %s to the same roles the page itself admits', (capability, pageRoles) => {
    expect([...rolesWith(capability)].sort()).toEqual([...pageRoles].sort());
  });

  it('holds backup for the owner and admin only', () => {
    expect(rolesWith('backup')).toEqual(['OWNER', 'ADMIN']);
  });

  it('holds the audit log for the owner and admin only', () => {
    expect(rolesWith('audit-logs')).toEqual(['OWNER', 'ADMIN']);
  });

  it('gives every role a home dashboard', () => {
    expect(rolesWith('dashboard')).toEqual([...ROLES]);
  });

  it('gives every role an inbox', () => {
    expect(rolesWith('inbox')).toEqual([...ROLES]);
  });

  it('opens nothing to a role it does not list', () => {
    expect(['LAB_TECH', 'PATIENT', 'constructor', '__proto__', '', null, undefined].map((role) => can(role, 'dashboard'))).toEqual(Array(7).fill(false));
  });

  it.each([
    ['OWNER', 'OWNER', true], ['OWNER', 'ADMIN', true], ['OWNER', 'NURSE', true],
    ['ADMIN', 'OWNER', false], ['ADMIN', 'ADMIN', false], ['ADMIN', 'DOCTOR', true], ['ADMIN', 'LAB_TECH', true],
    ['DOCTOR', 'ADMIN', false], ['DOCTOR', 'DOCTOR', false], ['DOCTOR', 'NURSE', true],
    ['NURSE', 'NURSE', false], ['constructor', 'NURSE', false], [null, 'NURSE', false], [undefined, 'PATIENT', false],
  ])('lets %s manage %s: %s', (actor, target, expected) => {
    expect(canManageRole(actor, target)).toBe(expected);
  });
});
