import { Injectable, BadRequestException, NotFoundException, ConflictException } from '@nestjs/common';
import { PaymentMode, Prisma } from '@prisma/client';
import { PrismaService } from '../../shared/database/prisma.service';
import {
  addDays,
  clinicDay,
  clinicDayRange,
  clinicDayStart,
  clinicInstants,
  money,
} from '../pharmacy/register-utils';
import { InvoiceNumbersService } from '../../shared/numbering/invoice-numbers.service';
import { 
  CreateInvoiceDto, 
  UpdateInvoiceDto, 
  PaymentDto, 
  RefundDto, 
  BulkPaymentDto,
  InvoiceStatus,
  // PaymentStatus,
} from './dto/invoice.dto';
import { 
  QueryInvoicesDto, 
  QueryPaymentsDto, 
  PaymentSummaryDto, 
  RevenueReportDto,
  OutstandingInvoicesDto,
} from './dto/query-billing.dto';
import {
  VOID,
  billStatus,
  heldPaise,
  leftToRefund,
  metadataOf,
  paise,
  refundedByPayment,
  rupees,
} from './clinic-bill-register';
import { receivedAtFor } from './received-on';

const RUPEES = new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR', minimumFractionDigits: 0, maximumFractionDigits: 2 });
const PAYMENT_INVOICE = { invoice: { select: { id: true, invoiceNo: true, total: true } } } as const;
const receivedStatus = (balance: number) =>
  balance === 0 ? InvoiceStatus.PAID : InvoiceStatus.PARTIALLY_PAID;

@Injectable()
export class BillingService {
  constructor(private prisma: PrismaService, private invoiceNumbers: InvoiceNumbersService) {}

  /**
   * @cc [owner:nareshshah139,label:security] invoice-visit-scope
   * A supplied visit MUST belong to the invoice patient in the authenticated branch;
   * a missing or mismatched visit MUST fail before any invoice is written.
   */
  /**
   * @cc [owner:nareshshah139,label:product] invoice-recurring-unsupported
   * A bill keeps no billing cycle, so a request that sets isRecurring or gives a recurringFrequency
   * MUST fail with a 400 and nothing written, instead of creating a one-off bill that drops the cycle.
   */
  async createInvoice(createInvoiceDto: CreateInvoiceDto, branchId: string) {
    try {
      console.log('🔧 BillingService.createInvoice called with:', {
        patientId: createInvoiceDto.patientId,
        itemsCount: createInvoiceDto.items?.length,
        branchId,
        discount: createInvoiceDto.discount
      });

      const { patientId, visitId, appointmentId, items, discount, discountReason, notes, dueDate, metadata, mode, gstin, hsn, isRecurring, recurringFrequency } = createInvoiceDto as any;

      if (!items || items.length === 0) {
        console.error('❌ No items provided for invoice');
        throw new BadRequestException('Invoice must have at least one item');
      }
      if (isRecurring || recurringFrequency) {
        throw new BadRequestException('Recurring invoices are not supported, so a bill cannot be created with a billing cycle.');
      }

      console.log('📋 Invoice items:', items);

    // Verify patient exists and belongs to branch
    const patient = await this.prisma.patient.findFirst({
      where: { id: patientId, branchId },
    });

    if (!patient) {
      throw new NotFoundException('Patient not found');
    }

    const links = await this.invoiceLinks(patientId, branchId, visitId, appointmentId);

    const invoiceNumber = await this.generateInvoiceNumber(branchId);

    // Calculate totals with overall discount
    const { subtotal, discount: calculatedDiscount, gstAmount, totalAmount } = this.calculateInvoiceTotals(items, discount || 0);

    const invoiceItemsData = await this.buildInvoiceItems(items, branchId);

    const data: any = {
      patientId,
      total: totalAmount,
      balance: totalAmount,
      invoiceNo: invoiceNumber,
      discount: discount || 0,
      discountReason: discountReason || null,
      notes: notes || null,
      dueDate: dueDate ? new Date(dueDate) : null,
      metadata: metadata ? JSON.stringify(metadata) : null,
      items: { create: invoiceItemsData },
    };
    
    if (links.visitId) data.visitId = links.visitId;
    if (links.appointmentId) data.appointmentId = links.appointmentId;
    if (mode) data.mode = mode;
    if (gstin) data.gstin = gstin;
    if (hsn) data.hsn = hsn;

    console.log('🔧 Creating invoice with data:', {
      patientId: data.patientId,
      branchId: data.branchId,
      total: data.total,
      itemsCount: invoiceItemsData.length,
      invoiceNo: data.invoiceNo
    });

    console.log('📋 Invoice items data:', invoiceItemsData);

    const invoice = await this.prisma.newInvoice.create({
      data: {
        ...data,
        branchId, // Add branchId to the data
      },
      include: {
        patient: {
          select: { id: true, name: true, phone: true, email: true },
        },
        items: {
          include: {
            service: {
              select: { id: true, name: true, type: true }
            }
          }
        },
        payments: true,
      },
    });

    console.log('✅ Invoice created successfully in service:', invoice.id);
    return invoice;
    
    } catch (error) {
      console.error('❌ Error in BillingService.createInvoice:', error);
      console.error('Error details:', {
        message: error.message,
        stack: error.stack,
        name: error.name
      });
      
      // Re-throw the error so it can be handled by the controller
      throw error;
    }
  }

  /**
   * @cc [owner:nareshshah139,label:security;product] invoice-appointment-link
   * A supplied appointment MUST belong to the invoice patient in the authenticated branch, and a
   * supplied visit MUST be that appointment's visit; otherwise nothing is written. The bill keeps
   * both links: the appointment's visit when only the appointment is given, and the visit's
   * appointment when only the visit is given.
   */
  private async invoiceLinks(patientId: string, branchId: string, visitId?: string, appointmentId?: string) {
    const visit = visitId
      ? await this.prisma.visit.findFirst({ where: { id: visitId, patientId, patient: { branchId } }, select: { id: true, appointmentId: true } })
      : null;
    if (visitId && !visit) throw new NotFoundException('Visit not found');
    const appointment = appointmentId
      ? await this.prisma.appointment.findFirst({
          where: { id: appointmentId, patientId, branchId },
          select: { id: true, visit: { select: { id: true, deletedAt: true } } },
        })
      : null;
    if (appointmentId && !appointment) throw new NotFoundException('Appointment not found');
    if (visit && appointment && visit.appointmentId !== appointment.id) {
      throw new BadRequestException('The visit belongs to a different appointment');
    }
    const appointmentVisit = appointment?.visit && !appointment.visit.deletedAt ? appointment.visit.id : null;
    return {
      visitId: visit?.id ?? appointmentVisit,
      appointmentId: appointment?.id ?? visit?.appointmentId ?? null,
    };
  }

  async findAllInvoices(query: QueryInvoicesDto, branchId: string) {
    const {
      patientId,
      visitId,
      appointmentId,
      status,
      startDate,
      endDate,
      dueDate,
      search,
      category,
      page = 1,
      limit = 20,
      sortBy = 'createdAt',
      sortOrder = 'desc',
    } = query;

    const skip = (page - 1) * limit;

    const created = clinicInstants(startDate, endDate);
    const dueAt = clinicInstants(dueDate).gte;
    if ([created.gte, created.lt, dueAt].some((bound) => bound && Number.isNaN(bound.getTime()))) {
      throw new BadRequestException('Dates must be YYYY-MM-DD or an ISO timestamp');
    }

    const where: Prisma.NewInvoiceWhereInput = {
      branchId,
      ...(patientId && { patientId }),
    };

    if (visitId) where.visitId = visitId;
    if (appointmentId) {
      where.AND = { OR: [{ appointmentId }, { appointmentId: null, visit: { appointmentId, deletedAt: null } }] };
    }
    if (status) where.status = status;
    if (startDate || endDate) where.createdAt = created;
    if (dueAt) where.dueDate = clinicDayRange(clinicDay(dueAt), clinicDay(dueAt));
    if (category) where.items = { some: { service: { type: { equals: category, mode: 'insensitive' } } } };

    // Search filter (only in existing fields)
    if (search) {
      where.OR = [
        {
          invoiceNo: {
            contains: search,
            mode: 'insensitive',
          },
        },
        {
          patient: {
            name: {
              contains: search,
              mode: 'insensitive',
            },
          },
        },
      ];
    }

    const [invoices, total] = await Promise.all([
      this.prisma.newInvoice.findMany({
        where,
        include: {
          patient: {
            select: { id: true, name: true, phone: true },
          },
          items: {
            select: {
              id: true,
              name: true,
              description: true,
              qty: true,
              unitPrice: true,
              discount: true,
              gstRate: true,
              total: true,
            },
          },
          payments: {
            select: {
              id: true,
              amount: true,
              mode: true,
              reconStatus: true,
              createdAt: true,
              receivedAt: true,
            },
          },
        },
        skip,
        take: limit,
        orderBy: {
          [sortBy]: sortOrder,
        },
      }),
      this.prisma.newInvoice.count({ where }),
    ]);

    return {
      invoices,
      pagination: {
        total,
        page,
        limit,
        pages: Math.ceil(total / limit),
      },
    };
  }

  async findInvoiceById(id: string, branchId: string) {
    const invoice = await this.prisma.newInvoice.findFirst({
      where: {
        id,
        branchId,
      },
      include: {
        patient: { select: { id: true, name: true, phone: true } },
        items: true,
        payments: {
          select: {
            id: true,
            amount: true,
            mode: true,
            reference: true,
            gateway: true,
            reconStatus: true,
            createdAt: true,
            receivedAt: true,
          },
          orderBy: { createdAt: 'desc' },
        },
      },
    });

    if (!invoice) {
      throw new NotFoundException('Invoice not found');
    }

    return invoice;
  }

  /**
   * @cc [owner:nareshshah139,label:calculation;concurrency] invoice-edit-balance
   * An edit that changes the total MUST write the new total first, so the bill's row stays locked
   * until commit, and MUST compute the balance from the received amount that write returned. A
   * payment or refund racing the edit then waits, and its amount is never lost. An edit MUST NOT
   * set the total below what the bill has received.
   */
  async updateInvoice(id: string, updateInvoiceDto: UpdateInvoiceDto, branchId: string) {
    const invoice = await this.findInvoiceById(id, branchId);
    if (invoice.status === VOID) throw new BadRequestException(`Bill ${invoice.invoiceNo} is void, so it cannot be changed.`);

    const updateData: any = {};

    if (updateInvoiceDto.mode !== undefined) {
      updateData.mode = updateInvoiceDto.mode as any;
    }
    if (updateInvoiceDto.gstin !== undefined) {
      updateData.gstin = updateInvoiceDto.gstin;
    }
    if (updateInvoiceDto.hsn !== undefined) {
      updateData.hsn = updateInvoiceDto.hsn;
    }

    const replaceItems = Array.isArray(updateInvoiceDto.items) && updateInvoiceDto.items.length > 0;
    if (updateInvoiceDto.discount !== undefined) {
      updateData.discount = updateInvoiceDto.discount;
    }
    let total: number | undefined;
    if (replaceItems || updateInvoiceDto.discount !== undefined) {
      const items = replaceItems ? updateInvoiceDto.items! : invoice.items;
      total = this.calculateInvoiceTotals(items, updateInvoiceDto.discount ?? invoice.discount ?? 0).totalAmount;
      updateData.total = total;
    }
    if (replaceItems) {
      updateData.items = { create: await this.buildInvoiceItems(updateInvoiceDto.items!, branchId) };
    }

    const include = {
      patient: { select: { id: true, name: true, phone: true } },
      items: true,
      payments: true,
    } as const;
    return this.prisma.$transaction(async (tx) => {
      if (replaceItems) await tx.newInvoiceItem.deleteMany({ where: { invoiceId: id } });
      const updated = await tx.newInvoice.update({ where: { id }, data: updateData, include });
      if (total === undefined) return updated;
      const received = paise(updated.received);
      const balance = paise(total) - received;
      if (balance < 0) {
        throw new BadRequestException(
          `Bill ${invoice.invoiceNo} has already received ${RUPEES.format(updated.received)}, so its total cannot go below that. Refund the difference first, then change the bill.`,
        );
      }
      let status = updated.status;
      if (balance === 0 || received > 0 || status === InvoiceStatus.PAID) {
        const refunded = money(
          -updated.payments.reduce(
            (sum, payment) =>
              sum +
              (payment.reconStatus === 'COMPLETED'
                ? Math.min(0, payment.amount)
                : 0),
            0,
          ),
        );
        status = billStatus(
          { status, received: rupees(received), balance: rupees(balance) },
          refunded,
        );
      }
      return tx.newInvoice.update({
        where: { id },
        data: { balance: rupees(balance), status },
        include,
      });
    });
  }

  /**
   * @cc [owner:nareshshah139,label:calculation;security] invoice-void
   * Voiding MUST need a reason and MUST mark the bill CANCELLED with that reason only while it holds
   * no money, in one conditional write, so a payment racing the void either lands first and the void
   * is refused, or finds the bill void and is refused. Voiding a void bill MUST change nothing.
   */
  async cancelInvoice(id: string, branchId: string, reason?: string) {
    const why = reason?.trim();
    if (!why) throw new BadRequestException('Give a reason for voiding the bill.');
    const invoice = await this.findInvoiceById(id, branchId);
    if (invoice.status === VOID) return invoice;
    const metadata = JSON.stringify({ ...metadataOf(invoice.metadata), void: { reason: why, at: new Date().toISOString() } });
    const voided = await this.prisma.newInvoice.updateMany({
      where: { id, branchId, status: { not: VOID }, received: { lt: 0.005 } },
      data: { status: VOID, metadata },
    });
    const current = await this.findInvoiceById(id, branchId);
    if (voided.count === 0 && current.status !== VOID) {
      throw new BadRequestException(
        `Bill ${invoice.invoiceNo} has received ${RUPEES.format(current.received)}. Refund it first, then void the bill.`,
      );
    }
    return current;
  }

  /**
   * @cc [owner:nareshshah139,label:calculation;security] payment-balance-application
   * A payment taken at the desk (no gateway) MUST be recorded COMPLETED and, in the same transaction,
   * add its amount to the invoice received and take it off the balance. A gateway payment MUST stay
   * PENDING and leave the invoice unchanged until confirmPayment completes it, which applies it once
   * however often it is called. So received MUST equal the invoice's COMPLETED payments less refunds.
   * An amount at or below 0 or above the balance MUST fail naming what is due, with nothing written,
   * also when two payments race for the same balance. The amount and the balance MUST be compared
   * and written in whole paise, so collecting the balance shown settles the bill. The invoice MUST
   * belong to the authenticated branch, otherwise nothing is written.
   */
  /**
   * @cc [owner:nareshshah139,label:product;security] payment-backdate-audit
   * A desk payment MAY carry receivedOn, the clinic day its money was received; it is stored as
   * receivedAt (see payment-received-on). A payment dated before today MUST write, in the same
   * transaction, one PAYMENT_BACKDATED audit entry naming who entered it, the day received, the day
   * entered, the amount and the bill. A gateway payment MUST NOT carry receivedOn.
   */
  async processPayment(paymentDto: PaymentDto, branchId: string, actor?: { id: string; branchId: string }, now = new Date()) {
    const { invoiceId, method, reference, gateway, receivedOn } = paymentDto;
    const amount = rupees(paise(paymentDto.amount));
    if (!(amount > 0)) throw new BadRequestException('Enter a payment above ₹0.');
    if (gateway && receivedOn) throw new BadRequestException('A gateway payment is dated when the gateway takes it; leave Received on empty.');
    const receivedAt = receivedAtFor(receivedOn, now);
    const invoice = await this.findInvoiceById(invoiceId, branchId);
    if (invoice.status === VOID) throw new BadRequestException(this.refusal(invoice, VOID, 0, amount));

    if (gateway) {
      if (paise(amount) > paise(invoice.balance)) throw new BadRequestException(this.refusal(invoice, invoice.status, invoice.balance, amount));
      return this.prisma.newPayment.create({
        data: { invoiceId, amount, mode: method as any, reference: reference ?? null, gateway, reconStatus: 'PENDING' },
        include: PAYMENT_INVOICE,
      });
    }
    return this.prisma.$transaction(async (tx) => {
      const payment = await this.payAtDesk(tx, invoice, amount, method, reference, receivedAt);
      const enteredOn = clinicDay(now);
      const receivedDay = clinicDay(receivedAt);
      if (receivedDay < enteredOn) {
        await tx.auditLog.create({
          data: {
            userId: actor?.id ?? null,
            branchId,
            action: 'PAYMENT_BACKDATED',
            entity: 'NewPayment',
            entityId: payment.id,
            newValues: JSON.stringify({ receivedOn: receivedDay, enteredOn, receivedAt: receivedAt.toISOString(), amount, mode: method, invoiceId: invoice.id, invoiceNo: invoice.invoiceNo }),
          },
        });
      }
      return payment;
    });
  }

  private async payAtDesk(
    tx: Prisma.TransactionClient,
    invoice: { id: string; invoiceNo: string },
    amount: number,
    method: PaymentMode,
    reference?: string,
    receivedAt?: Date,
  ) {
    await this.receive(tx, invoice, amount, BadRequestException);
    return tx.newPayment.create({
      data: { invoiceId: invoice.id, amount, mode: method as any, reference: reference ?? null, reconStatus: 'COMPLETED', ...(receivedAt ? { receivedAt } : {}) },
      include: PAYMENT_INVOICE,
    });
  }

  async confirmPayment(paymentId: string, branchId: string, _gatewayResponse?: Record<string, any>) {
    const payment = await this.prisma.newPayment.findFirst({
      where: {
        id: paymentId,
        invoice: { branchId },
      },
      include: { invoice: { select: { id: true, invoiceNo: true } } },
    });

    if (!payment) {
      throw new NotFoundException('Payment not found');
    }

    return this.prisma.$transaction(async (tx) => {
      const completed = await tx.newPayment.updateMany({
        where: { id: paymentId, reconStatus: 'PENDING' },
        data: { reconStatus: 'COMPLETED' },
      });
      if (completed.count === 1) await this.receive(tx, payment.invoice, payment.amount, ConflictException);
      return tx.newPayment.findUniqueOrThrow({ where: { id: paymentId } });
    });
  }

  /**
   * Adds money in hand to an invoice. It reads the balance under the bill's row lock, so of two
   * payments racing for the same balance the second reads what the first left.
   */
  private async receive(
    tx: Prisma.TransactionClient,
    invoice: { id: string; invoiceNo: string },
    amount: number,
    Refusal: new (message: string) => Error,
  ) {
    const bill = await this.lockedMoney(tx, invoice.id);
    const taken = paise(amount);
    if (bill.status === VOID || taken > bill.balance) {
      throw new Refusal(this.refusal(invoice, bill.status, rupees(bill.balance), amount));
    }
    const balance = bill.balance - taken;
    await tx.newInvoice.update({
      where: { id: invoice.id },
      data: {
        received: rupees(bill.received + taken),
        balance: rupees(balance),
        status: receivedStatus(balance),
      },
    });
  }

  /** Locks the bill's row until the transaction ends and reads its money in paise. */
  private async lockedMoney(tx: Prisma.TransactionClient, invoiceId: string) {
    const [bill] = await tx.$queryRaw<{ status: string; received: number; balance: number }[]>`
      SELECT status, received, balance FROM new_invoices WHERE id = ${invoiceId} FOR UPDATE`;
    return { status: bill.status, received: paise(bill.received), balance: paise(bill.balance) };
  }

  private refusal(invoice: { invoiceNo: string }, status: string, balance: number, amount: number) {
    const refused = `so ${RUPEES.format(amount)} cannot be recorded.`;
    if (status === VOID) return `Bill ${invoice.invoiceNo} is void, ${refused}`;
    return balance > 0
      ? `Only ${RUPEES.format(balance)} is due on bill ${invoice.invoiceNo}, ${refused}`
      : `Bill ${invoice.invoiceNo} is already paid in full, ${refused}`;
  }

  /**
   * @cc [owner:nareshshah139,label:calculation;security] refund-bounds
   * A refund MUST target a COMPLETED, non-refund payment in the authenticated branch and MUST be
   * above 0, at most what that payment has left after its earlier refunds, and at most what the
   * invoice still holds as received, also when two refunds race. Any other request MUST fail with
   * nothing written. A valid refund MUST add a negative payment linked to the payment it refunds
   * and lower received and raise balance by that amount, in one transaction.
   */
  /**
   * @cc [owner:nareshshah139,label:calculation;concurrency] refund-total-per-payment
   * The refunds of one payment MUST NOT add up to more than that payment. Each refund row links to
   * its payment (refundOfId), and the bill's refunds MUST be summed under the bill's row lock, so of
   * two refunds racing for one payment the second sees the first.
   */
  async processRefund(refundDto: RefundDto, branchId: string) {
    const { paymentId, amount, notes } = refundDto;

    // Fetch payment and validate branch via invoice → patient.branchId
    const payment = await this.prisma.newPayment.findFirst({
      where: {
        id: paymentId,
        invoice: { patient: { branchId } },
      },
      include: { invoice: true },
    });

    if (!payment) {
      throw new NotFoundException('Payment not found');
    }

    // In current schema, we use reconStatus to track completion
    if (payment.reconStatus !== 'COMPLETED') {
      throw new BadRequestException('Can only refund completed payments');
    }

    const refund = paise(amount);
    if (!(refund > 0)) {
      throw new BadRequestException('Refund amount must be greater than 0');
    }

    if (refund > heldPaise(payment.amount)) {
      throw new BadRequestException('Refund amount exceeds original payment amount');
    }

    // Represent refund as a negative payment (cash refund)
    return this.prisma.$transaction(async (tx) => {
      const bill = await this.lockedMoney(tx, payment.invoiceId);
      const payments = await tx.newPayment.findMany({
        where: { invoiceId: payment.invoiceId, reconStatus: 'COMPLETED' },
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
        select: { id: true, amount: true, mode: true, refundOfId: true, createdAt: true },
      });
      const left = leftToRefund(payment, refundedByPayment(payments));
      if (refund > left) throw new BadRequestException(this.refundRefusal(payment.amount, left, refund));
      if (refund > bill.received) throw new BadRequestException('Refund amount exceeds the amount still received on the invoice');
      const received = bill.received - refund;
      const balance = bill.balance + refund;
      await tx.newInvoice.update({
        where: { id: payment.invoiceId },
        data: {
          received: rupees(received),
          balance: rupees(balance),
          status:
            bill.status === VOID
              ? VOID
              : received === 0
                ? InvoiceStatus.REFUNDED
                : receivedStatus(balance),
        },
      });
      return tx.newPayment.create({
        data: {
          invoiceId: payment.invoiceId,
          amount: -rupees(refund),
          mode: payment.mode,
          reference: (notes ? `REFUND: ${notes}` : 'REFUND') as any,
          gateway: null,
          reconStatus: 'COMPLETED',
          refundOfId: payment.id,
        },
        include: PAYMENT_INVOICE,
      });
    });
  }

  private refundRefusal(paid: number, left: number, refund: number) {
    const refused = `so ${RUPEES.format(rupees(refund))} cannot be refunded.`;
    return left > 0
      ? `Only ${RUPEES.format(rupees(left))} of this ${RUPEES.format(paid)} payment is left to refund, ${refused}`
      : `This ${RUPEES.format(paid)} payment is already refunded in full, ${refused}`;
  }

  async processBulkPayment(bulkPaymentDto: BulkPaymentDto, branchId: string) {
    const { invoiceIds, totalAmount, method, reference } = bulkPaymentDto;

    // Verify all invoices exist and belong to the branch
    const invoices = await this.prisma.newInvoice.findMany({
      where: {
        id: { in: invoiceIds },
        branchId,
      },
    });

    if (invoices.length !== invoiceIds.length) {
      throw new NotFoundException('One or more invoices not found');
    }

    const owed = invoices.map((invoice) => Math.max(paise(invoice.balance), 0));
    const calculatedTotal = owed.reduce((sum, due) => sum + due, 0);

    if (paise(totalAmount) !== calculatedTotal) {
      throw new BadRequestException(`Total amount mismatch. Expected: ${rupees(calculatedTotal)}, Provided: ${totalAmount}`);
    }

    const payments = await this.prisma.$transaction(async (tx) => {
      const recorded = [] as Awaited<ReturnType<BillingService['payAtDesk']>>[];
      for (const [i, invoice] of invoices.entries()) {
        if (owed[i] > 0) recorded.push(await this.payAtDesk(tx, invoice, rupees(owed[i]), method, reference));
      }
      return recorded;
    });

    return {
      payments,
      totalAmount,
      invoiceCount: invoices.length,
    };
  }

  /**
   * @cc [owner:nareshshah139,label:security] payment-listing-branch-scope
   * Payment listings and the payment summary MUST only include payments on invoices of patients in
   * the authenticated branch, including when filtered by a patient id from another branch.
   */
  async findAllPayments(query: QueryPaymentsDto, branchId: string) {
    const {
      invoiceId,
      patientId,
      method,
      status,
      startDate,
      endDate,
      search,
      page = 1,
      limit = 20,
      sortBy = 'createdAt',
      sortOrder = 'desc',
    } = query;

    const skip = (page - 1) * limit;

    const where: any = {
      invoice: { patient: { branchId } },
    };

    if (invoiceId) where.invoiceId = invoiceId;
    if (method) where.mode = method;
    if (status) where.reconStatus = status;

    if (startDate || endDate) where.receivedAt = clinicInstants(startDate, endDate);

    if (search) {
      where.OR = [
        { reference: { contains: search, mode: 'insensitive' } },
        { gateway: { contains: search, mode: 'insensitive' } },
      ];
    }

    if (patientId) {
      where.invoice = { patient: { id: patientId, branchId } };
    }

    const [payments, total] = await Promise.all([
              this.prisma.newPayment.findMany({
        where,
        include: {
          invoice: {
            select: {
              id: true,
              invoiceNo: true,
              total: true,
              patient: { select: { id: true, name: true, phone: true } },
            },
          },
        },
        skip,
        take: limit,
        orderBy: { [sortBy]: sortOrder },
      }),
      this.prisma.newPayment.count({ where }),
    ]);

    return {
      payments,
      pagination: { total, page, limit, pages: Math.ceil(total / limit) },
    };
  }

  async getPaymentSummary(query: PaymentSummaryDto, branchId: string) {
    const { startDate, endDate, method, patientId } = query;

    const where: any = {
      invoice: { patient: { branchId } },
      reconStatus: 'COMPLETED',
    };

    if (startDate || endDate) where.receivedAt = clinicInstants(startDate, endDate);

    if (method) where.mode = method;
    if (patientId) where.invoice = { patient: { id: patientId, branchId } };

    const [sumAgg, count, methodBreakdown, dailyBreakdown] = await Promise.all([
      this.prisma.newPayment.aggregate({ where, _sum: { amount: true } }),
      this.prisma.newPayment.count({ where }),
      this.prisma.newPayment.groupBy({ by: ['mode'], where, _sum: { amount: true }, _count: { _all: true } }),
      this.prisma.newPayment.groupBy({ by: ['receivedAt'], where, _sum: { amount: true }, _count: { _all: true } }),
    ]);

    return {
      totalAmount: sumAgg._sum.amount ?? 0,
      paymentCount: count,
      methodBreakdown: methodBreakdown.map(m => ({ method: m.mode, amount: m._sum.amount ?? 0, count: m._count._all })),
      dailyBreakdown: dailyBreakdown.map(d => ({ date: d.receivedAt, amount: d._sum.amount ?? 0, count: d._count._all })),
      period: { startDate: startDate || null, endDate: endDate || null },
    };
  }

  async getRevenueReport(query: RevenueReportDto, branchId: string) {
    const { startDate, endDate, groupBy = 'day' } = query as any;

    const where: any = {
      invoice: { patient: { branchId } },
      reconStatus: 'COMPLETED',
    };

    if (startDate || endDate) where.receivedAt = clinicInstants(startDate, endDate);

    const payments = await this.prisma.newPayment.findMany({ where, orderBy: { receivedAt: 'asc' } });

    const grouped = this.groupPaymentsByPeriod(payments as any, groupBy);

    return {
      report: grouped,
      summary: {
        totalRevenue: payments.reduce((sum, p) => sum + p.amount, 0),
        totalTransactions: payments.length,
        averageTransactionValue: payments.length ? payments.reduce((s, p) => s + p.amount, 0) / payments.length : 0,
      },
      period: { startDate: startDate || null, endDate: endDate || null, groupBy },
    };
  }

  async getOutstandingInvoices(query: OutstandingInvoicesDto, branchId: string) {
    const { patientId, overdueAfter, limit = 50 } = query;
    const overdueDate = clinicInstants(overdueAfter).gte ?? new Date();
    if (Number.isNaN(overdueDate.getTime())) {
      throw new BadRequestException('overdueAfter must be a valid date');
    }
    const cutoff = clinicDayStart(clinicDay(overdueDate));

    const where: any = {
      branchId,
      ...(patientId && { patientId }),
      balance: { gt: 0 },
      status: { not: VOID },
    };

    const invoices = await this.prisma.newInvoice.findMany({
      where,
      include: {
        patient: { select: { id: true, name: true, phone: true } },
        payments: { select: { id: true, amount: true, mode: true, reconStatus: true } },
      },
      orderBy: { createdAt: 'asc' },
      take: limit,
    });

    const result = invoices.map(inv => ({
      ...inv,
      paidAmount: inv.received ?? 0,
      outstandingAmount: Math.max((inv.total ?? 0) - (inv.received ?? 0), 0),
      isOverdue: inv.dueDate !== null && inv.dueDate < cutoff,
    }));

    return {
      invoices: result,
      totalOutstanding: result.reduce((sum, i) => sum + i.outstandingAmount, 0),
      overdueCount: result.filter((i) => i.isOverdue).length,
    };
  }

  // Private helper methods
  /**
   * @cc [owner:nareshshah139,label:product] invoice-line-service-in-branch
   * Every line MUST reference a Service created here in the caller's branch; a caller-supplied
   * serviceId MUST be ignored, so no invoice line can name another branch's service.
   */
  private async buildInvoiceItems(items: any[], branchId: string) {
    const invoiceItemsData = [] as Array<{ 
      serviceId: string; 
      name: string;
      description?: string;
      qty: number; 
      unitPrice: number; 
      discount: number;
      gstRate: number; 
      total: number;
    }>;
    
    for (const it of items) {
      const qty: number = (it.qty ?? it.quantity ?? 1) as number;
      const unitPrice: number = Number(it.unitPrice ?? 0);
      const itemDiscount: number = Number(it.discount ?? 0);
      const gstRate: number = Number(it.gstRate ?? 0);
      const name: string = (it.name || it.description || 'Service') as string;
      const description: string = it.description || it.name || '';
      
      let serviceId: string;
      try {
        const createdService = await this.prisma.service.create({
          data: {
            name,
            type: 'Consult',
            taxable: gstRate > 0,
            gstRate: gstRate,
            priceMrp: unitPrice,
            priceNet: unitPrice,
            branchId,
          },
        });
        serviceId = createdService.id;
      } catch (serviceError) {
        throw new BadRequestException(`Failed to create service: ${serviceError.message}`);
      }
      
      // Calculate item total with discount
      const baseTotal = qty * unitPrice;
      const itemDiscountAmount = (itemDiscount / 100) * baseTotal;
      const itemTotal = baseTotal - itemDiscountAmount;
      
      invoiceItemsData.push({
        serviceId,
        name,
        description,
        qty,
        unitPrice,
        discount: itemDiscount,
        gstRate,
        total: itemTotal,
      });
    }

    return invoiceItemsData;
  }

  /**
   * @cc [owner:nareshshah139,label:calculation] invoice-total-arithmetic
   * An invoice total MUST equal the line amounts after line discount percent, less the overall
   * discount percent, plus GST per line on the line-discounted amount (before the overall discount).
   * A line with a gstRate of 0 or no gstRate MUST add no tax here; note that the HTTP DTOs default
   * an omitted gstRate to 18 before it reaches this method. The total MUST be rounded to whole paise.
   */
  private calculateInvoiceTotals(items: any[], discount: number = 0) {
    const subtotal = items.reduce((sum, item) => {
      const itemTotal = (item.qty ?? item.quantity) * item.unitPrice;
      const itemDiscount = (item.discount || 0) * itemTotal / 100;
      return sum + itemTotal - itemDiscount;
    }, 0);

    const discountAmount = (discount / 100) * subtotal;
    const discountedSubtotal = subtotal - discountAmount;

    const gstAmount = items.reduce((sum, item) => {
      const itemTotal = (item.qty ?? item.quantity) * item.unitPrice;
      const itemDiscount = (item.discount || 0) * itemTotal / 100;
      const discountedItemTotal = itemTotal - itemDiscount;
      const gstRate = Number(item.gstRate ?? 0);
      return sum + (discountedItemTotal * gstRate / 100);
    }, 0);

    const totalAmount = rupees(paise(discountedSubtotal + gstAmount));

    return { subtotal, discount: discountAmount, gstAmount, totalAmount };
  }

  private async generateInvoiceNumber(branchId: string): Promise<string> {
    const { sequence, periodKey } = await this.invoiceNumbers.reserve({ type: 'BILLING', branchId });
    return `INV-${periodKey}-${String(sequence).padStart(3, '0')}`;
  }

  private groupPaymentsByPeriod(payments: any[], groupBy: string) {
    const groups: Record<string, any> = {};

    payments.forEach(payment => {
      const day = clinicDay(payment.receivedAt);
      const key =
        groupBy === 'week' ? addDays(day, -new Date(`${day}T00:00:00Z`).getUTCDay())
        : groupBy === 'month' ? day.slice(0, 7)
        : groupBy === 'year' ? day.slice(0, 4)
        : day;

      if (!groups[key]) {
        groups[key] = {
          period: key,
          revenue: 0,
          transactions: 0,
          averageValue: 0,
        };
      }

      groups[key].revenue += payment.amount;
      groups[key].transactions += 1;
    });

    // Calculate averages
    Object.values(groups).forEach((group: any) => {
      group.averageValue = group.transactions > 0 ? group.revenue / group.transactions : 0;
    });

    return Object.values(groups).sort((a: any, b: any) => a.period.localeCompare(b.period));
  }

  // Helper to generate invoice number for a specific date (used for sample/backdated invoices)
  private async generateInvoiceNumberForDate(branchId: string, forDate: Date): Promise<string> {
    const { sequence, periodKey } = await this.invoiceNumbers.reserve({ type: 'BILLING', branchId, date: forDate });
    return `INV-${periodKey}-${String(sequence).padStart(3, '0')}`;
  }

  // Generate sample invoices for existing patients with dermatology offers/packages
  /**
   * @cc [owner:nareshshah139,label:calculation;concurrency] sample-payment-credit
   * A sample payment MUST be stored COMPLETED only together with the credit to its invoice's
   * received and balance, in one transaction, so a failed credit leaves no payment the bill never received.
   */
  async generateSampleInvoices(
    options: { maxPatients?: number; perPatient?: number } = {},
    branchId: string,
  ) {
    const maxPatients = Math.max(1, Math.min(options.maxPatients ?? 5, 50));
    const perPatient = Math.max(1, Math.min(options.perPatient ?? 2, 5));

    // Fetch patients from this branch
    const patients = await this.prisma.patient.findMany({
      where: { branchId },
      take: maxPatients,
      orderBy: { createdAt: 'desc' },
    });

    if (patients.length === 0) {
      throw new NotFoundException('No patients found to generate invoices for');
    }

    // Dermatology offers / packages
    const offers: Array<{ name: string; type: string; unitPrice: number; gstRate: number }> = [
      { name: 'Dermatology Consultation', type: 'Consult', unitPrice: 500, gstRate: 0 },
      { name: 'Acne Treatment Package (4 sessions)', type: 'Package', unitPrice: 8000, gstRate: 18 },
      { name: 'Chemical Peel', type: 'Procedure', unitPrice: 2500, gstRate: 18 },
      { name: 'Laser Hair Removal - Underarms (1 session)', type: 'Aesthetic', unitPrice: 1500, gstRate: 18 },
      { name: 'PRP Therapy - Scalp', type: 'Procedure', unitPrice: 6000, gstRate: 18 },
      { name: 'Skin Glow Facial', type: 'Aesthetic', unitPrice: 2000, gstRate: 18 },
      { name: 'Wart Removal', type: 'Procedure', unitPrice: 3000, gstRate: 18 },
    ];

    // Ensure a Service exists per offer for this branch, reuse if present
    const serviceCache = new Map<string, string>();
    for (const offer of offers) {
      const existing = await this.prisma.service.findFirst({ where: { branchId, name: offer.name } });
      if (existing) {
        serviceCache.set(offer.name, existing.id);
      } else {
        const created = await this.prisma.service.create({
          data: {
            name: offer.name,
            type: offer.type,
            taxable: offer.gstRate > 0,
            gstRate: offer.gstRate,
            priceMrp: offer.unitPrice,
            priceNet: offer.unitPrice,
            branchId,
          },
        });
        serviceCache.set(offer.name, created.id);
      }
    }

    const createdInvoices: any[] = [];

    // Helper to pick random int in range
    const randInt = (min: number, max: number) => Math.floor(Math.random() * (max - min + 1)) + min;

    for (const patient of patients) {
      const toCreate = randInt(1, perPatient);
      for (let i = 0; i < toCreate; i++) {
        // Random past date within last 120 days
        const daysAgo = randInt(5, 120);
        const createdAt = new Date(Date.now() - daysAgo * 24 * 60 * 60 * 1000);
        createdAt.setHours(randInt(9, 19), randInt(0, 59), randInt(0, 59), randInt(0, 999));

        // Select 1-2 random offers
        const itemsSample = Array.from({ length: randInt(1, 2) }).map(() => offers[randInt(0, offers.length - 1)]);
        const itemsForTotals = itemsSample.map((it) => ({ quantity: 1, unitPrice: it.unitPrice, gstRate: it.gstRate, discount: 0 }));
        const { totalAmount } = this.calculateInvoiceTotals(itemsForTotals);

        const invoiceNo = await this.generateInvoiceNumberForDate(branchId, createdAt);

        const invoiceItemsData = itemsSample.map((it) => ({
          serviceId: serviceCache.get(it.name)!,
          name: it.name,
          description: it.name,
          qty: 1,
          unitPrice: it.unitPrice,
          discount: 0,
          gstRate: it.gstRate,
          total: it.unitPrice,
        }));

        const invoice = await this.prisma.newInvoice.create({
          data: {
            patientId: patient.id,
            branchId,
            total: totalAmount,
            received: 0,
            balance: totalAmount,
            invoiceNo,
            createdAt,
            items: { create: invoiceItemsData },
          },
          include: {
            patient: { select: { id: true, name: true, phone: true } },
            items: true,
            payments: true,
          },
        });

        // Randomly add payment: 50% full, 30% partial, 20% none
        const paymentRoll = Math.random();
        if (paymentRoll < 0.5) {
          // Full payment
          const paymentDate = new Date(createdAt.getTime() + randInt(1, 7) * 24 * 60 * 60 * 1000);
          await this.prisma.$transaction([
            this.prisma.newPayment.create({
              data: {
                invoiceId: invoice.id,
                amount: invoice.total,
                mode: PaymentMode.CASH,
                reference: 'SAMPLE',
                createdAt: paymentDate,
                receivedAt: paymentDate,
                reconStatus: 'COMPLETED',
              },
            }),
            this.prisma.newInvoice.update({
              where: { id: invoice.id },
              data: { received: invoice.total, balance: 0, status: InvoiceStatus.PAID },
            }),
          ]);
        } else if (paymentRoll < 0.8) {
          // Partial payment 30-70%
          const part = Math.round(invoice.total * (randInt(30, 70) / 100));
          const balance = Math.max(invoice.total - part, 0);
          const paymentDate = new Date(createdAt.getTime() + randInt(1, 10) * 24 * 60 * 60 * 1000);
          await this.prisma.$transaction([
            this.prisma.newPayment.create({
              data: {
                invoiceId: invoice.id,
                amount: part,
                mode: PaymentMode.UPI,
                reference: 'SAMPLE',
                createdAt: paymentDate,
                receivedAt: paymentDate,
                reconStatus: 'COMPLETED',
              },
            }),
            this.prisma.newInvoice.update({
              where: { id: invoice.id },
              data: { received: part, balance, status: receivedStatus(balance) },
            }),
          ]);
        }

        createdInvoices.push(invoice);
      }
    }

    // Return a summary and created count
    return {
      createdCount: createdInvoices.length,
      patientsProcessed: patients.length,
      invoices: createdInvoices,
    };
  }
}
