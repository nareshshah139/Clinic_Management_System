import { displayUtcDate } from '../../common/date-display';
import { Injectable, BadRequestException, NotFoundException, ConflictException, ForbiddenException } from '@nestjs/common';
import { PrismaService } from '../../shared/database/prisma.service';
import { CreatePatientDto } from './dto/create-patient.dto';
import { UpdatePatientDto } from './dto/update-patient.dto';
import { LinkPatientUserDto } from './dto/link-patient-user.dto';
import { UsersService } from '../users/users.service';
import { UserRole } from '@prisma/client';
import { NotificationsService } from '../notifications/notifications.service';
import { Prisma } from '@prisma/client';
import { generatePatientCode } from '../../shared/ids/patient-code.util';
import { readUpcomingAppointments } from '../appointments/upcoming-appointments';
import type { PatientSortField, PatientSortOrder } from './dto/list-patients-sort.dto';
import { abhaKey, patientIdentity } from './patient-identity';
import { viewerGrants } from '../../shared/access/viewer-grants';

const PATIENT_LIST_SELECT = {
  id: true,
  patientCode: true,
  abhaId: true,
  name: true,
  gender: true,
  dob: true,
  age: true,
  phone: true,
  email: true,
  address: true,
  emergencyContact: true,
  city: true,
  state: true,
  referralSource: true,
  referralDoctorName: true,
  consultationType: true,
  createdAt: true,
  updatedAt: true,
  primaryDoctor: { select: { id: true, firstName: true, lastName: true } },
  visits: { where: { deletedAt: null }, orderBy: { createdAt: 'desc' }, take: 1, select: { id: true, createdAt: true } },
} satisfies Prisma.PatientSelect;

const PATIENT_EXPORT_PERMISSION = 'patients:export';
const PATIENT_EXPORT_LIMIT = 10000;

/**
 * @cc [owner:nareshshah139,label:security] portal-user-safe-fields
 * Patient responses MUST expose only portal account identity and status, never credentials,
 * permissions, or private account metadata.
 */
const portalUserSelect = { id: true, firstName: true, lastName: true, email: true, phone: true, role: true, status: true } as const;

const referringDoctor = (source: string | null | undefined, name: string | null | undefined): string | null =>
  source === 'DOCTOR' ? name?.trim() || null : null;

@Injectable()
export class PatientsService {
  constructor(private prisma: PrismaService, private usersService: UsersService, private notifications: NotificationsService) {}

  /**
   * Normalize phone number for consistent storage (removes + and non-digit characters)
   * This ensures phone numbers are stored consistently for lookup purposes
   */
  private normalizePhone(phone: string): string {
    if (!phone) return phone;
    // Remove all non-digit characters including +
    return phone.replace(/\D/g, '');
  }

  /**
   * Generate a unique patientCode with collision retries.
   */
  private async createPatientWithCode(tx: Prisma.TransactionClient, data: Omit<CreatePatientDto, 'dob' | 'age' | 'referralDoctorName'> & { branchId: string; dob?: Date | null; age?: number | null; referralDoctorName?: string | null }) {
    const maxAttempts = 5;
    for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
      const code = generatePatientCode();
      try {
        return await tx.patient.create({
          data: {
            ...data,
            patientCode: code,
          },
        });
      } catch (err) {
        // Handle unique constraint on patientCode and retry
        if (
          err instanceof Prisma.PrismaClientKnownRequestError &&
          err.code === 'P2002' &&
          Array.isArray((err as any).meta?.target) &&
          (err as any).meta?.target?.includes('patientCode')
        ) {
          if (attempt === maxAttempts) {
            throw new ConflictException('Could not generate unique patient code after retries');
          }
          continue;
        }
        throw err;
      }
    }
    throw new ConflictException('Could not generate unique patient code after retries');
  }

  /**
   * @cc [owner:nareshshah139,label:product] patient-phone-search-by-digits
   * A phone-shaped search term (digits with optional +, spaces, dashes, dots or parentheses) MUST
   * match stored digits-only phones by the term's digits as a prefix. A term with the Indian
   * country code (12 digits starting 91, or a leading +91) also matches the stored 10-digit number,
   * and a 10-digit term also matches a stored number carrying the 91 prefix. Terms with other
   * characters keep their raw-prefix phone match.
   */
  private phoneSearchClauses(searchTerm: string): Prisma.PatientWhereInput[] {
    const clauses: Prisma.PatientWhereInput[] = [{ phone: { startsWith: searchTerm } }];
    if (!/^\+?[\d\s\-().]+$/.test(searchTerm)) return clauses;
    const digits = this.normalizePhone(searchTerm);
    if (!digits) return clauses;
    const prefixes = new Set([digits]);
    const hasCountryCode = digits.startsWith('91') && (digits.length === 12 || searchTerm.startsWith('+'));
    if (hasCountryCode && digits.length > 2) prefixes.add(digits.slice(2));
    if (digits.length === 10) prefixes.add(`91${digits}`);
    for (const prefix of prefixes) {
      if (prefix !== searchTerm) clauses.push({ phone: { startsWith: prefix } });
    }
    return clauses;
  }

  private ageToApproximateDob(age: number): Date {
    const now = new Date();
    return new Date(now.getFullYear() - age, 0, 1);
  }

  /**
   * @cc [owner:nareshshah139,label:product] patient-primary-doctor
   * A patient's primary doctor MUST be an active doctor in the patient's branch, or none.
   * A doctor who registers a patient without choosing one becomes the primary doctor;
   * other staff leave it empty, and the patient's first visit assigns that visit's doctor.
   */
  async create(createPatientDto: CreatePatientDto, branchId: string, creator?: { id: string; role: string }) {
    const normalizedPhone = this.normalizePhone(createPatientDto.phone);
    const { dob: dobStr, age, primaryDoctorId: requestedDoctorId, referralDoctorName, ...rest } = createPatientDto;
    const primaryDoctorId = await this.resolvePrimaryDoctor(
      requestedDoctorId !== undefined ? requestedDoctorId : creator?.role === 'DOCTOR' ? creator.id : null, branchId);

    let dob: Date | null = null;
    let resolvedAge: number | null = age != null ? age : null;

    if (dobStr) {
      dob = new Date(dobStr);
      if (resolvedAge == null) {
        const now = new Date();
        let computed = now.getFullYear() - dob.getFullYear();
        const m = now.getMonth() - dob.getMonth();
        if (m < 0 || (m === 0 && now.getDate() < dob.getDate())) computed--;
        resolvedAge = computed >= 0 ? computed : null;
      }
    } else if (resolvedAge != null) {
      dob = this.ageToApproximateDob(resolvedAge);
    }

    return this.prisma.$transaction(async (tx) => {
      await this.assertNotRegistered(tx, branchId, rest.name, normalizedPhone, rest.abhaId);
      return this.createPatientWithCode(tx, {
        ...rest,
        phone: normalizedPhone,
        branchId,
        dob,
        age: resolvedAge,
        primaryDoctorId,
        referralDoctorName: referringDoctor(rest.referralSource, referralDoctorName),
      });
    });
  }

  private async assertNotRegistered(tx: Prisma.TransactionClient, branchId: string, name: string, phone: string, abhaId?: string) {
    const identity = patientIdentity(name, phone);
    const submittedAbha = abhaKey(abhaId);
    if (identity) await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`patient-identity:${branchId}:${identity.phone}`}))`;
    if (submittedAbha) await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`patient-abha:${branchId}:${submittedAbha}`}))`;
    const holders = submittedAbha ? await this.findAbhaHolders(tx, branchId, submittedAbha) : [];
    if (holders.length > 0 && !this.closestHolders(holders, identity).length) {
      throw new ConflictException({
        message: 'This ABHA number is already registered to another patient. Check the number, or find the patient by search.',
      });
    }
    const candidates = holders.length
      ? this.closestHolders(holders, identity)
      : identity ? await this.findSamePerson(tx, branchId, identity, submittedAbha) : [];
    if (candidates.length === 0) return;
    if (candidates.some((one) => candidates.some((other) => this.distinguishable(one, other)))) {
      throw new ConflictException({
        message: 'More than one patient matches these details. Search for the patient by name or phone and pick them from the list.',
      });
    }
    throw new ConflictException({
      message: `${candidates[0].name} (${candidates[0].phone}) is already registered in this branch.`,
      existingPatient: candidates[0],
    });
  }

  private hasNameAndPhone(patient: { name: string; phone: string }, identity: { phone: string; name: string }) {
    const held = patientIdentity(patient.name, patient.phone);
    return held?.name === identity.name && held?.phone === identity.phone;
  }

  private closestHolders<T extends { name: string; phone: string }>(holders: T[], identity: { phone: string; name: string } | null): T[] {
    if (!identity) return [];
    const sameName = (holder: T) => patientIdentity(holder.name, holder.phone)?.name.trim() === identity.name.trim();
    const samePhone = (holder: T) => patientIdentity(holder.name, holder.phone)?.phone === identity.phone;
    const both = holders.filter((holder) => sameName(holder) && samePhone(holder));
    if (both.length) return both;
    return holders.length === 1 && (sameName(holders[0]) || samePhone(holders[0])) ? holders : [];
  }

  private distinguishable(one: { name: string; phone: string; abhaId: string | null }, other: { name: string; phone: string; abhaId: string | null }) {
    const [a, b] = [patientIdentity(one.name, one.phone), patientIdentity(other.name, other.phone)];
    const [keyA, keyB] = [abhaKey(one.abhaId), abhaKey(other.abhaId)];
    return a?.name !== b?.name || a?.phone !== b?.phone || (keyA !== '' && keyB !== '' && keyA !== keyB);
  }

  private async findAbhaHolders(tx: Prisma.TransactionClient, branchId: string, key: string) {
    const sameDigits = await tx.$queryRaw<{ id: string; abhaId: string }[]>`
      SELECT id, "abhaId" FROM patients
      WHERE "branchId" = ${branchId} AND "isArchived" = false AND regexp_replace("abhaId", '[^0-9]', '', 'g') = ${key}`;
    const holders = sameDigits.filter((row) => abhaKey(row.abhaId) === key);
    return tx.patient.findMany({ where: { id: { in: holders.map((row) => row.id) } }, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] });
  }

  private async findSamePerson(tx: Prisma.TransactionClient, branchId: string, identity: { phone: string; name: string }, submittedAbha: string) {
    const sharingPhone = await tx.$queryRaw<{ id: string }[]>`
      SELECT id FROM patients
      WHERE "branchId" = ${branchId} AND "isArchived" = false AND regexp_replace(phone, '[^0-9]', '', 'g') = ${identity.phone}`;
    const sameName = (
      await tx.patient.findMany({ where: { id: { in: sharingPhone.map((row) => row.id) } }, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] })
    ).filter((patient) => this.hasNameAndPhone(patient, identity));
    if (!submittedAbha) return sameName;
    const exact = sameName.filter((patient) => abhaKey(patient.abhaId) === submittedAbha);
    return exact.length ? exact : sameName.filter((patient) => !abhaKey(patient.abhaId));
  }

  private async resolvePrimaryDoctor(doctorId: string | null | undefined, branchId: string): Promise<string | null> {
    if (!doctorId) return null;
    const doctor = await this.prisma.user.findFirst({
      where: { id: doctorId, branchId, role: 'DOCTOR', isActive: true },
      select: { id: true },
    });
    if (!doctor) throw new BadRequestException('Primary doctor must be an active doctor in this branch');
    return doctor.id;
  }

  /**
   * @cc [owner:nareshshah139,label:product] recent-patient-active-encounters
   * A deleted visit MUST NOT qualify an older patient for recent-patient results
   * or their total count. Recent registration or an undeleted visit may qualify.
   */
  private patientOrderBy(field: Exclude<PatientSortField, 'lastVisit'>, direction: PatientSortOrder): Prisma.PatientOrderByWithRelationInput[] {
    const tiebreaker: Prisma.PatientOrderByWithRelationInput = { id: direction };
    if (field === 'name') return [{ name: direction }, tiebreaker];
    if (field === 'age') return [{ dob: { sort: direction === 'asc' ? 'desc' : 'asc', nulls: 'last' } }, tiebreaker];
    return [{ createdAt: direction }, tiebreaker];
  }

  private async findPageByLastVisit(where: Prisma.PatientWhereInput, direction: PatientSortOrder, skip: number, take: number) {
    const candidates = await this.prisma.patient.findMany({
      where,
      select: { id: true, visits: { where: { deletedAt: null }, orderBy: { createdAt: 'desc' }, take: 1, select: { createdAt: true } } },
    });
    const sign = direction === 'asc' ? 1 : -1;
    const keyed = candidates.map((c) => ({ id: c.id, at: c.visits[0]?.createdAt.getTime() ?? null }));
    keyed.sort((a, b) => {
      if (a.at === null && b.at !== null) return 1;
      if (b.at === null && a.at !== null) return -1;
      if (a.at !== b.at) return ((a.at as number) - (b.at as number)) * sign;
      return a.id < b.id ? -sign : a.id > b.id ? sign : 0;
    });
    const pageIds = keyed.slice(skip, skip + take).map((k) => k.id);
    const rows = await this.prisma.patient.findMany({ where: { id: { in: pageIds } }, select: PATIENT_LIST_SELECT });
    const byId = new Map(rows.map((r) => [r.id, r]));
    return pageIds.flatMap((id) => byId.get(id) ?? []);
  }

  async findAll(
    options: { page: number; limit: number; search?: string; gender?: string; consultationType?: string; dateRange?: string; primaryDoctorId?: string; sortBy?: PatientSortField; sortOrder?: PatientSortOrder },
    branchId: string,
  ) {
    const { page, limit, search, gender, consultationType, dateRange, primaryDoctorId, sortBy, sortOrder } = options;
    const skip = (page - 1) * limit;

    // Optimize search by requiring minimum 2 characters and using more efficient queries
    const searchTerm = search && search.trim().length >= 2 ? search.trim() : undefined;

    // Normalize gender to support inputs like M/F/O, male/female/other
    const normalizeGender = (g?: string): string | undefined => {
      if (!g) return undefined;
      const s = g.trim().toUpperCase();
      if (s === 'M') return 'MALE';
      if (s === 'F') return 'FEMALE';
      if (s === 'O') return 'OTHER';
      if (s === 'MALE' || s === 'FEMALE' || s === 'OTHER') return s;
      return undefined;
    };
    const normalizedGender = normalizeGender(gender);

    // Support historical data that may store gender as single-letter or different casing
    const genderVariants = normalizedGender
      ? [
          normalizedGender, // e.g., MALE
          normalizedGender[0], // e.g., M
          normalizedGender.toLowerCase(), // e.g., male
          normalizedGender[0].toLowerCase(), // e.g., m
          `${normalizedGender[0]}${normalizedGender.slice(1).toLowerCase()}`, // e.g., Male
        ]
      : undefined;

    // Compute date-range cutoff for "registered or visited within" filter
    let dateRangeCutoff: Date | undefined;
    if (dateRange === 'LAST_1_WEEK') {
      dateRangeCutoff = new Date();
      dateRangeCutoff.setDate(dateRangeCutoff.getDate() - 7);
    } else if (dateRange === 'LAST_1_MONTH') {
      dateRangeCutoff = new Date();
      dateRangeCutoff.setMonth(dateRangeCutoff.getMonth() - 1);
    }

    const andConditions: any[] = [];

    if (dateRangeCutoff) {
      andConditions.push({
        OR: [
          { createdAt: { gte: dateRangeCutoff } },
          { visits: { some: { deletedAt: null, createdAt: { gte: dateRangeCutoff } } } },
        ],
      });
    }

    if (searchTerm) {
      andConditions.push({
        OR: [
          { name: { contains: searchTerm, mode: 'insensitive' } },
          ...this.phoneSearchClauses(searchTerm),
          { abhaId: { contains: searchTerm } },
          { patientCode: { startsWith: searchTerm.toUpperCase() } },
          { email: { contains: searchTerm, mode: 'insensitive' } },
        ],
      });
    }

    const where = {
      branchId,
      isArchived: false,
      ...(genderVariants ? { gender: { in: genderVariants } } : {}),
      ...(consultationType ? { consultationType } : {}),
      ...(primaryDoctorId ? { primaryDoctorId } : {}),
      ...(andConditions.length > 0 ? { AND: andConditions } : {}),
    } as any;

    const sortDirection: PatientSortOrder = sortOrder ?? 'desc';
    const sortField: PatientSortField = sortBy ?? 'createdAt';

    const [patients, total] = await Promise.all([
      sortField === 'lastVisit'
        ? this.findPageByLastVisit(where, sortDirection, skip, limit)
        : this.prisma.patient.findMany({
            where,
            skip,
            take: limit,
            orderBy: this.patientOrderBy(sortField, sortDirection),
            select: PATIENT_LIST_SELECT,
          }),
      this.prisma.patient.count({ where }),
    ]);

    return {
      data: patients.map(({ visits, ...patient }) => ({ ...patient, lastVisitAt: visits[0]?.createdAt ?? null })),
      meta: {
        page,
        limit,
        total,
        totalPages: Math.ceil(total / limit),
      },
    };
  }

  /**
   * @cc [owner:nareshshah139,label:security] patient-bulk-export
   * A bulk patient export MUST be refused with 403, returning no patient data, unless the caller holds
   * patients:export under the grants the permission guard applies (by default OWNER, ADMIN, MANAGER
   * and DOCTOR only), while the paginated list stays open to clinic staff. Every export it returns
   * MUST first write exactly one audit entry holding the caller, branch, row count and filters,
   * never patient data, and a failed audit write MUST fail the export.
   */
  async exportAll(
    filters: Omit<Parameters<PatientsService['findAll']>[0], 'page' | 'limit'>,
    viewer: { id: string; branchId: string; role: string },
  ) {
    const grants = await viewerGrants(this.prisma, viewer);
    if (!grants.has(PATIENT_EXPORT_PERMISSION)) {
      throw new ForbiddenException(`Exporting patients needs the ${PATIENT_EXPORT_PERMISSION} permission`);
    }
    const result = await this.findAll({ ...filters, page: 1, limit: PATIENT_EXPORT_LIMIT }, viewer.branchId);
    await this.prisma.auditLog.create({
      data: {
        userId: viewer.id,
        branchId: viewer.branchId,
        action: 'PATIENTS_EXPORTED',
        entity: 'Patient',
        entityId: 'BULK',
        newValues: JSON.stringify({
          count: result.data.length,
          total: result.meta.total,
          filters: {
            gender: filters.gender ?? null,
            consultationType: filters.consultationType ?? null,
            dateRange: filters.dateRange ?? null,
            primaryDoctorId: filters.primaryDoctorId ?? null,
            searched: Boolean(filters.search),
          },
        }),
      },
    });
    return result;
  }

  /**
   * @cc [owner:nareshshah139,label:product] patient-active-visit-preview
   * Patient detail MUST exclude deleted visits before choosing its latest five
   * visits, so deleted encounters neither appear nor displace active encounters.
   */
  async findOne(id: string, branchId: string) {
    const patient = await this.prisma.patient.findFirst({
      where: { id, branchId },
      select: {
        id: true,
        patientCode: true,
        abhaId: true,
        name: true,
        gender: true,
        dob: true,
        age: true,
        phone: true,
        email: true,
        address: true,
        city: true,
        state: true,
        pincode: true,
        emergencyContact: true,
        allergies: true,
        photoUrl: true,
        primaryDoctorId: true,
        primaryDoctor: { select: { id: true, firstName: true, lastName: true } },
        referralSource: true,
        referralDoctorName: true,
        secondaryPhone: true,
        maritalStatus: true,
        bloodGroup: true,
        occupation: true,
        guardianName: true,
        medicalHistory: true,
        consultationType: true,
        portalUserId: true,
        branchId: true,
        isArchived: true,
        archivedAt: true,
        createdAt: true,
        updatedAt: true,
        appointments: {
          orderBy: { date: 'desc' },
          take: 5,
        },
        visits: {
          where: { deletedAt: null },
          orderBy: { createdAt: 'desc' },
          take: 5,
        },
        portalUser: { select: portalUserSelect },
      },
    });
    if (!patient) throw new NotFoundException('Patient not found');
    return patient;
  }

  async getNextAppointment(patientId: string, branchId: string) {
    const { rows } = await readUpcomingAppointments(
      this.prisma,
      { patientId, branchId },
      1,
      {
        doctor: { select: { firstName: true, lastName: true } },
        room: { select: { name: true } },
      },
    );
    return rows[0] ?? null;
  }

  async sendAppointmentReminder(patientId: string, branchId: string) {
    const patient = await this.prisma.patient.findFirst({ where: { id: patientId, branchId } });
    if (!patient) throw new NotFoundException('Patient not found');

    const appt = await this.getNextAppointment(patientId, branchId);
    if (!appt) throw new NotFoundException('No upcoming appointment found');

    if (!patient.phone) throw new BadRequestException('Patient has no phone number');

    const doctorName = `Dr. ${[appt.doctor?.firstName || '', appt.doctor?.lastName || ''].join(' ').trim()}`.trim();
    const humanDate = displayUtcDate(appt.date);
    const summaryLines = [
      `Hello ${patient.name},`,
      '',
      `Reminder: Appointment with ${doctorName} on ${humanDate} at ${appt.slot}.`,
    ];
    if (typeof appt.tokenNumber === 'number') summaryLines.push(`Token: #${appt.tokenNumber}`);
    if (appt.room?.name) summaryLines.push(`Room: ${appt.room.name}`);
    summaryLines.push('', 'Please arrive 10 minutes early.');
    const text = summaryLines.join('\n');

    // Format phone number as E.164 for WhatsApp (add + prefix)
    // Phone is stored without +, so we add it for E.164 format
    const e164 = patient.phone.startsWith('+') ? patient.phone : `+${patient.phone}`;
    await this.notifications.sendWhatsApp({ toPhoneE164: e164, text });

    return { success: true };
  }

  async update(id: string, updatePatientDto: UpdatePatientDto, branchId: string) {
    const current = await this.findOne(id, branchId);

    const { dob, age, phone, primaryDoctorId, referralDoctorName, ...rest } = updatePatientDto as any;
    const updateData: any = { ...rest };
    if (rest.referralSource !== undefined || referralDoctorName !== undefined) {
      updateData.referralDoctorName = referringDoctor(
        rest.referralSource === undefined ? current.referralSource : rest.referralSource,
        referralDoctorName === undefined ? current.referralDoctorName : referralDoctorName,
      );
    }
    if (primaryDoctorId !== undefined) {
      updateData.primaryDoctorId = await this.resolvePrimaryDoctor(primaryDoctorId, branchId);
    }

    if (age != null) {
      updateData.age = age;
      if (!dob) {
        updateData.dob = this.ageToApproximateDob(age);
      }
    }

    if (dob) {
      updateData.dob = new Date(dob as any);
      if (age == null) {
        const now = new Date();
        const d = new Date(dob);
        let computed = now.getFullYear() - d.getFullYear();
        const m = now.getMonth() - d.getMonth();
        if (m < 0 || (m === 0 && now.getDate() < d.getDate())) computed--;
        if (computed >= 0) updateData.age = computed;
      }
    }

    if (phone !== undefined) {
      updateData.phone = this.normalizePhone(phone);
    }

    return this.prisma.patient.update({
      where: { id },
      data: updateData,
    });
  }

  async archive(id: string, branchId: string) {
    const patient = await this.prisma.patient.findFirst({ where: { id, branchId } });
    if (!patient) throw new NotFoundException('Patient not found');
    if ((patient as any).isArchived) return { message: 'Already archived' };

    await this.prisma.patient.update({
      where: { id },
      data: { isArchived: true, archivedAt: new Date() } as any,
    });
    return { message: 'Patient archived' };
  }

  async unarchive(id: string, branchId: string) {
    const patient = await this.prisma.patient.findFirst({ where: { id, branchId } });
    if (!patient) throw new NotFoundException('Patient not found');
    if (!(patient as any).isArchived) return { message: 'Already active' };

    await this.prisma.patient.update({
      where: { id },
      data: { isArchived: false, archivedAt: null } as any,
    });
    return { message: 'Patient restored' };
  }

  /**
   * @cc [owner:nareshshah139,label:security;product] link-existing-portal-account
   * Email-only linking MUST resolve exactly one existing patient account in the same branch.
   * A linked patient or account MUST NOT be reassigned, including under concurrent requests.
   */
  async linkUser(patientId: string, dto: LinkPatientUserDto, branchId: string) {
    const patient = await this.prisma.patient.findFirst({ where: { id: patientId, branchId } });
    if (!patient) throw new NotFoundException('Patient not found');

    if (patient.portalUserId) {
      throw new ConflictException('Patient is already linked to a user');
    }

    let userIdToLink: string | undefined = dto.userId;

    if (!userIdToLink && dto.email && !dto.password && !dto.firstName && !dto.lastName) {
      const matches = await this.prisma.user.findMany({
        where: { branchId, role: UserRole.PATIENT, email: { equals: dto.email.trim(), mode: 'insensitive' } },
        select: { id: true }, take: 2,
      });
      if (matches.length === 0) throw new NotFoundException('No patient portal account with this email exists in this branch');
      if (matches.length !== 1) throw new ConflictException('Multiple portal accounts match this email; use an account ID');
      userIdToLink = matches[0].id;
    }

    if (!userIdToLink) {
      // Validate minimal fields for creating a patient portal user
      if (!dto.email || !dto.password || !dto.firstName || !dto.lastName) {
        throw new BadRequestException('email, password, firstName, and lastName are required to create a new user');
      }

      // Create a new PATIENT user via UsersService to reuse hashing/validations
      const created = await this.usersService.createPatientPortalUser(
        {
          firstName: dto.firstName,
          lastName: dto.lastName,
          email: dto.email,
          password: dto.password,
          phone: dto.phone,
        },
        branchId,
      );
      userIdToLink = created.id;
    }
    {
      // Ensure the existing user is valid and of PATIENT role
      const existing = await this.prisma.user.findFirst({ where: { id: userIdToLink, branchId } });
      if (!existing) throw new NotFoundException('User not found in this branch');
      if (existing.role !== UserRole.PATIENT) {
        throw new BadRequestException('User must have PATIENT role to be linked');
      }

      // Ensure not already linked to another patient
      const alreadyLinked = await this.prisma.patient.findFirst({ where: { portalUserId: userIdToLink } });
      if (alreadyLinked) throw new ConflictException('This user is already linked to another patient');
    }

    try {
      const changed = await this.prisma.patient.updateMany({
        where: { id: patientId, branchId, portalUserId: null },
        data: { portalUserId: userIdToLink },
      });
      if (changed.count !== 1) throw new ConflictException('Patient is already linked to a user');
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
        throw new ConflictException('This user is already linked to another patient');
      }
      throw error;
    }
    return this.prisma.patient.findFirstOrThrow({ where: { id: patientId, branchId }, include: { portalUser: { select: portalUserSelect } } });
  }

  async unlinkUser(patientId: string, branchId: string) {
    const patient = await this.prisma.patient.findFirst({ where: { id: patientId, branchId } });
    if (!patient) throw new NotFoundException('Patient not found');

    return this.prisma.patient.update({
      where: { id: patientId },
      data: { portalUserId: null },
      include: { portalUser: { select: portalUserSelect } },
    });
  }

  async getPortalUser(patientId: string, branchId: string) {
    const patient = await this.prisma.patient.findFirst({
      where: { id: patientId, branchId },
      include: { portalUser: { select: portalUserSelect } },
    });
    if (!patient) throw new NotFoundException('Patient not found');
    return patient.portalUser;
  }
}
