import { ForbiddenException } from '@nestjs/common';
import { UserRole } from '@prisma/client';
import { UsersService } from '../users.service';

const dto = (role: UserRole) => ({ firstName: 'New', lastName: 'Person', email: 'new@example.test', password: 'Password1!', role });

describe('UsersService.createUser by caller role', () => {
  let prisma: any;
  let service: UsersService;

  beforeEach(() => {
    prisma = {
      user: {
        findFirst: jest.fn().mockResolvedValue(null),
        create: jest.fn(async ({ data }: any) => ({ ...data, id: 'created', branch: { id: data.branchId } })),
      },
    };
    service = new UsersService(prisma, {} as any);
  });

  it.each([
    [UserRole.ADMIN, UserRole.OWNER], [UserRole.ADMIN, UserRole.ADMIN],
    [UserRole.DOCTOR, UserRole.OWNER], [UserRole.DOCTOR, UserRole.ADMIN], [UserRole.DOCTOR, UserRole.DOCTOR],
    [UserRole.NURSE, UserRole.NURSE], [UserRole.RECEPTION, UserRole.PATIENT],
  ])('refuses %s creating a %s and writes nothing', async (caller, role) => {
    await expect(service.createUser(dto(role), 'branch', { role: caller })).rejects.toBeInstanceOf(ForbiddenException);
    expect(prisma.user.create).not.toHaveBeenCalled();
  });

  it.each([
    [UserRole.OWNER, UserRole.OWNER], [UserRole.OWNER, UserRole.ADMIN],
    [UserRole.ADMIN, UserRole.DOCTOR], [UserRole.ADMIN, UserRole.NURSE],
    [UserRole.DOCTOR, UserRole.NURSE],
  ])('lets %s create a %s in their own branch', async (caller, role) => {
    const created = await service.createUser(dto(role), 'branch', { role: caller });
    expect(created).toMatchObject({ role, branchId: 'branch' });
    expect(created).not.toHaveProperty('password');
  });

  it('creates a patient portal account as a PATIENT in the given branch whatever role is sent', async () => {
    const created = await service.createPatientPortalUser({ ...dto(UserRole.OWNER), branchId: 'elsewhere' } as any, 'branch');
    expect(created).toMatchObject({ role: UserRole.PATIENT, branchId: 'branch' });
    expect(prisma.user.create).toHaveBeenCalledTimes(1);
  });
});
