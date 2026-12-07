import { ForbiddenException } from '@nestjs/common';
import { ROLE_PERMISSIONS } from '../../../shared/access/role-permissions';
import { PatientsService } from '../patients.service';

function setup(role: string | null, audit = jest.fn().mockResolvedValue({ id: 'audit-1' })) {
  const prisma = {
    user: { findUnique: jest.fn().mockResolvedValue(role ? { role, permissions: null, revokedPermissions: null } : null) },
    role: { findFirst: jest.fn().mockResolvedValue(role ? { permissions: JSON.stringify(ROLE_PERMISSIONS[role as keyof typeof ROLE_PERMISSIONS]) } : null) },
    patient: {
      findMany: jest.fn().mockResolvedValue([{ id: 'p1', name: 'Zainab', visits: [] }]),
      count: jest.fn().mockResolvedValue(1),
    },
    auditLog: { create: audit },
  };
  const service = new PatientsService(prisma as never, {} as never, {} as never);
  return { service, prisma };
}

const viewer = { id: 'staff-1', branchId: 'branch-1', role: 'RECEPTION' };

describe('PatientsService.exportAll', () => {
  it.each(['RECEPTION', 'NURSE', 'PHARMACIST', 'ACCOUNTANT'])('refuses %s before reading any patient and writes no audit entry', async (role) => {
    const { service, prisma } = setup(role);

    await expect(service.exportAll({}, { ...viewer, role })).rejects.toBeInstanceOf(ForbiddenException);

    expect(prisma.patient.findMany).not.toHaveBeenCalled();
    expect(prisma.auditLog.create).not.toHaveBeenCalled();
  });

  it('refuses a caller that no longer exists', async () => {
    const { service, prisma } = setup(null);

    await expect(service.exportAll({}, viewer)).rejects.toBeInstanceOf(ForbiddenException);
    expect(prisma.patient.findMany).not.toHaveBeenCalled();
  });

  it('exports the branch once and audits the caller, branch, count and filters', async () => {
    const { service, prisma } = setup('MANAGER');

    const result = await service.exportAll({ gender: 'FEMALE', search: 'Zainab' }, { ...viewer, role: 'MANAGER' });

    expect(result.data).toHaveLength(1);
    expect(prisma.patient.findMany).toHaveBeenCalledWith(expect.objectContaining({ skip: 0, take: 10000, where: expect.objectContaining({ branchId: 'branch-1' }) }));
    expect(prisma.auditLog.create).toHaveBeenCalledTimes(1);
    expect(prisma.auditLog.create.mock.calls[0][0].data).toMatchObject({ userId: 'staff-1', branchId: 'branch-1', action: 'PATIENTS_EXPORTED' });
    expect(prisma.auditLog.create.mock.calls[0][0].data.newValues).not.toContain('Zainab');
  });

  it('fails the export, returning no patient data, when the audit entry cannot be written', async () => {
    const failure = new Error('audit table unavailable');
    const { service } = setup('ADMIN', jest.fn().mockRejectedValue(failure));

    await expect(service.exportAll({}, { ...viewer, role: 'ADMIN' })).rejects.toBe(failure);
  });
});
