import { mergeClinicalData, mergeClinicalEntries } from './clinical-data';
import { consultationPatch } from './consultation';
import { Injectable, BadRequestException, NotFoundException, ConflictException } from '@nestjs/common';
import { PrismaService } from '../../shared/database/prisma.service';
import { CreateVisitDto, UpdateVisitDto, CompleteVisitDto } from './dto/create-visit.dto';
import { QueryVisitsDto, PatientVisitHistoryDto, DoctorVisitsDto } from './dto/query-visit.dto';
import { Language, Prisma, VisitStatus } from '@prisma/client';
import { clinicDay, clinicDayStart } from '../pharmacy/register-utils';
import { isRecordedProcedure } from './procedure-access';
import { ATTACHMENT_IMAGE_TYPES } from './attachment-response';
import { join, posix as pathPosix } from 'path';
import { randomBytes } from 'crypto';
import * as fs from 'fs';

/**
 * @cc [owner:nareshshah139,label:product] review-date-not-past
 * Starting, saving and completing a visit MUST refuse a review date before the clinic day (Asia/Kolkata) and write
 * nothing. Today and later days MUST be accepted. The review date already saved on the visit MUST stay accepted when
 * it is sent again, so an old visit can still be saved and completed.
 */
function refusePastReviewDate(requested: string | null | undefined, saved: Date | null = null) {
  if (!requested) return;
  const day = clinicDay(new Date(requested));
  if (day < clinicDay(new Date()) && !(saved && clinicDay(saved) === day)) {
    throw new BadRequestException('Review Date cannot be before today. Pick today or a later date.');
  }
}

/**
 * @cc [owner:nareshshah139,label:product;security] active-visit-reads
 * Normal visit reads, history, personal-history carry-forward, statistics and
 * attachment reads MUST exclude deletedAt records and remain branch scoped.
 */
/**
 * @cc [owner:nareshshah139,label:product] read-without-mutation
 * Read operations MUST NOT rewrite clinical documents or advance updatedAt.
 */
@Injectable()
export class VisitsService {
  constructor(private prisma: PrismaService) {}

  /**
   * @cc [owner:nareshshah139,label:product;security] personal-history-source
   * Carry-forward MUST use only this patient's active visits in this branch. An empty
   * saved personalHistory MUST stop fallback to older nonempty values.
   */
  private async latestPersonalHistory(patientId: string, branchId: string): Promise<string | undefined> {
    const visit = await this.prisma.visit.findFirst({
      where: { patientId, deletedAt: null, patient: { branchId }, history: { contains: '"personalHistory":' } },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      select: { history: true },
    });
    const history = this.safeParse<any>(visit?.history, null);
    // An explicit empty string is a saved clear and must stop carry-forward.
    return typeof history?.personalHistory === 'string' ? history.personalHistory : undefined;
  }

  /**
   * @cc [owner:nareshshah139,label:security] personal-history-patient-scope
   * A patient outside the requested branch MUST produce NotFoundException;
   * an authorized patient without recorded personal history MUST receive null.
   */
  async getPatientPersonalHistory(patientId: string, branchId: string) {
    const patient = await this.prisma.patient.findFirst({ where: { id: patientId, branchId } });
    if (!patient) throw new NotFoundException('Patient not found in this branch');
    return { personalHistory: (await this.latestPersonalHistory(patientId, branchId)) ?? null };
  }

  async findOpenVisit(patientId: string, doctorId: string, branchId: string, now = new Date()) {
    const candidates = await this.prisma.visit.findMany({
      where: {
        patientId,
        doctorId,
        status: VisitStatus.IN_PROGRESS,
        deletedAt: null,
        patient: { branchId },
        createdAt: { gte: clinicDayStart(clinicDay(now)) },
      },
      orderBy: { updatedAt: 'desc' },
      select: { id: true, patientId: true, doctorId: true, appointmentId: true, createdAt: true, updatedAt: true, plan: true },
    });
    const consultation = candidates.find(({ plan }) => {
      const record = this.safeParse<any>(plan, null);
      return !isRecordedProcedure(record?.dermatology?.procedures?.[0]) && record?.prescriptionOnly !== true;
    });
    if (!consultation) return null;
    const { id, appointmentId, createdAt, updatedAt } = consultation;
    return { id, patientId, doctorId, appointmentId, createdAt, updatedAt };
  }

  /**
   * @cc [owner:nareshshah139,label:product] personal-history-snapshot
   * When personalHistory is omitted, a new visit MUST inherit the patient's last
   * saved value if present. An explicit value, including empty text, MUST win;
   * earlier visit snapshots and unrelated submitted history MUST remain intact.
   */
  /**
   * @cc [owner:nareshshah139,label:product] visit-consent-on-create
   * Tele-video visits MUST pass consent validation before any visit or appointment
   * write; the receipt MUST be derived from the authenticated actor, not the DTO.
   */
  /**
   * @cc [owner:nareshshah139,label:product] appointment-start-serialization
   * Appointment validation and visit creation MUST commit atomically. Concurrent
   * starts MUST create at most one linked visit.
   */
  /**
   * @cc [owner:nareshshah139,label:product] empty-visit-draft
   * New visits MUST accept and persist an empty complaints array without fabricated
   * clinical content. Missing or non-array complaints MUST fail before writes;
   * patient, doctor, appointment and consultation-consent checks still apply.
   */
  /**
   * @cc [owner:nareshshah139,label:product] active-doctor-on-create
   * A new visit MUST be assigned only to a DOCTOR of the request branch whose isActive is true;
   * any other doctorId MUST fail with NotFoundException before any visit, patient or appointment write.
   */
  async create(createVisitDto: CreateVisitDto, branchId: string, actorId?: string) {
    const consultation = consultationPatch(createVisitDto, undefined, actorId);
    const {
      patientId,
      doctorId,
      appointmentId,
      vitals,
      complaints,
      history,
      examination,
      diagnosis,
      treatmentPlan,
      attachments,
      scribeJson,
      language,
      notes,
    } = createVisitDto;

    if (!Array.isArray(complaints)) {
      throw new BadRequestException('Complaints must be an array');
    }
    refusePastReviewDate(treatmentPlan?.followUpDate);

    const patient = await this.prisma.patient.findFirst({
      where: { id: patientId, branchId },
    });
    if (!patient) {
      throw new NotFoundException('Patient not found in this branch');
    }

    const doctor = await this.prisma.user.findFirst({
      where: { id: doctorId, branchId, role: 'DOCTOR', isActive: true },
    });
    if (!doctor) {
      throw new NotFoundException('Doctor not found in this branch');
    }

    // Merge top-level notes into plan JSON to preserve the field semantically
    const mergedPlanObject = (() => {
      const basePlan = treatmentPlan ? { ...treatmentPlan } : undefined;
      if (notes) {
        return { ...(basePlan ?? {}), notes };
      }
      return basePlan;
    })();

    // Keep a visit snapshot while carrying the patient's last saved personal history forward.
    let visitHistory = history;
    if (!history || typeof history !== 'object' || history.personalHistory === undefined) {
      const personalHistory = await this.latestPersonalHistory(patientId, branchId);
      if (personalHistory !== undefined) visitHistory = mergeClinicalData(history, { personalHistory });
    }

    // Create visit and update appointment status atomically
    const visit = await this.prisma.$transaction(async tx => {
      const [activePatient] = await tx.$queryRaw<{ id: string }[]>`
        SELECT id FROM patients
        WHERE id = ${patientId} AND "branchId" = ${branchId} AND NOT "isArchived"
        FOR NO KEY UPDATE
      `;
      if (!activePatient) throw new NotFoundException('Patient not found in this branch');
      if (appointmentId) {
        await tx.$queryRaw`SELECT id FROM appointments WHERE id = ${appointmentId} FOR UPDATE`;
        const appointment = await tx.appointment.findFirst({ where: { id: appointmentId, branchId, patientId, doctorId } });
        if (!appointment) throw new NotFoundException('Appointment not found or does not match patient/doctor');
        if (appointment.status === 'CANCELLED' || appointment.status === 'COMPLETED') {
          throw new BadRequestException('Cannot create a visit from a cancelled or completed appointment');
        }
        if (await tx.visit.findFirst({ where: { appointmentId } })) {
          throw new ConflictException('Visit already exists for this appointment');
        }
      }
      // A patient's first doctor becomes their primary doctor unless one is already assigned.
      await tx.patient.updateMany({ where: { id: patientId, branchId, primaryDoctorId: null }, data: { primaryDoctorId: doctorId } });
      const createdVisit = await tx.visit.create({
        data: {
          ...consultation,
          patientId,
          doctorId,
          appointmentId,
          followUp: treatmentPlan?.followUpDate ? new Date(treatmentPlan.followUpDate) : null,
          vitals: vitals ? JSON.stringify(vitals) : null,
          complaints: JSON.stringify(complaints),
          history: visitHistory ? JSON.stringify(visitHistory) : null,
          exam: examination ? JSON.stringify(examination) : null,
          diagnosis: diagnosis ? JSON.stringify(diagnosis) : null,
          plan: mergedPlanObject ? JSON.stringify(mergedPlanObject) : null,
          attachments: attachments ? JSON.stringify(attachments) : null,
          scribeJson: scribeJson ? JSON.stringify(scribeJson) : null,
        },
        include: {
          patient: {
            select: { 
              id: true, 
              name: true, 
              phone: true, 
              gender: true,
              dob: true,
              age: true,
              address: true,
            },
          },
          doctor: {
            select: { id: true, firstName: true, lastName: true, email: true },
          },
          appointment: {
            select: { 
              id: true, 
              date: true, 
              slot: true, 
              status: true,
              tokenNumber: true,
            },
          },
        },
      });

      if (appointmentId) {
        await tx.appointment.update({
          where: { id: appointmentId },
          data: { status: 'IN_PROGRESS' },
        });
      }

      return createdVisit;
    });

    // Preserve doctor.name and top-level notes in response for compatibility
    const parsedPlanAfterCreate = this.safeParse<any>(visit.plan as unknown as string, null);
    return {
      ...visit,
      doctor: visit.doctor
        ? {
            ...visit.doctor,
            name: `${visit.doctor.firstName} ${visit.doctor.lastName}`.trim(),
          }
        : visit.doctor,
      notes: parsedPlanAfterCreate?.notes ?? null,
    };
  }

  async findAll(query: QueryVisitsDto, branchId: string) {
    const {
      patientId,
      doctorId,
      appointmentId,
      date,
      startDate,
      endDate,
      search,
      diagnosis,
      icd10Code,
      page = 1,
      limit = 20,
      sortBy = 'createdAt',
      sortOrder = 'desc',
    } = query;

    const pageNum = Number(page) || 1;
    const limitNum = Number(limit) || 20;
    const skip = (pageNum - 1) * limitNum;

    const where: any = {
      deletedAt: null,
      patient: {
        branchId,
      },
    };

    // Apply filters
    if (patientId) where.patientId = patientId;
    if (doctorId) where.doctorId = doctorId;
    if (appointmentId) where.appointmentId = appointmentId;
    if (query.consultationType) where.consultationType = query.consultationType;

    // Date filters
    if (date) {
      const targetDate = new Date(date);
      const startOfDay = new Date(targetDate.setHours(0, 0, 0, 0));
      const endOfDay = new Date(targetDate.setHours(23, 59, 59, 999));
      where.createdAt = {
        gte: startOfDay,
        lte: endOfDay,
      };
    } else if (startDate || endDate) {
      where.createdAt = {};
      if (startDate) where.createdAt.gte = new Date(startDate);
      if (endDate) where.createdAt.lte = new Date(endDate);
    }

    // Search filter (search notes inside plan JSON to preserve notes feature)
    if (search) {
      where.OR = [
        {
          complaints: {
            contains: search,
            mode: 'insensitive',
          },
        },
        {
          plan: {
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

    // Diagnosis filter
    if (diagnosis) {
      where.diagnosis = {
        contains: diagnosis,
        mode: 'insensitive',
      };
    }

    // ICD10 code filter
    if (icd10Code) {
      where.diagnosis = {
        contains: icd10Code,
        mode: 'insensitive',
      };
    }

    const [visits, total] = await Promise.all([
      this.prisma.visit.findMany({
        where,
        include: {
          patient: {
            select: { id: true, patientCode: true, name: true, phone: true, gender: true },
          },
          doctor: {
            select: { id: true, firstName: true, lastName: true },
          },
          appointment: {
            select: { id: true, date: true, slot: true, tokenNumber: true },
          },
        },
        skip,
        take: limitNum,
        orderBy: {
          [sortBy]: sortOrder,
        },
      }),
      this.prisma.visit.count({ where }),
    ]);

    // Preserve doctor.name in response for compatibility
    const visitsWithDoctorName = visits.map(v => ({
      ...v,
      doctor: v.doctor
        ? {
            ...v.doctor,
            name: `${v.doctor.firstName} ${v.doctor.lastName}`.trim(),
          }
        : v.doctor,
    }));

    return {
      visits: visitsWithDoctorName,
      pagination: {
        total,
        page: pageNum,
        limit: limitNum,
        pages: Math.ceil(total / limitNum),
      },
    };
  }

  async findOne(id: string, branchId: string) {
    const visit = await this.prisma.visit.findFirst({
      where: { 
        id,
        deletedAt: null,
        patient: {
          branchId,
        },
      },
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
            allergies: true,
          },
        },
        doctor: {
          select: { id: true, firstName: true, lastName: true, email: true },
        },
        appointment: {
          select: { 
            id: true, 
            date: true, 
            slot: true, 
            status: true,
            tokenNumber: true,
            notes: true,
          },
        },
        prescription: {
          select: {
            id: true,
            status: true,
            language: true,
            items: true,
            instructions: true,
            qrcode: true,
            signature: true,
          },
        },
        consents: {
          select: {
            id: true,
            consentType: true,
            language: true,
            text: true,
            signedAt: true,
            signer: true,
            method: true,
          },
        },
        labOrders: {
          select: {
            id: true,
            tests: true,
            partner: true,
            status: true,
            resultsRef: true,
          },
        },
        deviceLogs: {
          select: {
            id: true,
            deviceModel: true,
            serialNo: true,
            parameters: true,
            photoRefs: true,
            operatorId: true,
          },
        },
      },
    });

    if (!visit) {
      throw new NotFoundException('Visit not found');
    }

    // Parse JSON fields
    const parsedVisit = {
      ...visit,
      vitals: this.safeParse<any>(visit.vitals as string, null),
      complaints: this.safeParse<any[]>(visit.complaints as string, []),
      history: this.safeParse<any>(visit.history as string, visit.history),
      exam: this.safeParse<any>(visit.exam as string, visit.exam),
      diagnosis: this.safeParse<any[]>(visit.diagnosis as string, []),
      plan: this.safeParse<any>(visit.plan as string, visit.plan),
      attachments: this.safeParse<string[]>(visit.attachments as string, []),
      scribeJson: this.safeParse<any>(visit.scribeJson as string, null),
      doctor: visit.doctor
        ? {
            ...visit.doctor,
            name: `${(visit.doctor as any).firstName} ${(visit.doctor as any).lastName}`.trim(),
          }
        : visit.doctor,
      notes: (() => {
        try {
          const p = this.safeParse<any>(visit.plan as string, null);
          return p?.notes ?? p?.finalNotes ?? null;
        } catch {
          return null;
        }
      })(),
    };

    return parsedVisit;
  }

  /**
   * @cc [owner:nareshshah139,label:product] visit-consent-on-update
   * Every visit update MUST validate the resulting consultation against its saved
   * consent receipt before writing, including clinical updates from prescriptions.
   */
  /**
   * @cc [owner:nareshshah139,label:product] clinical-save-fence
   * Omitted fields MUST remain unchanged; explicit empty or null values clear
   * the supplied field. A save that sends a stale version MUST fail with 409. A save
   * that sends no version MUST merge onto the latest saved visit, never over a concurrent save.
   */
  /**
   * @cc [owner:nareshshah139,label:product] completed-visit-amend
   * A doctor MAY edit a completed visit's clinical record, from the visit form and from
   * prescription saves. The edit MUST keep the visit COMPLETED with its completedAt and
   * MUST NOT change its appointment. Model: verification/state-machines/appointment-visit.
   */
  async update(id: string, updateVisitDto: UpdateVisitDto, branchId: string, actorId?: string) {
    for (let attempt = 1; ; attempt++) {
      try {
        return await this.updateOnce(id, updateVisitDto, branchId, actorId);
      } catch (error) {
        if (updateVisitDto.version !== undefined || attempt >= 5 || !(error instanceof ConflictException)) throw error;
      }
    }
  }

  private async updateOnce(id: string, updateVisitDto: UpdateVisitDto, branchId: string, actorId?: string) {
    const visit = await this.findOne(id, branchId);
    if (updateVisitDto.version !== undefined && updateVisitDto.version !== visit.version) {
      throw new ConflictException('Visit changed; reload before saving');
    }

    // Prepare update data
    const updateData: any = consultationPatch(updateVisitDto, visit, actorId);

    if (updateVisitDto.vitals !== undefined) {
      updateData.vitals = updateVisitDto.vitals ? JSON.stringify(mergeClinicalData(visit.vitals, updateVisitDto.vitals)) : null;
    }

    if (updateVisitDto.complaints !== undefined) {
      updateData.complaints = JSON.stringify(mergeClinicalEntries(visit.complaints, updateVisitDto.complaints || [], 'complaint'));
    }

    if (updateVisitDto.history !== undefined) {
      updateData.history = updateVisitDto.history ? JSON.stringify(mergeClinicalData(visit.history, updateVisitDto.history)) : null;
    }

    if (updateVisitDto.examination !== undefined) {
      updateData.exam = updateVisitDto.examination ? JSON.stringify(mergeClinicalData(visit.exam, updateVisitDto.examination)) : null;
    }

    if (updateVisitDto.diagnosis !== undefined) {
      updateData.diagnosis = JSON.stringify(mergeClinicalEntries(visit.diagnosis, updateVisitDto.diagnosis || [], 'diagnosis'));
    }

    if (updateVisitDto.treatmentPlan !== undefined || updateVisitDto.notes !== undefined) {
      const currentPlan = visit.plan || {};
      const updatedPlan = {
        ...mergeClinicalData(currentPlan, updateVisitDto.treatmentPlan || {}),
        ...(updateVisitDto.notes !== undefined ? { notes: updateVisitDto.notes } : {}),
      };
      updateData.plan = updateVisitDto.treatmentPlan === null && updateVisitDto.notes === undefined ? null : JSON.stringify(updatedPlan);
    }

    if (updateVisitDto.attachments !== undefined) {
      updateData.attachments = updateVisitDto.attachments ? JSON.stringify(updateVisitDto.attachments) : null;
    }

    if (updateVisitDto.scribeJson !== undefined) {
      updateData.scribeJson = updateVisitDto.scribeJson ? JSON.stringify(mergeClinicalData(visit.scribeJson, updateVisitDto.scribeJson)) : null;
    }

    if (updateVisitDto.treatmentPlan === null) updateData.followUp = null;
    if (updateVisitDto.treatmentPlan?.followUpDate !== undefined) {
      refusePastReviewDate(updateVisitDto.treatmentPlan.followUpDate, visit.followUp);
      updateData.followUp = updateVisitDto.treatmentPlan.followUpDate ? new Date(updateVisitDto.treatmentPlan.followUpDate) : null;
    }

    // Validation can strip an optional-only payload. Returning the current
    // record is safer than issuing an empty Prisma update that fails vaguely.
    if (Object.keys(updateData).length === 0) {
      return this.findOne(id, branchId);
    }

    const updatedVisit = await this.prisma.visit.update({
      where: { id, version: visit.version, deletedAt: null },
      data: { ...updateData, version: { increment: 1 } },
      include: {
        patient: {
          select: { id: true, name: true, phone: true },
        },
        doctor: {
          select: { id: true, firstName: true, lastName: true },
        },
        appointment: {
          select: { id: true, date: true, slot: true },
        },
      },
    }).catch(error => {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2025') {
        throw new ConflictException('Visit changed; reload before saving');
      }
      throw error;
    });

    return {
      ...updatedVisit,
      doctor: updatedVisit.doctor
        ? {
            ...updatedVisit.doctor,
            name: `${(updatedVisit.doctor as any).firstName} ${(updatedVisit.doctor as any).lastName}`.trim(),
          }
        : updatedVisit.doctor,
      notes: (() => {
        try {
          const p = updatedVisit.plan ? JSON.parse(updatedVisit.plan as unknown as string) : null;
          return p?.notes ?? p?.finalNotes ?? null;
        } catch {
          return null;
        }
      })(),
    };
  }

  /**
   * @cc [owner:nareshshah139,label:product] persistent-visit-completion
   * Completion MUST atomically persist COMPLETED and completedAt on the visit and
   * its linked appointment. Repeating completion MUST preserve the original time
   * and notes. Deleted visits MUST not complete.
   */
  async complete(id: string, input: CompleteVisitDto, branchId: string) {
    return this.prisma.$transaction(async tx => {
      await tx.$queryRaw`SELECT id FROM visits WHERE id = ${id} FOR UPDATE`;
      const service = new VisitsService(tx as PrismaService);
      const visit = await service.findOne(id, branchId);
      if (visit.status === 'COMPLETED') return visit;
      if (input.version !== undefined && input.version !== visit.version) {
        throw new ConflictException('Visit changed; reload before completing');
      }
      refusePastReviewDate(input.followUpDate, visit.followUp);
      const plan = mergeClinicalData(visit.plan, {
        ...(input.finalNotes !== undefined ? { finalNotes: input.finalNotes } : {}),
        ...(input.followUpInstructions !== undefined ? { followUpInstructions: input.followUpInstructions } : {}),
      });
      await tx.visit.update({
        where: { id, version: visit.version, deletedAt: null },
        data: {
          status: 'COMPLETED', completedAt: new Date(), version: { increment: 1 },
          plan: JSON.stringify(plan),
          ...(input.followUpDate !== undefined ? { followUp: input.followUpDate ? new Date(input.followUpDate) : null } : {}),
        },
      });
      if (visit.appointmentId) {
        await tx.appointment.update({ where: { id: visit.appointmentId }, data: { status: 'COMPLETED' } });
      }
      return service.findOne(id, branchId);
    });
  }

  /**
   * @cc [owner:nareshshah139,label:product] durable-visit-deletion
   * Deletion MUST persist deletedAt without rewriting plan. A visit with a
   * prescription or an attachment MUST fail deletion without changing the visit.
   */
  /**
   * @cc [owner:nareshshah139,label:product] deleted-appointment-restart
   * Deleting an appointment visit MUST atomically move its appointmentId into
   * deletedAppointmentId and detach the live link. IN_PROGRESS and COMPLETED
   * appointments return to CHECKED_IN; other statuses stay unchanged. The deleted
   * encounter's clinical data and completion evidence MUST remain intact.
   */
  async remove(id: string, branchId: string) {
    return this.prisma.$transaction(async tx => {
      await tx.$queryRaw`SELECT id FROM visits WHERE id = ${id} FOR UPDATE`;
      const visit = await new VisitsService(tx as PrismaService).findOne(id, branchId);
      if (await tx.prescription.findFirst({ where: { visitId: id } })) {
        throw new BadRequestException('Cannot delete visit with associated prescription');
      }
      const count = await tx.visitAttachment.count({ where: { visitId: id } });
      if (count > 0 || visit.attachments.length > 0) {
        throw new BadRequestException('Cannot delete visit with attachments. Delete attachments first.');
      }
      await tx.visit.update({
        where: { id, version: visit.version, deletedAt: null },
        data: {
          deletedAt: new Date(), version: { increment: 1 },
          ...(visit.appointmentId ? { deletedAppointmentId: visit.appointmentId, appointmentId: null } : {}),
        },
      });
      if (visit.appointmentId) {
        await tx.appointment.updateMany({
          where: { id: visit.appointmentId, branchId, status: { in: ['IN_PROGRESS', 'COMPLETED'] } },
          data: { status: 'CHECKED_IN' },
        });
      }
      return { message: 'Visit deleted successfully' };
    });
  }

  async getPatientVisitHistory(query: PatientVisitHistoryDto, branchId: string) {
    const { patientId, startDate, endDate, includeAppointments = false } = query;
    const take = Math.min(100, Math.max(1, Number(query.limit) || 50));
    const offset = Math.max(0, Number(query.offset) || 0);
    const patient = await this.prisma.patient.findFirst({ where: { id: patientId, branchId } });
    if (!patient) throw new NotFoundException('Patient not found in this branch');

    // Page encounter identities first: appointment date is the clinical day; createdAt is audit time.
    // No clinical documents are loaded for records outside this page.
    const identities = await this.prisma.visit.findMany({
      where: { patientId, deletedAt: null, patient: { branchId } },
      select: { id: true, createdAt: true, appointment: { select: { date: true } } },
    });
    const appointments = includeAppointments ? await this.prisma.appointment.findMany({
      where: { patientId, branchId, visit: { is: null } },
      include: { doctor: { select: { id: true, firstName: true, lastName: true } } },
    }) : [];
    const entries = [
      ...identities.map(v => ({ id: v.id, kind: 'visit', date: v.appointment?.date || v.createdAt, createdAt: v.createdAt })),
      ...appointments.map(a => ({ id: a.id, kind: 'appointment', date: a.date, createdAt: a.createdAt })),
    ].filter(e => (!startDate || new Date(e.date) >= new Date(startDate)) &&
      (!endDate || new Date(e.date) <= new Date(endDate.length === 10 ? `${endDate}T23:59:59.999Z` : endDate)))
      .sort((a, b) => new Date(b.date).getTime() - new Date(a.date).getTime() ||
        new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime() || a.id.localeCompare(b.id));
    const page = entries.slice(offset, offset + take);
    const visits = await this.prisma.visit.findMany({
      where: { id: { in: page.filter(e => e.kind === 'visit').map(e => e.id) }, patientId, deletedAt: null, patient: { branchId } },
      include: {
        doctor: { select: { id: true, firstName: true, lastName: true } },
        appointment: { select: { id: true, date: true, slot: true, tokenNumber: true, status: true, visitType: true, notes: true } },
        consents: { select: { consentType: true, language: true, text: true, signedAt: true, signer: true, method: true } },
        labOrders: { select: { tests: true, partner: true, status: true, resultsRef: true } },
        deviceLogs: { select: { deviceModel: true, serialNo: true, parameters: true, photoRefs: true, operatorId: true } },
        prescription: { select: { id: true, status: true, validUntil: true, maxRefills: true, createdAt: true, items: true, instructions: true, pharmacistNotes: true, language: true } },
      },
    });

    // Compute photo counts for each visit: DB-backed attachments + legacy JSON attachments
    const visitIds = visits.map(v => v.id);
    let dbAttachmentCounts: Record<string, number> = {};
    let dbAttachmentPreviews: Record<string, { id: string; createdAt: string; position?: string; displayOrder?: number }[]> = {};
    if (visitIds.length > 0) {
        const dbItems = await (this.prisma as any).visitAttachment.findMany({
          where: { visitId: { in: visitIds } },
          select: { id: true, visitId: true, createdAt: true, position: true, displayOrder: true },
          orderBy: [{ visitId: 'asc' }, { displayOrder: 'asc' }, { createdAt: 'asc' }],
        });
        dbAttachmentCounts = dbItems.reduce((acc: Record<string, number>, row: any) => {
          const key = row.visitId as string;
          acc[key] = (acc[key] || 0) + 1;
          return acc;
        }, {});
        // Build previews (all, ordered by displayOrder then createdAt)
        dbAttachmentPreviews = dbItems.reduce((acc: Record<string, any[]>, row: any) => {
          const key = row.visitId as string;
          const arr = acc[key] || (acc[key] = []);
          arr.push({ id: row.id as string, createdAt: (row.createdAt as Date).toISOString(), position: row.position, displayOrder: row.displayOrder });
          return acc;
        }, {} as Record<string, any[]>);
    }

    return {
      patient: {
        id: patient.id,
        name: patient.name,
        phone: patient.phone,
      },
      visits: page.filter(entry => entry.kind === 'appointment' || visits.some(visit => visit.id === entry.id)).map(entry => {
        if (entry.kind === 'appointment') {
          const appointment = appointments.find(a => a.id === entry.id)!;
          return { id: `appointment:${appointment.id}`, entryType: 'appointment', encounterDate: appointment.date, createdAt: appointment.createdAt, appointment, doctor: appointment.doctor, status: appointment.status, visitType: appointment.visitType, complaints: [], diagnosis: [], appointmentNotes: appointment.notes };
        }
        const visit = visits.find(v => v.id === entry.id)!;
        // Sanitize legacy filesystem attachments to avoid returning non-existent files on Railway
        const legacySanitized = this.legacyVisitFiles(visit.attachments);
        const legacyCount = legacySanitized.length;
        const dbCount = dbAttachmentCounts[visit.id] || 0;
        const photos = dbCount + legacyCount;
        // Build preview URLs for all photos (prefer DB-backed first, then legacy)
        const dbPreviews = (dbAttachmentPreviews[visit.id] || []).map(p => `/visits/${visit.id}/photos/${p.id}`);
        const legacyPreviews = legacySanitized.map(stored => this.legacyVisitUrl(visit.id, stored));
        const photoPreviewUrls = [...dbPreviews, ...legacyPreviews];

        return {
          ...visit,
          entryType: 'visit',
          appointmentNotes: visit.appointment?.notes,
          encounterDate: visit.appointment?.date || visit.createdAt,
          status: visit.status,
          visitType: visit.appointment?.visitType,
          history: this.safeParse<any>(visit.history, visit.history),
          scribeJson: this.safeParse<any>(visit.scribeJson, visit.scribeJson),
          exam: this.safeParse<any>(visit.exam, visit.exam),
          plan: this.safeParse<any>(visit.plan, visit.plan),
          vitals: this.safeParse<any>(visit.vitals as string, null),
          complaints: this.safeParse<any[]>(visit.complaints as string, []),
          diagnosis: this.safeParse<any[]>(visit.diagnosis as string, []),
          // expose a simple photos count for UI badges
          photos,
          photoPreviewUrls,
          // Provide sanitized prescription items for UI rendering
          prescriptionItems: (() => {
            try {
              const items = this.safeParse<any[]>(visit.prescription?.items as any, []);
              if (!Array.isArray(items)) return [];
              return items.map((it: any) => ({
                ...it,
                drugName: it?.drugName ?? it?.name ?? undefined,
                dosage: it?.dosage ?? undefined,
                dosageUnit: it?.dosageUnit ?? undefined,
                frequency: it?.frequency ?? undefined,
                dosePattern: it?.dosePattern ?? undefined,
                duration: it?.duration ?? undefined,
                durationUnit: it?.durationUnit ?? undefined,
                route: it?.route ?? undefined,
                timing: it?.timing ?? undefined,
                instructions: it?.instructions ?? undefined,
                quantity: it?.quantity ?? undefined,
              })).filter((x: any) => x && (x.drugName || x.dosage || x.frequency || x.duration || x.instructions));
            } catch { return []; }
          })(),
          // Prescription metadata used in builder
          prescriptionMeta: (() => {
            const meta: any = {};
            const p: any = visit.prescription || null;
            if (p) {
              if (p.instructions) meta.followUpInstructions = p.instructions;
              if ((p as any).pharmacistNotes) meta.pharmacistNotes = (p as any).pharmacistNotes;
              if ((p as any).validUntil) meta.validUntil = (p as any).validUntil instanceof Date ? (p as any).validUntil.toISOString() : (p as any).validUntil;
              if ((p as any).language) meta.language = (p as any).language;
            }
            return meta;
          })(),
          // Summaries from visit JSON plan/history/exam used by builder
          planSummary: (() => {
            const plan = this.safeParse<any>(visit.plan as any, null);
            const derm = { ...(plan?.dermatology || {}), ...(plan || {}) };
            const summary: any = {};
            if (Array.isArray(derm?.investigations) && derm.investigations.length) summary.investigations = derm.investigations;
            if (derm?.procedurePlanned) summary.procedurePlanned = derm.procedurePlanned;
            if (plan?.followUpInstructions) summary.followUpInstructions = plan.followUpInstructions;
            if (plan?.notes || derm?.counseling) summary.counseling = plan?.notes || derm?.counseling;
            if (plan?.finalNotes) summary.finalNotes = plan.finalNotes;
            if (plan?.followUp) summary.followUp = plan.followUp;
            return summary;
          })(),
          historySummary: (() => {
            const hist = this.safeParse<any>(visit.history as any, null);
            if (!hist) return {};
            const out: any = {};
            if (hist.pastHistory) out.pastHistory = hist.pastHistory;
            if (typeof hist.personalHistory === 'string') out.personalHistory = hist.personalHistory;
            if (hist.medicationHistory) out.medicationHistory = hist.medicationHistory;
            if (hist.menstrualHistory) out.menstrualHistory = hist.menstrualHistory;
            if (hist.familyHistory) out.familyHistory = hist.familyHistory;
            if (hist.triggers) out.triggers = hist.triggers;
            if (hist.priorTreatments) out.priorTreatments = hist.priorTreatments;
            return out;
          })(),
          examSummary: (() => {
            const exam = this.safeParse<any>(visit.exam as any, null);
            if (!exam) return {};
            const out: any = {};
            if (exam.generalAppearance) out.generalAppearance = exam.generalAppearance;
            if (exam.dermatology) out.dermatology = exam.dermatology;
            return out;
          })(),
          doctor: visit.doctor
            ? {
                ...visit.doctor,
                name: `${(visit.doctor as any).firstName} ${(visit.doctor as any).lastName}`.trim(),
              }
            : visit.doctor,
          // summarize drugs for quick history view
          prescriptionDrugNames: (() => {
            try {
              const items = this.safeParse<any[]>(visit.prescription?.items as any, []);
              return Array.isArray(items) ? items.map((it: any) => it?.drugName).filter(Boolean) : [];
            } catch { return []; }
          })(),
          prescription: visit.prescription
            ? {
                id: visit.prescription.id,
                status: visit.prescription.status,
                createdAt:
                  visit.prescription.createdAt instanceof Date
                    ? visit.prescription.createdAt.toISOString()
                    : (visit.prescription.createdAt as any) ?? undefined,
              }
            : null,
        };
      }),
      pagination: { total: entries.length, offset, limit: take, hasMore: offset + take < entries.length },
    };
  }

  async getDoctorVisits(query: DoctorVisitsDto, branchId: string) {
    const { doctorId, date, startDate, endDate, limit = 50 } = query;

    // Validate doctor exists and belongs to branch
    const doctor = await this.prisma.user.findFirst({
      where: { id: doctorId, branchId, role: 'DOCTOR' },
    });
    if (!doctor) {
      throw new NotFoundException('Doctor not found in this branch');
    }

    const where: any = {
      deletedAt: null,
      patient: { branchId },
      doctorId,
      doctor: {
        branchId,
      },
    };

    if (date) {
      const targetDate = new Date(date);
      const startOfDay = new Date(targetDate.setHours(0, 0, 0, 0));
      const endOfDay = new Date(targetDate.setHours(23, 59, 59, 999));
      where.createdAt = {
        gte: startOfDay,
        lte: endOfDay,
      };
    } else if (startDate || endDate) {
      where.createdAt = {};
      if (startDate) where.createdAt.gte = new Date(startDate);
      if (endDate) where.createdAt.lte = new Date(endDate);
    }

    const visits = await this.prisma.visit.findMany({
      where,
      include: {
        patient: {
          select: { id: true, name: true, phone: true, gender: true },
        },
        appointment: {
          select: { id: true, date: true, slot: true, tokenNumber: true },
        },
      },
      orderBy: {
        createdAt: 'desc',
      },
      take: limit,
    });

    return {
      doctor: {
        id: doctor.id,
        name: `${doctor.firstName} ${doctor.lastName}`.trim(),
      },
      visits: visits.map(visit => ({
        ...visit,
        vitals: this.safeParse<any>(visit.vitals as string, null),
        complaints: this.safeParse<any[]>(visit.complaints as string, []),
        diagnosis: this.safeParse<any[]>(visit.diagnosis as string, []),
      })),
    };
  }

  async getVisitStatistics(branchId: string, startDate?: string, endDate?: string) {
    const where: any = { patient: { branchId }, deletedAt: null };

    if (startDate || endDate) {
      where.createdAt = {};
      if (startDate) where.createdAt.gte = new Date(startDate);
      if (endDate) where.createdAt.lte = new Date(endDate);
    }

    const [
      totalVisits,
      visitsWithPrescriptions,
      visitsWithFollowUp,
      grouped,
    ] = await Promise.all([
      this.prisma.visit.count({ where }),
      this.prisma.visit.count({
        where: {
          ...where,
          prescription: { isNot: null },
        },
      }),
      this.prisma.visit.count({
        where: {
          ...where,
          followUp: { not: null },
        },
      }),
      this.prisma.$queryRaw<{ day: Date; count: number }[]>`
        SELECT DATE_TRUNC('day', v."createdAt") AS day, COUNT(*)::int AS count
        FROM visits v JOIN patients p ON p.id = v."patientId"
        WHERE p."branchId" = ${branchId} AND v."deletedAt" IS NULL
          ${startDate ? Prisma.sql`AND v."createdAt" >= ${new Date(startDate)}` : Prisma.empty}
          ${endDate ? Prisma.sql`AND v."createdAt" <= ${new Date(endDate)}` : Prisma.empty}
        GROUP BY 1`,
    ]);

    const days = Array.isArray(grouped) ? grouped.length : 0;
    const avgVisitsPerDay = days > 0 ? totalVisits / days : 0;

    return {
      totalVisits,
      visitsWithPrescriptions,
      visitsWithFollowUp,
      averageVisitsPerDay: Math.round(avgVisitsPerDay * 100) / 100,
      period: {
        startDate: startDate || null,
        endDate: endDate || null,
      },
    };
  }

  private sanitizeAttachmentPaths(
    relPaths: string[] | null | undefined,
    options?: {
      allowedPrefixes?: string[];
    },
  ): string[] {
    const allowedExtensions = new Set(Object.keys(ATTACHMENT_IMAGE_TYPES));
    const prefixes = (options?.allowedPrefixes || ['/uploads/visits/']).map(prefix => {
      let normalizedPrefix = pathPosix.normalize(prefix);
      if (!normalizedPrefix.startsWith('/')) {
        normalizedPrefix = `/${normalizedPrefix}`;
      }
      if (!normalizedPrefix.endsWith('/')) {
        normalizedPrefix = `${normalizedPrefix}/`;
      }
      return normalizedPrefix;
    });

    const results = new Set<string>();

    for (const candidate of relPaths || []) {
      if (typeof candidate !== 'string') continue;

      let normalized = pathPosix.normalize(candidate.trim());
      if (!normalized.startsWith('/')) {
        normalized = `/${normalized}`;
      }

      const matchedPrefix = prefixes.find(prefix => normalized.startsWith(prefix));
      if (!matchedPrefix) continue;

      const filename = pathPosix.basename(normalized);
      if (!/^[A-Za-z0-9._-]+$/.test(filename)) continue;
      const ext = pathPosix.extname(filename).toLowerCase();
      if (!allowedExtensions.has(ext)) continue;

      const absolutePath = join(process.cwd(), normalized.replace(/^\//, ''));
      try {
        const stat = fs.statSync(absolutePath);
        if (!stat.isFile()) continue;
      } catch {
        continue;
      }

      const sanitizedPath = `${matchedPrefix}${filename}`;
      results.add(sanitizedPath.startsWith('/') ? sanitizedPath : `/${sanitizedPath}`);
    }

    return Array.from(results);
  }

  /**
   * @cc [owner:nareshshah139,label:security] draft-patient-authorization
   * Missing branch identity or a patient outside the authenticated branch MUST
   * fail before draft attachment storage or filesystem access.
   */
  async authorizeDraftPatient(patientId: string, branchId: string) {
    if (!branchId) throw new NotFoundException('Patient not found in this branch');
    const patient = await this.prisma.patient.findFirst({ where: { id: patientId, branchId }, select: { id: true } });
    if (!patient) throw new NotFoundException('Patient not found in this branch');
  }

  async listAllDraftAttachments(patientId: string, branchId: string) {
    await this.authorizeDraftPatient(patientId, branchId);
    const photos = await this.prisma.draftAttachment.findMany({
      where: { patientId },
      orderBy: [{ dateStr: 'desc' }, { displayOrder: 'asc' }, { createdAt: 'asc' }],
      select: { id: true, dateStr: true, createdAt: true, position: true, displayOrder: true },
    });
    const items = photos.map(photo => ({
      url: `/visits/photos/draft/${patientId}/${photo.dateStr}/${photo.id}`,
      dateStr: photo.dateStr, uploadedAt: photo.createdAt.toISOString(), position: photo.position, displayOrder: photo.displayOrder,
    }));
    return { attachments: items.map(item => item.url), items };
  }

  async listDraftAttachments(patientId: string, dateStr: string, branchId: string) {
    await this.authorizeDraftPatient(patientId, branchId);
    // DB-backed attachments
    const dbItems = await (this.prisma as any).draftAttachment.findMany({
      where: { patientId, dateStr },
      orderBy: [{ displayOrder: 'asc' }, { createdAt: 'asc' }],
      select: { id: true, filename: true, createdAt: true, position: true, displayOrder: true },
    });

    const legacyItems = this.legacyDraftFiles(patientId, dateStr).map(stored => ({
      url: `/visits/photos/draft/${patientId}/${dateStr}/legacy/${pathPosix.basename(stored)}`,
      uploadedAt: null as string | null,
    }));

    const items = [
      ...dbItems.map((i: any) => ({ url: `/visits/photos/draft/${patientId}/${dateStr}/${i.id}`, uploadedAt: (i.createdAt as Date).toISOString(), position: i.position ?? 'OTHER', displayOrder: i.displayOrder ?? 0 })),
      ...legacyItems,
    ].sort((a, b) => {
      const ao = typeof (a as any).displayOrder === 'number' ? (a as any).displayOrder : this.positionOrderValue((a as any).position);
      const bo = typeof (b as any).displayOrder === 'number' ? (b as any).displayOrder : this.positionOrderValue((b as any).position);
      if (ao !== bo) return ao - bo;
      const at = (a as any).uploadedAt ? Date.parse((a as any).uploadedAt) : 0;
      const bt = (b as any).uploadedAt ? Date.parse((b as any).uploadedAt) : 0;
      return at - bt;
    });

    return { attachments: items.map(i => i.url), items };
  }

  private async visitInBranch(visitId: string, branchId: string) {
    const visit = await this.prisma.visit.findFirst({ where: { id: visitId, deletedAt: null }, include: { patient: true, doctor: true } });
    if (!visit) throw new NotFoundException('Visit not found');
    if (visit.patient.branchId !== branchId || visit.doctor.branchId !== branchId) {
      throw new NotFoundException('Visit not found in this branch');
    }
    return visit;
  }

  private legacyVisitFiles(raw: string | null | undefined): string[] {
    return this.sanitizeAttachmentPaths(this.safeParse<string[]>(raw, []));
  }

  private legacyVisitUrl(visitId: string, storedPath: string): string {
    return `/visits/${visitId}/photos/legacy/${pathPosix.basename(storedPath)}`;
  }

  private legacyDraftFiles(patientId: string, dateStr: string): string[] {
    if (!/^[A-Za-z0-9_-]+$/.test(patientId) || !/^\d{8}$/.test(dateStr)) return [];
    const prefix = `/uploads/patients/${patientId}/${dateStr}/`;
    let names: string[] = [];
    try {
      names = fs.readdirSync(join(process.cwd(), prefix), { withFileTypes: true })
        .filter(entry => entry.isFile())
        .map(entry => entry.name);
    } catch {}
    return this.sanitizeAttachmentPaths(names.map(name => `${prefix}${name}`), { allowedPrefixes: [prefix] });
  }

  private async readLegacyFile(storedPath: string) {
    const data = await fs.promises.readFile(join(process.cwd(), storedPath.replace(/^\//, ''))).catch(() => null);
    if (!data) throw new NotFoundException('Attachment not found');
    return { data, contentType: ATTACHMENT_IMAGE_TYPES[pathPosix.extname(storedPath).toLowerCase()] };
  }

  async listAttachments(visitId: string, branchId: string) {
    const visit = await this.visitInBranch(visitId, branchId);

    // DB-backed attachments
    const dbItems = await (this.prisma as any).visitAttachment.findMany({
      where: { visitId },
      orderBy: [{ displayOrder: 'asc' }, { createdAt: 'asc' }],
      select: { id: true, createdAt: true, position: true, displayOrder: true },
    });

    const sanitized = this.legacyVisitFiles(visit.attachments);

    const items = [
      ...dbItems.map((i: any) => ({ url: `/visits/${visitId}/photos/${i.id}`, uploadedAt: (i.createdAt as Date).toISOString(), position: i.position ?? 'OTHER', displayOrder: i.displayOrder ?? 0 })),
      ...sanitized.map((stored: string) => ({ url: this.legacyVisitUrl(visitId, stored), uploadedAt: null as string | null, position: 'OTHER', displayOrder: 999 })),
    ].sort((a, b) => {
      const ao = typeof (a as any).displayOrder === 'number' ? (a as any).displayOrder : this.positionOrderValue((a as any).position);
      const bo = typeof (b as any).displayOrder === 'number' ? (b as any).displayOrder : this.positionOrderValue((b as any).position);
      if (ao !== bo) return ao - bo;
      const at = (a as any).uploadedAt ? Date.parse((a as any).uploadedAt) : 0;
      const bt = (b as any).uploadedAt ? Date.parse((b as any).uploadedAt) : 0;
      return at - bt;
    });

    return { attachments: items.map(i => i.url), items, visitVersion: visit.version };
  }

  private generateFilename(preferredExt: string): string {
    const ext = preferredExt.startsWith('.') ? preferredExt.toLowerCase() : `.${preferredExt.toLowerCase()}`;
    const unique = randomBytes(8).toString('hex');
    return `${Date.now()}_${unique}${ext}`;
  }

  private positionOrderValue(position?: string): number {
    switch ((position || 'OTHER').toUpperCase()) {
      case 'FRONT': return 1;
      case 'LEFT_PROFILE': return 2;
      case 'RIGHT_PROFILE': return 3;
      case 'BACK': return 4;
      case 'CLOSE_UP': return 5;
      default: return 99;
    }
  }

  /**
   * @cc [owner:nareshshah139,label:product] attachment-version-acknowledgement
   * A visit attachment mutation MUST return visitVersion from its committed
   * update, not a later read, so an editor can acknowledge its own mutation.
   */
  async createVisitAttachment(
    visitId: string,
    branchId: string,
    params: { preferredExt: string; contentType: string; buffer: Buffer; position?: string; displayOrder?: number },
  ) {
    return this.prisma.$transaction(async tx => {
      await tx.$queryRaw`SELECT id FROM visits WHERE id = ${visitId} FOR UPDATE`;
      const visit = await tx.visit.findFirst({ where: { id: visitId, deletedAt: null, patient: { branchId }, doctor: { branchId } } });
      if (!visit) throw new NotFoundException('Visit not found in this branch');
      const created = await tx.visitAttachment.create({
        data: { visitId, filename: this.generateFilename(params.preferredExt), contentType: params.contentType || 'image/jpeg', sizeBytes: params.buffer.length, data: new Uint8Array(params.buffer), position: (params.position as any) ?? 'OTHER', displayOrder: params.displayOrder ?? this.positionOrderValue(params.position) },
        select: { id: true },
      });
      const updated = await tx.visit.update({ where: { id: visitId }, data: { version: { increment: 1 } }, select: { version: true } });
      return { id: created.id, visitVersion: updated.version, url: `/visits/${visitId}/photos/${created.id}` };
    });
  }

  async createDraftAttachment(
    patientId: string,
    dateStr: string,
    branchId: string,
    params: { preferredExt: string; contentType: string; buffer: Buffer; position?: string; displayOrder?: number },
  ) {
    await this.authorizeDraftPatient(patientId, branchId);
    const filename = this.generateFilename(params.preferredExt);
    const created = await (this.prisma as any).draftAttachment.create({
      data: {
        patientId,
        dateStr,
        filename,
        contentType: params.contentType || 'image/jpeg',
        sizeBytes: params.buffer.length,
        data: params.buffer,
        position: (params.position as any) ?? 'OTHER',
        displayOrder: Number.isFinite(params.displayOrder as any) ? (params.displayOrder as any) : this.positionOrderValue(params.position),
      },
      select: { id: true },
    });
    return { id: created.id, url: `/visits/photos/draft/${patientId}/${dateStr}/${created.id}` };
  }

  async getVisitAttachmentBinary(visitId: string, attachmentId: string, branchId: string) {
    const att = await (this.prisma as any).visitAttachment.findFirst({
      where: { id: attachmentId, visitId, visit: { deletedAt: null, patient: { branchId } } },
      select: { data: true, contentType: true, visit: { select: { patient: { select: { branchId: true } }, doctor: { select: { branchId: true } } } } },
    });
    if (!att) throw new NotFoundException('Attachment not found');
    return { data: Buffer.from(att.data as unknown as ArrayBuffer), contentType: att.contentType };
  }

  async getDraftAttachmentBinary(patientId: string, dateStr: string, attachmentId: string, branchId: string) {
    await this.authorizeDraftPatient(patientId, branchId);
    const att = await (this.prisma as any).draftAttachment.findFirst({
      where: { id: attachmentId, patientId, dateStr },
      select: { data: true, contentType: true },
    });
    if (!att) throw new NotFoundException('Attachment not found');
    return { data: Buffer.from(att.data as unknown as ArrayBuffer), contentType: att.contentType };
  }
  
  /**
   * @cc [owner:nareshshah139,label:security] legacy-attachment-serving
   * Legacy files under uploads/ MUST be served only through authenticated routes for a visit,
   * or an authorized draft patient, in the caller's branch, and only by a filename listed in that
   * record's sanitized attachments. A missing, foreign-branch, unlisted, traversing or non-image
   * filename MUST fail with NotFoundException. Lists MUST return API URLs, never /uploads paths.
   */
  async getLegacyVisitAttachmentBinary(visitId: string, filename: string, branchId: string) {
    const visit = await this.visitInBranch(visitId, branchId);
    const stored = this.legacyVisitFiles(visit.attachments).find(path => pathPosix.basename(path) === filename);
    if (!stored) throw new NotFoundException('Attachment not found');
    return this.readLegacyFile(stored);
  }

  async getLegacyDraftAttachmentBinary(patientId: string, dateStr: string, filename: string, branchId: string) {
    await this.authorizeDraftPatient(patientId, branchId);
    const stored = this.legacyDraftFiles(patientId, dateStr).find(path => pathPosix.basename(path) === filename);
    if (!stored) throw new NotFoundException('Attachment not found');
    return this.readLegacyFile(stored);
  }

  async deleteDraftAttachment(patientId: string, dateStr: string, attachmentId: string, branchId: string) {
    await this.authorizeDraftPatient(patientId, branchId);
    const att = await (this.prisma as any).draftAttachment.findFirst({ where: { id: attachmentId, patientId, dateStr }, select: { id: true } });
    if (!att) throw new NotFoundException('Attachment not found');
    await (this.prisma as any).draftAttachment.delete({ where: { id: attachmentId } });
    return { ok: true };
  }
  
  async deleteVisitAttachment(visitId: string, attachmentId: string, branchId: string) {
    return this.prisma.$transaction(async tx => {
      await tx.$queryRaw`SELECT id FROM visits WHERE id = ${visitId} FOR UPDATE`;
      const attachment = await tx.visitAttachment.findFirst({ where: {
        id: attachmentId, visitId, visit: { deletedAt: null, patient: { branchId }, doctor: { branchId } },
      }, select: { id: true } });
      if (!attachment) throw new NotFoundException('Attachment not found');
      await tx.visitAttachment.delete({ where: { id: attachmentId } });
      const updated = await tx.visit.update({ where: { id: visitId }, data: { version: { increment: 1 } }, select: { version: true } });
      return { ok: true, visitVersion: updated.version };
    });
  }

  async deleteLegacyAttachment(visitId: string, filename: string, branchId: string) {
    const visit = await this.visitInBranch(visitId, branchId);
    const existing = this.legacyVisitFiles(visit.attachments);
    const target = existing.find(path => pathPosix.basename(path) === filename);
    if (!target) throw new NotFoundException('Attachment not found');

    const updated = await this.prisma.visit.update({
      where: { id: visitId, version: visit.version, deletedAt: null },
      data: { attachments: JSON.stringify(existing.filter(path => path !== target)), version: { increment: 1 } },
    });
    await fs.promises.unlink(join(process.cwd(), target.replace(/^\//, ''))).catch(() => {});

    return { ok: true, visitVersion: updated.version };
  }

  private safeParse<T>(value: string | null | undefined, fallback: T): T {
    if (value == null || value === '') return fallback;
    if (typeof value !== 'string') return value as T;
    try {
      return JSON.parse(value) as T;
    } catch {
      return fallback;
    }
  }
}
