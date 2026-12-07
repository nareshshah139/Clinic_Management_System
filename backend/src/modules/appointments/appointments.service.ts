import { displayCalendarDate } from '../../common/date-display';
import {
  Injectable,
  BadRequestException,
  NotFoundException,
  ConflictException,
  Logger,
  Optional,
} from '@nestjs/common';
import { PrismaService } from '../../shared/database/prisma.service';
import { decryptToken } from '../../shared/crypto/token-cipher';
import {
  CreateAppointmentDto,
  RescheduleAppointmentDto,
} from './dto/create-appointment.dto';
import {
  UpdateAppointmentDto,
  BulkUpdateAppointmentsDto,
} from './dto/update-appointment.dto';
import {
  QueryAppointmentsDto,
  AvailableSlotsDto,
} from './dto/query-appointment.dto';
import { SchedulingUtils, SchedulingConflict } from './utils/scheduling.utils';
import {
  AppointmentCalendar,
  CALENDAR_STATUSES,
  calendarOf,
  isMovable,
  statusEnteringCalendar,
} from './appointment-calendar';
import { AppointmentStatus, Prisma, VisitType, UserRole } from '@prisma/client';
import { NotificationsService } from '../notifications/notifications.service';
import { WhatsAppTemplatesService } from '../whatsapp-templates/whatsapp-templates.service';
import { GoogleCalendarService } from '../google-calendar/google-calendar.service';
import { clinicBillAccess } from '../billing/billing-access';
import { feeAmounts } from '../billing/clinic-fees.service';
import {
  appointmentStart,
  billTypeOf,
  billingSummary,
  hadEarlierVisit,
  invoicesByAppointment,
} from './appointment-billing';
import {
  BlockedInterval,
  MinuteInterval,
  istClock,
  istDayEnd,
  istDayStart,
  overlaps,
  slotLimit,
  slotToMinutes,
  timeOffOverlappingSlot,
} from '../doctor-availability/availability';
import {
  loadDayAvailability,
  loadTimeOff,
} from '../doctor-availability/availability.queries';

type BookedAppointment = Prisma.AppointmentGetPayload<{
  include: {
    patient: { select: { id: true; name: true; phone: true; email: true } };
    doctor: { select: { id: true; firstName: true; lastName: true; email: true } };
  };
}>;

type WhatsAppTemplateComponent = {
  type: 'body';
  parameters: { type: 'text'; text: string }[];
};

const VISIT_STATUSES: AppointmentStatus[] = [AppointmentStatus.IN_PROGRESS, AppointmentStatus.COMPLETED];
const CHECK_IN_FROM: AppointmentStatus[] = [AppointmentStatus.SCHEDULED, AppointmentStatus.CONFIRMED, AppointmentStatus.NO_SHOW];

/**
 * @cc [owner:nareshshah139,label:product] visit-owns-appointment-status
 * Only the visit writes IN_PROGRESS (start) and COMPLETED (complete). A status edit MUST NOT set either,
 * MUST NOT change an appointment in either, and MUST check in only a scheduled, confirmed or missed appointment.
 * Model: verification/state-machines/appointment-visit and patient-journey.
 */
function assertStatusEdit(from: AppointmentStatus, to: AppointmentStatus) {
  if (from === to) return;
  if (VISIT_STATUSES.includes(from)) {
    throw new BadRequestException(`This appointment is ${from} and its status follows the visit. Change it from the visit.`);
  }
  if (VISIT_STATUSES.includes(to)) {
    throw new BadRequestException('Start the visit to mark the patient in progress, and complete the visit to mark the appointment completed.');
  }
  if (to === AppointmentStatus.CHECKED_IN && !CHECK_IN_FROM.includes(from)) {
    throw new BadRequestException(`Cannot check in an appointment that is ${from}`);
  }
}

/**
 * @cc [owner:nareshshah139,label:product] appointment-active-visit-link
 * Appointment detail and schedule reads MUST expose only undeleted visit links.
 * A deleted encounter MUST NOT produce a Continue Visit target.
 */
@Injectable()
export class AppointmentsService {
  private readonly logger = new Logger(AppointmentsService.name);

  constructor(
    private prisma: PrismaService,
    @Optional()
    private notifications?: NotificationsService,
    @Optional()
    private whatsappTemplates?: WhatsAppTemplatesService,
    @Optional()
    private googleCalendar?: GoogleCalendarService,
  ) {}

  async create(
    createAppointmentDto: CreateAppointmentDto,
    branchId: string,
    callerUserId?: string,
  ) {
    const { patientId, doctorId, roomId, date, slot } = createAppointmentDto;

    // Validate inputs
    this.validateAppointmentInputs(createAppointmentDto);

    // Validate patient exists and belongs to branch
    const patient = await this.prisma.patient.findFirst({
      where: { id: patientId, branchId },
    });
    if (!patient) {
      throw new NotFoundException('Patient not found in this branch');
    }

    // Validate doctor exists and belongs to branch
    const doctor = await this.prisma.user.findFirst({
      where: { id: doctorId, branchId, role: UserRole.DOCTOR },
      select: { id: true, firstName: true, lastName: true, metadata: true },
    });
    if (!doctor) {
      throw new NotFoundException('Doctor not found in this branch');
    }

    await this.assertNoTimeOff(doctorId, date, slot, branchId);

    const appointment = await this.withTokenRetry(() =>
      this.prisma.$transaction((tx) => this.bookInTransaction(tx, createAppointmentDto, branchId)),
    );
    await this.notifyBooked(appointment, branchId, callerUserId);
    return appointment;
  }

  /**
   * Callers validate the doctor and time off first. A taken slot throws ConflictException and leaves
   * the transaction usable, so a caller can try the next slot.
   */
  async bookInTransaction(
    tx: Prisma.TransactionClient,
    dto: CreateAppointmentDto & { reviewOfVisitId?: string; reviewRequestedFor?: string; reviewRequestedProcedure?: string | null },
    branchId: string,
  ) {
    const { patientId, doctorId, roomId, date, slot, visitType, notes, source, reviewOfVisitId, reviewRequestedFor, reviewRequestedProcedure, calendar = 'SCHEDULED', allowOverbook = false } = dto;
    const [patient] = await tx.$queryRaw<{ id: string }[]>`
      SELECT id FROM patients
      WHERE id = ${patientId} AND "branchId" = ${branchId} AND NOT "isArchived"
      FOR SHARE
    `;
    if (!patient) throw new NotFoundException('Patient not found in this branch');
    await this.assertRoomInBranch(tx, roomId, branchId);
    await this.lockSchedule(tx, branchId, doctorId, roomId ?? null, date);
    await this.assertSlotBookable(tx, 'Scheduling conflict detected', doctorId, roomId ?? null, date, slot, branchId, { allowOverbook, calendar });
    const tokenNumber = await this.nextDoctorToken(tx, branchId, doctorId, date);

    return tx.appointment.create({
      data: {
        patientId,
        doctorId,
        roomId,
        date: new Date(date),
        slot,
        visitType: visitType || VisitType.OPD,
        notes,
        source,
        reviewOfVisitId,
        reviewRequestedFor: reviewRequestedFor ? new Date(reviewRequestedFor) : undefined,
        reviewRequestedProcedure,
        branchId,
        tokenNumber,
        status: statusEnteringCalendar(calendar),
      },
      include: {
        patient: {
          select: { id: true, name: true, phone: true, email: true },
        },
        doctor: {
          select: { id: true, firstName: true, lastName: true, email: true },
        },
        room: {
          select: { id: true, name: true, type: true },
        },
      },
    });
  }

  private async assertRoomInBranch(
    db: Pick<Prisma.TransactionClient, 'room'>,
    roomId: string | null | undefined,
    branchId: string,
    { allowInactive = false }: { allowInactive?: boolean } = {},
  ) {
    if (!roomId) return;
    const room = await db.room.findFirst({ where: { id: roomId, branchId, ...(allowInactive ? {} : { isActive: true }) }, select: { id: true } });
    if (!room) throw new NotFoundException('Room not found or inactive');
  }

  async notifyBooked(appointment: BookedAppointment, branchId: string, callerUserId?: string) {
    const { doctorId, slot } = appointment;
    const date = appointment.date.toISOString().slice(0, 10);
    // Fire-and-forget notifications (if configured and doctor has enabled)
    if (this.notifications) {
      // Check if the doctor has enabled auto WhatsApp confirmations
      const doctorSettings = await this.prisma.user.findUnique({
        where: { id: doctorId },
        select: { metadata: true, role: true },
      });
      const branch = await this.prisma.branch.findUnique({
        where: { id: branchId },
        select: { name: true, phone: true },
      });
      let allowWhatsApp = false;
      let useTemplate = false;
      let templateName: string | undefined;
      let templateLanguage: string | undefined;
      let waOverrideToken: string | undefined;
      let waOverridePhoneId: string | undefined;
      const meta = this.parseMetadataRecord(doctorSettings?.metadata);
      allowWhatsApp = !!meta?.whatsappAutoConfirmAppointments;
      useTemplate = !!meta?.whatsappUseTemplate;
      templateName =
        typeof meta?.whatsappTemplateName === 'string'
          ? meta.whatsappTemplateName
          : undefined;
      templateLanguage =
        typeof meta?.whatsappTemplateLanguage === 'string'
          ? meta.whatsappTemplateLanguage
          : undefined;
      // Optional per-doctor credential overrides
      if (typeof meta?.whatsappAccessToken === 'string') {
        try {
          waOverrideToken = decryptToken(meta.whatsappAccessToken);
        } catch (error) {
          allowWhatsApp = false;
          this.logger.warn(`Doctor ${doctorId} WhatsApp token is unreadable, skipping WhatsApp confirmation: ${error instanceof Error ? error.message : String(error)}`);
        }
      }
      waOverridePhoneId =
        typeof meta?.whatsappPhoneNumberId === 'string'
          ? meta.whatsappPhoneNumberId
          : undefined;

      const doctorName =
        `${appointment.doctor.firstName ?? ''} ${appointment.doctor.lastName ?? ''}`.trim();
      const humanDate = displayCalendarDate(date);
      const humanTime = slot;
      const summary = this.buildAppointmentSummary({
        doctorName,
        date: humanDate,
        time: humanTime,
        tokenNumber: appointment.tokenNumber ?? undefined,
      });
      // Email
      if (appointment.patient?.email) {
        this.notifications
          .sendEmail({
            to: appointment.patient.email,
            subject: 'Appointment Confirmation',
            text: summary,
            html: `<p>${summary}</p>`,
          })
          .catch(() => void 0);
      }
      // WhatsApp (only if doctor opted in)
      if (allowWhatsApp && appointment.patient?.phone) {
        // Format phone number as E.164 for WhatsApp (add + prefix if not present)
        const e164 = appointment.patient.phone.startsWith('+')
          ? appointment.patient.phone
          : `+${appointment.patient.phone}`;
        const touchpoint = 'appointment_confirmation';
        const template =
          useTemplate && this.whatsappTemplates
            ? await this.whatsappTemplates.resolveActiveTemplate({
                branchId,
                touchpoint,
                language: templateLanguage,
                ownerId: doctorId,
                name: templateName,
              })
            : null;
        const templateComponents =
          template && template.variables
            ? this.buildAppointmentTemplateComponents(template.variables, {
                patientName: appointment.patient?.name ?? '',
                patientPhone: appointment.patient?.phone ?? undefined,
                doctorName,
                appointmentDate: humanDate,
                appointmentTime: humanTime,
                visitType: appointment.visitType,
                tokenNumber: appointment.tokenNumber ?? undefined,
                clinicName: branch?.name || process.env.CLINIC_NAME || '',
                whatsappHelpNumber:
                  branch?.phone || process.env.WHATSAPP_HELP_NUMBER || '',
              })
            : undefined;
        const whatsappPayload =
          template && template.name
            ? {
                template: {
                  name: template.name,
                  language: template.language || templateLanguage || 'en',
                  components: templateComponents,
                },
              }
            : { text: template?.contentText || summary };

        this.notifications
          .sendWhatsApp({
            toPhoneE164: e164,
            overrideToken: waOverrideToken,
            overridePhoneId: waOverridePhoneId,
            ...whatsappPayload,
          })
          .catch(() => void 0);
      }
    }

    // Google Calendar sync (fire-and-forget; non-blocking)
    void this.googleCalendar
      ?.syncAppointmentEvent(appointment.id, callerUserId)
      .catch(() => void 0);
  }

  async firstFreeRoom(
    tx: Prisma.TransactionClient,
    appointment: { id: string; doctorId: string; date: Date; slot: string; status: AppointmentStatus },
    roomIds: readonly string[],
    branchId: string,
  ): Promise<string | undefined> {
    const calendar = calendarOf(appointment.status);
    if (!calendar) return undefined;
    const date = appointment.date.toISOString().slice(0, 10);
    for (const roomId of roomIds) {
      await this.assertRoomInBranch(tx, roomId, branchId);
      await this.lockSchedule(tx, branchId, appointment.doctorId, roomId, date);
      try {
        await this.assertSlotBookable(tx, 'Scheduling conflict detected', appointment.doctorId, roomId, date, appointment.slot, branchId, {
          calendar,
          excludeAppointmentId: appointment.id,
          roomOnly: true,
        });
        return roomId;
      } catch (error) {
        if (!(error instanceof ConflictException)) throw error;
      }
    }
    return undefined;
  }

  notifyUpdated(id: string, callerUserId?: string) {
    void this.googleCalendar
      ?.syncAppointmentEvent(id, callerUserId)
      .catch(() => void 0);
  }

  notifyCancelled(id: string, callerUserId?: string) {
    void this.googleCalendar
      ?.deleteAppointmentEvent(id, callerUserId)
      .catch(() => void 0);
  }

  async findAll(query: QueryAppointmentsDto, branchId: string) {
    const {
      doctorId,
      patientId,
      roomId,
      date,
      startDate,
      endDate,
      status,
      visitType,
      search,
      page = 1,
      limit = 20,
      sortBy = 'date',
      sortOrder = 'desc',
    } = query;

    const skip = (page - 1) * limit;

    const where: any = {
      branchId,
    };

    // Apply filters
    if (doctorId) where.doctorId = doctorId;
    if (patientId) where.patientId = patientId;
    if (roomId) where.roomId = roomId;
    if (status) where.status = status;
    if (visitType) where.visitType = visitType;

    // Date filters
    if (date) {
      const targetDate = new Date(date);
      const startOfDay = new Date(targetDate.setHours(0, 0, 0, 0));
      const endOfDay = new Date(targetDate.setHours(23, 59, 59, 999));
      where.date = {
        gte: startOfDay,
        lte: endOfDay,
      };
    } else if (startDate || endDate) {
      where.date = {};
      if (startDate) where.date.gte = new Date(startDate);
      if (endDate) where.date.lte = new Date(endDate);
    }

    // Search filter
    if (search) {
      where.OR = [
        {
          patient: {
            name: {
              contains: search,
              mode: 'insensitive',
            },
          },
        },
        {
          patient: {
            phone: {
              contains: search,
            },
          },
        },
        {
          notes: {
            contains: search,
            mode: 'insensitive',
          },
        },
      ];
    }

    const [appointments, total] = await Promise.all([
      this.prisma.appointment.findMany({
        where,
        include: {
          patient: {
            select: { id: true, name: true, phone: true, gender: true },
          },
          doctor: {
            select: { id: true, firstName: true, lastName: true },
          },
          room: {
            select: { id: true, name: true, type: true },
          },
        },
        skip,
        take: limit,
        orderBy: {
          [sortBy]: sortOrder,
        },
      }),
      this.prisma.appointment.count({ where }),
    ]);

    return {
      appointments,
      pagination: {
        total,
        page,
        limit,
        pages: Math.ceil(total / limit),
      },
    };
  }

  async findOne(id: string, branchId: string) {
    const appointment = await this.prisma.appointment.findFirst({
      where: { id, branchId },
      include: {
        patient: {
          select: {
            id: true,
            patientCode: true,
            name: true,
            phone: true,
            email: true,
            gender: true,
            dob: true,
            age: true,
            address: true,
          },
        },
        doctor: {
          select: { id: true, firstName: true, lastName: true, email: true },
        },
        room: {
          select: { id: true, name: true, type: true, capacity: true },
        },
        visit: {
          where: { deletedAt: null },
          select: { id: true, status: true },
        },
      },
    });

    if (!appointment) {
      throw new NotFoundException('Appointment not found');
    }

    return appointment;
  }

  /**
   * @cc [owner:nareshshah139,label:reliability] appointment-edit-conflicts
   * A status change into another calendar, a reactivation, or a room change MUST check doctor and room
   * conflicts in the target calendar under schedule locks.
   * Concurrent changes to the appointment MUST fail rather than apply to stale scheduling details.
   */
  async update(
    id: string,
    updateAppointmentDto: UpdateAppointmentDto,
    branchId: string,
    callerUserId?: string,
  ) {
    const { allowOverbook = false, ...changes } = updateAppointmentDto;
    const appointment = await this.findOne(id, branchId);

    const keptRoomId = changes.roomId === undefined ? appointment.roomId : changes.roomId;
    const roomChanged = changes.roomId !== undefined && changes.roomId !== appointment.roomId;
    const staysBooked = (changes.roomId !== undefined || changes.status !== undefined) && isMovable(changes.status ?? appointment.status);
    if (roomChanged || staysBooked) {
      await this.assertRoomInBranch(this.prisma, keptRoomId, branchId, { allowInactive: keptRoomId === appointment.roomId });
    }

    const include = {
      patient: { select: { id: true, name: true, phone: true } },
      doctor: { select: { id: true, firstName: true, lastName: true } },
      room: { select: { id: true, name: true, type: true } },
    } as const;
    const affectsSchedule = changes.roomId !== undefined || changes.status !== undefined;
    const updatedAppointment = affectsSchedule
      ? await this.prisma.$transaction(async (tx) => {
          const date = appointment.date.toISOString().slice(0, 10);
          const roomId = changes.roomId === undefined ? appointment.roomId : changes.roomId;
          await this.lockSchedule(tx, branchId, appointment.doctorId, roomId, date);
          const current = await tx.appointment.findFirst({ where: { id, branchId } });
          if (!current || current.doctorId !== appointment.doctorId ||
              current.date.getTime() !== appointment.date.getTime() || current.slot !== appointment.slot ||
              current.roomId !== appointment.roomId || current.status !== appointment.status) {
            throw new ConflictException('Appointment changed; refresh and try again');
          }
          if (changes.status !== undefined) assertStatusEdit(current.status, changes.status);
          const target = calendarOf(changes.status ?? current.status);
          if (target) {
            const leavesCalendar = target !== calendarOf(current.status);
            if (leavesCalendar || roomId !== current.roomId) {
              // A room change within a calendar leaves the doctor's load unchanged, so only the new room is checked.
              await this.assertSlotBookable(tx, 'Scheduling conflict detected', current.doctorId, roomId, date, current.slot, branchId, {
                excludeAppointmentId: id,
                calendar: target,
                allowOverbook,
                roomOnly: !leavesCalendar,
              });
            }
          }
          const changed = await tx.appointment.updateMany({
            where: { id, branchId, doctorId: current.doctorId, date: current.date, slot: current.slot, roomId: current.roomId, status: current.status },
            data: changes,
          });
          if (changed.count !== 1) throw new ConflictException('Appointment changed; refresh and try again');
          return tx.appointment.findUniqueOrThrow({ where: { id }, include });
        }).catch(rejectSecondPendingReview)
      : await this.prisma.appointment.update({ where: { id }, data: changes, include });

    void this.googleCalendar
      ?.syncAppointmentEvent(updatedAppointment.id, callerUserId)
      .catch(() => void 0);

    return updatedAppointment;
  }

  async reschedule(
    id: string,
    rescheduleDto: RescheduleAppointmentDto,
    branchId: string,
    callerUserId?: string,
  ) {
    if (!SchedulingUtils.isValidTimeSlot(rescheduleDto.slot)) {
      throw new BadRequestException('Invalid time slot format. Use HH:MM-HH:MM');
    }
    const appointment = await this.findOne(id, branchId);

    // Check if appointment can be rescheduled
    const canReschedule = SchedulingUtils.canRescheduleAppointment(
      appointment.date,
      appointment.status,
    );

    if (!canReschedule.canReschedule) {
      throw new BadRequestException(canReschedule.reason);
    }

    await this.assertNoTimeOff(
      appointment.doctorId,
      rescheduleDto.date,
      rescheduleDto.slot,
      branchId,
    );

    const calendar = rescheduleDto.calendar ?? 'SCHEDULED';
    const newRoomId = rescheduleDto.roomId ?? appointment.roomId ?? null;
    const include = {
      patient: { select: { id: true, name: true, phone: true } },
      doctor: { select: { id: true, firstName: true, lastName: true } },
      room: { select: { id: true, name: true, type: true } },
    } as const;
    const rescheduledAppointment = await this.withTokenRetry(() => this.prisma.$transaction(async (tx) => {
      await this.lockSchedule(tx, branchId, appointment.doctorId, newRoomId, rescheduleDto.date);
      const current = await tx.appointment.findFirst({ where: { id, branchId } });
      if (!current) throw new NotFoundException('Appointment not found');
      const targetRoomId = rescheduleDto.roomId ?? current.roomId;
      await this.assertRoomInBranch(tx, targetRoomId, branchId, { allowInactive: targetRoomId === current.roomId });
      const sameDay = current.date.toISOString().slice(0, 10) === rescheduleDto.date.slice(0, 10);
      const alreadyThere = calendarOf(current.status) === calendar && sameDay && current.slot === rescheduleDto.slot &&
        (rescheduleDto.roomId === undefined || rescheduleDto.roomId === current.roomId);
      if (alreadyThere) return tx.appointment.findUniqueOrThrow({ where: { id }, include });
      if (!isMovable(current.status)) {
        throw new BadRequestException(`Cannot move an appointment that is ${current.status}`);
      }
      const timeChanged = !sameDay || current.slot !== rescheduleDto.slot;
      if (timeChanged && this.slotHasStarted(rescheduleDto.date, rescheduleDto.slot)) {
        throw new BadRequestException('Cannot move an appointment to a time that has already started');
      }
      await this.assertSlotBookable(tx, 'Scheduling conflict detected for new time slot', current.doctorId, newRoomId, rescheduleDto.date, rescheduleDto.slot, branchId, {
        allowOverbook: rescheduleDto.allowOverbook ?? false,
        excludeAppointmentId: id,
        calendar,
      });
      const moved = await tx.appointment.updateMany({
        where: { id, branchId, status: current.status, date: current.date, slot: current.slot },
        data: {
          ...(sameDay ? {} : { tokenNumber: await this.nextDoctorToken(tx, branchId, current.doctorId, rescheduleDto.date) }),
          date: new Date(rescheduleDto.date),
          slot: rescheduleDto.slot,
          roomId: newRoomId ?? undefined,
          notes: rescheduleDto.notes || current.notes,
          status: statusEnteringCalendar(calendar),
        },
      });
      if (moved.count !== 1) throw new ConflictException('Appointment changed; refresh and try again');
      return tx.appointment.findUniqueOrThrow({ where: { id }, include });
    })).catch(rejectSecondPendingReview);

    // Update linked Google Calendar event (non-blocking)
    void this.googleCalendar
      ?.syncAppointmentEvent(rescheduledAppointment.id, callerUserId)
      .catch(() => void 0);

    return rescheduledAppointment;
  }

  async bulkUpdate(bulkUpdateDto: BulkUpdateAppointmentsDto, branchId: string) {
    const { appointmentIds, ...updateData } = bulkUpdateDto;
    const target = updateData.status ? calendarOf(updateData.status) : null;

    return this.prisma.$transaction(async (tx) => {
      const appointments = await tx.appointment.findMany({
        where: { id: { in: appointmentIds }, branchId },
      });
      if (appointments.length !== appointmentIds.length) {
        throw new NotFoundException('One or more appointments not found');
      }
      if (updateData.status) {
        for (const appointment of appointments) assertStatusEdit(appointment.status, updateData.status);
      }
      if (target && appointments.some(({ status }) => calendarOf(status) !== target)) {
        throw new BadRequestException('Moving appointments into a calendar needs a capacity check; change them one at a time');
      }
      const result = await tx.appointment.updateMany({
        where: { branchId, OR: appointments.map(({ id, status }) => ({ id, status })) },
        data: updateData,
      });
      if (result.count !== appointments.length) {
        throw new ConflictException('Appointments changed; refresh and try again');
      }
      return { updated: result.count, appointmentIds };
    });
  }

  async remove(id: string, branchId: string, callerUserId?: string) {
    const cancelled = await this.prisma.appointment.updateMany({
      where: {
        id,
        branchId,
        status: { notIn: [AppointmentStatus.COMPLETED, AppointmentStatus.IN_PROGRESS, AppointmentStatus.CANCELLED] },
      },
      data: { status: AppointmentStatus.CANCELLED },
    });

    if (cancelled.count !== 1) {
      const appointment = await this.findOne(id, branchId);
      if (appointment.status === AppointmentStatus.COMPLETED) {
        throw new BadRequestException('Cannot cancel completed appointment');
      }
      if (appointment.status === AppointmentStatus.IN_PROGRESS) {
        throw new BadRequestException('Cannot cancel appointment in progress');
      }
      if (appointment.status === AppointmentStatus.CANCELLED) {
        return { message: 'Appointment is already cancelled' };
      }
      throw new ConflictException('Appointment changed; refresh and try again');
    }

    this.notifyCancelled(id, callerUserId);
    return { message: 'Appointment cancelled successfully' };
  }

  async getAvailableSlots(query: AvailableSlotsDto, branchId: string) {
    const {
      doctorId,
      roomId,
      date,
      durationMinutes = 30,
      startHour,
      endHour,
      calendar = 'SCHEDULED',
    } = query;

    // Validate doctor exists and belongs to branch
    const doctor = await this.prisma.user.findFirst({
      where: { id: doctorId, branchId, role: UserRole.DOCTOR },
    });
    if (!doctor) {
      throw new NotFoundException('Doctor not found in this branch');
    }

    // Get all booked slots for the doctor on the given date
    const bookedAppointments = await this.prisma.appointment.findMany({
      where: {
        doctorId,
        date: {
          gte: new Date(`${date}T00:00:00.000Z`),
          lte: new Date(`${date}T23:59:59.999Z`),
        },
        status: { in: [...CALENDAR_STATUSES[calendar]] },
        branchId,
      },
      select: {
        slot: true,
        status: true,
      },
    });

    // Normalize and guard against any malformed/empty slot values
    const bookedSlots = bookedAppointments
      .map((apt) => apt.slot)
      .filter(
        (s) =>
          typeof s === 'string' && SchedulingUtils.slotMinutes(s) !== null,
      );

    // If room is specified, also check room availability
    if (roomId) {
      const roomAppointments = await this.prisma.appointment.findMany({
        where: {
          roomId,
          date: {
            gte: new Date(`${date}T00:00:00.000Z`),
            lte: new Date(`${date}T23:59:59.999Z`),
          },
          status: { in: [...CALENDAR_STATUSES[calendar]] },
          branchId,
        },
        select: {
          slot: true,
        },
      });

      const roomBookedSlots = roomAppointments
        .map((apt) => apt.slot)
        .filter(
          (s) =>
            typeof s === 'string' && SchedulingUtils.slotMinutes(s) !== null,
        );
      bookedSlots.push(...roomBookedSlots);
    }

    const day = await loadDayAvailability(this.prisma, branchId, doctor, date);
    const hasOverride =
      Number.isInteger(startHour) || Number.isInteger(endHour);
    const workingIntervals = hasOverride
      ? [this.overrideInterval(day.working, startHour, endHour)]
      : day.working;

    const allSlots = workingIntervals.flatMap((interval) =>
      SchedulingUtils.generateSlotsBetween(
        interval.start,
        interval.end,
        durationMinutes,
      ),
    );

    const now = istClock(new Date());
    const availableSlots = allSlots.filter((slot) => {
      const range = slotToMinutes(slot);
      return (
        bookedSlots.every((b) => !SchedulingUtils.doTimeSlotsOverlap(slot, b)) &&
        day.blocked.every((b) => !overlaps(b, range)) &&
        (date !== now.date || range.start > now.minutes)
      );
    });

    return {
      date,
      doctorId,
      roomId,
      availableSlots,
      bookedSlots: [...new Set(bookedSlots)], // Remove duplicates
      hoursSource: day.source,
      workingIntervals,
      timeOff: day.blocked,
    };
  }

  /**
   * @cc [owner:nareshshah139,label:product;security] doctor-schedule-billing
   * Every appointment on the day MUST carry its bill type. Its billing (live clinic invoices linked
   * by appointment or through its visit, each counted once) MUST be included only for a viewer who
   * can read clinic bills, and the response MUST say what that viewer may do with bills. A viewer
   * who may create bills MUST get each row's fee from the branch's fee list for its bill type, or
   * null when that bill type has no fee.
   */
  async getDoctorSchedule(doctorId: string, date: string, branchId: string, viewer: { id: string; role: string }) {
    // Validate doctor exists and belongs to branch
    const doctor = await this.prisma.user.findFirst({
      where: { id: doctorId, branchId, role: UserRole.DOCTOR },
    });
    if (!doctor) {
      throw new NotFoundException('Doctor not found in this branch');
    }

    const appointments = await this.prisma.appointment.findMany({
      where: {
        doctorId,
        date: {
          gte: new Date(`${date}T00:00:00.000Z`),
          lte: new Date(`${date}T23:59:59.999Z`),
        },
        // Do not include cancelled appointments in the schedule view
        status: {
          not: AppointmentStatus.CANCELLED,
        },
        branchId,
      },
      include: {
        patient: {
          select: { id: true, name: true, phone: true, email: true, gender: true, dob: true, age: true },
        },
        room: {
          select: { id: true, name: true, type: true },
        },
        visit: {
          where: { deletedAt: null },
          select: { id: true, status: true },
        },
      },
      orderBy: {
        slot: 'asc',
      },
    });

    const billingAccess = await clinicBillAccess(this.prisma, viewer);
    const patientIds = [...new Set(appointments.map((a) => a.patientId))];
    const visitIds = appointments.flatMap((a) => (a.visit ? [a.visit.id] : []));
    const [priorVisits, invoices, fees] = await Promise.all([
      patientIds.length
        ? this.prisma.visit.findMany({
            where: { patientId: { in: patientIds }, deletedAt: null, patient: { branchId }, createdAt: { lt: new Date(`${date}T23:59:59.999+05:30`) } },
            select: { patientId: true, appointmentId: true, createdAt: true },
          })
        : Promise.resolve([] as { patientId: string; appointmentId: string | null; createdAt: Date }[]),
      billingAccess.read && appointments.length
        ? this.prisma.newInvoice.findMany({
            where: {
              branchId,
              status: { not: 'CANCELLED' },
              OR: [{ appointmentId: { in: appointments.map((a) => a.id) } }, ...(visitIds.length ? [{ visitId: { in: visitIds } }] : [])],
            },
            select: { id: true, invoiceNo: true, appointmentId: true, visitId: true, total: true, received: true, balance: true },
            orderBy: { createdAt: 'asc' },
          })
        : [],
      billingAccess.createBill ? feeAmounts(this.prisma, branchId) : null,
    ]);
    const billsOf = invoicesByAppointment(
      appointments.map((a) => ({ id: a.id, visitId: a.visit?.id ?? null })),
      invoices,
    );

    return {
      doctorId,
      doctorName: `${doctor.firstName} ${doctor.lastName}`.trim(),
      date,
      billingAccess,
      appointments: appointments.map((a) => {
        const visits = priorVisits.filter((v) => v.patientId === a.patientId);
        const billType = billTypeOf(a.visitType, hadEarlierVisit(a.id, appointmentStart(date, a.slot), visits));
        return {
          ...a,
          calendar: calendarOf(a.status),
          billType,
          ...(billingAccess.read ? { billing: billingSummary(a.status, a.visit?.status ?? null, billsOf.get(a.id) ?? []) } : {}),
          ...(fees ? { fee: fees[billType] ?? null } : {}),
        };
      }),
    };
  }

  async getRoomSchedule(roomId: string, date: string, branchId: string, calendar?: AppointmentCalendar) {
    // Validate room exists and belongs to branch
    const room = await this.prisma.room.findFirst({
      where: { id: roomId, branchId, isActive: true },
    });
    if (!room) {
      throw new NotFoundException('Room not found or inactive');
    }

    const appointments = await this.prisma.appointment.findMany({
      where: {
        roomId,
        date: {
          gte: new Date(`${date}T00:00:00.000Z`),
          lte: new Date(`${date}T23:59:59.999Z`),
        },
        // Do not include cancelled appointments in the schedule view
        status: calendar
          ? { in: [...CALENDAR_STATUSES[calendar]] }
          : { not: AppointmentStatus.CANCELLED },
        branchId,
      },
      include: {
        patient: {
          select: { id: true, name: true, phone: true },
        },
        doctor: {
          select: { id: true, firstName: true, lastName: true },
        },
        visit: {
          where: { deletedAt: null },
          select: { id: true, status: true },
        },
      },
      orderBy: {
        slot: 'asc',
      },
    });

    return {
      roomId,
      roomName: room.name,
      roomType: room.type,
      date,
      appointments,
    };
  }

  async getRooms(branchId: string) {
    const rooms = await this.prisma.room.findMany({
      where: {
        branchId,
        isActive: true,
      },
      orderBy: {
        name: 'asc',
      },
    });

    return {
      rooms,
    };
  }

  async getAllRooms(branchId: string) {
    const rooms = await this.prisma.room.findMany({
      where: {
        branchId,
      },
      orderBy: {
        name: 'asc',
      },
    });

    return {
      rooms,
    };
  }

  async createRoom(
    roomData: {
      name: string;
      type: string;
      capacity: number;
      isActive: boolean;
    },
    branchId: string,
  ) {
    const room = await this.prisma.room.create({
      data: {
        ...roomData,
        branchId,
      },
    });

    return room;
  }

  async updateRoom(
    roomId: string,
    roomData: {
      name: string;
      type: string;
      capacity: number;
      isActive: boolean;
    },
    branchId: string,
  ) {
    const room = await this.prisma.room.findFirst({
      where: { id: roomId, branchId },
    });

    if (!room) {
      throw new NotFoundException('Room not found');
    }

    const updatedRoom = await this.prisma.room.update({
      where: { id: roomId },
      data: roomData,
    });

    return updatedRoom;
  }

  async deleteRoom(roomId: string, branchId: string) {
    const room = await this.prisma.room.findFirst({
      where: { id: roomId, branchId },
    });

    if (!room) {
      throw new NotFoundException('Room not found');
    }

    // Check if room has any appointments
    const appointmentCount = await this.prisma.appointment.count({
      where: { roomId },
    });

    if (appointmentCount > 0) {
      throw new BadRequestException(
        'Cannot delete room with existing appointments',
      );
    }

    await this.prisma.room.delete({
      where: { id: roomId },
    });

    return { message: 'Room deleted successfully' };
  }

  private buildAppointmentSummary(input: {
    doctorName: string;
    date: string;
    time: string;
    tokenNumber?: number;
  }) {
    const tokenText = input.tokenNumber ? ` Token #${input.tokenNumber}.` : '';
    return `Appointment confirmed with Dr. ${input.doctorName} on ${input.date} at ${input.time}.${tokenText}`;
  }

  private buildAppointmentTemplateComponents(
    variables: string[] | undefined,
    data: {
      patientName: string;
      patientPhone?: string;
      doctorName: string;
      appointmentDate: string;
      appointmentTime: string;
      visitType: VisitType;
      tokenNumber?: number;
      clinicName?: string;
      whatsappHelpNumber?: string;
    },
  ): WhatsAppTemplateComponent[] | undefined {
    if (!variables || variables.length === 0) return undefined;
    const parameters = variables.map((variable) => ({
      type: 'text' as const,
      text: this.resolveTemplateVariable(variable, data),
    }));
    return [{ type: 'body', parameters }];
  }

  private resolveTemplateVariable(
    key: string,
    data: {
      patientName: string;
      patientPhone?: string;
      doctorName: string;
      appointmentDate: string;
      appointmentTime: string;
      visitType: VisitType;
      tokenNumber?: number;
      clinicName?: string;
      whatsappHelpNumber?: string;
    },
  ) {
    switch (key) {
      case 'patient_name':
        return data.patientName || 'Patient';
      case 'patient_phone':
        return data.patientPhone || '';
      case 'doctor_name':
        return data.doctorName || 'Doctor';
      case 'appointment_date':
        return data.appointmentDate;
      case 'appointment_time':
        return data.appointmentTime;
      case 'appointment_mode':
        return data.visitType || 'OPD';
      case 'queue_token':
        return data.tokenNumber ? String(data.tokenNumber) : '-';
      case 'clinic_name':
        return data.clinicName || '';
      case 'whatsapp_help_number':
        return data.whatsappHelpNumber || '';
      default:
        return '';
    }
  }

  private parseMetadataRecord(value: unknown): Record<string, any> {
    if (value && typeof value === 'object' && !Array.isArray(value)) {
      return value as Record<string, any>;
    }

    if (typeof value === 'string' && value.trim()) {
      try {
        const parsed = JSON.parse(value);
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
          return parsed as Record<string, any>;
        }
      } catch {}
    }

    return {};
  }

  /**
   * @cc [owner:nareshshah139,label:product] time-off-blocks-booking
   * Creating or rescheduling an appointment MUST fail with 409 when the slot overlaps the
   * doctor's leave or blocked time, or a branch-wide holiday. Booking outside working
   * hours stays allowed; the UI only warns.
   */
  private async assertNoTimeOff(
    doctorId: string,
    date: string,
    slot: string,
    branchId: string,
  ) {
    const timeOff = await loadTimeOff(
      this.prisma,
      branchId,
      doctorId,
      istDayStart(date),
      istDayEnd(date),
    );
    const hit = timeOffOverlappingSlot(date, slot, timeOff);
    if (!hit) return;
    const message = describeTimeOff(hit);
    throw new ConflictException({
      message,
      conflicts: [{ type: 'time_off', message, timeOff: hit }],
      suggestions: [],
    });
  }

  /** Explicit startHour/endHour query params replace the doctor's hours with one window. */
  private overrideInterval(
    working: MinuteInterval[],
    startHour?: number,
    endHour?: number,
  ): MinuteInterval {
    const doctorStart = working.length
      ? Math.floor(working[0].start / 60)
      : 9;
    const doctorEnd = working.length
      ? Math.ceil(working[working.length - 1].end / 60)
      : 18;
    const start = Math.max(0, Math.min(23, startHour ?? doctorStart));
    const end = Math.max(start + 1, Math.min(24, endHour ?? doctorEnd));
    return { start: start * 60, end: end * 60 };
  }

  // Slots are IST wall-clock times on the clinic day.
  private slotHasStarted(date: string, slot: string): boolean {
    return istDayStart(date.slice(0, 10)).getTime() + slotToMinutes(slot).start * 60_000 < Date.now();
  }

  // Private helper methods
  private validateAppointmentInputs(dto: CreateAppointmentDto): void {
    if (!SchedulingUtils.isValidTimeSlot(dto.slot)) {
      throw new BadRequestException(
        'Invalid time slot format. Use HH:MM-HH:MM',
      );
    }

    if (this.slotHasStarted(dto.date, dto.slot)) {
      throw new BadRequestException('Cannot schedule appointment in the past');
    }

    // Do not hard-restrict to 9-18; validation of hours is handled by available-slots logic and conflict checks
  }

  private async checkSchedulingConflicts(
    doctorId: string,
    roomId: string | null,
    date: string,
    slot: string,
    branchId: string,
    calendar: AppointmentCalendar,
    excludeAppointmentId?: string,
    db: Prisma.TransactionClient = this.prisma,
  ): Promise<SchedulingConflict[]> {
    const conflicts: SchedulingConflict[] = [];

    const whereClause: any = {
      branchId,
      date: {
        gte: new Date(`${date}T00:00:00.000Z`),
        lte: new Date(`${date}T23:59:59.999Z`),
      },
      status: { in: [...CALENDAR_STATUSES[calendar]] },
    };

    if (excludeAppointmentId) {
      whereClause.id = { not: excludeAppointmentId };
    }

    // Check doctor conflicts
    const doctorAppointments = await db.appointment.findMany({
      where: {
        ...whereClause,
        doctorId,
      },
      include: {
        patient: {
          select: { name: true },
        },
      },
    });

    for (const appointment of doctorAppointments) {
      if (SchedulingUtils.doTimeSlotsOverlap(slot, appointment.slot)) {
        conflicts.push({
          type: 'doctor',
          message: `Doctor is already booked during this time`,
          conflictingAppointment: {
            id: appointment.id,
            patientName: appointment.patient.name,
            slot: appointment.slot,
          },
        });
      }
    }

    // Check room conflicts if room is specified
    if (roomId) {
      const roomAppointments = await db.appointment.findMany({
        where: {
          ...whereClause,
          roomId,
        },
        include: {
          patient: {
            select: { name: true },
          },
        },
      });

      for (const appointment of roomAppointments) {
        if (SchedulingUtils.doTimeSlotsOverlap(slot, appointment.slot)) {
          conflicts.push({
            type: 'room',
            message: `Room is already booked during this time`,
            conflictingAppointment: {
              id: appointment.id,
              patientName: appointment.patient.name,
              slot: appointment.slot,
            },
          });
        }
      }
    }

    return conflicts;
  }

  private async getAlternativeSlots(
    doctorId: string,
    roomId: string | null,
    date: string,
    requestedSlot: string,
    branchId: string,
    calendar: AppointmentCalendar,
  ): Promise<string[]> {
    const bookedSlots = await this.getBookedSlots(
      doctorId,
      roomId,
      date,
      branchId,
      calendar,
    );
    return SchedulingUtils.suggestAlternativeSlots(
      requestedSlot,
      bookedSlots,
      3,
    );
  }

  private async getBookedSlots(
    doctorId: string,
    roomId: string | null,
    date: string,
    branchId: string,
    calendar: AppointmentCalendar,
  ): Promise<string[]> {
    const whereClause: any = {
      branchId,
      date: {
        gte: new Date(`${date}T00:00:00.000Z`),
        lte: new Date(`${date}T23:59:59.999Z`),
      },
      status: { in: [...CALENDAR_STATUSES[calendar]] },
      OR: [{ doctorId }],
    };

    if (roomId) {
      whereClause.OR.push({ roomId });
    }

    const appointments = await this.prisma.appointment.findMany({
      where: whereClause,
      select: { slot: true },
    });

    return [...new Set(appointments.map((apt) => apt.slot))];
  }

  /**
   * @cc [owner:nareshshah139,label:product] doctor-token-queue
   * Token numbers MUST count each doctor's own queue for the day in a branch, starting at 1,
   * so a patient's token reflects only that doctor's patients. Two appointments for the same
   * doctor and day MUST NOT share a token, including under concurrent booking; the database
   * unique index enforces it and booking retries on a collision.
   */
  /**
   * @cc [owner:nareshshah139,label:product] no-concurrent-double-booking
   * Booking, rescheduling, and scheduling edits MUST check doctor and room conflicts in the target calendar
   * inside the write transaction while holding the doctor-day lock (and the room-day lock when a room is set), so two
   * concurrent requests can never both take overlapping slots. Locks are taken doctor first,
   * then room, so lock order is fixed.
   */
  private async lockSchedule(tx: Prisma.TransactionClient, branchId: string, doctorId: string, roomId: string | null, date: string) {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`appointment-token:${branchId}:${doctorId}:${date}`}))`;
    if (roomId) await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`appointment-room:${branchId}:${roomId}:${date}`}))`;
  }

  /**
   * @cc [owner:nareshshah139,label:product] doctor-overbooking
   * Callers hold the locks from lockSchedule. A slot with no overlapping booking in the target calendar
   * for the doctor is bookable; the other calendar never counts. One that already has some MAY take another only when the request carries
   * allowOverbook and the overlap count is below the doctor's limit, read in this transaction.
   * Room conflicts are never overbooked. A refusal carries `overbook` so the UI can offer
   * "book anyway" only when resending with allowOverbook would succeed. A roomOnly check is for an
   * appointment that already holds its doctor slot and only changes room: just the room must be free.
   * Model: verification/appointment-overbooking/Overbooking.tla (Count, Decide, Accepts), and
   * verification/appointment-calendars/AppointmentCalendars.tla for the per-calendar count.
   */
  private async assertSlotBookable(
    tx: Prisma.TransactionClient, message: string, doctorId: string, roomId: string | null,
    date: string, slot: string, branchId: string,
    { calendar, allowOverbook = false, excludeAppointmentId, roomOnly = false }: { calendar: AppointmentCalendar; allowOverbook?: boolean; excludeAppointmentId?: string; roomOnly?: boolean },
  ) {
    const found = await this.checkSchedulingConflicts(doctorId, roomId, date, slot, branchId, calendar, excludeAppointmentId, tx);
    const conflicts = roomOnly ? found.filter((c) => c.type === 'room') : found;
    if (conflicts.length === 0) return;
    // Every booking overlapping the slot counts, even when they do not overlap each other,
    // so simultaneous patients can never exceed the limit.
    const booked = conflicts.filter((c) => c.type === 'doctor').length;
    const roomTaken = conflicts.some((c) => c.type === 'room');
    const doctor = await tx.user.findUnique({ where: { id: doctorId }, select: { maxBookingsPerSlot: true } });
    const limit = slotLimit(doctor?.maxBookingsPerSlot);
    if (!roomTaken && acceptsBooking(booked, limit, allowOverbook)) return;
    const suggestions = await this.getAlternativeSlots(doctorId, roomId, date, slot, branchId, calendar);
    const overbook = { allowed: !roomTaken && booked < limit, booked, limit };
    throw new ConflictException({ message, conflicts, suggestions, overbook });
  }

  /** Callers hold the doctor-day lock from lockSchedule. */
  private async nextDoctorToken(tx: Prisma.TransactionClient, branchId: string, doctorId: string, date: string): Promise<number> {
    const last = await tx.appointment.findFirst({
      where: {
        branchId,
        doctorId,
        date: { gte: new Date(`${date}T00:00:00.000Z`), lte: new Date(`${date}T23:59:59.999Z`) },
      },
      orderBy: { tokenNumber: 'desc' },
      select: { tokenNumber: true },
    });
    return (last?.tokenNumber ?? 0) + 1;
  }

  private async withTokenRetry<T>(write: () => Promise<T>, attempts = 5): Promise<T> {
    for (let attempt = 1; ; attempt++) {
      try {
        return await write();
      } catch (error) {
        const target = (error as Prisma.PrismaClientKnownRequestError)?.meta?.target;
        const tokenCollision = (error as { code?: string })?.code === 'P2002'
          && (Array.isArray(target) ? target.includes('tokenNumber') : String(target ?? '').includes('token'));
        if (!tokenCollision || attempt >= attempts) throw error;
      }
    }
  }

}

function rejectSecondPendingReview(error: unknown): never {
  const target = (error as Prisma.PrismaClientKnownRequestError)?.meta?.target;
  if ((error as { code?: string })?.code === 'P2002' && Array.isArray(target) && target.includes('reviewOfVisitId')) {
    throw new ConflictException('This visit already has a pending review appointment. Cancel it before reopening this one.');
  }
  throw error;
}

/** Accepts(r, count) in Overbooking.tla. */
function acceptsBooking(booked: number, limit: number, allowOverbook: boolean): boolean {
  return booked === 0 || (booked < limit && allowOverbook);
}

function describeTimeOff(block: BlockedInterval): string {
  const reason = block.reason ? ` (${block.reason})` : '';
  switch (block.kind) {
    case 'LEAVE':
      return `Doctor is on leave at this time${reason}`;
    case 'HOLIDAY':
      return `The clinic is closed for a holiday at this time${reason}`;
    case 'BLOCKED':
      return `Doctor's time is blocked off at this time${reason}`;
  }
}
