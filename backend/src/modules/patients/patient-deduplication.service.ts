import { Injectable, Logger } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { Patient, Prisma } from '@prisma/client';
import { PrismaService } from '../../shared/database/prisma.service';
import { abhaKey, patientIdentity } from './patient-identity';

type DuplicatePatientCandidate = {
  id: string;
  branchId: string;
  name: string;
  phone: string;
  createdAt: Date;
};

type MergeSummary = {
  skipped: boolean;
  duplicateGroupsFound: number;
  duplicateGroupsMerged: number;
  patientsArchived: number;
  visitsRenumbered: number;
};

type MergeRunResult = MergeSummary | { failure: unknown };

const MERGE_RUN_TIMEOUT_MS = 24 * 60 * 60 * 1000;

@Injectable()
export class PatientDeduplicationService {
  private readonly logger = new Logger(PatientDeduplicationService.name);
  private readonly advisoryLockKey = 8042601;

  constructor(private readonly prisma: PrismaService) {}

  @Cron('0 */6 * * *', {
    name: 'merge-duplicate-patients',
    timeZone: 'Asia/Kolkata',
  })
  async handleDuplicatePatientMergeCron() {
    await this.runDuplicatePatientMergeJob();
  }

  /**
   * @cc [owner:nareshshah139,label:reliability] merge-runs-one-at-a-time
   * A run MUST skip, reading and writing no patient rows, while another process holds the merge
   * advisory lock.
   */
  /**
   * @cc [owner:nareshshah139,label:reliability] merge-lock-released-after-run
   * The merge lock MUST be held only by one transaction that spans the run, so Postgres releases it
   * when the run ends, fails or loses its connection, and the next run in any process can proceed.
   * A run that outlives the 24-hour transaction timeout MUST stop merging and log the failure.
   */
  async runDuplicatePatientMergeJob(): Promise<MergeSummary> {
    return this.prisma.$transaction(
      async (lockTx) => {
        const rows = await lockTx.$queryRaw<Array<{ locked: boolean }>>`
          SELECT pg_try_advisory_xact_lock(${this.advisoryLockKey}) AS locked
        `;
        if (!rows[0]?.locked) {
          this.logger.debug('Skipping duplicate patient merge job because another instance holds the advisory lock.');
          return {
            skipped: true,
            duplicateGroupsFound: 0,
            duplicateGroupsMerged: 0,
            patientsArchived: 0,
            visitsRenumbered: 0,
          };
        }
        return this.mergeAllDuplicateGroups(lockTx);
      },
      { timeout: MERGE_RUN_TIMEOUT_MS },
    )
      .then((result) => {
        if ('failure' in result) throw result.failure;
        if (result.duplicateGroupsFound > 0) {
          this.logger.log(
            `Duplicate patient merge job completed. Groups found=${result.duplicateGroupsFound}, merged=${result.duplicateGroupsMerged}, archived=${result.patientsArchived}, visitsRenumbered=${result.visitsRenumbered}`,
          );
        }
        return result;
      })
      .catch((error: unknown) => {
        if ((error as { code?: string })?.code === 'P2028') {
          this.logger.error('Duplicate patient merge job outlived its lock transaction; the merge stopped.');
        } else {
          this.logger.error('Automatic duplicate patient merge job failed.', error instanceof Error ? error.stack : undefined);
        }
        throw error;
      });
  }

  private async mergeAllDuplicateGroups(tx: Prisma.TransactionClient): Promise<MergeRunResult> {
    const candidates = await tx.patient.findMany({
      where: { isArchived: false },
      select: {
        id: true,
        branchId: true,
        name: true,
        phone: true,
        createdAt: true,
      },
    });

    const duplicateGroups = this.findDuplicateGroups(candidates);
    if (duplicateGroups.length === 0) {
      this.logger.debug('No duplicate patient groups found for automatic merge.');
      return {
        skipped: false,
        duplicateGroupsFound: 0,
        duplicateGroupsMerged: 0,
        patientsArchived: 0,
        visitsRenumbered: 0,
      };
    }

    let duplicateGroupsMerged = 0;
    let patientsArchived = 0;
    let visitsRenumbered = 0;

    let firstFailure: { failure: unknown } | undefined;
    for (const groupIds of duplicateGroups) {
      await tx.$executeRaw`SAVEPOINT patient_merge_group`;
      try {
        const result = await this.mergeDuplicateGroup(tx, groupIds);
        if (result.archivedPatients > 0) {
          duplicateGroupsMerged += 1;
          patientsArchived += result.archivedPatients;
          visitsRenumbered += result.visitsRenumbered;
        }
      } catch (error) {
        await tx.$executeRaw`ROLLBACK TO SAVEPOINT patient_merge_group`;
        this.logger.error(`Merging duplicate patients ${groupIds.join(', ')} failed; going on with the next group.`, error instanceof Error ? error.stack : undefined);
        firstFailure ??= { failure: error };
      }
      await tx.$executeRaw`RELEASE SAVEPOINT patient_merge_group`;
    }
    return firstFailure ?? {
      skipped: false,
      duplicateGroupsFound: duplicateGroups.length,
      duplicateGroupsMerged,
      patientsArchived,
      visitsRenumbered,
    };
  }

  /**
   * @cc [owner:nareshshah139,label:atomicity] merge-group-all-or-nothing
   * Each duplicate group MUST merge atomically: if any step fails, no linked row moves,
   * no patient is archived or patched, no visit is renumbered, and the run rejects with that error.
   */
  private async mergeDuplicateGroup(
    tx: Prisma.TransactionClient,
    groupIds: string[],
  ): Promise<{ archivedPatients: number; visitsRenumbered: number }> {
    const patients = await tx.patient.findMany({
      where: {
        id: { in: groupIds },
        isArchived: false,
      },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    });

    if (patients.length < 2) {
      return { archivedPatients: 0, visitsRenumbered: 0 };
    }

    if (new Set(patients.map((patient) => abhaKey(patient.abhaId)).filter(Boolean)).size > 1) {
      this.logger.warn(
        `Skipping duplicate patients ${patients.map((patient) => patient.id).join(', ')}: they carry different ABHA IDs, so they may be different people.`,
      );
      return { archivedPatients: 0, visitsRenumbered: 0 };
    }

    let canonical = patients[0];
    const duplicates = patients.slice(1);
    let archivedPatients = 0;

    for (const duplicate of duplicates) {
      canonical = await this.mergePatientIntoCanonical(tx, canonical, duplicate);
      archivedPatients += 1;
    }

    const visitsRenumbered = await this.renumberVisitsForPatient(tx, canonical.id);
    return { archivedPatients, visitsRenumbered };
  }

  /**
   * @cc [owner:nareshshah139,label:integrity] merge-repoints-patient-relations
   * Every row of every model with a foreign key to Patient MUST move from the archived duplicate to
   * the kept patient, and rows of other patients MUST NOT move. A new patient-linked model MUST be
   * repointed here or added to the reviewed exclusions in patient-merge.coverage.spec.ts.
   */
  /**
   * @cc [owner:nareshshah139,label:integrity] merge-repoints-unlinked-patient-ids
   * Rows that store a patientId without a Prisma relation (PharmacyDispenseTask) MUST also move to
   * the kept patient.
   */
  private async mergePatientIntoCanonical(
    tx: Prisma.TransactionClient,
    canonical: Patient,
    duplicate: Patient,
  ): Promise<Patient> {
    await tx.$executeRaw`
      SELECT id FROM patients WHERE id = ${duplicate.id} FOR NO KEY UPDATE
    `;
    const canonicalPatch = this.buildCanonicalPatch(canonical, duplicate);
    const movePortalUserId = !canonical.portalUserId && duplicate.portalUserId ? duplicate.portalUserId : null;

    if (duplicate.portalUserId) {
      await tx.patient.update({
        where: { id: duplicate.id },
        data: { portalUserId: null },
      });

      if (canonical.portalUserId && canonical.portalUserId !== duplicate.portalUserId) {
        this.logger.warn(
          `Duplicate patient ${duplicate.id} had a different portal user than canonical patient ${canonical.id}. Keeping canonical portal user and unlinking duplicate.`,
        );
      }
    }

    if (movePortalUserId) {
      canonicalPatch.portalUser = { connect: { id: movePortalUserId } };
    }

    const releasedIdentifiers: Prisma.PatientUpdateInput = {};
    if (canonicalPatch.abhaId) releasedIdentifiers.abhaId = null;
    if (canonicalPatch.patientCode) releasedIdentifiers.patientCode = null;
    if (Object.keys(releasedIdentifiers).length > 0) {
      await tx.patient.update({ where: { id: duplicate.id }, data: releasedIdentifiers });
    }

    if (Object.keys(canonicalPatch).length > 0) {
      canonical = await tx.patient.update({
        where: { id: canonical.id },
        data: canonicalPatch,
      });
    }

    const move = { where: { patientId: duplicate.id }, data: { patientId: canonical.id } };
    await tx.appointment.updateMany(move);
    await tx.visit.updateMany(move);
    await tx.consent.updateMany(move);
    await tx.deviceLog.updateMany(move);
    await tx.invoice.updateMany(move);
    await tx.labOrder.updateMany(move);
    await tx.newInvoice.updateMany(move);
    await tx.referral.updateMany(move);
    await tx.pharmacyInvoice.updateMany(move);
    await tx.draftAttachment.updateMany(move);
    await tx.experimentAssignment.updateMany(move);
    await tx.pharmacyDispenseTask.updateMany(move);

    await tx.patient.update({
      where: { id: duplicate.id },
      data: {
        isArchived: true,
        archivedAt: new Date(),
        portalUserId: null,
      },
    });

    this.logger.log(`Merged duplicate patient ${duplicate.id} into canonical patient ${canonical.id}.`);
    return canonical;
  }

  /**
   * @cc [owner:nareshshah139,label:integrity] merge-renumbers-kept-visits
   * After a merge the kept patient's visits MUST carry scribeJson visitNumber 1..n with no gaps or
   * repeats, ordered by appointment date, then creation time, keeping the other scribeJson fields.
   */
  private async renumberVisitsForPatient(tx: Prisma.TransactionClient, patientId: string): Promise<number> {
    const visits = await tx.visit.findMany({
      where: { patientId },
      include: {
        appointment: {
          select: { date: true },
        },
      },
    });

    const sortedVisits = [...visits].sort((left, right) => {
      const leftDate = left.appointment?.date?.getTime() ?? left.createdAt.getTime();
      const rightDate = right.appointment?.date?.getTime() ?? right.createdAt.getTime();
      if (leftDate !== rightDate) return leftDate - rightDate;
      if (left.createdAt.getTime() !== right.createdAt.getTime()) return left.createdAt.getTime() - right.createdAt.getTime();
      return left.id.localeCompare(right.id);
    });

    let updates = 0;

    for (const [index, visit] of sortedVisits.entries()) {
      const nextVisitNumber = index + 1;
      const scribeJson = this.parseJsonObject(visit.scribeJson);
      const currentVisitNumber = typeof scribeJson.visitNumber === 'number' ? scribeJson.visitNumber : Number(scribeJson.visitNumber);
      if (currentVisitNumber === nextVisitNumber) continue;

      await tx.visit.update({
        where: { id: visit.id },
        data: {
          scribeJson: JSON.stringify({
            ...scribeJson,
            visitNumber: nextVisitNumber,
          }),
        },
      });
      updates += 1;
    }

    return updates;
  }

  private findDuplicateGroups(candidates: DuplicatePatientCandidate[]): string[][] {
    const grouped = new Map<string, DuplicatePatientCandidate[]>();

    for (const candidate of candidates) {
      const key = this.buildDuplicateKey(candidate);
      if (!key) continue;
      const group = grouped.get(key) || [];
      group.push(candidate);
      grouped.set(key, group);
    }

    return [...grouped.values()]
      .filter((group) => group.length > 1)
      .map((group) =>
        group
          .sort((left, right) => {
            if (left.createdAt.getTime() !== right.createdAt.getTime()) {
              return left.createdAt.getTime() - right.createdAt.getTime();
            }
            return left.id.localeCompare(right.id);
          })
          .map((patient) => patient.id),
      );
  }

  private buildDuplicateKey(candidate: DuplicatePatientCandidate): string | null {
    const identity = patientIdentity(candidate.name, candidate.phone);
    return identity && `${candidate.branchId}:${identity.phone}:${identity.name}`;
  }

  private buildCanonicalPatch(canonical: Patient, duplicate: Patient): Prisma.PatientUpdateInput {
    const patch: Prisma.PatientUpdateInput = {};

    this.assignIfMissing(patch, 'patientCode', canonical.patientCode, duplicate.patientCode);
    if (!abhaKey(canonical.abhaId) && abhaKey(duplicate.abhaId)) patch.abhaId = duplicate.abhaId;
    this.assignIfMissing(patch, 'email', canonical.email, duplicate.email);
    this.assignIfMissing(patch, 'address', canonical.address, duplicate.address);
    this.assignIfMissing(patch, 'city', canonical.city, duplicate.city);
    this.assignIfMissing(patch, 'state', canonical.state, duplicate.state);
    this.assignIfMissing(patch, 'pincode', canonical.pincode, duplicate.pincode);
    this.assignIfMissing(patch, 'emergencyContact', canonical.emergencyContact, duplicate.emergencyContact);
    this.assignIfMissing(patch, 'photoUrl', canonical.photoUrl, duplicate.photoUrl);
    this.assignIfMissing(patch, 'referralSource', canonical.referralSource, duplicate.referralSource);
    if (duplicate.referralSource === 'DOCTOR' && (canonical.referralSource === 'DOCTOR' || !this.hasText(canonical.referralSource))) {
      this.assignIfMissing(patch, 'referralDoctorName', canonical.referralDoctorName, duplicate.referralDoctorName);
    }
    this.assignIfMissing(patch, 'secondaryPhone', canonical.secondaryPhone, duplicate.secondaryPhone);
    this.assignIfMissing(patch, 'maritalStatus', canonical.maritalStatus, duplicate.maritalStatus);
    this.assignIfMissing(patch, 'bloodGroup', canonical.bloodGroup, duplicate.bloodGroup);
    this.assignIfMissing(patch, 'occupation', canonical.occupation, duplicate.occupation);
    this.assignIfMissing(patch, 'guardianName', canonical.guardianName, duplicate.guardianName);
    this.assignIfMissing(patch, 'consultationType', canonical.consultationType, duplicate.consultationType);

    if (!canonical.dob && duplicate.dob) patch.dob = duplicate.dob;
    if (!canonical.age && duplicate.age) patch.age = duplicate.age;

    const mergedAllergies = this.mergeUniqueText(canonical.allergies, duplicate.allergies);
    if (mergedAllergies && mergedAllergies !== canonical.allergies) patch.allergies = mergedAllergies;

    const mergedMedicalHistory = this.mergeUniqueText(canonical.medicalHistory, duplicate.medicalHistory);
    if (mergedMedicalHistory && mergedMedicalHistory !== canonical.medicalHistory) patch.medicalHistory = mergedMedicalHistory;

    return patch;
  }

  private assignIfMissing(
    patch: Prisma.PatientUpdateInput,
    key: keyof Prisma.PatientUpdateInput,
    currentValue: string | null | undefined,
    incomingValue: string | null | undefined,
  ) {
    if (this.hasText(currentValue) || !this.hasText(incomingValue)) return;
    patch[key] = incomingValue?.trim();
  }

  private mergeUniqueText(primary: string | null | undefined, secondary: string | null | undefined): string | undefined {
    const parts = [primary, secondary]
      .map((value) => String(value || '').trim())
      .filter(Boolean);

    if (parts.length === 0) return undefined;

    const seen = new Set<string>();
    const merged = parts.filter((value) => {
      const key = value.toLowerCase();
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });

    return merged.join('\n');
  }

  private hasText(value: string | null | undefined): boolean {
    return Boolean(String(value || '').trim());
  }

  private parseJsonObject(value: string | null): Record<string, unknown> {
    if (!value) return {};
    try {
      const parsed = JSON.parse(value);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        return parsed as Record<string, unknown>;
      }
    } catch {
      // ignore malformed legacy JSON; we replace it with a safe object
    }
    return {};
  }
}
