import { BadRequestException } from '@nestjs/common';
import { diagnosticValidationPipe } from '../../../shared/logging/http-observability';
import {
  CreatePharmacyPurchaseInvoiceDto,
  ImportPharmacyPurchaseInvoiceDto,
  PharmacyPurchaseBillTypeDto,
  PharmacyPurchaseInvoiceSourceDto,
  ReviewPharmacyPurchaseInvoiceDto,
} from '../dto/pharmacy-purchase-invoice.dto';
import { PharmacyPurchaseInvoiceService } from '../pharmacy-purchase-invoice.service';

const IMPOSSIBLE_DAYS = ['2026-04-31', '2026-02-29', '2026-13-01'];

const invoiceBody = (overrides: Record<string, unknown> = {}): any => ({
  distributorName: 'Linae Distributors',
  distributorGstin: '36ABCDE1234F1Z5',
  distributorDlNo: 'TS/HYD/20B/12345',
  invoiceNumber: 'LD-001',
  invoiceDate: '2026-03-01',
  goodsReceivedDate: '2026-03-02',
  dueDate: '2026-04-15',
  billType: PharmacyPurchaseBillTypeDto.CREDIT,
  doctorNameOrRegNo: 'Dr. Shravya / TS-MC-12345',
  source: PharmacyPurchaseInvoiceSourceDto.MANUAL,
  grossAmount: 1200,
  tradeDiscount: 100,
  taxableAmount: 1100,
  totalCgst: 66,
  totalSgst: 66,
  totalIgst: 0,
  totalGst: 132,
  rounding: 0,
  netPayable: 1232,
  items: [
    {
      productName: 'Azithral 500 Tablet',
      manufacturer: 'Alembic Pharmaceuticals',
      packSize: 'Strip of 3',
      packUnitType: 'Strip',
      hsnCode: '3004',
      batchNumber: 'AZT2401',
      expiryMonth: 12,
      expiryYear: 2027,
      quantityPurchased: 20,
      freeQuantity: 2,
      mrp: 78,
      discountPercent: 0,
      purchaseRate: 55,
      taxableAmount: 1100,
      cgstPercent: 6,
      sgstPercent: 6,
      igstPercent: 0,
      gstAmount: 132,
      lineTotal: 1232,
    },
  ],
  ...overrides,
});

const sendThroughPipe = (metatype: new () => object, body: unknown) =>
  diagnosticValidationPipe().transform(body, { type: 'body', metatype });

const rejection = async (promise: Promise<unknown>) => {
  const error: any = await promise.then(
    () => undefined,
    (e) => e,
  );
  expect(error).toBeInstanceOf(BadRequestException);
  expect(error.getStatus()).toBe(400);
  return JSON.stringify(error.getResponse());
};

describe('purchase invoice dates are real calendar days', () => {
  describe('request validation', () => {
    describe.each(['invoiceDate', 'goodsReceivedDate', 'dueDate'])(
      '%s on a saved bill',
      (field) => {
        it.each(IMPOSSIBLE_DAYS)(
          'answers 400 and names the field for %s',
          async (day) => {
            const message = await rejection(
              sendThroughPipe(
                CreatePharmacyPurchaseInvoiceDto,
                invoiceBody({ [field]: day }),
              ),
            );
            expect(message).toContain(
              `${field} must be a real calendar date in YYYY-MM-DD format`,
            );
          },
        );

        it('keeps a leap day and an ordinary day exactly as sent', async () => {
          for (const day of ['2024-02-29', '2026-03-01']) {
            const dto: any = await sendThroughPipe(
              CreatePharmacyPurchaseInvoiceDto,
              invoiceBody({ invoiceDate: '2024-01-01', [field]: day }),
            );
            expect(dto[field]).toBe(day);
          }
        });
      },
    );

    it.each(IMPOSSIBLE_DAYS)(
      'rejects %s as the received date of a scanned bill',
      async (day) => {
        const message = await rejection(
          sendThroughPipe(ImportPharmacyPurchaseInvoiceDto, {
            attemptId: '7f9b6a50-3a7c-4d6b-9d4e-0c7a1a8d2f10',
            goodsReceivedDate: day,
          }),
        );
        expect(message).toContain(
          'goodsReceivedDate must be a real calendar date in YYYY-MM-DD format',
        );
      },
    );

    it.each(IMPOSSIBLE_DAYS)(
      'rejects %s as the received date at review',
      async (day) => {
        const message = await rejection(
          sendThroughPipe(ReviewPharmacyPurchaseInvoiceDto, {
            expectedUpdatedAt: '2026-10-01T01:00:00.000Z',
            goodsReceivedDate: day,
          }),
        );
        expect(message).toContain(
          'goodsReceivedDate must be a real calendar date in YYYY-MM-DD format',
        );
      },
    );

    it('still takes the revision stamp as a timestamp', async () => {
      const dto: any = await sendThroughPipe(ReviewPharmacyPurchaseInvoiceDto, {
        expectedUpdatedAt: '2026-10-01T01:00:00.000Z',
        goodsReceivedDate: '2024-02-29',
      });
      expect(dto.goodsReceivedDate).toBe('2024-02-29');
    });
  });

  describe('saving without the request pipeline', () => {
    const branchId = 'branch-1';
    let prisma: any;
    let service: PharmacyPurchaseInvoiceService;

    beforeEach(() => {
      prisma = {
        $transaction: jest.fn((callback: any) => callback(prisma)),
        $queryRaw: jest.fn().mockResolvedValue([]),
        $executeRaw: jest.fn().mockResolvedValue(1),
        auditLog: {
          create: jest.fn().mockResolvedValue({}),
          findMany: jest.fn().mockResolvedValue([]),
        },
        pharmacyPurchaseInvoice: {
          create: jest.fn(({ data }: any) =>
            Promise.resolve({
              id: 'purchase-1',
              ...data,
              items: data.items.create,
            }),
          ),
          findFirst: jest.fn(),
          findMany: jest.fn().mockResolvedValue([]),
          update: jest.fn(),
          updateMany: jest.fn(),
          count: jest.fn().mockResolvedValue(0),
        },
        pharmacyPurchaseInvoiceItem: {
          update: jest.fn().mockResolvedValue({}),
        },
        drug: {
          findMany: jest.fn().mockResolvedValue([]),
          findFirst: jest.fn(),
          update: jest.fn(),
          create: jest.fn(),
        },
        inventoryItem: {
          findMany: jest.fn().mockResolvedValue([]),
          create: jest.fn(),
          update: jest.fn(),
        },
        stockTransaction: { create: jest.fn() },
      };
      service = new PharmacyPurchaseInvoiceService(prisma);
    });

    describe.each(['invoiceDate', 'goodsReceivedDate', 'dueDate'])(
      '%s',
      (field) => {
        it.each(IMPOSSIBLE_DAYS)(
          'refuses %s and writes nothing',
          async (day) => {
            const error: any = await service
              .createDraft(
                invoiceBody({ invoiceDate: '2026-01-01', [field]: day }),
                branchId,
                'user-1',
              )
              .then(
                () => undefined,
                (e) => e,
              );
            expect(error).toBeInstanceOf(BadRequestException);
            expect(error.message).toBe(
              `${field} must be a real calendar date in YYYY-MM-DD format`,
            );
            expect(
              prisma.pharmacyPurchaseInvoice.create,
            ).not.toHaveBeenCalled();
          },
        );
      },
    );

    describe.each(['invoiceDate', 'goodsReceivedDate', 'dueDate'])(
      '%s sent by the Pharmacy Assistant',
      (field) => {
        it.each([
          '31 April 2026',
          'April 31, 2026',
          '2026-04-31T00:00:00.000Z',
          '2026-4-31',
        ])('refuses %s and writes nothing', async (value) => {
          await expect(
            service.createDraft(
              invoiceBody({ invoiceDate: '2026-01-01', [field]: value }),
              branchId,
              'user-1',
            ),
          ).rejects.toThrow(
            `${field} must be a real calendar date in YYYY-MM-DD format`,
          );
          expect(prisma.pharmacyPurchaseInvoice.create).not.toHaveBeenCalled();
        });
      },
    );

    it.each(['31 April 2026', 'April 31, 2026', '2026-4-31', '2026-05-01T00:00:00.000Z'])(
      'refuses %s as the received date at review',
      async (value) => {
        prisma.pharmacyPurchaseInvoice.findFirst.mockResolvedValue({
          id: 'purchase-1',
          branchId,
          invoiceDate: new Date('2026-03-01'),
          goodsReceivedDate: null,
          updatedAt: new Date('2026-10-01T01:00:00.000Z'),
          unresolvedOcrFlags: 0,
          reconciliationIssues: null,
          status: 'DRAFT',
          items: [],
        });
        await expect(
          service.markReviewed(
            'purchase-1',
            {
              expectedUpdatedAt: '2026-10-01T01:00:00.000Z',
              goodsReceivedDate: value,
            },
            branchId,
            'user-1',
          ),
        ).rejects.toThrow(
          'goodsReceivedDate must be a real calendar date in YYYY-MM-DD format',
        );
        expect(prisma.pharmacyPurchaseInvoice.update).not.toHaveBeenCalled();
      },
    );

    it('does not roll 2026-04-31 over to 1 May', async () => {
      await expect(
        service.createDraft(
          invoiceBody({
            invoiceDate: '2026-04-31',
            goodsReceivedDate: '2026-05-02',
            dueDate: '2026-06-01',
          }),
          branchId,
          'user-1',
        ),
      ).rejects.toThrow(
        'invoiceDate must be a real calendar date in YYYY-MM-DD format',
      );
      expect(prisma.pharmacyPurchaseInvoice.create).not.toHaveBeenCalled();
    });

    it('saves a leap day and an ordinary day as the same UTC midnight', async () => {
      await service.createDraft(
        invoiceBody({
          invoiceDate: '2024-02-29',
          goodsReceivedDate: '2024-03-01',
          dueDate: '2024-04-15',
        }),
        branchId,
        'user-1',
      );
      expect(prisma.pharmacyPurchaseInvoice.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            invoiceDate: new Date('2024-02-29T00:00:00.000Z'),
            goodsReceivedDate: new Date('2024-03-01T00:00:00.000Z'),
            dueDate: new Date('2024-04-15T00:00:00.000Z'),
          }),
        }),
      );
    });

    it('refuses an impossible received date at review before any write', async () => {
      prisma.pharmacyPurchaseInvoice.findFirst.mockResolvedValue({
        id: 'purchase-1',
        branchId,
        invoiceDate: new Date('2026-03-01'),
        goodsReceivedDate: null,
        updatedAt: new Date('2026-10-01T01:00:00.000Z'),
        unresolvedOcrFlags: 0,
        reconciliationIssues: null,
        status: 'DRAFT',
        items: [],
      });
      await expect(
        service.markReviewed(
          'purchase-1',
          {
            expectedUpdatedAt: '2026-10-01T01:00:00.000Z',
            goodsReceivedDate: '2026-02-29',
          },
          branchId,
          'user-1',
        ),
      ).rejects.toThrow(
        'goodsReceivedDate must be a real calendar date in YYYY-MM-DD format',
      );
      expect(prisma.pharmacyPurchaseInvoice.update).not.toHaveBeenCalled();
    });

    it('refuses an impossible analytics range limit', async () => {
      await expect(
        service.getDistributorAnalytics(
          { startDate: '2026-04-31' } as any,
          branchId,
        ),
      ).rejects.toThrow(
        'startDate must be a real calendar date in YYYY-MM-DD format',
      );
    });
  });
});
