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

  const stored = (data: any) => ({ id: 'tpl-1', isActive: true, ...data });
  const row = (ownerId: string | null, overrides: Record<string, unknown> = {}) => ({
    id: 'tpl-1',
    branchId: 'branch-1',
    ownerId,
    name: 'appt_template',
    touchpoint: 'appointment_confirmation',
    language: 'en',
    contentText: 'Hi',
    contentHtml: '<b>Hi</b>',
    variables: null,
    isActive: true,
    ...overrides,
  });
  const UNSAFE = /<\s*(img|script|a|svg|iframe|style)\b|onerror|onload|javascript:|alert/i;

  describe('stored HTML', () => {
    const payloads: Array<[string, string]> = [
      ['an image with an error handler', '<img src=x onerror=alert(1)>'],
      ['a script element', '<script>alert(1)</script>'],
      ['a javascript: link', '<a href="javascript:alert(1)">open</a>'],
      ['an svg with a load handler', '<svg onload=alert(1)></svg>'],
      ['an iframe', '<iframe src="javascript:alert(1)"></iframe>'],
      ['a formatting tag carrying a handler', '<b onmouseover=alert(1)>x</b>'],
    ];

    it.each(payloads)('create stores no trace of %s and keeps the formatting', async (_label, payload) => {
      const prisma = makePrisma();
      prisma.whatsAppTemplate.create.mockImplementation(async ({ data }: any) => stored(data));
      const svc = new WhatsAppTemplatesService(prisma as any, mockNotifications as any);

      const created = await svc.create('branch-1', 'doctor-1', {
        name: 'appt',
        touchpoint: 'appointment_confirmation',
        contentText: 'Hello',
        contentHtml: `<b>Hello</b><br>${payload}<i>bye</i>`,
      });

      const html = prisma.whatsAppTemplate.create.mock.calls[0][0].data.contentHtml as string;
      expect(html).not.toMatch(UNSAFE);
      expect(html).toContain('<b>Hello</b>');
      expect(html).toMatch(/<br\s*\/?>/);
      expect(html).toContain('<i>bye</i>');
      expect(created.contentHtml).toBe(html);
    });

    it.each(payloads)('update stores no trace of %s and keeps the formatting', async (_label, payload) => {
      const prisma = makePrisma();
      prisma.whatsAppTemplate.findFirst.mockResolvedValue(row('doctor-1'));
      prisma.whatsAppTemplate.update.mockImplementation(async ({ data }: any) => stored(data));
      const svc = new WhatsAppTemplatesService(prisma as any, mockNotifications as any);

      await svc.update('branch-1', 'tpl-1', 'doctor-1', false, { contentHtml: `<b>Hello</b><br>${payload}` });

      const html = prisma.whatsAppTemplate.update.mock.calls[0][0].data.contentHtml as string;
      expect(html).not.toMatch(UNSAFE);
      expect(html).toContain('<b>Hello</b>');
      expect(html).toMatch(/<br\s*\/?>/);
    });

    it('keeps declared placeholders working after sanitizing', async () => {
      const prisma = makePrisma();
      prisma.whatsAppTemplate.create.mockImplementation(async ({ data }: any) => stored(data));
      const svc = new WhatsAppTemplatesService(prisma as any, mockNotifications as any);

      await svc.create('branch-1', null, {
        name: 'appt',
        touchpoint: 'appointment_confirmation',
        contentText: 'Hi {{patient_name}}',
        contentHtml: '<p>Hi <b>{{patient_name}}</b></p><script>steal()</script>',
        variables: ['patient_name'],
      });

      expect(prisma.whatsAppTemplate.create.mock.calls[0][0].data.contentHtml).toBe('<p>Hi <b>{{patient_name}}</b></p>');
    });

    it('does not let a placeholder hidden in a removed element demand a variable', async () => {
      const prisma = makePrisma();
      prisma.whatsAppTemplate.create.mockImplementation(async ({ data }: any) => stored(data));
      const svc = new WhatsAppTemplatesService(prisma as any, mockNotifications as any);

      await expect(
        svc.create('branch-1', null, {
          name: 'appt',
          touchpoint: 'appointment_confirmation',
          contentText: 'Hi',
          contentHtml: '<b>Hi</b><script>{{undeclared}}</script>',
        }),
      ).resolves.toBeDefined();
    });
  });

  describe('AI generated HTML', () => {
    const realFetch = global.fetch;
    const realKey = process.env.OPENAI_API_KEY;

    afterEach(() => {
      global.fetch = realFetch;
      if (realKey === undefined) delete process.env.OPENAI_API_KEY;
      else process.env.OPENAI_API_KEY = realKey;
    });

    it('returns sanitized HTML and leaves the plain-text fallback and variables alone', async () => {
      process.env.OPENAI_API_KEY = 'test-key';
      const completion = {
        contentHtml: '<p>Hi <b>{{patient_name}}</b></p><img src=x onerror=alert(1)><script>alert(2)</script>',
        contentText: 'Hi {{patient_name}}',
        variables: ['patient_name'],
      };
      global.fetch = jest.fn().mockResolvedValue({
        ok: true,
        json: async () => ({ choices: [{ message: { content: JSON.stringify(completion) } }] }),
      }) as any;
      const svc = new WhatsAppTemplatesService(makePrisma() as any, mockNotifications as any);

      const out = await svc.generate({ touchpoint: 'appointment_confirmation', variables: ['patient_name'] });

      expect(out.contentHtml).toBe('<p>Hi <b>{{patient_name}}</b></p>');
      expect(out.contentText).toBe('Hi {{patient_name}}');
      expect(out.variables).toEqual(['patient_name']);
    });
  });

  describe('who may change a template', () => {
    const doctor = { requesterId: 'doctor-1', isAdminOrOwner: false };
    const admin = { requesterId: 'admin-1', isAdminOrOwner: true };
    const testSend = (svc: WhatsAppTemplatesService, who: typeof doctor) =>
      svc.sendTest({ templateId: 'tpl-1', branchId: 'branch-1', toPhoneE164: '+18005550199', ...who });
    const update = (svc: WhatsAppTemplatesService, who: typeof doctor) =>
      svc.update('branch-1', 'tpl-1', who.requesterId, who.isAdminOrOwner, { name: 'renamed' });
    const remove = (svc: WhatsAppTemplatesService, who: typeof doctor) =>
      svc.remove('branch-1', 'tpl-1', who.requesterId, who.isAdminOrOwner);

    const setup = (ownerId: string | null) => {
      const prisma = makePrisma();
      prisma.whatsAppTemplate.findFirst.mockResolvedValue(row(ownerId));
      prisma.whatsAppTemplate.update.mockImplementation(async ({ data }: any) => stored(data));
      prisma.whatsAppTemplate.delete.mockResolvedValue({});
      return { prisma, svc: new WhatsAppTemplatesService(prisma as any, mockNotifications as any) };
    };

    describe.each([
      ['a branch-level template', null],
      ["another doctor's template", 'doctor-2'],
    ])('for %s', (_label, ownerId) => {
      it('refuses a doctor an edit and writes nothing', async () => {
        const { prisma, svc } = setup(ownerId);
        await expect(update(svc, doctor)).rejects.toBeInstanceOf(ForbiddenException);
        expect(prisma.whatsAppTemplate.update).not.toHaveBeenCalled();
      });

      it('refuses a doctor a delete and deletes nothing', async () => {
        const { prisma, svc } = setup(ownerId);
        await expect(remove(svc, doctor)).rejects.toBeInstanceOf(ForbiddenException);
        expect(prisma.whatsAppTemplate.delete).not.toHaveBeenCalled();
      });

      it('lets an admin edit, delete and test-send it', async () => {
        const { prisma, svc } = setup(ownerId);
        await expect(update(svc, admin)).resolves.toMatchObject({ name: 'renamed' });
        await expect(remove(svc, admin)).resolves.toEqual({ success: true });
        await expect(testSend(svc, admin)).resolves.toEqual({ success: true });
        expect(prisma.whatsAppTemplate.delete).toHaveBeenCalledWith({ where: { id: 'tpl-1' } });
        expect(mockNotifications.sendWhatsApp).toHaveBeenCalledTimes(1);
      });
    });

    it('lets a doctor test-send a branch-level template', async () => {
      const { svc } = setup(null);
      await expect(testSend(svc, doctor)).resolves.toEqual({ success: true });
      expect(mockNotifications.sendWhatsApp).toHaveBeenCalledTimes(1);
    });

    it("refuses a doctor a test send of another doctor's template and sends nothing", async () => {
      const { svc } = setup('doctor-2');
      await expect(testSend(svc, doctor)).rejects.toBeInstanceOf(ForbiddenException);
      expect(mockNotifications.sendWhatsApp).not.toHaveBeenCalled();
    });

    it("lets a doctor edit, delete and test-send the doctor's own template", async () => {
      const { prisma, svc } = setup('doctor-1');
      await expect(update(svc, doctor)).resolves.toMatchObject({ name: 'renamed' });
      await expect(remove(svc, doctor)).resolves.toEqual({ success: true });
      await expect(testSend(svc, doctor)).resolves.toEqual({ success: true });
      expect(prisma.whatsAppTemplate.update).toHaveBeenCalledTimes(1);
      expect(prisma.whatsAppTemplate.delete).toHaveBeenCalledTimes(1);
      expect(mockNotifications.sendWhatsApp).toHaveBeenCalledTimes(1);
    });

    it('still reports a missing template before judging ownership', async () => {
      const prisma = makePrisma();
      prisma.whatsAppTemplate.findFirst.mockResolvedValue(null);
      const svc = new WhatsAppTemplatesService(prisma as any, mockNotifications as any);
      await expect(update(svc, doctor)).rejects.toThrow('Template not found');
    });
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
