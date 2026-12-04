import { ForbiddenException } from '@nestjs/common';
import { UserRole } from '@prisma/client';
import { WhatsAppTemplatesController } from './whatsapp-templates.controller';
import { WhatsAppTemplatesService } from './whatsapp-templates.service';

describe('WhatsAppTemplatesService', () => {
  const mockNotifications = { sendWhatsApp: jest.fn() };

  const makePrisma = () => {
    const prisma: any = {
      whatsAppTemplate: {
        create: jest.fn(),
        findFirst: jest.fn(),
        findMany: jest.fn(),
        update: jest.fn(),
        delete: jest.fn(),
      },
    };
    return prisma;
  };

  beforeEach(() => {
    jest.resetAllMocks();
  });

  it('rejects content placeholders not declared in variables', async () => {
    const prisma = makePrisma();
    const svc = new WhatsAppTemplatesService(prisma as any, mockNotifications as any);

    await expect(
      svc.create('branch-1', null, {
        name: 'appt',
        touchpoint: 'appointment_confirmation',
        contentText: 'Hi {{patient_name}}',
        contentHtml: '<p>Hello {{patient_name}}</p>',
        variables: ['doctor_name'], // missing patient_name
      }),
    ).rejects.toThrow('Placeholder "{{patient_name}}" is not declared in variables');
  });

  it('sends test message with body components mapped to variable order', async () => {
    const prisma = makePrisma();
    prisma.whatsAppTemplate.findFirst.mockResolvedValue({
      id: 'tpl-1',
      branchId: 'branch-1',
      ownerId: null,
      name: 'appt_template',
      language: 'en',
      contentText: 'Hi {{patient_name}}',
      contentHtml: null,
      variables: JSON.stringify(['patient_name', 'appointment_date']),
      isActive: true,
    });
    const svc = new WhatsAppTemplatesService(prisma as any, mockNotifications as any);

    await svc.sendTest({
      templateId: 'tpl-1',
      branchId: 'branch-1',
      requesterId: 'admin-1',
      isAdminOrOwner: true,
      toPhoneE164: '+18005550199',
      variables: {
        patient_name: 'Alice',
        appointment_date: '2099-01-01',
      },
    });

    expect(mockNotifications.sendWhatsApp).toHaveBeenCalledTimes(1);
    const payload = mockNotifications.sendWhatsApp.mock.calls[0][0];
    expect(payload.template.components?.[0]?.parameters?.[0]?.text).toBe('Alice');
    expect(payload.template.components?.[0]?.parameters?.[1]?.text).toBe('2099-01-01');
  });

  describe('template access', () => {
    const doctor = {
      user: { id: 'doctor-1', branchId: 'branch-1', role: UserRole.DOCTOR },
    };
    const dto = { contentText: 'Updated text' };

    function templateAccess(ownerId: string | null) {
      const template = {
        id: 'tpl-1',
        branchId: 'branch-1',
        ownerId,
        name: 'appt_template',
        contentText: 'Original text',
        variables: null,
      };
      const whatsAppTemplate = {
        findFirst: jest.fn().mockResolvedValue(template),
        update: jest.fn().mockResolvedValue({ ...template, ...dto }),
        delete: jest.fn().mockResolvedValue(template),
      };
      const service = new WhatsAppTemplatesService(
        { whatsAppTemplate } as never,
        mockNotifications as never,
      );
      const controller = new WhatsAppTemplatesController(service);
      return { controller, whatsAppTemplate };
    }

    it('forbids a doctor from updating a branch template', async () => {
      const { controller, whatsAppTemplate } = templateAccess(null);

      await expect(controller.update('tpl-1', dto, doctor)).rejects.toThrow(
        ForbiddenException,
      );
      expect(whatsAppTemplate.update).not.toHaveBeenCalled();
    });

    it('forbids a doctor from deleting a branch template', async () => {
      const { controller, whatsAppTemplate } = templateAccess(null);

      await expect(controller.remove('tpl-1', doctor)).rejects.toThrow(
        ForbiddenException,
      );
      expect(whatsAppTemplate.delete).not.toHaveBeenCalled();
    });

    it.each([
      { role: UserRole.DOCTOR, ownerId: doctor.user.id },
      { role: UserRole.ADMIN, ownerId: null },
      { role: UserRole.OWNER, ownerId: null },
    ])(
      'allows $role to update and delete a template it manages',
      async ({ role, ownerId }) => {
        const { controller } = templateAccess(ownerId);
        const req = { user: { ...doctor.user, role } };

        await expect(
          controller.update('tpl-1', dto, req),
        ).resolves.toMatchObject(dto);
        await expect(controller.remove('tpl-1', req)).resolves.toEqual({
          success: true,
        });
      },
    );

    it('allows a doctor to send a branch template', async () => {
      const { controller } = templateAccess(null);

      await expect(
        controller.sendTest('tpl-1', { to: '+18005550199' }, doctor),
      ).resolves.toEqual({ success: true });
      expect(mockNotifications.sendWhatsApp).toHaveBeenCalledTimes(1);
    });
  });
});
