'use client';
import { displayUtcDate, displayClinicDate } from '@/lib/date-display';
import { Spinner } from "@/components/ui/spinner";
import { TELE_VIDEO_DISCLAIMER, TELE_VIDEO_CONSENT_REQUIRED, type ConsultationType } from '@/lib/tele-consultation';
import React, { useCallback, useDeferredValue, useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal, flushSync } from 'react-dom';
import { placeDrugDropdown, samePlacement, type DropdownPlacement } from './drug-dropdown-position';
import type { VisitDetails } from '@/lib/types';
import { encounterTime } from '@/lib/patient-history';
import { recordDrugView } from '@/lib/drug-views';
import { matchBadge } from '@/lib/search-badge';
import { PRESCRIPTION_LETTERHEAD_URL, prescriptionLetterheadUrl, prescriptionPageMargin } from '@/lib/prescription-letterhead';
import { compactClinicalPatch, useClinicalState, acknowledgedVisitVersion } from '@/lib/clinical-patch';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Textarea } from '@/components/ui/textarea';
import { Badge } from '@/components/ui/badge';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/components/ui/tooltip';
import { ToastAction, keepToastsAbove } from '@/components/ui/toast';
import { useOnExaminationPanel } from '@/components/visits/on-examination-panel';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { AlertCircle, CalendarDays, ChevronDown, ChevronRight, ChevronUp, FlaskConical, Languages, Mic, MicOff, MoreHorizontal, Pill, Plus, RotateCcw, Sparkles, Trash2, Wand2, X } from 'lucide-react';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger, DropdownMenuLabel } from '@/components/ui/dropdown-menu';
import { apiClient } from '@/lib/api';
import { newRequestId } from '@/lib/api-diagnostics';
import { track } from '@/lib/analytics';
import { ManageClinicInvestigations, hasInvestigation, mergeInvestigationOptions, sameInvestigation, tidyInvestigationName, useClinicInvestigations, type ClinicInvestigation } from './ClinicInvestigations';
import { handleUnauthorizedRedirect } from '@/lib/authRedirect';
import { getErrorMessage, getISTDateString } from '@/lib/utils';
import { useToast } from '@/hooks/use-toast';
import { ensureGlobalPrintStyles } from '@/lib/printStyles';
import { inferFrequencyFromDosePattern, inferTimingFromDosePattern, PERIODIC_FREQUENCY_OPTIONS, getAllFrequencyOptions, addCustomFrequency, getTimingOptionsForFrequency, TIMING_OPTIONS, getAllTimingOptions, addCustomTiming, getAllDosePatternOptions, addCustomDosePattern, getAllDurationUnitOptions, addCustomDurationUnit } from '@/lib/frequency';
import { printedInstructions, printedMedicineName, titleCaseDisplay } from '@/lib/medicine-names';
import { buildLearnedPrescriptionPlan, type LearnedPlanSuggestion } from '@/lib/prescription-learning';
import { editRegimenRow, beginRegimenSelection, applyRegimenSuggestion, acceptRegimenField, regimenLabels, type RegimenField, type RegimenRow } from '@/lib/medicine-regimen-defaults';
import { appendSpeechToText, type SpeechToTextPreference } from '@/lib/speech-to-text';
import { useSpeechToTextRecorder } from '@/hooks/useSpeechToTextRecorder';
import { useVoiceBarForm } from '@/components/voice/VoiceBarProvider';
import { applyVoiceFillRegistry, voiceDraftLines, type VoiceFillFields } from '@/lib/voice-fill';
import { visitVoiceRegistry, type ExtraVitalsPatch } from '@/lib/voice-fill-visit';
import { applySpokenPrescriptionItems, inventoryNamesOf, spokenPrescriptionDraftLines } from '@/lib/voice-fill-prescription';
import { usePrescriptionSignature } from '@/hooks/usePrescriptionSignature';
import { localMobile } from '@/components/pharmacy/sales/sales-register-model';
import { useDoctorLetterhead } from '@/hooks/useDoctorLetterhead';
import { PRINT_FIT_MIN_FONT_PX, PRINT_FIT_STEPS, fitPrintMarkup, pageContentBoxPx } from '@/lib/print-fit';
import { billHref } from '@/components/pharmacy/sales/sales-bill-model';
import { AddRowBelowButton, RemoveRowButton, WrappingTextField, insertBlankBelow, rowDescription, rxLayout, rxSelect, rxStock } from './rx-table';
import { loadPatientHistory, visitEntries } from './usePatientHistory';
import { prescriptionLabel } from '@/lib/prescription-labels';
import { pdfFileName } from '@/lib/pdf-file-name';
import { useConfirm } from '@/components/ui/confirm-dialog';
import { findLastVisit, type LastVisit } from '@/lib/last-visit';
import { CarriedForwardNotice, LastVisitOffer, plural, visitSource, type PendingCarry } from './LastVisitCarry';
import { addDays } from '@/lib/date-ranges';
// ID format validation is relaxed; backend accepts string IDs (cuid/uuid/custom)

const rx = rxLayout.prescription;
const rxTemplate = rxLayout.template;

// Minimal local types aligned with backend DTO enums
type Language = 'EN' | 'TE' | 'HI';

type PrintLineSpacing = 'normal' | 'compact' | 'tight';
const PRINT_LINE_SPACING_OPTIONS: Array<{ value: PrintLineSpacing; label: string }> = [
  { value: 'normal', label: 'Normal' },
  { value: 'compact', label: 'Compact' },
  { value: 'tight', label: 'Tight' },
];

// Continuation pages start about one line lower than page 1 so they breathe
// under the letterhead. Paged.js gives them this much extra bottom margin so
// the nudge never pushes text into the real bottom margin.
/**
 * @cc [owner:nareshshah139,label:product] continuation-pages-keep-bottom-margin
 * Continuation pages MAY be moved down to clear the letterhead, and a printer
 * profile MAY move content down, but no printed line MAY end inside the bottom
 * margin. Pagination MUST reserve the space these moves take.
 */
const CONTINUATION_NUDGE_PX = 36;
const CONTINUATION_RESERVE_PX = 48;
const PRINT_PX_PER_MM = 96 / 25.4;
const SUGGESTION_CLASS = 'w-full px-3 py-1 text-left text-sm hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring';

const VOICE_FIELDS = {
  chiefComplaints: 'patient-preferred',
  objective: 'full-transcript',
} as const satisfies Record<string, SpeechToTextPreference>;
type VoiceField = keyof typeof VOICE_FIELDS;

type DosageUnit = 'MG' | 'ML' | 'MCG' | 'IU' | 'TABLET' | 'CAPSULE' | 'DROP' | 'SPRAY' | 'PATCH' | 'INJECTION';

type Frequency = string;

type DurationUnit = string;

// Older saves converted an unentered dosage to zero via Number(''). Only use
// this at stored-data boundaries; a new explicit zero must still be validated.
function restoreLegacyDosage<T>(dosage: T): T | '' {
  return dosage == null || dosage === 0 ||
    (typeof dosage === 'string' && (dosage.trim() === '' || Number(dosage) === 0))
    ? '' : dosage;
}

// Use centralized options from lib/frequency

type LastPrescription = { visitId: string; date: number; items: PrescriptionItemForm[] };

type CarrySlot = { id: string; kind: string; section: string; from: string | boolean; current: string | boolean; set: (next: any) => void; cleared: string | boolean };
type CarriedFromLastVisit = { patientId: string; source: string; badge: string; values: Record<string, string | boolean>; kinds: string[]; rows: Record<string, string> };

const rxItemKey = (m: { drugName: string; frequency: string; dosePattern?: string; timing?: string; duration: number | ''; durationUnit: string }) =>
  `${m.drugName.toLowerCase()}|${m.frequency}|${m.dosePattern || ''}|${m.timing || ''}|${m.duration}|${m.durationUnit}`;

interface PrescriptionItemForm extends RegimenRow {
  drugName: string;
  genericName?: string;
  brandName?: string;
  dosage: number | '';
  dosageUnit: DosageUnit;
  frequency: Frequency;
  dosePattern?: string;
  duration: number | '';
  durationUnit: DurationUnit;
  instructions?: string;
  route?: string;
  timing?: string;
  quantity?: number | '';
  notes?: string;
  isGeneric?: boolean;
  applicationSite?: string;
  applicationAmount?: string;
  dayPart?: string;
  leaveOn?: boolean;
  washOffAfterMinutes?: number | '';
  taperSchedule?: string;
  weightMgPerKgPerDay?: number | '';
  calculatedDailyDoseMg?: number | '';
  pregnancyWarning?: boolean;
  photosensitivityWarning?: boolean;
  foodInstructions?: string;
  pulseRegimen?: string;
  carryId?: string;
}

const printedDuration = (it: { duration?: number | '' | null; durationUnit?: string }) =>
  it.duration === '' || it.duration == null ? '' : `${it.duration} ${String(it.durationUnit || '').toLowerCase()}`;

const toItemPayload = (it: PrescriptionItemForm) => ({
  drugName: it.drugName,
  drugId: it.drugId || undefined,
  inventoryItemId: it.inventoryItemId || undefined,
  genericName: it.genericName || undefined,
  brandName: it.brandName || undefined,
  dosage: it.dosage === '' || it.dosage == null ? undefined : Number(it.dosage),
  dosageUnit: it.dosageUnit,
  frequency: it.frequency,
  dosePattern: it.dosePattern || undefined,
  notes: it.notes || undefined,
  duration: it.duration === '' || it.duration == null ? undefined : Number(it.duration),
  durationUnit: it.durationUnit,
  instructions: it.instructions || undefined,
  route: it.route || undefined,
  timing: it.timing || undefined,
  quantity: it.quantity ? Number(it.quantity) : undefined,
  isGeneric: it.isGeneric ?? true,
  applicationSite: it.applicationSite || undefined,
  applicationAmount: it.applicationAmount || undefined,
  dayPart: it.dayPart || undefined,
  leaveOn: typeof it.leaveOn === 'boolean' ? it.leaveOn : undefined,
  washOffAfterMinutes: it.washOffAfterMinutes !== '' ? Number(it.washOffAfterMinutes) : undefined,
  taperSchedule: it.taperSchedule || undefined,
  weightMgPerKgPerDay: it.weightMgPerKgPerDay !== '' ? Number(it.weightMgPerKgPerDay) : undefined,
  calculatedDailyDoseMg: it.calculatedDailyDoseMg !== '' ? Number(it.calculatedDailyDoseMg) : undefined,
  pregnancyWarning: typeof it.pregnancyWarning === 'boolean' ? it.pregnancyWarning : undefined,
  photosensitivityWarning: typeof it.photosensitivityWarning === 'boolean' ? it.photosensitivityWarning : undefined,
  foodInstructions: it.foodInstructions || undefined,
  pulseRegimen: it.pulseRegimen || undefined,
});

const rowSnapshot = (it: PrescriptionItemForm) => JSON.stringify(toItemPayload(it));

interface Props {
  consultationType?: ConsultationType;
  teleVideoConsent?: boolean;
  patientId: string;
  visitId: string | null;
  doctorId: string;
  doctorName?: string;
  userRole?: string;
  onCreated?: (id?: string) => void;
  onClinicalDataChange?: (patch: Record<string, unknown>) => void;
  getClinicalSavePatch?: () => Record<string, unknown>;
  onVisitSaved?: (visit: Partial<VisitDetails>) => void;
  onClinicalConflict?: () => void;
  shouldPersistDraft?: () => boolean;
  initialVisitSnapshot?: VisitDetails;
  onBeforeExport?: () => Promise<string>;
  onPreview?: () => void;
  reviewDate?: string;
  printBgUrl?: string;
  printTopMarginPx?: number;
  printLeftMarginPx?: number;
  printRightMarginPx?: number;
  printBottomMarginPx?: number;
  contentOffsetXPx?: number;
  contentOffsetYPx?: number;
  onChangeReviewDate?: (v: string) => void;
  refreshKey?: number;
  standalone?: boolean;
  standaloneReason?: string;
  includeSections?: Record<string, boolean>;
  onChangeIncludeSections?: (next: Record<string, boolean>) => void;
  ensureVisitId?: () => Promise<string>;
  holdVisitSave?: <T>(write: () => Promise<T>) => Promise<T | undefined>;
  readOnly?: boolean;
  syncPrescriptionRef?: React.Ref<(savedVisitId: string) => Promise<void>>;
  pendingCarryRef?: React.Ref<() => PendingCarry | null>;
  onItemsRebased?: () => void;
  onChangeChiefComplaints?: (value: string) => void;
  onChangeContentOffset?: (x: number, y: number) => void;
  designAids?: {
    enabled: boolean;
    showGrid: boolean;
    showRulers: boolean;
    snapToGrid: boolean;
    gridSizePx: number;
    nudgeStepPx: number;
  };
  paperPreset?: 'A4' | 'LETTER';
  grayscale?: boolean;
  bleedSafe?: { enabled: boolean; safeMarginMm: number };
  frames?: { enabled: boolean; headerHeightMm: number; footerHeightMm: number };
  onChangeFrames?: (next: Partial<{ enabled: boolean; headerHeightMm: number; footerHeightMm: number }>) => void;
  patient?: { id: string } | null;
  onSummaryChange?: (summary: ConsultationSummary) => void;
  vitalsExtra?: React.ReactNode;
  investigationResults?: (ordered: string[]) => React.ReactNode;
  toolbarTarget?: HTMLElement | null;
  /** Applies vitals this form does not own (temperature, respiratory rate, pain) and returns the undo. */
  applyExtraVitals?: (patch: ExtraVitalsPatch) => () => void;
}

export type ConsultationSummary = { complaint: boolean; diagnosis: boolean; plan: boolean; medicines: number; vitals: boolean };

// Hoisted, memoized collapsible section to prevent remounting on parent re-render
const CollapsibleSection = React.memo(function CollapsibleSection({
  title,
  section,
  children,
  badge,
  highlight = false,
  open,
  onOpenChange,
}: {
  title: string;
  section: string;
  children: React.ReactNode;
  badge?: string;
  highlight?: boolean;
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
}) {
  const headingId = `section-${section}-heading`;
  const contentId = `section-${section}-content`;
  const collapsible = open !== undefined;
  const expanded = open ?? true;
  return (
    <Card id={`consult-${section}`} data-tour={`consult-${section}`} className={`scroll-mt-40 gap-3 py-4 overflow-visible ${highlight ? 'bg-success-soft border-success-border' : ''}`}>
      <CardHeader className="px-5">
        <div
          className="flex items-center justify-between w-full"
          aria-controls={collapsible ? undefined : contentId}
          aria-labelledby={collapsible ? undefined : headingId}
        >
          <div className="flex items-center gap-2">
            <CardTitle id={headingId} className="text-base" role={collapsible ? 'heading' : undefined} aria-level={collapsible ? 2 : undefined}>
              {collapsible ? (
                <button
                  type="button"
                  className="flex items-center gap-1 rounded-sm text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  aria-expanded={expanded}
                  aria-controls={contentId}
                  onClick={() => onOpenChange?.(!expanded)}
                >
                  {expanded ? <ChevronDown className="h-4 w-4" aria-hidden="true" /> : <ChevronRight className="h-4 w-4" aria-hidden="true" />}
                  {title}
                </button>
              ) : (
                title
              )}
            </CardTitle>
            {badge && <Badge variant="outline" className="text-xs">{badge}</Badge>}
            {highlight && <div className="text-xs text-success-text">Auto-included in preview</div>}
          </div>
        </div>
      </CardHeader>
      <CardContent id={contentId} className="px-5 overflow-visible" hidden={!expanded}>
        {children}
      </CardContent>
    </Card>
  );
});

function printablePagesHtml(container: Element) {
  const pages = container.cloneNode(true) as Element;
  pages.querySelectorAll('[data-preview-overlay]').forEach(overlay => overlay.remove());
  return pages.innerHTML;
}

/**
 * @cc [owner:nareshshah139,label:product] compact-clinical-print-fields
 * Space-optimized print content MUST place Chief Complaints, Review Date and
 * Follow-up labels beside their values, with wrapped text aligned under the
 * value. Disabling it MUST restore the stacked headings and original labels;
 * fields without values MUST remain omitted in both layouts.
 */
/**
 * @cc [owner:nareshshah139,label:product] built-in-letterhead-page-flow
 * The supplied Dr. Praneeta Jain letterhead, used for her prescriptions, MUST repeat on every preview and export
 * page. Its continuation pages MUST use the same pagination margins without an
 * automatic downward shift; explicit user content offsets remain available.
 */
/**
 * @cc [owner:nareshshah139,label:product] optional-dose-and-review-date
 * Main medicine rows MUST omit numeric-dose and dosage-unit controls. Saving
 * other fields MUST preserve recorded dosage and dosageUnit values.
 */
/**
 * @cc [owner:nareshshah139,label:product] review-date-independent-validity
 * A clinical review date MUST NOT set or clear prescription validity.
 */
/**
 * @cc [owner:nareshshah139,label:product] personal-history-editing
 * Personal history MUST remain scoped to the selected patient and visit. Saved
 * drafts and edits, including clears, MUST take precedence over delayed prefill.
 */
/**
 * @cc [owner:nareshshah139,label:product] personal-history-printing
 * Empty or whitespace-only personal history MUST omit its print heading. A
 * nonempty value MUST use its own heading, inline in the space-optimized layout.
 */
/**
 * @cc [owner:nareshshah139,label:product] signature-preview-output
 * When Show signature is checked and the signature block is included, print,
 * download and shared PDFs MUST place the proportional image above the doctor's
 * name. Unchecking MUST remove it; exports MUST wait for updated pagination.
 */
/**
 * @cc [owner:nareshshah139,label:product] tele-video-preview-and-exports
 * Tele-video print content MUST include the consultation label beside the date
 * and the disclaimer above the signature, even when the signature is hidden.
 * Switching to In-person MUST remove both from regenerated preview and exports.
 */
/**
 * @cc [owner:nareshshah139,label:safety] learned-plan-autofill-needs-exact-diagnosis
 * Treatment MUST be filled automatically from a learned plan only when its diagnosis matches the
 * typed diagnosis exactly. A partial match MUST fill nothing until the clinician applies it, and
 * the suggestion MUST say whether the match is exact or partial.
 */
/**
 * @cc [owner:nareshshah139,label:safety] learned-plan-never-applies-to-an-unsettled-diagnosis
 * While the diagnosis input differs from the diagnosis the learned plan was built for, Reapply and
 * Fill missing only MUST write nothing, so a plan for the previous diagnosis is never applied.
 */
/**
 * @cc [owner:nareshshah139,label:safety] copied-line-frequency-never-guessed
 * A medicine copied from an earlier prescription MUST take its frequency from the line, else from a
 * dose pattern the shared parser reads. A line whose dose pattern cannot be read MUST get no
 * frequency; only a line with neither a frequency nor a dose pattern keeps the legacy once daily.
 */
/**
 * @cc [owner:nareshshah139,label:safety] picked-dose-pattern-never-keeps-a-default-frequency
 * Picking a dose pattern in a medicine row or a new-template row MUST set the frequency the shared
 * parser reads from it, else the pattern text itself, never a frequency left from before or a once
 * daily default, so a saved template prescribes what the clinician picked.
 */
/**
 * @cc [owner:nareshshah139,label:safety] learned-plan-forgets-the-previous-patient-and-doctor
 * When the patient or doctor changes, the editor MUST drop the previous patient's history and the
 * previous doctor's prescriptions before loading the new ones, so no learned plan is offered or
 * applied from them while the new sources load.
 */
/**
 * @cc [owner:nareshshah139,label:safety] removed-row-closes-its-medicine-search
 * Removing a medicine row MUST close any open medicine search, so matches typed for the removed row
 * can never be picked into the row that moves into its place.
 */
function PrescriptionBuilder({ consultationType, teleVideoConsent, patientId, visitId, doctorId, doctorName, userRole = 'DOCTOR', onCreated, onClinicalDataChange, getClinicalSavePatch, onVisitSaved, onClinicalConflict, shouldPersistDraft, initialVisitSnapshot, onBeforeExport, holdVisitSave, readOnly = false, syncPrescriptionRef, pendingCarryRef, onItemsRebased, onPreview, reviewDate, printBgUrl, printTopMarginPx, printLeftMarginPx, printRightMarginPx, printBottomMarginPx, contentOffsetXPx, contentOffsetYPx, onChangeReviewDate, refreshKey, standalone = false, standaloneReason, includeSections: includeSectionsProp, onChangeIncludeSections, ensureVisitId, onChangeChiefComplaints, onChangeContentOffset, designAids, paperPreset, grayscale, bleedSafe, frames, onChangeFrames, patient, onSummaryChange, vitalsExtra, investigationResults, toolbarTarget, applyExtraVitals }: Props) {
  const visitVersionRef = useRef<number | undefined>(undefined);
  const initialVisitSnapshotRef = useRef(initialVisitSnapshot);
  const dirtyClinicalFields = useRef(new Set<string>());
  const clinicalField = <T,>(field: string, value: T): T | undefined => Array.from(dirtyClinicalFields.current).some(path => path === field || path.startsWith(`${field}.`)) ? value : undefined;
  const { toast } = useToast();
  const [confirm, confirmDialog] = useConfirm();
  useEffect(() => { ensureGlobalPrintStyles(); }, []);
  const [language, setLanguage] = useState<Language>('EN');
  const [diagnosis, setDiagnosis, hydrateDiagnosis] = useClinicalState('', 'diagnosis', dirtyClinicalFields);
  const deferredDiagnosis = useDeferredValue(diagnosis);
  // Removed doctor's personal notes field from UI; retain no top-level notes state
  const [followUpInstructions, setFollowUpInstructions, hydrateFollowUpInstructions] = useClinicalState('', 'followUpInstructions', dirtyClinicalFields);

  const [items, setItems, hydrateItems] = useClinicalState<PrescriptionItemForm[]>([], 'items', dirtyClinicalFields);
  const [customSections, setCustomSections, hydrateCustomSections] = useClinicalState<Array<{ id: string; title: string; content: string }>>([], 'customSections', dirtyClinicalFields);
  const [procedureMetrics, setProcedureMetrics, hydrateProcedureMetrics] = useClinicalState<{ device?: string; wavelengthNm?: number | ''; fluenceJcm2?: number | ''; spotSizeMm?: number | ''; pulseMs?: number | ''; shots?: number | ''; cooling?: string; area?: string; peelAgent?: string; peelConcentration?: string; peelContactTimeMin?: number | ''; frosting?: string; needleDepthMm?: string; passes?: number | ''; anesthetic?: string }>({}, 'procedureMetrics', dirtyClinicalFields);

  // Allow creating a drug in DB for doctors, admins, pharmacists
  const canAddDrugToDB = useMemo(() => ['ADMIN', 'PHARMACIST', 'DOCTOR'].includes(String(userRole || '').toUpperCase()), [userRole]);
  const [addDrugOpen, setAddDrugOpen] = useState(false);
  const [newDrugForm, setNewDrugForm] = useState<{ name: string; manufacturerName: string; price: string; packSizeLabel: string }>({ name: '', manufacturerName: '', price: '', packSizeLabel: '' });
  const openAddDrugDialog = () => {
    // No global drug query anymore, start with empty form
    setNewDrugForm({ name: '', manufacturerName: '', price: '', packSizeLabel: '' });
    setAddDrugOpen(true);
  };
  const [activeRowIdx, setActiveRowIdx] = useState<number | null>(null);
  const pendingFocusRef = useRef<number | null>(null);
  // Custom option state for all extendable dropdowns
  const [frequencyOptions, setFrequencyOptions] = useState<string[]>(getAllFrequencyOptions());
  const [dosePatternOptions, setDosePatternOptions] = useState<string[]>(getAllDosePatternOptions());
  const [timingOptions, setTimingOptions] = useState<string[]>(getAllTimingOptions());
  const [durationUnitOptions, setDurationUnitOptions] = useState<string[]>(getAllDurationUnitOptions());

  type CustomDialogType = 'frequency' | 'dosePattern' | 'timing' | 'durationUnit' | null;
  const [customDialogType, setCustomDialogType] = useState<CustomDialogType>(null);
  const [customDialogInput, setCustomDialogInput] = useState('');
  const [customDialogRowIdx, setCustomDialogRowIdx] = useState<number | null>(null);
  const [customDialogIsTemplate, setCustomDialogIsTemplate] = useState(false);

  const openCustomDialog = (type: NonNullable<CustomDialogType>, rowIdx: number, isTemplate = false) => {
    setCustomDialogType(type);
    setCustomDialogInput('');
    setCustomDialogRowIdx(rowIdx);
    setCustomDialogIsTemplate(isTemplate);
  };

  const handleAddCustomOption = () => {
    const raw = customDialogInput.trim();
    if (!raw || customDialogRowIdx === null || !customDialogType) return;

    const updater = customDialogIsTemplate ? updateNewTplItem : updateItem;

    switch (customDialogType) {
      case 'frequency': {
        const val = raw.toUpperCase().replace(/\s+/g, '_');
        addCustomFrequency(val);
        setFrequencyOptions(getAllFrequencyOptions());
        updater(customDialogRowIdx, { frequency: val });
        break;
      }
      case 'dosePattern': {
        const val = raw.toLowerCase();
        addCustomDosePattern(val);
        setDosePatternOptions(getAllDosePatternOptions());
        updater(customDialogRowIdx, { dosePattern: val });
        break;
      }
      case 'timing': {
        addCustomTiming(raw);
        setTimingOptions(getAllTimingOptions());
        updater(customDialogRowIdx, { timing: raw });
        break;
      }
      case 'durationUnit': {
        const val = raw.toUpperCase().replace(/\s+/g, '_');
        addCustomDurationUnit(val);
        setDurationUnitOptions(getAllDurationUnitOptions());
        updater(customDialogRowIdx, { durationUnit: val });
        break;
      }
    }

    setCustomDialogInput('');
    setCustomDialogRowIdx(null);
    setCustomDialogType(null);
    setCustomDialogIsTemplate(false);
  };

  const customDialogMeta: Record<NonNullable<CustomDialogType>, { title: string; placeholder: string; hint: string }> = {
    frequency: { title: 'Add Custom Frequency', placeholder: 'e.g., Alternate Days, Twice Weekly', hint: 'Stored in uppercase with underscores.' },
    dosePattern: { title: 'Add Custom Dose Pattern', placeholder: 'e.g., 3-0-3, 1-1-1-1, stat', hint: 'Stored in lowercase.' },
    timing: { title: 'Add Custom Timing', placeholder: 'e.g., Bedtime, Before Sleep, After Snack', hint: 'Stored as entered.' },
    durationUnit: { title: 'Add Custom Duration Unit', placeholder: 'e.g., Doses, Cycles, Applications', hint: 'Stored in uppercase with underscores.' },
  };
  const handleCreateDrug = async () => {
    try {
      const payload: any = {
        name: (newDrugForm.name || '').trim(),
        manufacturerName: (newDrugForm.manufacturerName || '').trim(),
        price: Number(newDrugForm.price) || 0,
        packSizeLabel: (newDrugForm.packSizeLabel || '').trim() || 'unit',
        description: [
          'Added from Prescription Builder',
          patientId ? `patientId=${patientId}` : null,
          visitId ? `visitId=${visitId}` : null,
          doctorId ? `doctorId=${doctorId}` : null,
        ].filter(Boolean).join('; '),
      };
      if (!payload.name || !payload.manufacturerName) {
        toast({ variant: 'destructive', title: 'Missing details', description: 'Name and Manufacturer are required.' });
        return;
      }
      // Client-side duplicate pre-check by name+manufacturer (best-effort)
      try {
        const dupList: any = await apiClient.get('/drugs', { search: payload.name, limit: 20 });
        const items = Array.isArray(dupList) ? dupList : (Array.isArray((dupList as any)?.items) ? (dupList as any).items : (Array.isArray((dupList as any)?.data) ? (dupList as any).data : []));
        const hasDup = (items as any[]).some((d: any) => String(d?.name || '').toLowerCase() === payload.name.toLowerCase() && String(d?.manufacturerName || '').toLowerCase() === payload.manufacturerName.toLowerCase());
        if (hasDup) {
          toast({ variant: 'destructive', title: 'Duplicate detected', description: 'A drug with the same name and manufacturer already exists.' });
          return;
        }
      } catch {}
      const created: any = await apiClient.post('/drugs', payload);
      setAddDrugOpen(false);
      // Immediately add to current prescription items (add a new row)
      const newRow: PrescriptionItemForm = {
        drugName: created?.name || '',
        genericName: '',
        dosage: '',
        dosageUnit: 'TABLET',
        frequency: '',
        duration: '',
        durationUnit: 'DAYS',
        instructions: '',
        route: 'Oral',
        timing: '',
        quantity: '',
        isGeneric: true,
      };
      setItems(prev => [...prev, newRow]);
      toast({ variant: 'success', title: 'Drug added', description: 'Drug saved to database and added to prescription.' });
    } catch (e: any) {
      toast({ variant: 'destructive', title: 'Failed to add drug', description: getErrorMessage(e) });
    }
  };

  // Additional clinical fields per requirements
  const [chiefComplaints, setChiefComplaints, hydrateChiefComplaints] = useClinicalState<string>('', 'chiefComplaints', dirtyClinicalFields);
  const [pastHistory, setPastHistory, hydratePastHistory] = useClinicalState<string>('', 'pastHistory', dirtyClinicalFields);
  // Undefined means not loaded/edited yet; an empty string is an explicit clear.
  const [personalHistoryState, setPersonalHistoryState] = useState<{ patientId: string; visitId: string | null | undefined; value: string | undefined }>({ patientId, visitId, value: undefined });
  const matchesPersonalHistoryContext = (state: typeof personalHistoryState) => state.patientId === patientId && (!state.visitId || state.visitId === visitId);
  const personalHistory = matchesPersonalHistoryContext(personalHistoryState) ? personalHistoryState.value : undefined;
  const setPersonalHistory = (next: React.SetStateAction<string | undefined>) => setPersonalHistoryState(previous => ({
    patientId, visitId,
    value: typeof next === 'function' ? next(matchesPersonalHistoryContext(previous) ? previous.value : undefined) : next,
  }));
  const [medicationHistory, setMedicationHistory, hydrateMedicationHistory] = useClinicalState<string>('', 'medicationHistory', dirtyClinicalFields);
  const [menstrualHistory, setMenstrualHistory, hydrateMenstrualHistory] = useClinicalState<string>('', 'menstrualHistory', dirtyClinicalFields);
  const [familyHistoryTouched, setFamilyHistoryTouched] = useState<string[]>([]);
  const [familyHistoryDM, setFamilyHistoryDM, hydrateFamilyHistoryDM] = useClinicalState<boolean>(false, 'familyHistoryDM', dirtyClinicalFields);
  const [familyHistoryHTN, setFamilyHistoryHTN, hydrateFamilyHistoryHTN] = useClinicalState<boolean>(false, 'familyHistoryHTN', dirtyClinicalFields);
  const [familyHistoryThyroid, setFamilyHistoryThyroid, hydrateFamilyHistoryThyroid] = useClinicalState<boolean>(false, 'familyHistoryThyroid', dirtyClinicalFields);
  const [familyHistoryOthers, setFamilyHistoryOthers, hydrateFamilyHistoryOthers] = useClinicalState<string>('', 'familyHistoryOthers', dirtyClinicalFields);
  const [creatingTemplate, setCreatingTemplate] = useState<boolean>(false);
  const [savingFieldsTemplate, setSavingFieldsTemplate] = useState<boolean>(false);
  const [templatesReady, setTemplatesReady] = useState(false);
  const [showTemplatesBar, setShowTemplatesBar] = useState(false);
  const [hydrated, setHydrated] = useState(false);

  // Stabilize callback props to prevent infinite loops
  const onChangeChiefComplaintsRef = useRef(onChangeChiefComplaints);
  useEffect(() => {
    onChangeChiefComplaintsRef.current = onChangeChiefComplaints;
  }, [onChangeChiefComplaints]);
  
  // Bubble chief complaint changes up so parent (visit form) stays in sync
  useEffect(() => {
    if (dirtyClinicalFields.current.has('chiefComplaints')) onChangeChiefComplaintsRef.current?.(chiefComplaints);
  }, [chiefComplaints]);

  const showTemplateCreateError = useCallback((error: any, retry?: () => void) => {
    const status = error?.status;
    let title = 'Failed to create template';
    let description = getErrorMessage(error) || 'Please try again.';
    let withRetry = false;

    switch (status) {
      case 400:
        title = 'Invalid template';
        description = getErrorMessage(error) || 'Please check required fields and try again.';
        break;
      case 401:
        title = 'Not signed in';
        description = 'Your session may have expired. Please sign in and retry.';
        break;
      case 403:
        title = 'Action not allowed';
        description = 'You do not have permission to create templates.';
        break;
      case 404:
        title = 'Service unavailable';
        description = 'Template service is unavailable. Please try again later.';
        withRetry = true;
        break;
      case 408:
        title = 'Request timed out';
        description = 'Network seems slow. Please retry.';
        withRetry = true;
        break;
      case 409:
        title = 'Duplicate name';
        description = 'A template with this name already exists. Choose a different name.';
        break;
      case 429:
        title = 'Too many requests';
        description = "You've made too many requests. Please wait a moment and retry.";
        withRetry = true;
        break;
      default:
        if (!status || status >= 500) {
          title = 'Server error';
          description = 'Something went wrong on our side. Please try again shortly.';
          withRetry = true;
        }
    }

    toast({
      variant: 'destructive',
      title,
      description,
      action: retry && withRetry ? (
        <ToastAction altText="Retry" onClick={retry}>Retry</ToastAction>
      ) : undefined,
    });
  }, [toast]);

  // Topicals
  // Removed Topicals UI

  // Voice-to-text functionality (Chief Complaints)
  const { activeVoiceField, isConnecting, isListening, isTranscribing, livePreview, startVoiceInput } = useSpeechToTextRecorder({
    toast,
    fields: VOICE_FIELDS,
    applyText: (fieldName, text) => {
      switch (fieldName) {
        case 'chiefComplaints':
          setChiefComplaints((prev) => appendSpeechToText(prev, text));
          break;
        case 'objective':
          setExObjective((prev) => appendSpeechToText(prev, text));
          break;
      }
    },
  });

  // Stocked items offered for spoken medicines that did not resolve, keyed by the name voice wrote on the row.
  const [spokenSuggestions, setSpokenSuggestions] = useState<Record<string, { name?: string }>>({});
  const forgetSpokenSuggestion = (rowDrugName: string) =>
    setSpokenSuggestions((prev) => Object.fromEntries(Object.entries(prev).filter(([name]) => name !== rowDrugName)));
  const renderVoicePreview = (fieldName: VoiceField) =>
    activeVoiceField === fieldName && livePreview ? (
      <p aria-live="polite" className="mt-1 text-xs italic text-muted-foreground">{livePreview}</p>
    ) : null;

  // Skin Concerns moved from Assessment into Chief Complaints
  const SKIN_CONCERNS = useMemo(() => (
    ['Acne', 'Pigmentation', 'Aging', 'Dryness', 'Sensitivity', 'Redness', 'Scarring']
  ), []);
  const [skinConcerns, setSkinConcerns, hydrateSkinConcerns] = useClinicalState<Set<string>>(new Set(), 'skinConcerns', dirtyClinicalFields);
  const toggleSet = useCallback(<T,>(current: Set<T>, item: T, updater: (next: Set<T>) => void) => {
    const next = new Set(current);
    if (next.has(item)) next.delete(item);
    else next.add(item);
    updater(next);
  }, []);
  // Removed Topicals UI
  // Removed Post Procedure Care UI
  const defaultInvestigationOptions: string[] = [
    'CBC', 'ESR', 'CRP', 'LFT', 'Fasting lipid profile', 'RFT', 'Creatinine', 'FBS', 'Fasting Insulin', 'HbA1c', 'RBS', 'CUE', 'Stool examination', 'Total Testosterone', 'S. Prolactin', 'Vitamin B12', 'Vitamin D', 'Ferritin', 'TSH', 'Thyroid profile', 'HIV-I,II', 'HbS Ag', 'Anti HCV', 'VDRL', 'RPR', 'TPHA', 'TB Gold Quantiferon Test', 'Montoux Test', 'Chest Xray PA view', '2D Echo', 'Skin Biopsy'
  ];
  const [customInvestigationOptions, setCustomInvestigationOptions] = useState<string[]>([]);
  const [newCustomInvestigation, setNewCustomInvestigation] = useState<string>('');
  const clinicInvestigations = useClinicInvestigations(toast);
  const listedInvestigations = useMemo(
    () => mergeInvestigationOptions(defaultInvestigationOptions, clinicInvestigations.saved.map((entry) => entry.name)),
    [clinicInvestigations.saved],
  );
  const investigationOptions = useMemo(
    () => mergeInvestigationOptions(listedInvestigations, customInvestigationOptions),
    [listedInvestigations, customInvestigationOptions],
  );
  const [investigations, setInvestigations, hydrateInvestigations] = useClinicalState<string[]>([], 'investigations', dirtyClinicalFields);
  const addCustomInvestigation = async () => {
    const requested = tidyInvestigationName(newCustomInvestigation);
    if (!requested || hasInvestigation(listedInvestigations, requested)) return;
    setNewCustomInvestigation('');
    const { name, savedToClinic } = await clinicInvestigations.add(requested);
    if (!savedToClinic) setCustomInvestigationOptions((prev) => (hasInvestigation(prev, name) ? prev : [...prev, name]));
    setInvestigations((prev) => (hasInvestigation(prev, name) ? prev : [...prev, name]));
  };
  const keepTickedAsOneOff = (name: string) => {
    if (hasInvestigation(investigations, name)) {
      setCustomInvestigationOptions((prev) => (hasInvestigation(prev, name) ? prev : [...prev, name]));
    }
  };
  const renameClinicInvestigation = async (entry: ClinicInvestigation, name: string) => {
    const renamed = await clinicInvestigations.rename(entry, name);
    if (renamed) keepTickedAsOneOff(entry.name);
    return renamed;
  };
  const removeClinicInvestigation = async (entry: ClinicInvestigation) => {
    const removed = await clinicInvestigations.remove(entry);
    if (removed) keepTickedAsOneOff(entry.name);
    return removed;
  };
  const [patientHistoryForLearning, setPatientHistoryForLearning] = useState<any[]>([]);
  const [lastPrescription, setLastPrescription] = useState<LastPrescription | null>(null);
  const [lastRxOpenId, setLastRxOpenId] = useState<string | null>(null);
  const [lastVisit, setLastVisit] = useState<LastVisit | null>(null);
  const [carriedState, setCarried] = useState<CarriedFromLastVisit | null>(null);
  const carried = carriedState?.patientId === patientId ? carriedState : null;
  const [doctorPrescriptionsForLearning, setDoctorPrescriptionsForLearning] = useState<any[]>([]);
  const [learningSourcesStatus, setLearningSourcesStatus] = useState<'idle' | 'loading' | 'ready' | 'error'>('idle');
  const [learningSourcesError, setLearningSourcesError] = useState('');
  const [lastAutofillPlanSignature, setLastAutofillPlanSignature] = useState<string | null>(null);
  const [lastAutofillStateSignature, setLastAutofillStateSignature] = useState<string | null>(null);
  const [lastAutofillMode, setLastAutofillMode] = useState<'replace' | 'merge' | null>(null);
  const [suppressedAutofillSignature, setSuppressedAutofillSignature] = useState<string | null>(null);
  const [autofillUndoSnapshot, setAutofillUndoSnapshot] = useState<{
    items: PrescriptionItemForm[];
    investigations: string[];
    customInvestigationOptions: string[];
    followUpInstructions: string;
    reviewDate: string;
  } | null>(null);
  const [procedures, setProcedures, hydrateProcedures] = useClinicalState<string>('', 'procedures', dirtyClinicalFields);
  const [procedurePlanned, setProcedurePlanned, hydrateProcedurePlanned] = useClinicalState<string>('', 'procedurePlanned', dirtyClinicalFields);
  // Vitals (with BMI)
  const [vitalsHeightCm, setVitalsHeightCm, hydrateVitalsHeightCm] = useClinicalState<number | ''>('', 'vitalsHeightCm', dirtyClinicalFields);
  const [vitalsWeightKg, setVitalsWeightKg, hydrateVitalsWeightKg] = useClinicalState<number | ''>('', 'vitalsWeightKg', dirtyClinicalFields);
  const [vitalsBmi, setVitalsBmi] = useState<number | ''>('');
  const [vitalsBpSys, setVitalsBpSys, hydrateVitalsBpSys] = useClinicalState<number | ''>('', 'vitalsBpSys', dirtyClinicalFields);
  const [vitalsBpDia, setVitalsBpDia, hydrateVitalsBpDia] = useClinicalState<number | ''>('', 'vitalsBpDia', dirtyClinicalFields);
  const [vitalsPulse, setVitalsPulse, hydrateVitalsPulse] = useClinicalState<number | ''>('', 'vitalsPulse', dirtyClinicalFields);
  // Restore drug search states (now per-row)
  const [rowDrugQueries, setRowDrugQueries] = useState<Record<number, string>>({});
  const [rowDrugResults, setRowDrugResults] = useState<Record<number, { query: string; items: any[] }>>({});
  const [activeSearchRow, setActiveSearchRow] = useState<number | null>(null);
  const [dropdownPosition, setDropdownPosition] = useState<DropdownPlacement | null>(null);
  const [activeDrugOption, setActiveDrugOption] = useState(-1);
  const inputRefs = useRef<Record<number, HTMLInputElement | null>>({});
  const [drugStockByKey, setDrugStockByKey] = useState<Record<string, number | null>>({});
  const drugStockRequests = useRef(new Map<string, Promise<number | null>>());
  const [loadingTemplates, setLoadingTemplates] = useState(false);
  const [templates, setTemplates] = useState<any[]>([]);
  const lastTemplateApplyRef = useRef<number>(0);
  // Removed local-only field templates in favor of server persistence
  // Default dermatology templates (client-side suggestions)
  const defaultDermTemplates = useMemo<Array<any>>(() => [
    {
      id: 'derm-acne-mild',
      name: 'Acne (Mild) — Topical regimen',
      description: 'Adapalene night + BPO morning + gentle facewash + sunscreen',
      items: [
        { drugName: 'Adapalene Gel 0.1%', dosage: 1, dosageUnit: 'TABLET', frequency: 'ONCE_DAILY', duration: 12, durationUnit: 'WEEKS', timing: 'Bedtime', route: 'Topical', instructions: 'Apply a pea-sized amount to entire face at night' },
        { drugName: 'Benzoyl Peroxide Gel 2.5%', dosage: 1, dosageUnit: 'TABLET', frequency: 'ONCE_DAILY', duration: 12, durationUnit: 'WEEKS', timing: 'Morning', route: 'Topical', instructions: 'Apply thin layer to affected areas in the morning' },
      ],
      metadata: {
        chiefComplaints: 'Acne lesions on face',
        diagnosis: 'Acne vulgaris (mild)',
        examination: {
          generalAppearance: 'Comedonal acne predominantly over T-zone',
          dermatology: {
            skinType: 'III',
            morphology: ['Comedo', 'Papule'],
            distribution: ['Face'],
            acneSeverity: 'Mild',
            itchScore: undefined,
            skinConcerns: ['Post-acne marks']
          }
        }
      },
    },
    {
      id: 'derm-fungal-tinea',
      name: 'Tinea (Fungal) — Topical + Hygiene',
      description: 'Clotrimazole cream + hygiene advice',
      items: [
        { drugName: 'Clotrimazole Cream 1%', dosage: 1, dosageUnit: 'TABLET', frequency: 'TWICE_DAILY', duration: 4, durationUnit: 'WEEKS', route: 'Topical', instructions: 'Apply to affected area and 2 cm beyond' },
      ],
      metadata: {
        chiefComplaints: 'Itchy annular rash in folds',
        diagnosis: 'Tinea corporis',
        examination: {
          generalAppearance: 'Erythematous annular plaques with peripheral scaling',
          dermatology: {
            skinType: 'IV',
            morphology: ['Plaque', 'Scale'],
            distribution: ['Flexures'],
            acneSeverity: undefined,
            itchScore: 5,
            skinConcerns: []
          }
        }
      },
    },
    {
      id: 'derm-eczema-care',
      name: 'Eczema — Emollients + Low-potency steroid',
      description: 'Hydrocortisone short course + moisturizers',
      items: [
        { drugName: 'Hydrocortisone Cream 1%', dosage: 1, dosageUnit: 'TABLET', frequency: 'TWICE_DAILY', duration: 14, durationUnit: 'DAYS', route: 'Topical', instructions: 'Thin layer to affected areas for 1-2 weeks then taper' },
      ],
      metadata: {
        chiefComplaints: 'Itchy scaly patches',
        diagnosis: 'Atopic dermatitis',
        examination: {
          generalAppearance: 'Lichenified plaques with excoriations',
          dermatology: {
            skinType: 'III',
            morphology: ['Plaque', 'Scale'],
            distribution: ['Flexures', 'Hands'],
            acneSeverity: undefined,
            itchScore: 7,
            skinConcerns: []
          }
        }
      },
    },
  ], []);
  // Autocomplete state for clinical fields
  const [diagOptions, setDiagOptions] = useState<string[]>([]);
  const [complaintOptions, setComplaintOptions] = useState<string[]>([]);
  const [complaintFieldFocused, setComplaintFieldFocused] = useState(false);
  const [diagnosisFieldFocused, setDiagnosisFieldFocused] = useState(false);
  const [loadingVisit, setLoadingVisit] = useState(false);
  const [visitData, setVisitData] = useState<any>(null);
  const isTeleVideo = (consultationType ?? visitData?.consultationType) === 'TELE_VIDEO';
  const createdPrescriptionIdRef = useRef<string | null>(null);
  const [savedPrescriptionId, setSavedPrescriptionId] = useState<string | null>(null);
  const recordItemsKey = useRef('[]');
  const [savingFromPreview, setSavingFromPreview] = useState(false);
  const prescriptionSaveInFlight = useRef(false);
  const padSaveKey = useRef<string | null>(null);
  const skipPostSaveCleanupRef = useRef(false);
  const [previewOpen, setPreviewOpen] = useState(false);
  const [previewZoom, setPreviewZoom] = useState(1);
  const [previewJustUpdated, setPreviewJustUpdated] = useState(false);
  const [rxPrintFormat, setRxPrintFormat] = useState<'TEXT' | 'TABLE'>('TABLE');
  const [spaceOptimized, setSpaceOptimized] = useState(false);
  const [fitToPage, setFitToPage] = useState(false);
  const [fitResult, setFitResult] = useState<{ fontPx: number; fits: boolean; pages: number } | null>(null);
  // Fit to 1 page prints with the space-optimized markup and then sizes it.
  const printCompact = spaceOptimized || fitToPage;
  const [lineSpacing, setLineSpacing] = useState<PrintLineSpacing>('normal');
  const printRef = useRef<HTMLDivElement>(null);
  const [translatingPreview, setTranslatingPreview] = useState(false);
  const [translationsMap, setTranslationsMap] = useState<Record<string, string>>({});
  // Translation cache: content hash -> translations map
  const translationCacheRef = useRef<Map<string, Record<string, string>>>(new Map());
  // Multi-page preview state - now unified with Paged.js
  const [currentPreviewPage, setCurrentPreviewPage] = useState(1);
  const [totalPreviewPages, setTotalPreviewPages] = useState(1);
  const [pagedJsProcessing, setPagedJsProcessing] = useState(false);
  const pagedJsRunningRef = useRef(false);
  const pagedJsPendingRef = useRef(false);
  const [renderedTeleVideo, setRenderedTeleVideo] = useState<boolean | null>(null);
  const pagedJsContainerRef = useRef<HTMLDivElement>(null);
  const pagedInstanceRef = useRef<any>(null); // Store paged.js instance for cleanup
  const isPrintingRef = useRef(false);
  const previewPrintHostRef = useRef<HTMLDivElement | null>(null);
  const pagedJsPreloadedRef = useRef(false);
  const prevPreviewOpenRef = useRef(previewOpen);
  // Refs to track previous values for change detection to prevent unnecessary refreshes
  const prevDepsRef = useRef<{
    isTeleVideo: boolean;
    items: string;
    diagnosis: string;
    followUpInstructions: string;
    chiefComplaints: string;
    investigations: string;
    customSections: string;
    contentOffsetXPx: number | undefined;
    contentOffsetYPx: number | undefined;
    printTopMarginPx: number | undefined;
    printLeftMarginPx: number | undefined;
    printRightMarginPx: number | undefined;
    printBottomMarginPx: number | undefined;
    activeProfileId: string | null;
    overrideTopMarginPx: number | null;
    overrideBottomMarginPx: number | null;
    spaceOptimized: boolean;
    fitToPage: boolean;
    lineSpacing: PrintLineSpacing;
    personalHistory: string | undefined;
  } | null>(null);
  const previewRefreshTimeoutRef = useRef<NodeJS.Timeout | null>(null);
  // Change detection refs to prevent flickering - track if initial render is done and last content hash
  const initialRenderDoneRef = useRef(false);
  const lastContentHashRef = useRef<string | null>(null);
  const requestedContentHashRef = useRef<string | null>(null);
  const [showRefillStamp, setShowRefillStamp] = useState<boolean>(false);
  const { showSignature, setShowSignature, signatureUrl, signatureWidth, signatureHeight, signatureLoading, signatureError, reloadSignature } = usePrescriptionSignature(visitData?.doctor?.id || doctorId, previewOpen);
  const [renderedSignatureUrl, setRenderedSignatureUrl] = useState<string | null>(null);
  const pagedJsProcessRef = useRef<(() => Promise<void>) | null>(null);
  const [sharingEmail, setSharingEmail] = useState(false);
  // Default uses the prescribing doctor's own letterhead; explicit custom backgrounds remain available.
  const [letterheadOption, setLetterheadOption] = useState<'default' | 'none'>('default');
  const { letterhead: doctorLetterhead } = useDoctorLetterhead(visitData?.doctor?.id || doctorId);
  const resolvedPrintBgUrl = prescriptionLetterheadUrl(printBgUrl, doctorLetterhead?.url);
  const letterheadLabel = !resolvedPrintBgUrl ? 'none uploaded'
    : resolvedPrintBgUrl === PRESCRIPTION_LETTERHEAD_URL ? 'Dr. Praneeta Jain'
    : resolvedPrintBgUrl === doctorLetterhead?.url ? "doctor's own" : 'Custom';
  const useLetterheadForDownload = useMemo(() => letterheadOption !== 'none', [letterheadOption]);
  // Live margin overrides (px). Null -> use printer profile or provided defaults
  const [overrideTopMarginPx, setOverrideTopMarginPx] = useState<number | null>(null);
  const [overrideBottomMarginPx, setOverrideBottomMarginPx] = useState<number | null>(null);
  const [interactionsOpen, setInteractionsOpen] = useState(false);
  // Print page break controls
  const [breakBeforeMedications, setBreakBeforeMedications] = useState(false);
  const [breakBeforeInvestigations, setBreakBeforeInvestigations] = useState(false);
  const [breakBeforeFollowUp, setBreakBeforeFollowUp] = useState(false);
  const [breakBeforeSignature, setBreakBeforeSignature] = useState(false);
  const [avoidBreakInsideTables, setAvoidBreakInsideTables] = useState(true);
  const [interactions, setInteractions] = useState<any[] | 'failed'>([]);
  const [confirmPharmacy, setConfirmPharmacy] = useState<{
    open: boolean;
    prescriptionId: string;
    summary: { medicationsCount: number } | null;
  }>({ open: false, prescriptionId: '', summary: null });

  // Warm up Paged.js chunk during idle time to avoid first-use delay
  useEffect(() => {
    let cancelled = false;
    const warm = () => {
      import('pagedjs')
        .then(() => {
          if (!cancelled) pagedJsPreloadedRef.current = true;
        })
        .catch(() => {
          // non-fatal; preview flow will still dynamically import on demand
        });
    };
    if (typeof window !== 'undefined' && (window as any).requestIdleCallback) {
      (window as any).requestIdleCallback(warm, { timeout: 2000 });
    } else {
      setTimeout(warm, 1000);
    }
    return () => { cancelled = true; };
  }, []);

  // Stabilize onPreview callback
  const onPreviewRef = useRef(onPreview);
  useEffect(() => {
    onPreviewRef.current = onPreview;
  }, [onPreview]);
  
  // Track previous previewOpen to detect first-open transitions and mark completion
  useEffect(() => {
    if (previewOpen && !prevPreviewOpenRef.current) {
      onPreviewRef.current?.();
    }
    prevPreviewOpenRef.current = previewOpen;
  }, [previewOpen]);

  // Collapsible sections state
  const [expandedSections, setExpandedSections] = useState<Record<string, boolean>>({
    basic: true,
    clinical: true,
    histories: true,
    procedures: true,
    investigations: true,
    templates: true,
    sections: true,
  });

  const toggleSection = (section: string) => {
    setExpandedSections(prev => ({ ...prev, [section]: !prev[section] }));
  };

  // Fallback patient data (used when visit data is not available or before saving visit)
  const [patientData, setPatientData] = useState<any>(null);

  // Normalize visit JSON fields for reliable preview rendering
  const visitPlan = useMemo(() => {
    try {
      if (!visitData?.plan) return null;
      return typeof visitData.plan === 'object' ? visitData.plan : JSON.parse(visitData.plan);
    } catch {
      return null;
    }
  }, [visitData]);

  const counselingText = useMemo(() => {
    try {
      const plan: any = visitPlan || null;
      const derm: any = (plan && typeof plan === 'object') ? (plan.dermatology || {}) : {};
      const fromPlan = (plan?.notes || derm?.counseling || '');
      const fromSummary = (visitData as any)?.planSummary?.counseling || '';
      return String(fromPlan || fromSummary || '');
    } catch {
      return '';
    }
  }, [visitPlan, visitData]);

  const visitVitals = useMemo(() => {
    try {
      if (!visitData?.vitals) return null;
      return typeof visitData.vitals === 'object' ? visitData.vitals : JSON.parse(visitData.vitals);
    } catch {
      return null;
    }
  }, [visitData]);

  // On Examination (Dermatology) - moved from Visit form into Prescription tab
  const DERM_DIAGNOSES = useMemo(() => [
    'Acne vulgaris','Atopic dermatitis','Psoriasis','Tinea corporis','Melasma','Post-inflammatory hyperpigmentation','Urticaria','Rosacea','Seborrheic dermatitis','Lichen planus','Vitiligo'
  ], []);
  const readCustomList = useCallback((key: string): string[] => {
    try {
      const raw = localStorage.getItem(key);
      const arr = raw ? (JSON.parse(raw) as string[]) : [];
      return Array.isArray(arr) ? arr.filter(Boolean) : [];
    } catch {
      return [];
    }
  }, []);

  const writeCustomList = useCallback((key: string, list: string[]) => {
    try {
      localStorage.setItem(key, JSON.stringify(list.slice(0, 100)));
    } catch {}
  }, []);

  const MORPHOLOGY_BASE = useMemo(() => ['Macule','Papule','Pustule','Nodule','Plaque','Vesicle','Scale','Erosion','Ulcer','Comedo'], []);
  const DISTRIBUTION_BASE = useMemo(() => ['Face','Scalp','Neck','Trunk','Arms','Legs','Hands','Feet','Flexures','Extensors','Generalized'], []);
  const [customMorphology, setCustomMorphology] = useState<string[]>(() => readCustomList('cms.custom.morphology'));
  const [customDistribution, setCustomDistribution] = useState<string[]>(() => readCustomList('cms.custom.distribution'));
  useEffect(() => { writeCustomList('cms.custom.morphology', customMorphology); }, [customMorphology, writeCustomList]);
  useEffect(() => { writeCustomList('cms.custom.distribution', customDistribution); }, [customDistribution, writeCustomList]);
  const MORPHOLOGY = useMemo(() => {
    const seen = new Set<string>();
    const merged: string[] = [];
    for (const m of [...MORPHOLOGY_BASE, ...customMorphology]) {
      const k = (m || '').trim();
      if (!k) continue;
      const key = k.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      merged.push(k);
    }
    return merged;
  }, [MORPHOLOGY_BASE, customMorphology]);
  const DISTRIBUTION = useMemo(() => {
    const seen = new Set<string>();
    const merged: string[] = [];
    for (const d of [...DISTRIBUTION_BASE, ...customDistribution]) {
      const k = (d || '').trim();
      if (!k) continue;
      const key = k.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      merged.push(k);
    }
    return merged;
  }, [DISTRIBUTION_BASE, customDistribution]);
  const FITZPATRICK = useMemo(() => ['I','II','III','IV','V','VI'], []);
  const [exSkinType, setExSkinType, hydrateExSkinType] = useClinicalState<string>('', 'exSkinType', dirtyClinicalFields);
  const [exMorphology, setExMorphology, hydrateExMorphology] = useClinicalState<Set<string>>(new Set(), 'exMorphology', dirtyClinicalFields);
  const [exDistribution, setExDistribution, hydrateExDistribution] = useClinicalState<Set<string>>(new Set(), 'exDistribution', dirtyClinicalFields);
  const [exAcneSeverity, setExAcneSeverity, hydrateExAcneSeverity] = useClinicalState<string>('', 'exAcneSeverity', dirtyClinicalFields);
  const [exItchScore, setExItchScore, hydrateExItchScore] = useClinicalState<string>('', 'exItchScore', dirtyClinicalFields);
  const [newMorphology, setNewMorphology] = useState<string>('');
  const [newDistribution, setNewDistribution] = useState<string>('');
  const [exDermDx, setExDermDx, hydrateExDermDx] = useClinicalState<Set<string>>(new Set(), 'exDermDx', dirtyClinicalFields);
  const [exObjective, setExObjective, hydrateExObjective] = useClinicalState<string>('', 'exObjective', dirtyClinicalFields);

  const [localIncludeSections, setLocalIncludeSections] = useState<Record<string, boolean>>({
    patientInfo: true,
    diagnosis: true,
    medications: true,
    procedures: true,
    counseling: true,
    vitals: true,
    followUp: true,
    notes: false,
    doctorSignature: true,
    chiefComplaints: true,
    histories: true,
    familyHistory: true,
    topicals: false,
    postProcedure: true,
    investigations: true,
    procedurePlanned: true,
    procedureParameters: true,
  });

  const includeSections = includeSectionsProp ?? localIncludeSections;
  const printedSignatureUrl = includeSections.doctorSignature && showSignature ? signatureUrl : null;
  const exportPreviewPending = Boolean(showSignature && (signatureLoading || signatureError)) || renderedSignatureUrl !== printedSignatureUrl || renderedTeleVideo !== isTeleVideo;
  
  // Stabilize setIncludeSections using useRef to prevent infinite loops
  const onChangeIncludeSectionsRef = useRef(onChangeIncludeSections);
  useEffect(() => {
    onChangeIncludeSectionsRef.current = onChangeIncludeSections;
  }, [onChangeIncludeSections]);
  
  const setIncludeSections = useCallback((next: Record<string, boolean>) => {
    if (onChangeIncludeSectionsRef.current) {
      onChangeIncludeSectionsRef.current(next);
    } else {
      setLocalIncludeSections(next);
    }
  }, []);

  const tt = useCallback((key: string, fallback?: string) => {
    if (language === 'EN') return fallback ?? '';
    return translationsMap[key] ?? (fallback ?? '');
  }, [language, translationsMap]);

  // Keep rx layout consistent in space-optimized mode
  useEffect(() => {
    if (printCompact && rxPrintFormat !== 'TABLE') {
      setRxPrintFormat('TABLE');
    }
  }, [printCompact, rxPrintFormat]);

  useEffect(() => {
    const handleClickOutside = (e: MouseEvent) => {
      const target = e.target as HTMLElement;
      if (!target.closest('.diag-autocomplete')) setDiagOptions([]);
      if (!target.closest('.complaint-autocomplete')) setComplaintOptions([]);
    };
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, []);

  const translateForPreview = useCallback(async () => {
    if (language === 'EN') {
      setTranslationsMap({});
      return;
    }
    const plan: Array<{ key: string; text: string }> = [];
    const pushIf = (key: string, value?: string) => {
      const v = (value ?? '').trim();
      if (v) plan.push({ key, text: v });
    };
    // Top-level fields
    pushIf('diagnosis', diagnosis);
    pushIf('chiefComplaints', chiefComplaints);
    pushIf('pastHistory', pastHistory);
    pushIf('personalHistory', personalHistory);
    pushIf('medicationHistory', medicationHistory);
    pushIf('menstrualHistory', menstrualHistory);
    pushIf('familyHistoryOthers', familyHistoryOthers);
    pushIf('followUpInstructions', followUpInstructions);
    pushIf('counseling', counselingText);
    pushIf('procedures', procedures);
    pushIf('procedurePlanned', procedurePlanned);
    // Investigations
    (Array.isArray(investigations) ? investigations : []).forEach((inv, i) => {
      if (typeof inv === 'string') pushIf(`investigations.${i}`, inv);
    });
    // Custom sections
    (customSections || []).forEach((s, i) => {
      pushIf(`custom.${i}.title`, s?.title as any);
      pushIf(`custom.${i}.content`, s?.content as any);
    });
    // Medication item-level free-form fields
    (items || []).forEach((it, i) => {
      pushIf(`items.${i}.instructions`, it?.instructions as any);
      pushIf(`items.${i}.applicationSite`, it?.applicationSite as any);
      pushIf(`items.${i}.applicationAmount`, it?.applicationAmount as any);
      pushIf(`items.${i}.dayPart`, it?.dayPart as any);
      pushIf(`items.${i}.taperSchedule`, it?.taperSchedule as any);
      pushIf(`items.${i}.foodInstructions`, it?.foodInstructions as any);
      pushIf(`items.${i}.pulseRegimen`, it?.pulseRegimen as any);
    });

    if (plan.length === 0) {
      console.debug('[PrescriptionBuilder] translateForPreview: no translatable fields');
      setTranslationsMap({});
      return;
    }
    
    // Check cache: create content hash from plan texts
    const contentHash = `${language}:${plan.map(p => p.text).join('|')}`;
    const cached = translationCacheRef.current.get(contentHash);
    if (cached) {
      console.debug('[PrescriptionBuilder] translateForPreview: using cached translations');
      setTranslationsMap(cached);
      return;
    }
    
    try {
      const target = (language === 'HI' ? 'HI' : 'TE') as 'HI' | 'TE';
      toast({
        title: 'Translating…',
        description: `Preparing ${plan.length} field(s) in ${target === 'HI' ? 'Hindi' : 'Telugu'}`,
      });
      console.debug('[PrescriptionBuilder] translateForPreview: sending', { target, count: plan.length });
      const { translations } = await apiClient.translateTexts(target, plan.map(p => p.text));
      const map: Record<string, string> = {};
      plan.forEach((p, idx) => {
        map[p.key] = translations[idx] ?? p.text;
      });
      // Cache the result
      translationCacheRef.current.set(contentHash, map);
      // Limit cache size to prevent memory issues
      if (translationCacheRef.current.size > 50) {
        const firstKey = translationCacheRef.current.keys().next().value;
        if (firstKey) translationCacheRef.current.delete(firstKey);
      }
      setTranslationsMap(map);
      console.debug('[PrescriptionBuilder] translateForPreview: received', { received: translations.length });
    } catch (e) {
      // Fallback to original content on any error
      const map: Record<string, string> = {};
      plan.forEach((p) => { map[p.key] = p.text; });
      setTranslationsMap(map);
      console.warn('[PrescriptionBuilder] translateForPreview: failed, falling back to originals', e);
      toast({
        variant: 'warning',
        title: 'Translation unavailable',
        description: 'Showing original text. Check server OPENAI_API_KEY and network.',
      });
    }
  }, [language, diagnosis, chiefComplaints, pastHistory, personalHistory, medicationHistory, menstrualHistory, familyHistoryOthers, procedures, procedurePlanned, investigations, customSections, items, counselingText]);

  // Derived flags to show inline UI feedback for auto-included sections
  const hasDiagnosis = useMemo(() => Boolean(diagnosis?.trim()?.length), [diagnosis]);
  const hasChiefComplaints = useMemo(() => Boolean(chiefComplaints?.trim()?.length), [chiefComplaints]);
  const hasHistories = useMemo(() => Boolean(
    pastHistory?.trim()?.length || personalHistory?.trim()?.length || medicationHistory?.trim()?.length || menstrualHistory?.trim()?.length
  ), [pastHistory, personalHistory, medicationHistory, menstrualHistory]);
  
  const hasExamination = useMemo(() => Boolean(
    exSkinType || exAcneSeverity || exItchScore || exMorphology.size || exDistribution.size || exDermDx.size || exObjective?.trim()?.length
  ), [exSkinType, exAcneSeverity, exItchScore, exMorphology, exDistribution, exDermDx, exObjective]);
  const onExamination = useOnExaminationPanel(doctorId, hasExamination);

  const hasFamilyHistory = useMemo(() => Boolean(
    familyHistoryDM || familyHistoryHTN || familyHistoryThyroid || familyHistoryOthers?.trim()?.length
  ), [familyHistoryDM, familyHistoryHTN, familyHistoryThyroid, familyHistoryOthers]);
  
  const hasInvestigations = useMemo(() => Array.isArray(investigations) && investigations.length > 0, [investigations]);
  const hasProcedures = useMemo(() => Boolean(procedures?.trim()?.length), [procedures]);
  const hasProcedurePlanned = useMemo(() => Boolean(procedurePlanned?.trim()?.length), [procedurePlanned]);
  const validItems = useMemo(() => items.filter((it) => (it.drugName || '').trim().length > 0), [items]);
  const canCreate = useMemo(
    () => Boolean(
      patientId &&
      doctorId &&
      validItems.length > 0 &&
      (visitId || standalone || ensureVisitId)
    ),
    [patientId, visitId, doctorId, validItems.length, standalone, ensureVisitId]
  );

  /**
   * @cc [owner:nareshshah139,label:product] compact-print-vertical-spacing
   * Space-optimized print MUST tighten the gaps between blocks, Rx rows and the
   * signature so a typical prescription fits one page, without shrinking text.
   * The normal layout MUST keep its original spacing. Fit to 1 page reads its
   * spacing from the CSS variables of the chosen fit step instead.
   */
  const printBlockPadding = fitToPage ? 'print-fit-block' : spaceOptimized ? 'py-0.5' : 'py-3';
  const rxRowPadding = fitToPage ? 'var(--fit-row-pad, 2px) 0' : spaceOptimized ? '2px 0' : '6px 0';
  const rxCellPadding = printCompact ? '0 6px' : '0 12px';
  const pageBreakClass = (enabled: boolean) => (enabled && !fitToPage ? 'pb-before-page' : '');
  const rxColumnFlex = printCompact
    ? { medicine: '2 1 0%', frequency: '0.9 1 0%', timing: '0.9 1 0%', duration: '0.7 1 0%', instructions: '2.4 1 0%' }
    : { medicine: '2 1 0%', frequency: '1 1 0%', timing: '1 1 0%', duration: '0.85 1 0%', instructions: '2 1 0%' };
  const patientName = useMemo(() => visitData?.patient?.name || patientData?.name || '—', [visitData, patientData]);
  const prescriptionPdfName = useMemo(
    () => pdfFileName('Prescription', visitData?.patient?.name || patientData?.name, visitData?.createdAt || new Date()),
    [visitData, patientData],
  );
  const patientCodeDisplay = useMemo(() => visitData?.patient?.patientCode || patientData?.patientCode || '', [visitData, patientData]);
  const reviewDateDisplay = useMemo(() => {
    if (!reviewDate) return '';
    return displayUtcDate(reviewDate, reviewDate);
  }, [reviewDate]);
  const earliestReviewDate = getISTDateString();
  const reviewDatePassed = !readOnly && !!reviewDate && reviewDate < earliestReviewDate;
  const patientGender = useMemo(() => {
    const gender = String(visitData?.patient?.gender || patientData?.gender || '');
    return gender ? gender.charAt(0).toUpperCase() + gender.slice(1).toLowerCase() : '';
  }, [visitData, patientData]);
  const patientAgeYears = useMemo(() => {
    const p = visitData?.patient || patientData;
    if (!p) return '';
    if ((p as any).age != null) return `${(p as any).age} yrs`;
    const dob = p.dob;
    if (!dob) return '';
    const birthDate = new Date(dob);
    const today = new Date();
    let age = today.getFullYear() - birthDate.getFullYear();
    const monthDiff = today.getMonth() - birthDate.getMonth();
    if (monthDiff < 0 || (monthDiff === 0 && today.getDate() < birthDate.getDate())) age--;
    return age >= 0 ? `${age} yrs` : '';
  }, [visitData, patientData]);
  const patientAgeSex = useMemo(() => {
    const parts = [];
    if (patientAgeYears) parts.push(patientAgeYears);
    if (patientGender) parts.push(patientGender);
    return parts.join(' / ');
  }, [patientAgeYears, patientGender]);
  const todayStr = useMemo(() => displayClinicDate(new Date()), []);
  const hasSavedPrescription = !!(visitData?.prescription?.id || visitData?.prescriptionId || savedPrescriptionId);

  const historyLine = useMemo(() => {
    const parts: string[] = [];
    if (pastHistory?.trim()) parts.push(`Past: ${tt('pastHistory', pastHistory)}`);
    if (medicationHistory?.trim()) parts.push(`Medication: ${tt('medicationHistory', medicationHistory)}`);
    if (menstrualHistory?.trim()) parts.push(`Menstrual: ${tt('menstrualHistory', menstrualHistory)}`);
    return parts.join(' | ');
  }, [pastHistory, medicationHistory, menstrualHistory, tt]);

  const familyHistoryLine = useMemo(() => {
    const parts: string[] = [];
    if (familyHistoryDM) parts.push('Diabetes');
    if (familyHistoryHTN) parts.push('Hypertension');
    if (familyHistoryThyroid) parts.push('Thyroid disorder');
    if (familyHistoryOthers?.trim()) parts.push(tt('familyHistoryOthers', familyHistoryOthers));
    return parts.join(', ');
  }, [familyHistoryDM, familyHistoryHTN, familyHistoryThyroid, familyHistoryOthers, tt]);

  const mapCreateErrorToToast = (error: any): { title: string; description: string; variant?: 'destructive' | 'warning' | 'default' | 'success' | 'secondary' } => {
    const status = error?.status;
    const msg = getErrorMessage(error);
    const lower = (msg || '').toLowerCase();

    if (lower.includes('prescription already exists')) {
      return {
        title: 'Prescription already exists',
        description: 'A prescription is already linked to this visit. Open the existing Rx from the visit or Pharmacy tab instead of creating a new one.',
      };
    }
    if (status === 409) {
      return {
        title: lower.includes('visit changed') ? 'Visit changed elsewhere' : 'Clinical save conflict',
        description: onClinicalConflict
          ? 'Your draft is retained and autosave is paused. Use the conflict notice to reload the saved visit.'
          : 'Your draft is retained. Reopen the visit and reconcile your changes before saving again.',
        variant: 'warning',
      };
    }
    if (status === 404 && lower.includes('visit not found')) {
      return {
        title: 'Visit not found',
        description: 'The visit session could not be found for this patient. Save or reopen the visit, then retry.',
        variant: 'warning',
      };
    }
    if (status === 404 && lower.includes('patient not found')) {
      return {
        title: 'Patient unavailable in this branch',
        description: 'This patient is not available in the current branch. Switch branch or pick the correct patient record.',
        variant: 'warning',
      };
    }
    if (status === 400 && lower.includes('doctor must belong')) {
      return {
        title: 'Doctor not assigned to branch',
        description: 'Select a doctor who belongs to this branch, or switch to the doctor’s branch and try again.',
        variant: 'warning',
      };
    }
    if (status === 404 && lower.includes('doctor not found')) {
      return {
        title: 'Doctor not found',
        description: 'The selected doctor record is missing. Re-select the doctor and try again.',
        variant: 'warning',
      };
    }
    if (status === 400 && lower.includes('at least one prescription item')) {
      return {
        title: 'Add a medicine',
        description: 'Add at least one medication before creating the prescription.',
        variant: 'warning',
      };
    }
    if (status === 408 || lower.includes('timed out')) {
      return {
        title: 'Connection timed out',
        description: 'Network was slow while saving. Please retry in a few seconds.',
        variant: 'warning',
      };
    }
    if (status === 401) {
      return {
        title: 'Signed out',
        description: 'Your session expired. Log in again and retry.',
        variant: 'warning',
      };
    }

    return {
      title: 'Unable to create prescription',
      description: msg || 'Please try again.',
      variant: 'destructive',
    };
  };

  const loadTemplates = async () => {
    try {
      setLoadingTemplates(true);
      const res: any = await apiClient.getPrescriptionTemplates({ limit: 50 });
      setTemplates(res.templates || res.data || []);
    } catch (e) {
      console.warn('Failed to load prescription templates', e);
      setTemplates([]);
      toast({ variant: 'destructive', title: 'Could not load templates', description: 'Default templates are still available.' });
    } finally {
      setLoadingTemplates(false);
      setTemplatesReady(true);
    }
  };

  useEffect(() => {
    void loadTemplates();
  }, []);

  useEffect(() => {
    // Defer templates bar mount to avoid initial render churn
    setShowTemplatesBar(true);
  }, []);

  useEffect(() => {
    // Defer initial client-only render to avoid SSR/client mismatches and select ref thrash
    setHydrated(true);
  }, []);

  useEffect(() => {
    let cancelled = false;
    const loadVisit = async () => {
      if (!visitId || standalone) return;
      try {
        setLoadingVisit(true);
        const snapshot = initialVisitSnapshotRef.current;
        initialVisitSnapshotRef.current = undefined;
        const res: any = snapshot?.id === visitId ? snapshot : await apiClient.get(`/visits/${visitId}`);
        if (cancelled) return;
        const savedHistory = typeof res?.history === 'string' ? (() => { try { return JSON.parse(res.history); } catch { return null; } })() : res?.history;
        if (typeof savedHistory?.personalHistory === 'string') {
          setPersonalHistory(current => current ?? savedHistory.personalHistory);
        }
        if (visitVersionRef.current === undefined) visitVersionRef.current = res?.version;
        setVisitData(res || null);
        if (res?.prescription?.id) setSavedPrescriptionId(res.prescription.id);

        if (res?.prescription?.id) {
          setSavedPrescriptionId(res.prescription.id);
          const savedItems = typeof res.prescription.items === 'string' ? JSON.parse(res.prescription.items) : res.prescription.items;
          if (Array.isArray(savedItems)) {
            const recordItems = savedItems.map(mapPrevRxItem).filter(Boolean) as PrescriptionItemForm[];
            recordItemsKey.current = JSON.stringify(recordItems.map(toItemPayload));
            if (res.status === 'COMPLETED') {
              hydrateItems(recordItems, undefined, true);
              onItemsRebased?.();
            } else if (!items.some(item => item.drugName.trim())) hydrateItems(recordItems);
          }
          if (!followUpInstructions && res.prescription.instructions) hydrateFollowUpInstructions(res.prescription.instructions);
        }
        const scribe = typeof res?.scribeJson === 'string' ? JSON.parse(res.scribeJson) : res?.scribeJson;
        if (Array.isArray(scribe?.customSections) && !customSections.length) hydrateCustomSections(scribe.customSections);
        if (scribe?.procedureMetrics && !Object.keys(procedureMetrics).length) hydrateProcedureMetrics(scribe.procedureMetrics);
        // Seed fields from visit if empty
        try {
          const diagArr = Array.isArray(res?.diagnosis) ? res.diagnosis : (res?.diagnosis ? JSON.parse(res.diagnosis) : []);
          if (!diagnosis && Array.isArray(diagArr) && diagArr.length > 0) {
            hydrateDiagnosis(diagArr.map((d: any) => d?.diagnosis || '').filter(Boolean).join(', '));
          }
        } catch {}
        try {
          // Complaints
          const complaintsArr = Array.isArray(res?.complaints) ? res.complaints : (res?.complaints ? JSON.parse(res.complaints) : []);
          if (!chiefComplaints && Array.isArray(complaintsArr) && complaintsArr.length > 0) {
            hydrateChiefComplaints(complaintsArr.map((c: any) => c?.complaint || '').filter(Boolean).join(', '));
          }
        } catch {}
        try {
          // History & family history
          const historyObj = typeof res?.history === 'object' ? res.history : (res?.history ? JSON.parse(res.history) : null);
          if (historyObj) {
            if (!pastHistory && typeof historyObj.pastHistory === 'string') hydratePastHistory(historyObj.pastHistory);
            if (!medicationHistory && typeof historyObj.medicationHistory === 'string') hydrateMedicationHistory(historyObj.medicationHistory);
            if (!menstrualHistory && typeof historyObj.menstrualHistory === 'string') hydrateMenstrualHistory(historyObj.menstrualHistory);
            const fam = historyObj.familyHistory || {};
            if (familyHistoryDM === false && typeof fam.dm === 'boolean') hydrateFamilyHistoryDM(!!fam.dm);
            if (familyHistoryHTN === false && typeof fam.htn === 'boolean') hydrateFamilyHistoryHTN(!!fam.htn);
            if (familyHistoryThyroid === false && typeof fam.thyroid === 'boolean') hydrateFamilyHistoryThyroid(!!fam.thyroid);
            if (!familyHistoryOthers && typeof fam.others === 'string') hydrateFamilyHistoryOthers(fam.others);
          }
        } catch {}
        try {
          // Examination
          const examObj = typeof res?.exam === 'object' ? res.exam : (res?.exam ? JSON.parse(res.exam) : null);
          if (examObj) {
            if (!exObjective && typeof examObj.generalAppearance === 'string') hydrateExObjective(examObj.generalAppearance);
            const derm = examObj.dermatology || {};
            if (exDermDx.size === 0 && Array.isArray(derm.diagnoses)) hydrateExDermDx(new Set(derm.diagnoses));
            if (!exSkinType && typeof derm.skinType === 'string') hydrateExSkinType(derm.skinType);
            if (exMorphology.size === 0 && Array.isArray(derm.morphology)) hydrateExMorphology(new Set(derm.morphology));
            if (exDistribution.size === 0 && Array.isArray(derm.distribution)) hydrateExDistribution(new Set(derm.distribution));
            if (!exAcneSeverity && typeof derm.acneSeverity === 'string') hydrateExAcneSeverity(derm.acneSeverity);
            if (!exItchScore && (typeof derm.itchScore === 'string' || typeof derm.itchScore === 'number')) hydrateExItchScore(String(derm.itchScore));
            if (skinConcerns.size === 0 && Array.isArray(derm.skinConcerns)) hydrateSkinConcerns(new Set(derm.skinConcerns));
          }
        } catch {}
        try {
          // Plan and dermatology sub-plan
          const planObj = typeof res?.plan === 'object' ? res.plan : (res?.plan ? JSON.parse(res.plan) : {});
          const dermaPlan = { ...(planObj?.dermatology || {}), ...(planObj || {}) };
          if (typeof dermaPlan.followUpInstructions === 'string') hydrateFollowUpInstructions(dermaPlan.followUpInstructions);
          else if (dermaPlan.followUp) hydrateFollowUpInstructions(String(dermaPlan.followUp));
          const follow = dermaPlan?.followUpDays;
          if (dermaPlan.followUpInstructions === undefined && !dermaPlan.followUp && follow) hydrateFollowUpInstructions(`Follow up in ${follow} days`);
          if (Array.isArray(dermaPlan.investigations) && investigations.length === 0) {
            hydrateInvestigations(dermaPlan.investigations);
            // Extract custom investigations that aren't in the default list
            const customInvs = dermaPlan.investigations.filter((inv: string) => !defaultInvestigationOptions.includes(inv));
            if (customInvs.length > 0) {
              setCustomInvestigationOptions(customInvs);
            }
          }
          if (!res?.prescription?.id && !items.some(item => item.drugName.trim()) && Array.isArray(dermaPlan.medicationPlan)) {
            hydrateItems(dermaPlan.medicationPlan.map(mapPlanRxItem).filter(Boolean) as PrescriptionItemForm[]);
          }
          if (!procedures && Array.isArray(dermaPlan.procedures) && dermaPlan.procedures.length > 0) {
            const procLine = dermaPlan.procedures.map((p: any) => p?.type).filter(Boolean).join(', ');
            if (procLine) hydrateProcedures(procLine);
          }
          if (!procedurePlanned && typeof dermaPlan.procedurePlanned === 'string') hydrateProcedurePlanned(dermaPlan.procedurePlanned);
        } catch {}
        try {
          // Vitals
          const vitalsObj = typeof res?.vitals === 'object' ? res.vitals : (res?.vitals ? JSON.parse(res.vitals) : null);
          if (vitalsObj) {
            if (vitalsHeightCm === '' && vitalsObj.height != null) hydrateVitalsHeightCm(Number(vitalsObj.height));
            if (vitalsWeightKg === '' && vitalsObj.weight != null) hydrateVitalsWeightKg(Number(vitalsObj.weight));
            if (vitalsBpSys === '' && vitalsObj.systolicBP != null) hydrateVitalsBpSys(Number(vitalsObj.systolicBP));
            if (vitalsBpDia === '' && vitalsObj.diastolicBP != null) hydrateVitalsBpDia(Number(vitalsObj.diastolicBP));
            if (vitalsPulse === '' && vitalsObj.heartRate != null) hydrateVitalsPulse(Number(vitalsObj.heartRate));
          }
        } catch {}
        // Enable sections based on visit content OR current form state
        // Only update if visit has content, otherwise preserve user's current settings
        const nextSections: Record<string, boolean> = {
          ...includeSections,
          diagnosis: Boolean(res?.diagnosis) || Boolean(diagnosis?.trim()),
          counseling: Boolean(res?.plan) || Boolean(counselingText?.trim()),
          vitals: Boolean(res?.vitals) || Boolean(vitalsHeightCm || vitalsWeightKg || vitalsBpSys || vitalsBpDia || vitalsPulse),
        };
        const unchanged =
          nextSections.diagnosis === includeSections.diagnosis &&
          nextSections.counseling === includeSections.counseling &&
          nextSections.vitals === includeSections.vitals;
        if (!unchanged) {
          setIncludeSections(nextSections);
        }
      } catch (e) {
        setVisitData(null);
      } finally {
        setLoadingVisit(false);
      }
    };
    void loadVisit();
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [patientId, visitId, refreshKey, standalone]);

  // Before a visit exists, seed from the patient's saved history. Drafts and edits win.
  useEffect(() => {
    if (!patientId || visitId) return;
    let cancelled = false;
    void apiClient.get<{ personalHistory: string | null }>(`/visits/patient/${patientId}/personal-history`)
      .then(result => {
        if (!cancelled && typeof result?.personalHistory === 'string') {
          setPersonalHistory(current => current ?? result.personalHistory!);
        }
      })
      .catch(() => { /* Saving a new visit also carries forward server-side. */ });
    return () => { cancelled = true; };
  }, [patientId, visitId]);

  // Load patient details if visitId is not present or visit payload lacks patient
  useEffect(() => {
    const loadPatient = async () => {
      if (!patientId) return;
      // Only fetch if we don't already have patient info from visit
      if (visitData?.patient?.id === patientId && visitData?.patient?.name) return;
      if (patient?.id === patientId) { setPatientData(patient); return; }
      try {
        const p = await apiClient.get(`/patients/${patientId}`);
        setPatientData(p || null);
      } catch {
        // ignore
      }
    };
    void loadPatient();
  }, [patientId, patient, visitData?.patient?.id, visitData?.patient?.name]);

  // Compute BMI when height/weight update
  useEffect(() => {
    const h = Number(vitalsHeightCm);
    const w = Number(vitalsWeightKg);
    if (h > 0 && w > 0) {
      const meters = h / 100;
      const bmiVal = w / (meters * meters);
      setVitalsBmi(Number(bmiVal.toFixed(1)));
    } else {
      setVitalsBmi('');
    }
  }, [vitalsHeightCm, vitalsWeightKg]);

  // Debounced clinical autocomplete loaders
  useEffect(() => {
    let current = true;
    const t = setTimeout(async () => {
      try {
        if (!patientId || !diagnosisFieldFocused) return;
        const res = await apiClient.autocompletePrescriptionField({ field: 'diagnosis', patientId, visitId: visitId || undefined, q: diagnosis, limit: 8 });
        const server = Array.isArray(res) ? (res as string[]) : [];
        const local = getLocalSuggestions('diagnosis', diagnosis, 8);
        const merged: string[] = [];
        const seen = new Set<string>();
        [...local, ...server].forEach((s) => {
          const k = (s || '').toLowerCase();
          if (!seen.has(k)) { seen.add(k); merged.push(s); }
        });
        if (current) setDiagOptions(merged.slice(0, 8));
      } catch {
        if (current) setDiagOptions(getLocalSuggestions('diagnosis', diagnosis, 8));
      }
    }, 250);
    return () => { current = false; clearTimeout(t); };
  }, [diagnosis, diagnosisFieldFocused, patientId, visitId]);

  useEffect(() => {
    let current = true;
    const t = setTimeout(async () => {
      try {
        if (!patientId || !complaintFieldFocused) return;
        const res = await apiClient.autocompletePrescriptionField({ field: 'chiefComplaints', patientId, visitId: visitId || undefined, q: chiefComplaints, limit: 8 });
        const server = Array.isArray(res) ? (res as string[]) : [];
        const local = getLocalSuggestions('chiefComplaints', chiefComplaints, 8);
        const merged: string[] = [];
        const seen = new Set<string>();
        [...local, ...server].forEach((s) => {
          const k = (s || '').toLowerCase();
          if (!seen.has(k)) { seen.add(k); merged.push(s); }
        });
        if (current) setComplaintOptions(merged.slice(0, 8));
      } catch {
        if (current) setComplaintOptions(getLocalSuggestions('chiefComplaints', chiefComplaints, 8));
      }
    }, 250);
    return () => { current = false; clearTimeout(t); };
  }, [chiefComplaints, complaintFieldFocused, patientId, visitId]);

  // removed doctor's personal notes composition and autocomplete logic

  // Each effect owns its results. Cleanup also invalidates requests already in flight.
  useEffect(() => {
    if (activeSearchRow === null) return;
    const row = activeSearchRow;
    const q = (rowDrugQueries[row] || '').trim();
    if (q.length < 2) return;
    let current = true;
    const t = setTimeout(async () => {
      const items = await apiClient.get<any[]>('/prescriptions/drugs/autocomplete', { q, limit: 10 })
        .then((results) => results.slice(0, 10), () => []);
      if (current) {
        setRowDrugResults(prev => ({ ...prev, [row]: { query: q, items } }));
        setActiveDrugOption(-1);
      }
    }, 300);
    return () => { current = false; clearTimeout(t); };
  }, [rowDrugQueries, activeSearchRow]);

  const drugMatchesForRow = (rowIdx: number) => {
    const entry = rowDrugResults[rowIdx];
    return entry && entry.query === (rowDrugQueries[rowIdx] || '').trim() ? entry.items : undefined;
  };

  const searchDrugsForRow = (rowIdx: number, q: string) => {
    setRowDrugQueries(prev => ({ ...prev, [rowIdx]: q }));
    setActiveSearchRow(rowIdx);
    setActiveDrugOption(-1);
  };

  useLayoutEffect(() => {
    if (activeSearchRow === null) {
      setDropdownPosition(null);
      return;
    }
    const place = () => {
      const input = inputRefs.current[activeSearchRow];
      if (!input) return;
      const next = placeDrugDropdown(input.getBoundingClientRect(), { width: window.innerWidth, height: window.innerHeight });
      setDropdownPosition(prev => samePlacement(prev, next) ? prev : next);
    };
    place();
    window.addEventListener('scroll', place, true);
    window.addEventListener('resize', place);
    return () => {
      window.removeEventListener('scroll', place, true);
      window.removeEventListener('resize', place);
    };
  }, [activeSearchRow]);

  // Highlight matching text in search results
  const highlightMatch = (text: string, query: string) => {
    if (!query.trim() || !text) return text;
    
    const regex = new RegExp(`(${query.split(/\s+/).map(word => 
      word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    ).join('|')})`, 'gi');
    
    const parts = text.split(regex);
    return parts.map((part, index) => 
      regex.test(part) ? 
        <span key={index} className="bg-warning-soft font-semibold">{part}</span> :
        part
    );
  };

  // Share the fetched value (including an in-flight request), not a stale React
  // state snapshot. Unknown stock stays null and can be retried on the next hover.
  const loadDrugStock = useCallback((key: string, load: () => Promise<number | null>) => {
    const existing = drugStockRequests.current.get(key);
    if (existing) return existing;
    const request = Promise.resolve().then(load).catch(() => null).then((stock) => {
      // An explicit selection can replace an older name lookup while it loads.
      if (drugStockRequests.current.get(key) !== request) return stock;
      if (stock === null) drugStockRequests.current.delete(key);
      setDrugStockByKey((prev) => ({ ...prev, [key]: stock }));
      return stock;
    });
    drugStockRequests.current.set(key, request);
    return request;
  }, []);

  const prefetchDrugStockById = useCallback((drugId?: string, inventoryItemId?: string): Promise<number | null> => {
    if (inventoryItemId) return loadDrugStock(`inventory:${inventoryItemId}`, async () => {
      const result = await apiClient.get<any>(`/pharmacy/prescription-queue/inventory-stock/${encodeURIComponent(inventoryItemId)}`);
      return result.stockStatus === 'UNMATCHED' || !Number.isFinite(result.totalNonExpiredStock) ? null : result.totalNonExpiredStock;
    });
    if (!drugId) return Promise.resolve(null);
    return loadDrugStock(`id:${drugId}`, async () => {
      const detail: any = await apiClient.get(`/drugs/${drugId}`);
      const inventory = detail?.inventoryItems;
      if (!Array.isArray(inventory) || inventory.length === 0) return null;
      const units = new Set(inventory.map((i: any) => JSON.stringify([i.unit, i.packSize, i.packUnit])));
      if (units.size !== 1) return null;
      const day = new Date(new Date().toISOString().slice(0, 10));
      return inventory.reduce((sum: number, item: any) => sum + (item.status !== 'ACTIVE' || (item.expiryDate && new Date(item.expiryDate) < day) ? 0 : Math.max(0, item.currentStock - (item.heldStock || 0))), 0);
    });
  }, [loadDrugStock]);

  // A row gains its inventory item through voice, a "Did you mean" Use or a dropdown pick; load its stock
  // once instead of waiting for a hover. Rows already loaded (even as unknown) are skipped.
  useEffect(() => {
    for (const row of items) {
      const inventoryItemId = row.inventoryItemId;
      if (inventoryItemId && !(`inventory:${inventoryItemId}` in drugStockByKey)) void prefetchDrugStockById(row.drugId, inventoryItemId);
    }
  }, [items, drugStockByKey, prefetchDrugStockById]);

  const prefetchDrugStockByName = async (name?: string) => {
    const query = (name || '').trim();
    if (!query) return;
    const normalizedName = query.toLowerCase();
    return loadDrugStock(`name:${normalizedName}`, async () => {
      const list = await apiClient.get<any[]>('/prescriptions/drugs/autocomplete', { q: query, limit: 30 });
      const matches = (Array.isArray(list) ? list : []).filter((drug: any) => inventoryNamesOf(drug).includes(normalizedName));
      return matches.length === 1 ? matches[0].totalStock ?? null : null;
    });
  };

  // Get relevance badge for search results
  const getRelevanceBadge = (results: any[], index: number) => {
    const badge = matchBadge(results, index);
    if (badge === 'recent') return <Badge variant="secondary" className="text-xs ml-2 bg-muted text-muted-foreground">Recent</Badge>;
    if (badge === 'best') return <Badge variant="default" className="text-xs ml-2 bg-success-soft text-success-text">Best Match</Badge>;
    if (badge === 'high') return <Badge variant="secondary" className="text-xs ml-2 bg-info-soft text-info-text">High Match</Badge>;
    return null;
  };

  // Local recent suggestions (last 50) utilities
  const RECENT_KEY_PREFIX = 'rx_recent:';
  const normalize = (s: string) => (s || '').trim();
  const readRecent = (key: string): string[] => {
    try {
      const raw = localStorage.getItem(RECENT_KEY_PREFIX + key);
      const arr = raw ? (JSON.parse(raw) as string[]) : [];
      return Array.isArray(arr) ? arr.filter(Boolean) : [];
    } catch {
      return [];
    }
  };
  const writeRecent = (key: string, list: string[]) => {
    try {
      localStorage.setItem(RECENT_KEY_PREFIX + key, JSON.stringify(list.slice(0, 50)));
    } catch {}
  };
  const pushRecent = (key: string, value?: string) => {
    const v = normalize(value || '');
    if (!v) return;
    const list = readRecent(key);
    const without = list.filter((x) => x.toLowerCase() !== v.toLowerCase());
    writeRecent(key, [v, ...without].slice(0, 50));
  };
  const rankByQuery = (candidates: string[], q: string): string[] => {
    const query = (q || '').toLowerCase().trim();
    if (!query) return candidates;
    return [...candidates]
      .map((c) => {
        const lc = c.toLowerCase();
        let score = 0;
        if (lc.startsWith(query)) score += 100;
        const idx = lc.indexOf(query);
        if (idx >= 0) score += 50 - idx;
        // Shorter strings a bit higher if they match
        score += Math.max(0, 20 - Math.abs(c.length - query.length));
        return { c, score };
      })
      .sort((a, b) => b.score - a.score)
      .map((x) => x.c);
  };
  const getLocalSuggestions = (key: string, q: string, limit = 8): string[] => {
    const list = readRecent(key);
    const ranked = rankByQuery(list, q);
    // de-dup case-insensitive while preserving original casing
    const seen = new Set<string>();
    const uniq: string[] = [];
    for (const s of ranked) {
      const k = s.toLowerCase();
      if (!seen.has(k)) {
        seen.add(k);
        uniq.push(s);
      }
      if (uniq.length >= limit) break;
    }
    return uniq;
  };

  // Suggestions for per-item Instructions, combining per-drug and global recents
  const [instrFocusIdx, setInstrFocusIdx] = useState<number | null>(null);
  const getInstructionSuggestions = useCallback((drugName: string, q: string, limit = 8): string[] => {
    const byDrugKey = 'instr:' + normalize((drugName || '').toLowerCase());
    const byDrug = readRecent(byDrugKey);
    const global = readRecent('instructions');
    const merged: string[] = [...byDrug, ...global];
    // de-dup then rank by query
    const seen = new Set<string>();
    const uniq = merged.filter((s) => {
      const k = (s || '').toLowerCase();
      if (seen.has(k)) return false; seen.add(k); return true;
    });
    const ranked = rankByQuery(uniq, q);
    return ranked.slice(0, limit);
  }, []);

  // Ensure we always have a trailing blank row when user starts typing a drug
  const createBlankItem = (): PrescriptionItemForm => ({
    drugName: '',
    dosage: '',
    dosageUnit: 'TABLET',
    frequency: '',
    dosePattern: '',
    duration: '',
    durationUnit: 'DAYS',
    instructions: '',
    timing: '',
    quantity: ''
  });

  useEffect(() => {
    if (pendingFocusRef.current != null) {
      const idx = pendingFocusRef.current;
      pendingFocusRef.current = null;
      setTimeout(() => {
        const el = inputRefs.current[idx];
        if (el) el.focus();
      }, 10);
    }
  }, [items.length]);

  const hasTrailingBlank = (list: PrescriptionItemForm[]): boolean => {
    if (!list || list.length === 0) return false;
    const last = list[list.length - 1];
    return !((last.drugName || '').trim());
  };

  const normalizeHistoryResponse = (res: any): any[] => {
    if (Array.isArray(res)) return res;
    if (res && typeof res === 'object') {
      if (Array.isArray(res.visits)) return res.visits;
      if (Array.isArray(res.data)) return res.data;
    }
    return [];
  };

  const normalizeFrequency = (raw: any, pattern?: string): Frequency => {
    const upper = typeof raw === 'string' ? raw.toUpperCase().replace(/\s+/g, '_') : '';
    if (upper) {
      const allOpts = getAllFrequencyOptions();
      if (allOpts.includes(upper)) return upper;
    }
    const inferred = pattern ? inferFrequencyFromDosePattern(pattern) : null;
    if (inferred) return inferred;
    if (upper) return upper;
    return pattern?.trim() ? '' : 'ONCE_DAILY';
  };

  const normalizeDurationUnit = (raw: any): DurationUnit => {
    const upper = typeof raw === 'string' ? raw.toUpperCase().replace(/\s+/g, '_') : '';
    if (upper) return upper;
    return 'DAYS';
  };

  const numberOrBlank = (val: any): number | '' => {
    if (val === '' || val == null) return '';
    const n = Number(val);
    return Number.isFinite(n) ? n : '';
  };

  const clonePrescriptionItems = (list: PrescriptionItemForm[]): PrescriptionItemForm[] => JSON.parse(JSON.stringify(list || []));

  const mapPrevRxItem = (raw: any): PrescriptionItemForm | null => {
    const name = String(raw?.drugName || raw?.name || raw?.medicine || '').trim();
    if (!name) return null;
    const dosePattern = raw?.dosePattern || raw?.dose_pattern || '';
    const durationUnit = normalizeDurationUnit(raw?.durationUnit);
    const frequency = normalizeFrequency(raw?.frequency, dosePattern);
    const rawTiming = raw?.timing || inferTimingFromDosePattern(dosePattern || '') || '';
    const allowedTimings = getTimingOptionsForFrequency(frequency);
    const timing = rawTiming && allowedTimings.includes(rawTiming) ? rawTiming : (raw?.timing || '');
    const dosageUnitRaw = typeof raw?.dosageUnit === 'string' ? raw.dosageUnit.toUpperCase() : '';
    const dosageUnit: DosageUnit = (['MG','ML','MCG','IU','TABLET','CAPSULE','DROP','SPRAY','PATCH','INJECTION'] as const).includes(dosageUnitRaw as DosageUnit)
      ? (dosageUnitRaw as DosageUnit)
      : 'TABLET';

    return {
      drugName: name,
      drugId: raw?.drugId || undefined,
      inventoryItemId: raw?.inventoryItemId || undefined,
      genericName: raw?.genericName ? String(raw.genericName) : undefined,
      brandName: raw?.brandName ? String(raw.brandName) : undefined,
      dosePattern: dosePattern || '',
      frequency,
      timing,
      duration: numberOrBlank(raw?.duration),
      durationUnit,
      instructions: raw?.instructions ? String(raw.instructions) : '',
      dosage: numberOrBlank(restoreLegacyDosage(raw?.dosage)),
      dosageUnit,
      quantity: numberOrBlank(raw?.quantity),
      route: raw?.route ? String(raw.route) : '',
      notes: raw?.notes ? String(raw.notes) : '',
      isGeneric: Boolean(raw?.isGeneric),
      applicationSite: raw?.applicationSite ? String(raw.applicationSite) : '',
      applicationAmount: raw?.applicationAmount ? String(raw.applicationAmount) : '',
      dayPart: raw?.dayPart ? String(raw.dayPart) : '',
      leaveOn: typeof raw?.leaveOn === 'boolean' ? raw.leaveOn : undefined,
      washOffAfterMinutes: raw?.washOffAfterMinutes === '' ? '' : numberOrBlank(raw?.washOffAfterMinutes),
      taperSchedule: raw?.taperSchedule ? String(raw.taperSchedule) : '',
      weightMgPerKgPerDay: raw?.weightMgPerKgPerDay === '' ? '' : numberOrBlank(raw?.weightMgPerKgPerDay),
      calculatedDailyDoseMg: raw?.calculatedDailyDoseMg === '' ? '' : numberOrBlank(raw?.calculatedDailyDoseMg),
      pregnancyWarning: typeof raw?.pregnancyWarning === 'boolean' ? raw.pregnancyWarning : undefined,
      photosensitivityWarning: typeof raw?.photosensitivityWarning === 'boolean' ? raw.photosensitivityWarning : undefined,
      foodInstructions: raw?.foodInstructions ? String(raw.foodInstructions) : '',
      pulseRegimen: raw?.pulseRegimen ? String(raw.pulseRegimen) : '',
    };
  };

  const mapPlanRxItem = (raw: any): PrescriptionItemForm | null => {
    const row = mapPrevRxItem(raw);
    return row && !raw?.frequency && !row.dosePattern ? { ...row, frequency: '' } : row;
  };

  const withoutQuantity = (row: PrescriptionItemForm | null): PrescriptionItemForm | null => (row ? { ...row, quantity: '' } : row);
  const mapCopiedRxItem = (raw: any) => withoutQuantity(mapPrevRxItem(raw));

  const normalizePrescriptionResponse = (res: any): any[] => {
    if (Array.isArray(res)) return res;
    if (res && typeof res === 'object') {
      if (Array.isArray(res.prescriptions)) return res.prescriptions;
      if (Array.isArray(res.data)) return res.data;
    }
    return [];
  };

  const serializeTreatmentState = useCallback((snapshot: {
    items: PrescriptionItemForm[];
    investigations: string[];
    followUpInstructions: string;
    reviewDate: string;
  }) => JSON.stringify({
    items: (snapshot.items || [])
      .filter((entry) => (entry?.drugName || '').trim())
      .map((entry) => ({
        drugName: String(entry.drugName || '').trim().toLowerCase(),
        frequency: String(entry.frequency || '').trim(),
        dosePattern: String(entry.dosePattern || '').trim(),
        timing: String(entry.timing || '').trim(),
        duration: entry.duration === '' ? '' : Number(entry.duration || 0),
        durationUnit: String(entry.durationUnit || '').trim(),
        instructions: String(entry.instructions || '').trim(),
        quantity: entry.quantity === '' ? '' : Number(entry.quantity || 0),
      })),
    investigations: Array.from(new Set((snapshot.investigations || []).map((entry) => String(entry || '').trim()).filter(Boolean))).sort(),
    followUpInstructions: String(snapshot.followUpInstructions || '').trim(),
    reviewDate: String(snapshot.reviewDate || '').trim(),
  }), []);

  const formatSuggestedReviewDate = useCallback((days: number | null) => (days && days > 0 ? addDays(getISTDateString(), days) : ''), []);

  const findLastPrescription = (visits: any[]): LastPrescription | null => {
    const sorted = [...visits].sort((a, b) => encounterTime(b) - encounterTime(a));
    for (const v of sorted) {
      if (!v || v.id === visitId || !Array.isArray(v.prescriptionItems)) continue;
      const mapped = v.prescriptionItems.map(mapCopiedRxItem).filter(Boolean) as PrescriptionItemForm[];
      if (!mapped.length) continue;
      return { visitId: v.id, date: encounterTime(v), items: mapped };
    }
    return null;
  };

  const mergeCopiedItems = (source: PrescriptionItemForm[]) => {
    const base = items.filter((it) => (it.drugName || '').trim());
    const existingKeys = new Set(base.map(rxItemKey));
    const merged = [...base];
    let added = 0;
    for (const m of source) {
      if (existingKeys.has(rxItemKey(m))) continue;
      merged.push(clonePrescriptionItems([m])[0]);
      existingKeys.add(rxItemKey(m));
      added += 1;
    }
    if (added && !hasTrailingBlank(merged)) merged.push(createBlankItem());
    return { merged, added };
  };

  const copyLastPrescription = () => {
    if (!lastPrescription) return;
    const { merged, added } = mergeCopiedItems(lastPrescription.items);
    if (!added) {
      toast({
        variant: 'warning',
        title: 'Already in this prescription',
        description: 'Every medicine from the last prescription is already listed.',
      });
      return;
    }
    setItems(merged);
    toast({
      variant: 'success',
      title: 'Last prescription copied',
      description: `Added ${added} item${added === 1 ? '' : 's'} from the last prescription.`,
    });
  };

  const carrySlots: CarrySlot[] = [
    { id: 'chiefComplaints', kind: 'chief complaints', section: 'chief-complaints', from: lastVisit?.chiefComplaints ?? '', current: chiefComplaints, set: setChiefComplaints, cleared: '' },
    { id: 'diagnosis', kind: 'diagnosis', section: 'diagnosis', from: lastVisit?.diagnosis ?? '', current: diagnosis, set: setDiagnosis, cleared: '' },
    { id: 'pastHistory', kind: 'past history', section: 'histories', from: lastVisit?.pastHistory ?? '', current: pastHistory, set: setPastHistory, cleared: '' },
    { id: 'medicationHistory', kind: 'medication history', section: 'histories', from: lastVisit?.medicationHistory ?? '', current: medicationHistory, set: setMedicationHistory, cleared: '' },
    { id: 'menstrualHistory', kind: 'menstrual history', section: 'histories', from: lastVisit?.menstrualHistory ?? '', current: menstrualHistory, set: setMenstrualHistory, cleared: '' },
    { id: 'familyDM', kind: 'family history', section: 'histories', from: lastVisit?.familyHistory.dm ?? false, current: familyHistoryDM, set: setFamilyHistoryDM, cleared: false },
    { id: 'familyHTN', kind: 'family history', section: 'histories', from: lastVisit?.familyHistory.htn ?? false, current: familyHistoryHTN, set: setFamilyHistoryHTN, cleared: false },
    { id: 'familyThyroid', kind: 'family history', section: 'histories', from: lastVisit?.familyHistory.thyroid ?? false, current: familyHistoryThyroid, set: setFamilyHistoryThyroid, cleared: false },
    { id: 'familyOthers', kind: 'family history', section: 'histories', from: lastVisit?.familyHistory.others ?? '', current: familyHistoryOthers, set: setFamilyHistoryOthers, cleared: '' },
  ];
  const stillCarried = (...ids: string[]) => ids.some((id) => carried?.values[id] !== undefined && carried.values[id] === carrySlots.find((slot) => slot.id === id)?.current);
  const carriedDiagnosisStays = stillCarried('diagnosis');
  const carriedRowStays = (it: PrescriptionItemForm) => Boolean(it.carryId && carried?.rows[it.carryId] === rowSnapshot(it));
  const carriedMedicineCount = carried ? validItems.filter(carriedRowStays).length : 0;
  const carriedFrom = carried?.badge ?? '';
  const pendingItems = [...new Map(carrySlots.filter((slot) => stillCarried(slot.id)).map((slot) => [slot.kind, slot.section]))]
    .map(([kind, section]) => ({ section, label: kind.charAt(0).toUpperCase() + kind.slice(1) }));
  if (carriedMedicineCount) pendingItems.push({ section: 'treatment', label: plural(carriedMedicineCount, 'medicine') });
  const pendingCarry: PendingCarry | null = carried && pendingItems.length ? { source: carried.source, items: pendingItems } : null;
  useImperativeHandle(pendingCarryRef, () => () => pendingCarry);
  useLayoutEffect(() => { if (readOnly && carried) setCarried(null); }, [readOnly, carried]);

  const startFromLastVisit = () => {
    if (!lastVisit) return;
    const values: CarriedFromLastVisit['values'] = {};
    for (const slot of carrySlots) {
      if (!slot.from || (typeof slot.current === 'string' ? slot.current.trim() : slot.current)) continue;
      slot.set(slot.from);
      values[slot.id] = slot.from;
    }
    const stamp = Date.now().toString(36);
    const { merged, added } = mergeCopiedItems(lastVisitMedicines.map((medicine, index) => ({ ...medicine, carryId: `${stamp}-${index}` })));
    if (added) setItems(merged);
    const inserted = merged.filter((it) => it.carryId?.startsWith(`${stamp}-`));
    const rows = Object.fromEntries(inserted.map((it) => [it.carryId as string, rowSnapshot(it)]));
    const kinds = Array.from(new Set(carrySlots.filter((slot) => slot.id in values).map((slot) => slot.kind)));
    if (inserted.length) kinds.push(`${inserted.length} ${inserted.length === 1 ? 'medicine' : 'medicines'}`);
    setCarried({ patientId, source: visitSource(lastVisit), badge: `${displayClinicDate(new Date(lastVisit.date))} ${lastVisit.draft ? 'draft visit' : 'visit'}`, values, kinds, rows });
  };

  const undoLastVisitCarry = () => {
    if (!carried) return;
    for (const slot of carrySlots) if (stillCarried(slot.id)) slot.set(slot.cleared);
    if (learnedPlan) setSuppressedAutofillSignature(learnedPlan.signature);
    setItems(items.filter((it) => !carriedRowStays(it)));
    setCarried(null);
  };

  useEffect(() => {
    setLastAutofillPlanSignature(null);
    setLastAutofillStateSignature(null);
    setLastAutofillMode(null);
    setSuppressedAutofillSignature(null);
    setAutofillUndoSnapshot(null);
  }, [patientId, doctorId, visitId]);

  useEffect(() => {
    let cancelled = false;

    const loadLearningSources = async () => {
      if (!patientId && !doctorId) {
        setPatientHistoryForLearning([]);
        setLastPrescription(null);
        setLastVisit(null);
        setDoctorPrescriptionsForLearning([]);
        setLearningSourcesStatus('idle');
        setLearningSourcesError('');
        return;
      }

      setLearningSourcesStatus('loading');
      setLearningSourcesError('');
      setLastPrescription(null);
      setLastVisit(null);
      setPatientHistoryForLearning([]);
      setDoctorPrescriptionsForLearning([]);

      const [patientResult, doctorResult] = await Promise.allSettled([
        patientId ? Promise.resolve(patientId).then(loadPatientHistory).then(visitEntries) : Promise.resolve([]),
        doctorId ? apiClient.get<any>(`/prescriptions/doctor/${doctorId}`, { limit: 60, page: 1 }) : Promise.resolve([]),
      ]);

      if (cancelled) return;

      const allVisits = patientResult.status === 'fulfilled'
        ? normalizeHistoryResponse(patientResult.value)
        : [];
      const nextPatientHistory = allVisits.slice(0, 12);
      const nextDoctorPrescriptions = doctorResult.status === 'fulfilled'
        ? normalizePrescriptionResponse(doctorResult.value)
        : [];

      setPatientHistoryForLearning(nextPatientHistory);
      setLastPrescription(findLastPrescription(allVisits));
      setLastVisit(findLastVisit(allVisits, visitId));
      setDoctorPrescriptionsForLearning(nextDoctorPrescriptions);

      if (patientResult.status === 'rejected' && doctorResult.status === 'rejected') {
        setLearningSourcesStatus('error');
        setLearningSourcesError('Could not load practice patterns right now.');
        return;
      }

      if (patientResult.status === 'rejected' || doctorResult.status === 'rejected') {
        setLearningSourcesError('Some practice pattern signals are temporarily unavailable.');
      } else {
        setLearningSourcesError('');
      }

      setLearningSourcesStatus('ready');
    };

    void loadLearningSources();

    return () => {
      cancelled = true;
    };
  }, [patientId, doctorId]);

  const learnedPlan = useMemo<LearnedPlanSuggestion | null>(() => buildLearnedPrescriptionPlan({
    diagnosis: deferredDiagnosis,
    patientVisits: patientHistoryForLearning,
    doctorPrescriptions: doctorPrescriptionsForLearning,
    templates,
    currentVisitId: visitId,
    doctorId,
  }), [deferredDiagnosis, patientHistoryForLearning, doctorPrescriptionsForLearning, templates, visitId, doctorId]);
  const learnedPlanSettled = diagnosis === deferredDiagnosis;

  const treatmentHasMeaningfulData = useMemo(
    () => Boolean(validItems.length || investigations.length || followUpInstructions.trim() || reviewDate),
    [validItems.length, investigations.length, followUpInstructions, reviewDate]
  );
  const treatmentIsEmpty = useMemo(
    () => !validItems.length && investigations.length === 0 && !followUpInstructions.trim() && !reviewDate,
    [validItems.length, investigations.length, followUpInstructions, reviewDate]
  );
  const currentTreatmentSignature = useMemo(() => serializeTreatmentState({
    items,
    investigations,
    followUpInstructions,
    reviewDate: reviewDate || '',
  }), [serializeTreatmentState, items, investigations, followUpInstructions, reviewDate]);
  const treatmentMachineOwned = Boolean(lastAutofillStateSignature && currentTreatmentSignature === lastAutofillStateSignature);
  const learnedPlanSuppressed = Boolean(learnedPlan && suppressedAutofillSignature === learnedPlan.signature);
  const learnedPlanCurrent = Boolean(learnedPlan && lastAutofillPlanSignature === learnedPlan.signature && treatmentMachineOwned);
  const learnedPlanMerged = Boolean(learnedPlanCurrent && lastAutofillMode === 'merge');
  const learnedPlanApplied = Boolean(learnedPlanCurrent && lastAutofillMode !== 'merge');
  const learnedPlanCustomized = Boolean(learnedPlan && lastAutofillPlanSignature === learnedPlan.signature && !treatmentMachineOwned && treatmentHasMeaningfulData);
  const learnedPlanBlocked = Boolean(learnedPlan && !learnedPlanCurrent && !learnedPlanSuppressed && treatmentHasMeaningfulData && !treatmentMachineOwned);

  const applyLearnedPlan = useCallback((plan: LearnedPlanSuggestion, options?: { force?: boolean }) => {
    const allowOverwrite = options?.force || treatmentIsEmpty || treatmentMachineOwned;
    if (!learnedPlanSettled || !allowOverwrite) return false;

    const mappedItems = plan.items
      .map(mapCopiedRxItem)
      .filter((entry): entry is PrescriptionItemForm => Boolean(entry && entry.drugName));
    const nextItems = mappedItems.length ? [...mappedItems] : [];
    if (nextItems.length > 0 && !hasTrailingBlank(nextItems)) nextItems.push(createBlankItem());

    const nextInvestigations = Array.from(new Set((plan.investigations || []).map((entry) => String(entry || '').trim()).filter(Boolean)));
    const nextCustomInvestigations = nextInvestigations.filter((entry) => !defaultInvestigationOptions.includes(entry));
    const nextFollowUp = plan.followUpInstructions || '';
    const nextReviewDate = onChangeReviewDate ? formatSuggestedReviewDate(plan.reviewDays) : (reviewDate || '');

    setAutofillUndoSnapshot({
      items: clonePrescriptionItems(items),
      investigations: [...investigations],
      customInvestigationOptions: [...customInvestigationOptions],
      followUpInstructions,
      reviewDate: reviewDate || '',
    });

    setItems(nextItems);
    setInvestigations(nextInvestigations);
    setCustomInvestigationOptions(nextCustomInvestigations);
    setFollowUpInstructions(nextFollowUp);
    if (onChangeReviewDate) onChangeReviewDate(nextReviewDate);
    setSuppressedAutofillSignature(null);
    setLastAutofillMode('replace');
    setLastAutofillPlanSignature(plan.signature);
    setLastAutofillStateSignature(serializeTreatmentState({
      items: mappedItems,
      investigations: nextInvestigations,
      followUpInstructions: nextFollowUp,
      reviewDate: nextReviewDate,
    }));
    return true;
  }, [
    learnedPlanSettled,
    treatmentIsEmpty,
    treatmentMachineOwned,
    defaultInvestigationOptions,
    formatSuggestedReviewDate,
    items,
    investigations,
    customInvestigationOptions,
    followUpInstructions,
    reviewDate,
    onChangeReviewDate,
    serializeTreatmentState,
  ]);

  const isBlankPrescriptionValue = (value: unknown) => {
    if (value == null) return true;
    if (typeof value === 'string') return !value.trim();
    return value === '';
  };

  const mergePrescriptionItems = (current: PrescriptionItemForm, learned: PrescriptionItemForm): PrescriptionItemForm => {
    const next = { ...current };
    for (const [rawKey, rawValue] of Object.entries(learned)) {
      const key = rawKey as keyof PrescriptionItemForm;
      const value = rawValue as PrescriptionItemForm[keyof PrescriptionItemForm];
      if (key === 'drugName' || key === 'genericName' || key === 'brandName') continue;
      if (value == null) continue;
      if (typeof value === 'boolean') {
        if (typeof next[key] !== 'boolean') {
          next[key] = value as never;
        }
        continue;
      }
      if (isBlankPrescriptionValue(value)) continue;
      if (isBlankPrescriptionValue(next[key])) {
        next[key] = value as never;
      }
    }
    return next;
  };

  const mergeLearnedPlanMissingFields = useCallback((plan: LearnedPlanSuggestion) => {
    if (!learnedPlanSettled) return false;
    if (treatmentIsEmpty) {
      return applyLearnedPlan(plan, { force: true });
    }

    const mappedItems = plan.items
      .map(mapCopiedRxItem)
      .filter((entry): entry is PrescriptionItemForm => Boolean(entry && entry.drugName));
    const currentItems = clonePrescriptionItems(items).filter((entry) => (entry.drugName || '').trim());
    const normalizeDrugName = (value: string) => value.trim().toLowerCase();
    const learnedByDrug = new Map<string, PrescriptionItemForm>(
      mappedItems.map((entry) => [normalizeDrugName(entry.drugName), entry])
    );

    let changed = false;
    const mergedItems = currentItems.map((entry) => {
      const learnedEntry = learnedByDrug.get(normalizeDrugName(entry.drugName));
      if (!learnedEntry) return entry;
      learnedByDrug.delete(normalizeDrugName(entry.drugName));
      const merged = mergePrescriptionItems(entry, learnedEntry);
      if (JSON.stringify(merged) !== JSON.stringify(entry)) changed = true;
      return merged;
    });

    for (const learnedEntry of learnedByDrug.values()) {
      mergedItems.push(learnedEntry);
      changed = true;
    }

    const nextInvestigations = [...investigations];
    const investigationKeys = new Set(nextInvestigations.map((entry) => entry.trim().toLowerCase()).filter(Boolean));
    for (const investigation of (plan.investigations || []).map((entry) => String(entry || '').trim()).filter(Boolean)) {
      const key = investigation.toLowerCase();
      if (investigationKeys.has(key)) continue;
      investigationKeys.add(key);
      nextInvestigations.push(investigation);
      changed = true;
    }
    const nextCustomInvestigations = nextInvestigations.filter((entry) => !defaultInvestigationOptions.includes(entry));

    const nextFollowUp = followUpInstructions.trim() ? followUpInstructions : (plan.followUpInstructions || '');
    if (!followUpInstructions.trim() && nextFollowUp) changed = true;

    const suggestedReviewDate = onChangeReviewDate ? formatSuggestedReviewDate(plan.reviewDays) : (reviewDate || '');
    const nextReviewDate = reviewDate || suggestedReviewDate;
    if (!reviewDate && suggestedReviewDate) changed = true;

    if (!changed) {
      toast({
        title: 'Already covered',
        description: 'The current treatment already includes the learned plan details.',
      });
      return false;
    }

    setAutofillUndoSnapshot({
      items: clonePrescriptionItems(items),
      investigations: [...investigations],
      customInvestigationOptions: [...customInvestigationOptions],
      followUpInstructions,
      reviewDate: reviewDate || '',
    });

    const nextItems = mergedItems.length ? [...mergedItems] : [];
    if (nextItems.length > 0 && !hasTrailingBlank(nextItems)) nextItems.push(createBlankItem());

    setItems(nextItems);
    setInvestigations(nextInvestigations);
    setCustomInvestigationOptions(nextCustomInvestigations);
    setFollowUpInstructions(nextFollowUp);
    if (onChangeReviewDate) onChangeReviewDate(nextReviewDate);
    setSuppressedAutofillSignature(null);
    setLastAutofillMode('merge');
    setLastAutofillPlanSignature(plan.signature);
    setLastAutofillStateSignature(serializeTreatmentState({
      items: mergedItems,
      investigations: nextInvestigations,
      followUpInstructions: nextFollowUp,
      reviewDate: nextReviewDate,
    }));
    toast({
      title: 'Missing fields filled',
      description: 'The learned plan only filled blank treatment details and missing medications.',
    });
    return true;
  }, [
    learnedPlanSettled,
    treatmentIsEmpty,
    applyLearnedPlan,
    items,
    investigations,
    customInvestigationOptions,
    followUpInstructions,
    reviewDate,
    defaultInvestigationOptions,
    formatSuggestedReviewDate,
    onChangeReviewDate,
    serializeTreatmentState,
    toast,
  ]);

  const undoLearnedAutofill = useCallback(() => {
    if (!autofillUndoSnapshot) return;

    const restoredItems = clonePrescriptionItems(autofillUndoSnapshot.items);
    if (restoredItems.length > 0 && !hasTrailingBlank(restoredItems)) restoredItems.push(createBlankItem());

    setItems(restoredItems);
    setInvestigations([...autofillUndoSnapshot.investigations]);
    setCustomInvestigationOptions([...autofillUndoSnapshot.customInvestigationOptions]);
    setFollowUpInstructions(autofillUndoSnapshot.followUpInstructions);
    onChangeReviewDate?.(autofillUndoSnapshot.reviewDate);
    setSuppressedAutofillSignature(lastAutofillPlanSignature);
    setLastAutofillMode(null);
    setLastAutofillPlanSignature(null);
    setLastAutofillStateSignature(null);
    setAutofillUndoSnapshot(null);
  }, [autofillUndoSnapshot, onChangeReviewDate, lastAutofillPlanSignature]);

  useEffect(() => {
    if (readOnly && learnedPlan) setSuppressedAutofillSignature(learnedPlan.signature);
  }, [readOnly, learnedPlan]);

  useEffect(() => {
    if (readOnly || !learnedPlan || learnedPlanSuppressed || learnedPlanCurrent) return;
    if (!treatmentIsEmpty && !treatmentMachineOwned) return;
    if (carriedDiagnosisStays || learnedPlan.diagnosisMatch !== 'exact') return;
    applyLearnedPlan(learnedPlan);
  }, [readOnly, learnedPlan, learnedPlanSuppressed, learnedPlanCurrent, treatmentIsEmpty, treatmentMachineOwned, carriedDiagnosisStays, applyLearnedPlan]);

  // Throttle consecutive adds of the same drug (guards double/triple add)
  const lastDrugAddRef = useRef<{ key: string; at: number }>({ key: '', at: 0 });
  const shouldAllowDrugAdd = (drug: any): boolean => {
    const key = String(drug?.id || drug?.name || '').toLowerCase();
    const now = Date.now();
    if (key && lastDrugAddRef.current.key === key && now - lastDrugAddRef.current.at < 600) {
      return false;
    }
    lastDrugAddRef.current = { key, at: now };
    return true;
  };

  // Helper function to infer dosageUnit from drug's dosageForm
  const inferDosageUnitFromDosageForm = (dosageForm?: string): DosageUnit => {
    if (!dosageForm) return 'TABLET';
    const form = dosageForm.toLowerCase().trim();
    if (form.includes('tablet')) return 'TABLET';
    if (form.includes('capsule')) return 'CAPSULE';
    if (form.includes('drop')) return 'DROP';
    if (form.includes('spray')) return 'SPRAY';
    if (form.includes('patch')) return 'PATCH';
    if (form.includes('injection') || form.includes('injectable')) return 'INJECTION';
    if (form.includes('ml') || form.includes('liquid') || form.includes('syrup') || form.includes('suspension')) return 'ML';
    if (form.includes('mg')) return 'MG';
    if (form.includes('mcg')) return 'MCG';
    if (form.includes('iu')) return 'IU';
    // Default to TABLET if no match
    return 'TABLET';
  };

  const addItemFromDrugToRow = (rowIdx: number, drug: any) => {
    if (!shouldAllowDrugAdd(drug)) return;
    applyDrugSelectionToRow(rowIdx, drug, { clearSearch: true, showToast: true });
  };

  const drugListOpen = activeSearchRow !== null && dropdownPosition !== null && (rowDrugQueries[activeSearchRow] || '').trim().length >= 2;
  const activeDrugMatches = activeSearchRow === null ? undefined : drugMatchesForRow(activeSearchRow);
  const drugOptionId = (index: number) => `rx-drug-option-${index}`;
  const handleDrugInputKeyDown = (e: React.KeyboardEvent<HTMLInputElement>, idx: number) => {
    const open = drugListOpen && activeSearchRow === idx;
    const matches = drugMatchesForRow(idx);
    const results = open ? matches ?? [] : [];
    const active = results[activeDrugOption];
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      if (results.length === 0) return;
      e.preventDefault();
      const step = e.key === 'ArrowDown' ? 1 : -1;
      setActiveDrugOption(current => current < 0 ? (step > 0 ? 0 : results.length - 1) : (current + step + results.length) % results.length);
      return;
    }
    if (e.key === 'Escape') {
      if (!open) return;
      e.preventDefault();
      e.stopPropagation();
      setActiveSearchRow(null);
      return;
    }
    if (e.key === 'Tab') {
      if (active) addItemFromDrugToRow(idx, active);
      else if (open) setActiveSearchRow(null);
      return;
    }
    if (e.key !== 'Enter' || e.shiftKey) return;
    e.preventDefault();
    const loading = !matches;
    if (open && (active || loading || results.length > 0)) {
      const choice = active ?? (loading ? undefined : results[0]);
      if (choice) addItemFromDrugToRow(idx, choice);
      return;
    }
    insertRowBelow(idx);
  };
  useEffect(() => {
    if (activeDrugOption >= 0) document.getElementById(drugOptionId(activeDrugOption))?.scrollIntoView?.({ block: 'nearest' });
  }, [activeDrugOption]);

  const updateItem = (index: number, patch: Partial<PrescriptionItemForm>) => {
    recordHistory(`${index}:${Object.keys(patch).sort().join(',')}`);
    setItems(prev => {
      const next = prev.map((it, i) => (i === index ? editRegimenRow(it, patch) : it));
      // If user types a drug name into the last row, append a new blank row
      const isLastRow = index === prev.length - 1;
      const newDrugName = typeof patch.drugName === 'string' ? patch.drugName : undefined;
      if (isLastRow && typeof newDrugName === 'string' && newDrugName.trim() && !hasTrailingBlank(next)) {
        next.push(createBlankItem());
      }
      return next;
    });
  };

  const regimenRequestSequence = useRef(0);
  const regimenContext = JSON.stringify([patientId, doctorId, visitId]);
  const regimenContextRef = useRef(regimenContext);
  regimenContextRef.current = regimenContext;
  const nextRegimenSelection = () => `${Date.now()}:${++regimenRequestSequence.current}`;
  const selectDrugOnRow = (item: PrescriptionItemForm, drug: any, selection: string): PrescriptionItemForm => ({
    ...beginRegimenSelection(item, selection), drugId: drug.id, inventoryItemId: drug.inventoryItemId, drugName: String(drug?.name || ''), genericName: drug.genericName,
    dosageUnit: item.dosage ? item.dosageUnit : inferDosageUnitFromDosageForm(drug.dosageForm),
  });
  /**
   * @cc [owner:nareshshah139,label:product] prescription-selection-retains-inventory
   * Choosing clinic stock MUST retain its inventory item ID through prescription save and reload.
   * Typing another medicine name MUST invalidate the prior item and drug IDs.
   */
  const applyDrugSelectionToRow = (rowIdx: number, drug: any, options?: {
    clearSearch?: boolean;
    showToast?: boolean;
  }) => {
    const selection = nextRegimenSelection();
    recordDrugView(drug?.inventoryItemId ?? drug?.id);
    recordHistory();
    setItems(prev => {
      const next = rowIdx < prev.length
        ? prev.map((item, index) => index === rowIdx ? selectDrugOnRow(item, drug, selection) : item)
        : [...prev, selectDrugOnRow(createBlankItem(), drug, selection)];
      if (!hasTrailingBlank(next)) next.push(createBlankItem());
      return next;
    });
    followDrugSelection(drug, selection);
    if (options?.clearSearch) {
      setRowDrugQueries(prev => ({ ...prev, [rowIdx]: '' }));
      setActiveSearchRow(null);
    }
  };
  const followDrugSelection = (drug: any, selection: string) => {
    const drugName = String(drug?.name || '');
    // Resolve recent-name shortcuts only when the catalog match is unambiguous.
    void (async () => {
      try {
        let drugId = drug.id;
        if (!drugId) {
          const res: any = await apiClient.get('/prescriptions/drugs/autocomplete', { q: drugName, limit: 30 });
          const matches = (Array.isArray(res?.data) ? res.data : Array.isArray(res) ? res : [])
            .filter((candidate: any) => inventoryNamesOf(candidate).includes(drugName.trim().toLowerCase()));
          if (matches.length === 1) drugId = matches[0].id;
        }
        const suggestion: any = drugId
          ? await apiClient.get(`/prescriptions/drugs/${encodeURIComponent(drugId)}/regimen-defaults`, visitId ? { visitId } : undefined)
          : { values: {}, source: 'none' };
        const values = { ...suggestion.values };
        if (values.frequency && !values.dosePattern) {
          values.dosePattern = values.frequency;
          values.frequency = inferFrequencyFromDosePattern(values.dosePattern) || values.frequency;
        } else if (values.dosePattern && !values.frequency) {
          values.frequency = inferFrequencyFromDosePattern(values.dosePattern) || values.dosePattern;
        }
        if (regimenContextRef.current !== regimenContext) return;
        // Tokens stay with rows through removal/reordering; stale selections cannot apply.
        setItems(prev => prev.map(item => item.regimenState?.selection === selection
          ? { ...applyRegimenSuggestion(item, values, suggestion.source), drugId } : item));
      } catch {
        if (regimenContextRef.current !== regimenContext) return;
        setItems(prev => prev.map(item => item.regimenState?.selection === selection
          ? { ...item, regimenState: { ...item.regimenState, loading: false, failed: true } } : item));
      }
    })();
    if (drug?.id && drugName) {
      const key = `name:${drugName.trim().toLowerCase()}`;
      drugStockRequests.current.delete(key);
      void loadDrugStock(key, () => prefetchDrugStockById(drug.id, drug.inventoryItemId));
    }
    if (drugName) {
      pushRecent('drugNames', drugName);
      if (patientId) pushRecent(`drugNames:${patientId}`, drugName);
    }
    if (drug.genericName) pushRecent('drugGeneric', drug.genericName);
  };

  const regimenHint = (item: PrescriptionItemForm, index: number, field: RegimenField) =>
    item.regimenState?.suggested?.includes(field) ? (
      <button type="button" className="mt-1 block whitespace-nowrap text-xs text-muted-foreground hover:text-foreground underline underline-offset-2"
        aria-label={`Accept suggested ${regimenLabels[field].toLowerCase()}`}
        title={item.regimenState.source === 'doctor' ? 'Suggested from your prescriptions in the last 12 months'
          : item.regimenState.source === 'clinic' ? 'Suggested from clinic prescriptions in the last 12 months' : 'Suggested from inventory defaults'}
        onClick={() => setItems(prev => prev.map((row, i) => i === index ? acceptRegimenField(row, field) : row))}>
        Suggested · Accept
      </button>
    ) : null;

  const addRowAndFocus = () => {
    setItems(prev => {
      const next = [...prev, createBlankItem()];
      pendingFocusRef.current = next.length - 1;
      return next;
    });
  };

  const insertRowBelow = (index: number) => {
    const { rows, focusIndex } = insertBlankBelow(items, index, createBlankItem, (row) => !(row.drugName || '').trim());
    setItems(rows);
    setRowDrugQueries({});
    setRowDrugResults({});
    setActiveSearchRow(null);
    setActiveRowIdx(focusIndex);
    setTimeout(() => inputRefs.current[focusIndex]?.focus(), 10);
  };

  const applyPresetToRow = (rowIdx: number, preset: Partial<PrescriptionItemForm>) => {
    if (rowIdx < 0 || rowIdx >= items.length) return;
    updateItem(rowIdx, preset);
  };

  const lastVisitMedicines = (lastVisit?.medicines ?? []).map((row) => withoutQuantity(lastVisit?.fromPlan ? mapPlanRxItem(row) : mapPrevRxItem(row))).filter(Boolean) as PrescriptionItemForm[];

  const removeItem = (index: number) => {
    recordHistory();
    setItems(prev => prev.filter((_, i) => i !== index));
    setRowDrugQueries({});
    setRowDrugResults({});
    setActiveSearchRow(null);
  };

  const addCustomSection = () => {
    const id = `${Date.now()}`;
    setCustomSections(prev => [...prev, { id, title: 'Additional Advice', content: '' }]);
  };

  const updateCustomSection = (id: string, patch: Partial<{ title: string; content: string }>) => {
    setCustomSections(prev => prev.map(s => s.id === id ? { ...s, ...patch } : s));
  };

  const removeCustomSection = (id: string) => {
    setCustomSections(prev => prev.filter(s => s.id !== id));
  };

  const totalQuantity = useMemo(() => {
    return validItems.reduce((sum, it) => sum + (Number(it.quantity || 0) || 0), 0);
  }, [validItems]);

  const previewPatientName = useMemo(() => {
    return (visitData as any)?.patient?.name || (patientData as any)?.name || patientId || '—';
  }, [visitData, patientData, patientId]);

  const printedDoctorName = useMemo(() => {
    const visitDoctor = (visitData as any)?.doctor;
    if (visitDoctor) return `Dr. ${visitDoctor.firstName ?? ''} ${visitDoctor.lastName ?? ''}`.trim();
    return doctorName ?? '';
  }, [visitData, doctorName]);

  const summaryChips = useMemo(() => {
    return [
      { label: 'Rx', value: validItems.length },
      { label: 'Investigations', value: Array.isArray(investigations) ? investigations.length : 0 },
      { label: 'Follow-up', value: followUpInstructions?.trim()?.length ? 'Yes' : '—' },
    ];
  }, [validItems.length, investigations, followUpInstructions]);

  const pagedPrintPageWidth = paperPreset === 'LETTER' ? '216mm' : '210mm';
  const pagedPrintPageHeight = paperPreset === 'LETTER' ? '279mm' : '297mm';
  const pagedPrintExportCss = `
    .pagedjs_pages {
      display: block !important;
      width: ${pagedPrintPageWidth} !important;
      margin: 0 auto !important;
    }
    .pagedjs_page {
      display: block !important;
      width: ${pagedPrintPageWidth} !important;
      min-width: ${pagedPrintPageWidth} !important;
      max-width: ${pagedPrintPageWidth} !important;
      height: ${pagedPrintPageHeight} !important;
      min-height: ${pagedPrintPageHeight} !important;
      max-height: ${pagedPrintPageHeight} !important;
      overflow: hidden !important;
      margin: 0 !important;
      box-shadow: none !important;
      break-after: page !important;
      page-break-after: always !important;
    }
    .pagedjs_page:last-child {
      break-after: auto !important;
      page-break-after: auto !important;
    }
    .pagedjs_pagebox {
      width: ${pagedPrintPageWidth} !important;
      height: ${pagedPrintPageHeight} !important;
      min-height: ${pagedPrintPageHeight} !important;
      max-height: ${pagedPrintPageHeight} !important;
      overflow: hidden !important;
      box-sizing: border-box !important;
      background-image: ${letterheadOption === 'none' || !resolvedPrintBgUrl ? 'none' : `url('${resolvedPrintBgUrl}')`};
      background-repeat: no-repeat;
      background-position: top left;
      background-size: ${pagedPrintPageWidth} ${pagedPrintPageHeight};
    }
    .pagedjs_page_content {
      box-sizing: border-box !important;
      min-height: 0 !important;
      overflow: visible !important;
    }
    ${grayscale ? '.pagedjs_page { filter: grayscale(100%); }' : ''}
  `;

  const recentDrugsForPatient = useMemo(() => patientId ? getLocalSuggestions(`drugNames:${patientId}`, '', 5) : [], [patientId]);
  const recentDrugsGlobal = useMemo(() => getLocalSuggestions('drugNames', '', 5), []);
  const frequencyPresets: Array<{ label: string; pattern?: string; frequency?: Frequency; timing?: string }> = [
    { label: '1-0-1', pattern: '1-0-1' },
    { label: '0-1-0', pattern: '0-1-0' },
    { label: '1-1-1', pattern: '1-1-1' },
    { label: 'HS', frequency: 'ONCE_DAILY', timing: 'HS' },
  ];
  const durationPresets: Array<{ label: string; duration: number; unit: DurationUnit }> = [
    { label: '5d', duration: 5, unit: 'DAYS' },
    { label: '7d', duration: 7, unit: 'DAYS' },
    { label: '14d', duration: 14, unit: 'DAYS' },
    { label: '4w', duration: 4, unit: 'WEEKS' },
  ];

  const prescriptionItemsPayload = useMemo(() => validItems.map(toItemPayload), [validItems]);

  /**
   * @cc [owner:nareshshah139,label:product] edited-clinical-patch
   * Hydration MUST NOT request clinical deletions. Edited empty histories,
   * diagnoses, investigations, procedures, and vitals MUST be emitted as clears.
   */
  const clinicalData = useMemo(() => {
    const field = clinicalField;
    const number = (value: number | '') => value === '' ? null : Number(value);
    return compactClinicalPatch({
      ...(consultationType ? { consultationType, teleVideoConsent } : {}),
      scribeJson: {
        customSections: field('customSections', customSections.filter(section => section.title.trim() || section.content.trim())),
        procedureMetrics: field('procedureMetrics', procedureMetrics),
      },
      vitals: {
        systolicBP: field('vitalsBpSys', number(vitalsBpSys)), diastolicBP: field('vitalsBpDia', number(vitalsBpDia)),
        heartRate: field('vitalsPulse', number(vitalsPulse)), weight: field('vitalsWeightKg', number(vitalsWeightKg)),
        height: field('vitalsHeightCm', number(vitalsHeightCm)),
      },
      complaints: field('chiefComplaints', chiefComplaints ? [{ complaint: chiefComplaints }] : []),
      history: {
        pastHistory: field('pastHistory', pastHistory), personalHistory,
        medicationHistory: field('medicationHistory', medicationHistory), menstrualHistory: field('menstrualHistory', menstrualHistory),
        familyHistory: {
          dm: field('familyHistoryDM', familyHistoryDM), htn: field('familyHistoryHTN', familyHistoryHTN),
          thyroid: field('familyHistoryThyroid', familyHistoryThyroid), others: field('familyHistoryOthers', familyHistoryOthers),
        },
      },
      diagnosis: ['diagnosis', 'exDermDx'].some(key => dirtyClinicalFields.current.has(key))
        ? Array.from(new Set([diagnosis, ...Array.from(exDermDx).filter(dx => !diagnosis.split(', ').includes(dx))].filter(Boolean))).map(diagnosis => ({ diagnosis })) : undefined,
      treatmentPlan: {
        investigations: field('investigations', investigations), procedurePlanned: field('procedurePlanned', procedurePlanned),
        followUpInstructions: field('followUpInstructions', followUpInstructions),
        dermatology: {
          procedures: field('procedures', procedures.trim() ? [{ type: procedures.trim() }] : []),
          medicationPlan: field('items', validItems.map(({ regimenState: _screenOnly, carryId: _carried, ...item }) => item)),
        },
      },
      examination: {
        generalAppearance: field('exObjective', exObjective),
        dermatology: {
          diagnoses: field('exDermDx', Array.from(exDermDx)), skinType: field('exSkinType', exSkinType),
          morphology: field('exMorphology', Array.from(exMorphology)), distribution: field('exDistribution', Array.from(exDistribution)),
          acneSeverity: field('exAcneSeverity', exAcneSeverity), itchScore: field('exItchScore', exItchScore === '' ? null : Number(exItchScore)),
          skinConcerns: field('skinConcerns', Array.from(skinConcerns)),
        },
      },
    }) || {};
  }, [dirtyClinicalFields.current, consultationType, teleVideoConsent, exDermDx, familyHistoryTouched, validItems, customSections, procedureMetrics, vitalsBpSys, vitalsBpDia, vitalsPulse, vitalsWeightKg, vitalsHeightCm, chiefComplaints, pastHistory, personalHistory, medicationHistory, menstrualHistory, familyHistoryDM, familyHistoryHTN, familyHistoryThyroid, familyHistoryOthers, diagnosis, investigations, procedurePlanned, followUpInstructions, procedures, skinConcerns, exObjective, exSkinType, exMorphology, exDistribution, exAcneSeverity, exItchScore]);
  useEffect(() => { onClinicalDataChange?.(clinicalData); }, [clinicalData, onClinicalDataChange]);
  const hasText = (value: unknown) => typeof value === 'string' && value.trim().length > 0;
  const complaintRecorded = hasText(chiefComplaints);
  const diagnosisRecorded = hasText(diagnosis) || exDermDx.size > 0;
  const planRecorded = hasText(procedurePlanned) || hasText(procedures) || hasText(followUpInstructions);
  const vitalsRecorded = [vitalsHeightCm, vitalsWeightKg, vitalsBpSys, vitalsBpDia, vitalsPulse].some((value) => value !== '' && value != null);
  useEffect(() => {
    onSummaryChange?.({ complaint: complaintRecorded, diagnosis: diagnosisRecorded, plan: planRecorded, medicines: validItems.length, vitals: vitalsRecorded });
  }, [onSummaryChange, complaintRecorded, diagnosisRecorded, planRecorded, validItems.length, vitalsRecorded]);

  /**
   * @cc [owner:nareshshah139,label:product] prescription-conflict-propagation
   * Every 409 from a prescription mutation or its prerequisite visit save MUST
   * notify the parent conflict gate and preserve the Rx draft before returning.
   * A rejected save MUST prevent print, PDF, email, and WhatsApp output.
   */
  const reportClinicalConflict = useCallback((error: unknown) => {
    if ((error as { status?: number })?.status !== 409) return false;
    onClinicalConflict?.();
    latestDraftWriter.current();
    return true;
  }, [onClinicalConflict]);

  const create = useCallback(async (fromPreview = false, exportVisitId?: string, forVisitCompletion = false) => {
    if (prescriptionSaveInFlight.current) return;
    if (consultationType === 'TELE_VIDEO' && !teleVideoConsent) {
      toast({ variant: 'destructive', title: 'Patient consent required', description: TELE_VIDEO_CONSENT_REQUIRED });
      return;
    }
    if (!canCreate) {
      const missing: string[] = [];
      if (!patientId) missing.push('patient');
      if (!doctorId) missing.push('doctor');
      if (validItems.length === 0) missing.push('at least one medication');
      if (!standalone && !visitId && !ensureVisitId) missing.push('an active visit');
      const description = missing.length
        ? `Add ${missing.join(', ')} to create a prescription.`
        : 'Missing required information. Please check patient, doctor, visit, and medications.';
      toast({
        variant: 'destructive',
        title: 'Cannot create prescription',
        description,
      });
      return;
    }
    prescriptionSaveInFlight.current = true;
    setSavingFromPreview(true);
    const saveRx = async () => {
      try {
        const visitPatientId: string | undefined = (visitData && typeof visitData === 'object')
          ? ((visitData as any).patientId || (visitData as any)?.patient?.id)
          : undefined;
        const visitDoctorId: string | undefined = (visitData && typeof visitData === 'object')
          ? ((visitData as any).doctorId || (visitData as any)?.doctor?.id)
          : undefined;
        const effectivePatientId = (typeof visitPatientId === 'string' && visitPatientId.trim()) ? visitPatientId : patientId;
        const effectiveDoctorId = (typeof visitDoctorId === 'string' && visitDoctorId.trim()) ? visitDoctorId : doctorId;

        if (typeof effectivePatientId !== 'string' || !effectivePatientId.trim() || typeof effectiveDoctorId !== 'string' || !effectiveDoctorId.trim()) {
          console.warn('[PrescriptionBuilder] Invalid IDs on create', { patientId: effectivePatientId, doctorId: effectiveDoctorId, visitId });
          toast({
            variant: 'destructive',
            title: 'Invalid IDs',
            description: 'Patient or Doctor ID is missing. Please correct and try again.',
          });
          return;
        }

        let ensuredVisitId: string | null = exportVisitId || visitId;
        if (!standalone && !ensuredVisitId && ensureVisitId) ensuredVisitId = await ensureVisitId();
        if (!standalone && !ensuredVisitId) throw new Error('Unable to link the visit. Nothing was saved. Please retry.');

        const payload = {
          clinicalData: getClinicalSavePatch?.() ?? { ...clinicalData, version: visitVersionRef.current },
          patientId: effectivePatientId,
          visitId: standalone ? undefined : (ensuredVisitId || visitId || undefined),
          doctorId: effectiveDoctorId,
          items: prescriptionItemsPayload,
          diagnosis: clinicalField('diagnosis', diagnosis),
          language,

          followUpInstructions: clinicalField('followUpInstructions', followUpInstructions),
          procedureMetrics: Object.keys(procedureMetrics).length ? procedureMetrics : undefined,
          metadata: {
            chiefComplaints: clinicalField('chiefComplaints', chiefComplaints),
            histories: {
              pastHistory: clinicalField('pastHistory', pastHistory),
              personalHistory,
              medicationHistory: clinicalField('medicationHistory', medicationHistory),
              menstrualHistory: clinicalField('menstrualHistory', menstrualHistory),
            },
            familyHistory: {
              dm: clinicalField('familyHistoryDM', familyHistoryDM),
              htn: clinicalField('familyHistoryHTN', familyHistoryHTN),
              thyroid: clinicalField('familyHistoryThyroid', familyHistoryThyroid),
              others: clinicalField('familyHistoryOthers', familyHistoryOthers),
            },
            investigations: clinicalField('investigations', investigations),
            procedures: clinicalField('procedures', procedures),
            procedurePlanned: clinicalField('procedurePlanned', procedurePlanned),
          },
        };
        const existingId = createdPrescriptionIdRef.current || savedPrescriptionId || visitData?.prescription?.id || visitData?.prescriptionId;
        const res: any = existingId
          ? await apiClient.updatePrescription(existingId, payload)
          : standalone
          ? await apiClient.createQuickPrescription(
              { ...payload, reason: standaloneReason },
              { idempotencyKey: (padSaveKey.current ??= `cms:POST:prescriptions:pad:${newRequestId()}`) },
            )
          : await apiClient.createPrescription(payload);
        if (!res?.id) throw new Error('The server did not confirm the saved prescription. Your draft is still available; please retry.');
        if (!existingId) track('prescription_created', { mode: standalone ? 'quick' : 'visit' });
        createdPrescriptionIdRef.current = res.id;
        try { localStorage.removeItem(`rxDraft:${patientId}:standalone`); } catch {}
        recordItemsKey.current = JSON.stringify(payload.items);
        padSaveKey.current = null;
        setSavedPrescriptionId(res?.id || null);
        if (res.visit) {
          visitVersionRef.current = acknowledgedVisitVersion(visitVersionRef.current, res.visit.version);
          onVisitSaved?.(res.visit);
        }
        onCreated?.(res?.id);

        const skipCleanup = skipPostSaveCleanupRef.current;
        skipPostSaveCleanupRef.current = false;

        if (!skipCleanup && !standalone && !fromPreview) {
          setConfirmPharmacy({
            open: true,
            prescriptionId: res?.id || '',
            summary: {
              medicationsCount: validItems.length,
            },
          });
        }

        toast({
          variant: 'success',
          title: existingId ? 'Prescription updated' : 'Prescription created',
          description: `${validItems.length} medications recorded for the patient.`,
        });

        return res.id as string;
      } catch (e: any) {
        reportClinicalConflict(e);
        if (forVisitCompletion) throw e;
        const { title, description, variant } = mapCreateErrorToToast(e);
        toast({
          variant: variant || 'destructive',
          title,
          description,
        });
      }
    };
    try {
      return await (holdVisitSave && !forVisitCompletion ? holdVisitSave(saveRx) : saveRx());
    } finally {
      prescriptionSaveInFlight.current = false;
      setSavingFromPreview(false);
    }
  }, [holdVisitSave, reportClinicalConflict, getClinicalSavePatch, onVisitSaved, consultationType, teleVideoConsent, savedPrescriptionId, prescriptionItemsPayload, clinicalData, ensureVisitId, standalone, standaloneReason, validItems, visitData, canCreate, patientId, visitId, doctorId, items, diagnosis, language, reviewDate, followUpInstructions, procedureMetrics, chiefComplaints, pastHistory, personalHistory, medicationHistory, menstrualHistory, familyHistoryDM, familyHistoryHTN, familyHistoryThyroid, familyHistoryOthers, investigations, procedures, procedurePlanned, onCreated]);

  const exportSaveInFlight = useRef(false);
  const [savingForExport, setSavingForExport] = useState(false);
  const saveBeforeExport = useCallback(async () => {
    if (readOnly) return { prescriptionId: savedPrescriptionId || undefined, documentId: savedPrescriptionId || visitId };
    if (exportSaveInFlight.current || prescriptionSaveInFlight.current) return null;
    exportSaveInFlight.current = true;
    setSavingForExport(true);
    try {
      let savedVisitId = visitId;
      if (!standalone) {
        if (onBeforeExport) savedVisitId = await onBeforeExport();
        else {
          savedVisitId = savedVisitId || await ensureVisitId?.() || null;
          if (!savedVisitId) throw new Error('Select a visit before exporting.');
          const saved: any = await apiClient.updateVisit(savedVisitId, { ...clinicalData, version: visitVersionRef.current });
          if (!saved?.id) throw new Error('The server did not confirm the saved visit.');
          visitVersionRef.current = acknowledgedVisitVersion(visitVersionRef.current, saved.version);
          onVisitSaved?.(saved);
        }
      }
      const prescriptionId = validItems.length > 0 ? await create(true, savedVisitId || undefined) : undefined;
      // create() already displays the specific save error; keep it visible.
      if (validItems.length > 0 && !prescriptionId) return null;
      if (standalone && !prescriptionId) {
        throw new Error('The prescription could not be saved. Please retry.');
      }
      return { prescriptionId, documentId: prescriptionId || savedVisitId };
    } catch (error: any) {
      if (reportClinicalConflict(error)) toast(mapCreateErrorToToast(error));
      else toast({ variant: 'destructive', title: 'Save required before export', description: getErrorMessage(error) });
      return null;
    } finally {
      exportSaveInFlight.current = false;
      setSavingForExport(false);
    }
  }, [readOnly, savedPrescriptionId, reportClinicalConflict, visitId, standalone, onBeforeExport, onVisitSaved, ensureVisitId, clinicalData, validItems.length, create, toast]);

  useImperativeHandle(syncPrescriptionRef, () => async (savedVisitId: string) => {
    if (JSON.stringify(prescriptionItemsPayload) === recordItemsKey.current) return;
    if (!await create(true, savedVisitId, true)) {
      throw new Error('The prescription could not be saved. A prescription needs at least one medicine.');
    }
  });

  const applyTemplateToBuilder = (tpl: any) => {
    const nowTs = Date.now();
    if (nowTs - lastTemplateApplyRef.current < 800) return;
    lastTemplateApplyRef.current = nowTs;
    try {
      const tItems = Array.isArray(tpl.items) ? tpl.items : JSON.parse(tpl.items || '[]');
      const mapped: PrescriptionItemForm[] = tItems.map((x: any) => ({
        drugId: x.drugId || undefined,
        inventoryItemId: x.inventoryItemId || undefined,
        drugName: x.drugName,
        genericName: x.genericName,
        brandName: x.brandName,
        dosage: restoreLegacyDosage(x.dosage),
        dosageUnit: x.dosageUnit || 'TABLET',
        frequency: x.frequency || 'ONCE_DAILY',
        duration: x.duration,
        durationUnit: x.durationUnit || 'DAYS',
        instructions: x.instructions,
        route: x.route,
        timing: x.timing,
        quantity: '',
        notes: x.notes,
        isGeneric: x.isGeneric,
        applicationSite: x.applicationSite,
        applicationAmount: x.applicationAmount,
        dayPart: x.dayPart,
        leaveOn: x.leaveOn,
        washOffAfterMinutes: x.washOffAfterMinutes,
        taperSchedule: x.taperSchedule,
        weightMgPerKgPerDay: x.weightMgPerKgPerDay,
        calculatedDailyDoseMg: x.calculatedDailyDoseMg,
        pregnancyWarning: x.pregnancyWarning,
        photosensitivityWarning: x.photosensitivityWarning,
        foodInstructions: x.foodInstructions,
        pulseRegimen: x.pulseRegimen,
      }));
      recordHistory();
      setItems(() => {
        const next = [...mapped];
        if (!hasTrailingBlank(next)) next.push(createBlankItem());
        return next;
      });
      const md = typeof tpl.metadata === 'object' ? tpl.metadata : (tpl.metadata ? JSON.parse(tpl.metadata) : null);

      // Always clear+set every field so switching templates never leaves stale values behind
      setDiagnosis(md?.diagnosis || '');
      setChiefComplaints(md?.chiefComplaints || '');

      setPastHistory(md?.histories?.pastHistory || '');
      // Generic templates must not erase this patient's saved personal history.
      if (typeof md?.histories?.personalHistory === 'string') setPersonalHistory(md.histories.personalHistory);
      setMedicationHistory(md?.histories?.medicationHistory || '');
      setMenstrualHistory(md?.histories?.menstrualHistory || '');

      setExObjective(md?.examination?.generalAppearance || '');
      const der = md?.examination?.dermatology;
      setExSkinType(der?.skinType || '');
      setExMorphology(new Set<string>(der?.morphology ?? []));
      setExDistribution(new Set<string>(der?.distribution ?? []));
      setExAcneSeverity(der?.acneSeverity || '');
      setExItchScore(der?.itchScore != null ? String(der.itchScore) : '');
      setSkinConcerns(new Set<string>(der?.skinConcerns ?? []));

      setFamilyHistoryDM(md?.familyHistory?.dm ?? false);
      setFamilyHistoryHTN(md?.familyHistory?.htn ?? false);
      setFamilyHistoryThyroid(md?.familyHistory?.thyroid ?? false);
      setFamilyHistoryOthers(md?.familyHistory?.others || '');

      const invs: string[] = Array.isArray(md?.investigations)
        ? md.investigations
        : typeof md?.investigations === 'string'
          ? md.investigations.split(',').map((s: string) => s.trim()).filter(Boolean)
          : [];
      setInvestigations(invs);
      setCustomInvestigationOptions(invs.filter((inv: string) => !defaultInvestigationOptions.includes(inv)));

      const procVal = md?.procedures
        ? (Array.isArray(md.procedures) ? md.procedures.join(', ') : String(md.procedures))
        : '';
      setProcedures(procVal);
      setProcedurePlanned(md?.procedurePlanned || '');
      try { void apiClient.recordTemplateUsage?.(tpl?.id, { variant: undefined }).catch(() => {}); } catch {}
    } catch {}
  };

  const [templatePromptOpen, setTemplatePromptOpen] = useState(false);
  const [templateName, setTemplateName] = useState('');
  const [templateNameError, setTemplateNameError] = useState('');
  // Default to explicit "none" option to avoid Radix cycling refs on missing value
  const [selectedTemplateId, setSelectedTemplateId] = useState<string>('none');
  const [fieldTemplatePromptOpen, setFieldTemplatePromptOpen] = useState(false);
  const [fieldTemplateName, setFieldTemplateName] = useState('');
  const [newTemplateOpen, setNewTemplateOpen] = useState(false);
  const [newTplName, setNewTplName] = useState('');
  const [newTplNameError, setNewTplNameError] = useState('');
  const [newTplChiefComplaints, setNewTplChiefComplaints] = useState('');
  const [newTplDiagnosis, setNewTplDiagnosis] = useState('');
  const [newTplExObjective, setNewTplExObjective] = useState('');
  const [newTplSkinType, setNewTplSkinType] = useState('');
  const [newTplMorphology, setNewTplMorphology] = useState<Set<string>>(new Set());
  const [newTplDistribution, setNewTplDistribution] = useState<Set<string>>(new Set());
  const [newTplItchScore, setNewTplItchScore] = useState<string>('');
  const [newTplSkinConcerns, setNewTplSkinConcerns] = useState<Set<string>>(new Set());
  const [newTplItems, setNewTplItems] = useState<Array<{
    drugName: string;
    dosage?: number | '';
    dosageUnit?: string;
    frequency?: string;
    duration?: number | '';
    durationUnit?: string;
    route?: string;
    instructions?: string;
  }>>([{ drugName: '', dosage: '', dosageUnit: 'TABLET', frequency: 'ONCE_DAILY', duration: '', durationUnit: 'DAYS', route: '', instructions: '' }]);
  const [newTplDrugQuery, setNewTplDrugQuery] = useState('');
  const [newTplDrugResults, setNewTplDrugResults] = useState<any[]>([]);
  const [newTplLoadingDrugs, setNewTplLoadingDrugs] = useState(false);
  const lastNewTplAddRef = useRef<{ key: string; at: number }>({ key: '', at: 0 });

  const addNewTplItem = () => {
    setNewTplItems((prev) => [...prev, { drugName: '', dosage: '', dosageUnit: 'TABLET', frequency: 'ONCE_DAILY', duration: '', durationUnit: 'DAYS', route: '', instructions: '' }]);
  };
  const newTplMedicineRefs = useRef<Record<number, HTMLInputElement | null>>({});
  const insertNewTplRowBelow = (index: number) => {
    const { rows, focusIndex } = insertBlankBelow<(typeof newTplItems)[number]>(newTplItems, index, () => ({ drugName: '', dosage: '', dosageUnit: 'TABLET', frequency: 'ONCE_DAILY', duration: '', durationUnit: 'DAYS', route: '', instructions: '' }), (row) => !(row.drugName || '').trim());
    setNewTplItems(rows);
    setTimeout(() => newTplMedicineRefs.current[focusIndex]?.focus(), 10);
  };
  const removeNewTplItem = (idx: number) => {
    setNewTplItems((prev) => prev.filter((_, i) => i !== idx));
  };
  const setNewTplItemField = (idx: number, field: string, value: any) => {
    setNewTplItems((prev) => prev.map((it, i) => (i === idx ? { ...it, [field]: value } : it)));
  };

  const updateNewTplItem = (index: number, patch: Partial<PrescriptionItemForm>) => {
    setNewTplItems((prev) => prev.map((it: any, i) => (i === index ? { ...it, ...patch } : it)));
  };
  const removeNewTplRxItem = (index: number) => {
    setNewTplItems((prev) => prev.filter((_, i) => i !== index));
  };
  const addItemFromDrugToNewTpl = (drug: any) => {
    const key = String(drug?.id || drug?.name || '').toLowerCase();
    const now = Date.now();
    if (key && lastNewTplAddRef.current.key === key && now - lastNewTplAddRef.current.at < 600) {
      return;
    }
    lastNewTplAddRef.current = { key, at: now };
    recordDrugView(drug?.inventoryItemId ?? drug?.id);
    const base: PrescriptionItemForm = {
      drugName: drug.name,
      genericName: drug.genericName,
      brandName: drug.brandName,
      dosage: '',
      dosageUnit: 'TABLET',
      frequency: 'ONCE_DAILY',
      dosePattern: '',
      duration: '',
      durationUnit: 'DAYS',
      instructions: '',
      timing: '',
      quantity: '',
      route: drug.route || '',
      notes: '',
      isGeneric: true,
    } as any;
    setNewTplItems((prev: any[]) => [...prev, base as any]);
    // Close the dialog search only upon selection
    setNewTplDrugResults([]);
    setNewTplDrugQuery('');
  };

  // Closing the dialog or changing the query invalidates any older response.
  useEffect(() => {
    const q = (newTplDrugQuery || '').trim();
    let current = true;
    setNewTplDrugResults([]);
    setNewTplLoadingDrugs(newTemplateOpen && q.length >= 2);
    if (!newTemplateOpen || q.length < 2) return;

    const t = setTimeout(async () => {
      try {
        const results = await apiClient.get<any[]>('/prescriptions/drugs/autocomplete', { q, limit: 30 });
        if (current) setNewTplDrugResults(results.slice(0, 10));
      } catch {
        if (current) setNewTplDrugResults([]);
      } finally {
        if (current) setNewTplLoadingDrugs(false);
      }
    }, 300);
    return () => { current = false; clearTimeout(t); };
  }, [newTplDrugQuery, newTemplateOpen]);

  const allTemplates = useMemo(() => {
    const seen = new Set<string>();
    const server = (templates || []).map((t: any) => ({
      id: String(t.id ?? t._id ?? t.name),
      name: String(t.name || 'Untitled'),
      source: 'server' as const,
      tpl: t,
    }));
    const defaults = (defaultDermTemplates || []).map((t: any) => ({
      id: `default-${t.id}`,
      name: t.name,
      source: 'default' as const,
      tpl: t,
    }));
    // Prepend a "No template" option
    const none = [{ id: 'none', name: 'No template', source: 'none' as const, tpl: { items: [], metadata: {} } }];
    const merged = [...none, ...server, ...defaults];
    return merged.filter((t) => {
      const k = t.id;
      if (seen.has(k)) return false;
      seen.add(k);
      return true;
    });
  }, [templates, defaultDermTemplates]);

  const [deletingTemplateId, setDeletingTemplateId] = useState<string | null>(null);

  const handleTemplateSelect = React.useCallback(
    (entry: { id: string; source: string; tpl: any }) => {
      if (entry.id === 'none') {
        setSelectedTemplateId('none');
        return;
      }
      setSelectedTemplateId(entry.id);
      applyTemplateToBuilder(entry.tpl);
    },
    [applyTemplateToBuilder]
  );

  const handleDeleteTemplate = React.useCallback(async (templateId: string, e: React.MouseEvent) => {
    e.stopPropagation();
    e.preventDefault();
    if (deletingTemplateId) return;
    setDeletingTemplateId(templateId);
    try {
      await apiClient.deletePrescriptionTemplate(templateId);
      toast({ variant: 'success', title: 'Template deleted' });
      if (selectedTemplateId === templateId) setSelectedTemplateId('none');
      await loadTemplates();
    } catch (err: any) {
      toast({ variant: 'destructive', title: 'Failed to delete template', description: err?.message || 'Unknown error' });
    } finally {
      setDeletingTemplateId(null);
    }
  }, [deletingTemplateId, selectedTemplateId, toast, loadTemplates]);

  const selectedTemplateName = useMemo(() => {
    const entry = allTemplates.find((t) => t.id === selectedTemplateId);
    return entry?.name || 'Select a template';
  }, [allTemplates, selectedTemplateId]);

  const persistLocalFieldTemplate = useCallback(async (name: string) => {
    // Save as server-side template with no items
    try {
      setSavingFieldsTemplate(true);
      const payload: any = {
        name,
        description: '',
        items: [],
        category: 'Dermatology',
        specialty: 'Dermatology',
        isPublic: true,
        metadata: {
          chiefComplaints,
          diagnosis,
          examination: {
            generalAppearance: exObjective || undefined,
            dermatology: {
              skinType: exSkinType || undefined,
              morphology: Array.from(exMorphology),
              distribution: Array.from(exDistribution),
              acneSeverity: exAcneSeverity || undefined,
              itchScore: exItchScore ? Number(exItchScore) : undefined,
              skinConcerns: Array.from(skinConcerns),
            }
          },
        },
      };
      const doRequest = async () => {
        await apiClient.createPrescriptionTemplate(payload);
        await loadTemplates();
        toast({ variant: 'success', title: 'Fields template saved', description: 'Template stored on server.' });
      };
      await doRequest();
    } catch (e: any) {
      showTemplateCreateError(e, async () => {
        try {
          await apiClient.createPrescriptionTemplate({
            name,
            description: '',
            items: [],
            category: 'Dermatology',
            specialty: 'Dermatology',
            isPublic: true,
            metadata: {
              chiefComplaints,
              diagnosis,
              examination: {
                generalAppearance: exObjective || undefined,
                dermatology: {
                  skinType: exSkinType || undefined,
                  morphology: Array.from(exMorphology),
                  distribution: Array.from(exDistribution),
                  acneSeverity: exAcneSeverity || undefined,
                  itchScore: exItchScore ? Number(exItchScore) : undefined,
                  skinConcerns: Array.from(skinConcerns),
                }
              },
            },
          });
          await loadTemplates();
          toast({ variant: 'success', title: 'Fields template saved', description: 'Template stored on server.' });
        } catch (err) {
          showTemplateCreateError(err);
        }
      });
      throw e;
    } finally {
      setSavingFieldsTemplate(false);
    }
  }, [chiefComplaints, diagnosis, exObjective, exSkinType, exMorphology, exDistribution, exAcneSeverity, exItchScore, skinConcerns, loadTemplates, apiClient, toast, showTemplateCreateError]);

  const persistTemplate = useCallback(async (name: string) => {
    try {
      setCreatingTemplate(true);
      const payload = {
        name,
        description: '',
        items: validItems.map(it => ({
          drugName: it.drugName,
          drugId: it.drugId || undefined,
          inventoryItemId: it.inventoryItemId || undefined,
          genericName: it.genericName,
          brandName: it.brandName,
          dosage: it.dosage === '' || it.dosage === undefined || it.dosage === null ? undefined : Number(it.dosage),
          dosageUnit: it.dosageUnit,
          frequency: it.frequency,
          duration: it.duration === '' || it.duration === undefined || it.duration === null ? undefined : Number(it.duration),
          durationUnit: it.durationUnit,
          instructions: it.instructions,
          route: it.route,
          timing: it.timing,
          quantity: it.quantity ? Number(it.quantity) : undefined,
          notes: it.notes,
          isGeneric: it.isGeneric ?? true,
        })),
        category: 'Dermatology',
        specialty: 'Dermatology',
        isPublic: true,
        metadata: {
          chiefComplaints,
          diagnosis,
          examination: {
            generalAppearance: exObjective || undefined,
            dermatology: {
              skinType: exSkinType || undefined,
              morphology: Array.from(exMorphology),
              distribution: Array.from(exDistribution),
              acneSeverity: exAcneSeverity || undefined,
              itchScore: exItchScore ? Number(exItchScore) : undefined,
              skinConcerns: Array.from(skinConcerns),
            }
          },
        },
      } as any;
      const idemKey = `tpl-${name}-${String(Date.now())}`;
      const doRequest = async () => {
        await apiClient.post('/prescriptions/templates', payload, { idempotencyKey: idemKey });
        await loadTemplates();
        toast({
          variant: 'success',
          title: 'Template saved',
          description: 'Prescription template stored for future visits.',
        });
      };
      await doRequest();
    } catch (e: any) {
      // Inline field highlights for common cases
      if (e?.status === 409) {
        setTemplateNameError('A template with this name already exists.');
      } else if (e?.status === 400) {
        const msg = getErrorMessage(e);
        if (msg && /name/i.test(String(msg))) {
          setTemplateNameError(msg);
        }
      }
      const idemKey = `tpl-${name}-${String(Date.now())}`;
      showTemplateCreateError(e, async () => {
        try {
          await apiClient.createPrescriptionTemplate({
            name,
            description: '',
            items: validItems.map(it => ({
              drugName: it.drugName,
          drugId: it.drugId || undefined,
          inventoryItemId: it.inventoryItemId || undefined,
              genericName: it.genericName,
              brandName: it.brandName,
              dosage: it.dosage === '' || it.dosage == null ? undefined : Number(it.dosage),
              dosageUnit: it.dosageUnit,
              frequency: it.frequency,
              duration: it.duration === '' || it.duration == null ? undefined : Number(it.duration),
              durationUnit: it.durationUnit,
              instructions: it.instructions,
              route: it.route,
              timing: it.timing,
              quantity: it.quantity ? Number(it.quantity) : undefined,
              notes: it.notes,
              isGeneric: it.isGeneric ?? true,
            })),
            category: 'Dermatology',
            specialty: 'Dermatology',
            isPublic: true,
            metadata: {
              chiefComplaints,
              diagnosis,
              examination: {
                generalAppearance: exObjective || undefined,
                dermatology: {
                  skinType: exSkinType || undefined,
                  morphology: Array.from(exMorphology),
                  distribution: Array.from(exDistribution),
                  acneSeverity: exAcneSeverity || undefined,
                  itchScore: exItchScore ? Number(exItchScore) : undefined,
                  skinConcerns: Array.from(skinConcerns),
                }
              },
            },
          } as any);
          await loadTemplates();
          toast({
            variant: 'success',
            title: 'Template saved',
            description: 'Prescription template stored for future visits.',
          });
        } catch (err) {
          showTemplateCreateError(err);
        }
      });
      throw e;
    } finally {
      setCreatingTemplate(false);
    }
  }, [
    apiClient,
    items,
    chiefComplaints,
    diagnosis,
    exObjective,
    exSkinType,
    exMorphology,
    exDistribution,
    exAcneSeverity,
    exItchScore,
    skinConcerns,
    loadTemplates,
    toast,
    showTemplateCreateError,
    setTemplateNameError,
  ]);

  const [assets, setAssets] = useState<any[]>([]);
  const [printerProfiles, setPrinterProfiles] = useState<any[]>([]);
  const [activeProfileId, setActiveProfileId] = useState<string | null>(null);
  type HistorySnapshot = { items: PrescriptionItemForm[]; followUpInstructions: string; reviewDate?: string };
  const undoStackRef = useRef<HistorySnapshot[]>([]);
  const redoStackRef = useRef<HistorySnapshot[]>([]);
  const historyStateRef = useRef<Required<HistorySnapshot>>({ items, followUpInstructions, reviewDate: reviewDate || '' });
  historyStateRef.current = { items, followUpInstructions, reviewDate: reviewDate || '' };
  const historyBurstRef = useRef<{ key: string; at: number } | null>(null);
  // Computed effective margins (depend on printer profile and overrides)
  const effectiveTopMarginPx = useMemo(() => {
    const prof = activeProfileId ? (printerProfiles.find((p: any) => p.id === activeProfileId) || {}) : {};
    return prescriptionPageMargin(overrideTopMarginPx ?? prof.topMarginPx ?? printTopMarginPx, 'top', resolvedPrintBgUrl, useLetterheadForDownload);
  }, [activeProfileId, printerProfiles, overrideTopMarginPx, printTopMarginPx, resolvedPrintBgUrl, useLetterheadForDownload]);
  const effectiveBottomMarginPx = useMemo(() => {
    const prof = activeProfileId ? (printerProfiles.find((p: any) => p.id === activeProfileId) || {}) : {};
    return prescriptionPageMargin(overrideBottomMarginPx ?? prof.bottomMarginPx ?? printBottomMarginPx, 'bottom', resolvedPrintBgUrl, useLetterheadForDownload);
  }, [activeProfileId, printerProfiles, overrideBottomMarginPx, printBottomMarginPx, resolvedPrintBgUrl, useLetterheadForDownload]);
  const effectiveTopMarginMm = useMemo(() => Math.max(0, Math.round((effectiveTopMarginPx / 3.78) * 10) / 10), [effectiveTopMarginPx]);
  const effectiveBottomMarginMm = useMemo(() => Math.max(0, Math.round((effectiveBottomMarginPx / 3.78) * 10) / 10), [effectiveBottomMarginPx]);

  // Show the same protected margins that pagination uses.
  const topMarginSliderValue = effectiveTopMarginPx;
  const bottomMarginSliderValue = effectiveBottomMarginPx;

  const prescribingDoctorId = visitData?.doctor?.id || doctorId;
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const [as, pp] = await Promise.all([
          apiClient.getClinicAssets(),
          apiClient.getPrinterProfiles(prescribingDoctorId),
        ]);
        if (cancelled) return;
        const profiles = Array.isArray(pp) ? pp : [];
        setAssets(Array.isArray(as) ? as : []);
        setPrinterProfiles(profiles);
        const def = profiles.find((p: any) => p.appliesByDefault);
        setActiveProfileId(current => current && profiles.some((p: any) => p.id === current) ? current : def?.id ?? null);
      } catch {}
    })();
    return () => { cancelled = true; };
  }, [prescribingDoctorId]);


  // Old custom pagination removed - now using unified Paged.js system

  const openInteractions = useCallback(async () => {
    try {
      const res: any = await apiClient.previewDrugInteractions(items as any);
      setInteractions(Array.isArray(res?.interactions) ? res.interactions : 'failed');
    } catch {
      setInteractions('failed');
    }
    setInteractionsOpen(true);
  }, [items]);

  const removePreviewPrintHost = useCallback(() => {
    if (previewPrintHostRef.current) {
      previewPrintHostRef.current.remove();
      previewPrintHostRef.current = null;
    }
  }, []);

  const createPreviewPrintHost = useCallback(() => {
    const container = pagedJsContainerRef.current || document.getElementById('pagedjs-container');
    if (!container || !container.querySelector('.pagedjs_page')) return null;

    removePreviewPrintHost();

    const host = document.createElement('div');
    host.id = 'prescription-print-host';
    host.setAttribute('aria-hidden', 'true');

    const pages = document.createElement('div');
    pages.className = 'prescription-print-pages';
    pages.innerHTML = printablePagesHtml(container);

    host.appendChild(pages);
    document.body.appendChild(host);
    previewPrintHostRef.current = host;

    return host;
  }, [removePreviewPrintHost]);

  const cleanupPreviewPrintMode = useCallback(() => {
    if (typeof document !== 'undefined') {
      document.body.classList.remove('prescription-preview-printing');
    }
    removePreviewPrintHost();
  }, [removePreviewPrintHost]);

  const previewPaginationIsCurrent = useCallback(
    () => !pagedJsRunningRef.current && lastContentHashRef.current === requestedContentHashRef.current,
    [],
  );

  /**
   * @cc [owner:nareshshah139,label:product] print-needs-current-pagination
   * Once the save before print resolves, browser print MUST dispatch only if
   * pagination is idle and its last result was built from the current preview
   * content. Otherwise it MUST NOT open the print dialog or leave a print host,
   * and MUST tell the clinician to print again.
   */
  const printPreviewInPlace = useCallback(async () => {
    if (exportPreviewPending || pagedJsProcessing) return;
    const container = pagedJsContainerRef.current || document.getElementById('pagedjs-container');
    if (!container || !container.querySelector('.pagedjs_page')) {
      toast({ variant: 'destructive', title: 'Print failed', description: 'No paginated preview is ready yet.' });
      return;
    }

    if (!await saveBeforeExport()) return;
    if (!previewPaginationIsCurrent()) {
      toast({ variant: 'destructive', title: 'Print failed', description: 'The preview changed while saving. Print again once pagination finishes.' });
      return;
    }
    cleanupPreviewPrintMode();

    const printHost = createPreviewPrintHost();
    if (!printHost) {
      toast({ variant: 'destructive', title: 'Print failed', description: 'Could not prepare the print layout.' });
      return;
    }
    previewPrintHostRef.current = printHost;
    try {
      const { waitForSignatureImages } = await import('@/lib/pdf-export');
      await waitForSignatureImages(printHost);
    } catch {
      cleanupPreviewPrintMode();
      toast({ variant: 'destructive', title: 'Print failed', description: 'The signature image could not be loaded. Please retry.' });
      return;
    }
    document.body.classList.add('prescription-preview-printing');

    const handleAfterPrint = () => {
      cleanupPreviewPrintMode();
      window.removeEventListener('afterprint', handleAfterPrint);
    };

    window.addEventListener('afterprint', handleAfterPrint);

    requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        try {
          window.print();
        } catch (error) {
          window.removeEventListener('afterprint', handleAfterPrint);
          cleanupPreviewPrintMode();
          console.error('Browser print failed', error);
          toast({ variant: 'destructive', title: 'Print failed', description: 'Could not open print dialog.' });
        }
      });
    });
  }, [cleanupPreviewPrintMode, createPreviewPrintHost, saveBeforeExport, toast, exportPreviewPending, pagedJsProcessing, previewPaginationIsCurrent]);

  /**
   * @cc [owner:nareshshah139,label:product] pdf-needs-current-pagination
   * A PDF for download, WhatsApp or email MUST be rendered only while pagination is idle and its
   * last result was built from the current preview content; otherwise it MUST throw before capturing pages.
   */
  const renderPreviewPdf = async () => {
    if (exportPreviewPending || pagedJsProcessing || !previewPaginationIsCurrent()) throw new Error('Wait for the prescription preview to finish updating.');
    const container = document.getElementById('pagedjs-container');
    if (!container?.querySelector('.pagedjs_page')) throw new Error('No paginated preview is ready yet.');
    const stylesheets = Array.from(document.querySelectorAll('style, link[rel="stylesheet"]')).map(element => element.outerHTML);
    const wrapper = document.createElement('div');
    wrapper.innerHTML = `
      <link href="https://fonts.googleapis.com/css2?family=Fira+Sans:wght@400;500;600&display=swap" rel="stylesheet">
      ${stylesheets.join('\n')}
      <style>
        @page { size: ${paperPreset === 'LETTER' ? '8.5in 11in' : 'A4'}; margin: 0; }
        * { -webkit-print-color-adjust: exact !important; print-color-adjust: exact !important; }
        html, body { margin: 0; padding: 0; }
        ${pagedPrintExportCss}
      </style>
      ${printablePagesHtml(container)}`;
    const { renderPrescriptionPages } = await import('@/lib/pdf-export');
    return renderPrescriptionPages(wrapper, paperPreset);
  };

  useEffect(() => {
    return () => {
      cleanupPreviewPrintMode();
    };
  }, [cleanupPreviewPrintMode]);

  // Memoize array dependencies to prevent unnecessary re-renders
  const itemsStringified = useMemo(() => JSON.stringify(items), [items]);
  const investigationsStringified = useMemo(() => JSON.stringify(investigations), [investigations]);
  const customSectionsStringified = useMemo(() => JSON.stringify(customSections), [customSections]);

  useEffect(() => {
    // Avoid Paged.js DOM work during print preview to prevent internal nextSibling errors
    const handleBeforePrint = () => {
      isPrintingRef.current = true;
      // Also clear any pending re-runs to avoid race conditions during print preview
      pagedJsPendingRef.current = false;
      console.warn('⏭️ Pausing Paged.js during print preview');
    };
    const handleAfterPrint = () => { isPrintingRef.current = false; };
    window.addEventListener('beforeprint', handleBeforePrint);
    window.addEventListener('afterprint', handleAfterPrint);

    if (!previewOpen) {
      // Clear any pending refresh when preview closes
      if (previewRefreshTimeoutRef.current) {
        clearTimeout(previewRefreshTimeoutRef.current);
        previewRefreshTimeoutRef.current = null;
      }
      // Reset prevDepsRef when preview closes to ensure fresh comparison when reopening
      prevDepsRef.current = null;
      return;
    }

    // Create a snapshot of current dependencies for comparison
    const currentDeps = {
      isTeleVideo,
      items: itemsStringified,
      diagnosis,
      followUpInstructions,
      chiefComplaints,
      personalHistory,
      investigations: investigationsStringified,
      customSections: customSectionsStringified,
      contentOffsetXPx,
      contentOffsetYPx,
      printTopMarginPx,
      printLeftMarginPx,
      printRightMarginPx,
      printBottomMarginPx,
      activeProfileId,
      overrideTopMarginPx,
      overrideBottomMarginPx,
      spaceOptimized,
      fitToPage,
      lineSpacing,
    };

    // Check if dependencies actually changed
    const prevDeps = prevDepsRef.current;
    if (prevDeps) {
      const hasChanged = Object.keys(currentDeps).some(key => {
        const currentKey = key as keyof typeof currentDeps;
        return prevDeps[currentKey] !== currentDeps[currentKey];
      });
      
      if (!hasChanged) {
        // Dependencies haven't changed, skip refresh
        return;
      }
    }

    // Update ref with current dependencies
    prevDepsRef.current = currentDeps;

    // Clear any existing timeout
    if (previewRefreshTimeoutRef.current) {
      clearTimeout(previewRefreshTimeoutRef.current);
    }

    // Debounce the preview refresh to prevent rapid-fire updates
    previewRefreshTimeoutRef.current = setTimeout(() => {
      if (language !== 'EN') void translateForPreview();
      setPreviewJustUpdated(true);
      setTimeout(() => setPreviewJustUpdated(false), 600);
      previewRefreshTimeoutRef.current = null;
    }, 300); // Increased from 50ms to 300ms to prevent spam

    return () => {
      if (previewRefreshTimeoutRef.current) {
        clearTimeout(previewRefreshTimeoutRef.current);
        previewRefreshTimeoutRef.current = null;
      }
      window.removeEventListener('beforeprint', handleBeforePrint);
      window.removeEventListener('afterprint', handleAfterPrint);
    };
  }, [isTeleVideo, previewOpen, language, rxPrintFormat, itemsStringified, diagnosis, followUpInstructions, chiefComplaints, personalHistory, investigationsStringified, customSectionsStringified, contentOffsetXPx, contentOffsetYPx, printTopMarginPx, printLeftMarginPx, printRightMarginPx, printBottomMarginPx, activeProfileId, overrideTopMarginPx, overrideBottomMarginPx, spaceOptimized, fitToPage, lineSpacing, avoidBreakInsideTables, translateForPreview]);

  // Globally suppress Paged.js internal DOM errors while preview is active
  useEffect(() => {
    if (!previewOpen) return;
    const globalHandler = (event: ErrorEvent | PromiseRejectionEvent) => {
      const message = 'message' in event ? event.message : String((event as PromiseRejectionEvent).reason);
      const stack = event instanceof ErrorEvent && event.error?.stack ? event.error.stack : '';
      if (
        message?.includes('nextSibling') ||
        stack?.includes('dom.js') ||
        stack?.includes('pagedjs') ||
        stack?.includes('Layout.findEndToken') ||
        stack?.includes('checkUnderflowAfterResize')
      ) {
        event.preventDefault?.();
        console.warn('🔇 Suppressed pagedjs DOM error (global during preview)');
        return true;
      }
    };
    window.addEventListener('error', globalHandler as EventListener);
    window.addEventListener('unhandledrejection', globalHandler as EventListener);
    return () => {
      window.removeEventListener('error', globalHandler as EventListener);
      window.removeEventListener('unhandledrejection', globalHandler as EventListener);
    };
  }, [previewOpen]);

  // Unified Paged.js processing with custom controls integration
  useEffect(() => {
    console.log('🔄 Paged.js useEffect triggered', { 
      previewOpen,
      hasRef: !!pagedJsContainerRef.current,
      effectiveTopMarginMm,
      effectiveBottomMarginMm,
      overrideTopMarginPx,
      overrideBottomMarginPx
    });
    
    // Only proceed while the preview is open; container may not be mounted yet
    if (!previewOpen) {
      console.log('⚠️ Early return from paged.js effect - preview disabled');
      // Reset change detection when preview closes so next open gets fresh render
      initialRenderDoneRef.current = false;
      lastContentHashRef.current = null;
      return;
    }
    
    // Create a content hash of values that actually affect the rendered output
    // This prevents re-processing when React re-renders but content hasn't changed
    const contentHash = JSON.stringify({
      isTeleVideo,
      items: itemsStringified,
      diagnosis,
      chiefComplaints,
      personalHistory,
      investigations: investigationsStringified,
      customSections: customSectionsStringified,
      followUpInstructions,
      paperPreset,
      topMargin: effectiveTopMarginMm,
      bottomMargin: effectiveBottomMarginMm,
      leftMargin: printLeftMarginPx,
      rightMargin: printRightMarginPx,
      offsetX: contentOffsetXPx,
      offsetY: contentOffsetYPx,
      showRefillStamp,
      printedSignatureUrl,
      grayscale,
      letterheadOption,
      rxPrintFormat,
      spaceOptimized,
      fitToPage,
      lineSpacing,
      includeSections,
      breakBeforeMedications,
      breakBeforeInvestigations,
      breakBeforeFollowUp,
      breakBeforeSignature,
      activeProfileId,
      printerProfiles,
      resolvedPrintBgUrl,
      translationsMap,
      designAids,
      frames,
      bleedSafe,
    });
    
    requestedContentHashRef.current = contentHash;

    // Skip processing if: initial render is done AND content hash hasn't changed
    if (initialRenderDoneRef.current && lastContentHashRef.current === contentHash) {
      console.log('⏭️ Skipping Paged.js - content unchanged');
      return;
    }
    
    const processWithPagedJs = async () => {
      // Skip processing if a print dialog/preview is active
      if (isPrintingRef.current) {
        console.warn('⏭️ Skipping Paged.js processing during print');
        return;
      }
      if (pagedJsRunningRef.current) {
        // Flag a pending run; the current run will trigger it in finally
        pagedJsPendingRef.current = true;
        return;
      }
      pagedJsRunningRef.current = true;
      console.log('⏱️  Starting paged.js processing (after 100ms debounce)...');
      
      // Store error handler reference for cleanup
      let errorHandler: ((event: ErrorEvent | PromiseRejectionEvent) => void) | null = null;
      
      try {
        setPagedJsProcessing(true);
        const container = pagedJsContainerRef.current || document.getElementById('pagedjs-container');
        if (!container) {
          console.error('⚠️ Container ref is null at processing time!');
          return;
        }
        // If the container is not connected or currently not visible/measurable, delay processing
        try {
          const isConnected = (container as any).isConnected ?? document.body.contains(container);
          const style = window.getComputedStyle(container as Element);
          const rect = (container as Element).getBoundingClientRect();
          if (!isConnected || style.display === 'none' || rect.width === 0 || rect.height === 0) {
            console.warn('⏸️ Paged.js container not ready (invisible or zero-size). Delaying processing...');
            setPagedJsProcessing(false);
            pagedJsRunningRef.current = false;
            setTimeout(() => {
              // Re-run once the container is likely visible
              if (previewOpen) void processWithPagedJs();
            }, 50); // Reduced from 150ms to 50ms
            return;
          }
        } catch {
          // If any measurement throws, bail out gracefully and retry shortly
          setPagedJsProcessing(false);
          pagedJsRunningRef.current = false;
          setTimeout(() => {
            if (previewOpen) void processWithPagedJs();
          }, 50); // Reduced from 150ms to 50ms
          return;
        }
        
        // Clear previous content and force cleanup (only if not printing)
        if (!isPrintingRef.current) {
          container.innerHTML = '';
        }
        
        // Force garbage collection of previous paged.js instance
        // by ensuring we get a fresh container state
        const previousPages = container.querySelectorAll('.pagedjs_page');
        previousPages.forEach(page => page.remove());
        
        // Get the prescription content
        const content = printRef.current?.innerHTML || '';
        
        console.log('📄 Source content length:', content.length, 'chars');
        console.log('📋 Medications check:', {
          includeSections_medications: includeSections.medications,
          validItems_length: validItems.length,
          rxPrintFormat,
          content_includes_Rx: content.includes('Rx') || content.includes('rx-row') || content.includes('Medicine'),
        });
        
        if (!content || content.length < 50) {
          console.warn('⚠️ Source content is empty or too short, skipping paged.js processing');
          setPagedJsProcessing(false);
          return;
        }
        
        // Calculate margins in mm for @page rule
        const topMarginMm = effectiveTopMarginMm;
        const bottomMarginMm = effectiveBottomMarginMm;
        const leftMarginMm = Math.max(0, Math.round((activeProfileId ? (printerProfiles.find((p:any)=>p.id===activeProfileId)?.leftMarginPx ?? printLeftMarginPx ?? 45) : (printLeftMarginPx ?? 45))/3.78 * 10) / 10);
        const rightMarginMm = Math.max(0, Math.round((activeProfileId ? (printerProfiles.find((p:any)=>p.id===activeProfileId)?.rightMarginPx ?? printRightMarginPx ?? 45) : (printRightMarginPx ?? 45))/3.78 * 10) / 10);
        
        // Debug log for margin verification
        console.log('📐 Paged.js Processing - Margins:', { 
          topMarginMm, 
          bottomMarginMm, 
          leftMarginMm, 
          rightMarginMm,
          overrideTopMarginPx,
          overrideBottomMarginPx,
          effectiveTopMarginPx,
          effectiveBottomMarginPx
        });
        
        console.log('🎯 @page rule that will be passed to Paged.js:', `margin-top: ${topMarginMm}mm`);
        
        // Clean up previous paged.js instance if it exists
        if (pagedInstanceRef.current) {
          try {
            // Remove all pagedjs-generated pages to clean up event listeners
            const existingPages = container.querySelectorAll('.pagedjs_page');
            existingPages.forEach(page => {
              page.remove();
            });
            if (!isPrintingRef.current && container) {
              container.innerHTML = '';
            }
            pagedInstanceRef.current = null;
          } catch (e) {
            console.warn('Error cleaning up previous paged.js instance:', e);
          }
        }
        
        // Initialize a fresh Paged.js instance - use preloaded module if available
        let Previewer;
        if (pagedJsPreloadedRef.current) {
          // Module already loaded, use it directly (faster)
          const pagedModule = await import('pagedjs');
          Previewer = pagedModule.Previewer;
        } else {
          // First-time load
          const { Previewer: P } = await import('pagedjs');
          Previewer = P;
          pagedJsPreloadedRef.current = true;
        }
        const paged = new Previewer();
        pagedInstanceRef.current = paged;
        
        // Add error handlers to suppress pagedjs resize errors
        errorHandler = (event: ErrorEvent | PromiseRejectionEvent) => {
          const message = 'message' in event ? event.message : String(event.reason);
          const stack = event instanceof ErrorEvent && event.error?.stack ? event.error.stack : '';
          
          // Check if this is a pagedjs internal error
          if (message?.includes('nextSibling') || 
              stack?.includes('dom.js') ||
              stack?.includes('pagedjs') ||
              stack?.includes('Layout.findEndToken') ||
              stack?.includes('checkUnderflowAfterResize')) {
            // Suppress pagedjs DOM errors that occur during/after processing
            event.preventDefault?.();
            console.warn('🔇 Suppressed pagedjs DOM error (expected during re-processing)');
            return true;
          }
        };
        
        // Handle both regular errors and unhandled promise rejections
        window.addEventListener('error', errorHandler as EventListener);
        window.addEventListener('unhandledrejection', errorHandler as EventListener);
        
        // Content moved down after pagination (a printer profile's offset, and
        // the continuation-page nudge) must not end inside the bottom margin,
        // so Paged.js lays out each page with that much extra bottom margin.
        const baseOffsetYPx = activeProfileId ? (printerProfiles.find((p:any)=>p.id===activeProfileId)?.contentOffsetYPx ?? contentOffsetYPx ?? 0) : (contentOffsetYPx ?? 0);
        const nudgesContinuationPages = !(useLetterheadForDownload && resolvedPrintBgUrl === PRESCRIPTION_LETTERHEAD_URL);
        const pxToMmUp = (px: number) => Math.ceil((px / PRINT_PX_PER_MM) * 10) / 10;
        const firstPageBottomMm = Math.round((bottomMarginMm + pxToMmUp(Math.max(0, baseOffsetYPx))) * 10) / 10;
        const continuationBottomMm = Math.round((firstPageBottomMm + (nudgesContinuationPages ? pxToMmUp(CONTINUATION_RESERVE_PX) : 0)) * 10) / 10;

        // Build CSS string with page rules
        // Note: @page rules must be passed to Paged.js through the CSS parameter, not inline styles
        const pageRulesCSS = `
          @page {
            size: ${paperPreset === 'LETTER' ? '8.5in 11in' : 'A4'};
            margin-top: ${topMarginMm}mm !important;
            margin-bottom: ${continuationBottomMm}mm !important;
            margin-left: ${leftMarginMm}mm !important;
            margin-right: ${rightMarginMm}mm !important;
          }
          @page :first {
            margin-bottom: ${firstPageBottomMm}mm !important;
          }
        `;
        
        // Content styling for Paged.js
        // The Rx section uses flex-div rows (class .rx-row) instead of <table>
        // so Paged.js can split between medication rows across pages reliably.
        const contentCSS = `
          body { font-family: 'Fira Sans', sans-serif; font-size: 14px; color: #111827; }
          .medication-item { break-inside: avoid; page-break-inside: avoid; }
          .pb-before-page { break-before: page; page-break-before: always; }
          .rx-row { break-inside: avoid; page-break-inside: avoid; }
          .doctor-signature-block { break-inside: avoid; page-break-inside: avoid; }
        `;
        
        // Process with Paged.js - pass CSS via Blob URLs so the content markup stays clean.
        // Raw CSS strings are treated as URLs by Paged.js; use object URLs instead.
        const pageRulesBlob = new Blob([pageRulesCSS], { type: 'text/css' });
        const pageRulesUrl = URL.createObjectURL(pageRulesBlob);
        const contentRulesBlob = new Blob([contentCSS], { type: 'text/css' });
        const contentRulesUrl = URL.createObjectURL(contentRulesBlob);
        // Ensure a stable pages host element exists for Paged.js to render into
        let pagesHost = container.querySelector('.pagedjs_pages') as HTMLElement | null;
        if (!pagesHost) {
          pagesHost = document.createElement('div');
          pagesHost.className = 'pagedjs_pages';
          container.appendChild(pagesHost);
        }

        // Double-check container is still connected and measurable before rendering
        const stillConnected = (container as any).isConnected ?? document.body.contains(container);
        if (!stillConnected) {
          console.warn('⏸️ Container disconnected before Paged.js render; aborting.');
          return;
        }
        let flow: any;
        try {
          // Fit to 1 page: measure off-screen to pick the roomiest step that
          // fits, render it, and step tighter if Paged.js still needs 2 pages.
          let fitFrom = 0;
          let previewer = paged;
          for (;;) {
            let html = content;
            let fit: { index: number; fits: boolean } | null = null;
            if (fitToPage) {
              await document.fonts?.ready;
              // Page 1's bottom margin already includes any downward content offset.
              const box = pageContentBoxPx(paperPreset, { topMm: topMarginMm, bottomMm: firstPageBottomMm, leftMm: leftMarginMm, rightMm: rightMarginMm });
              const availablePx = box.heightPx - 2;
              const fitted = fitPrintMarkup(content, { widthPx: box.widthPx, availablePx, from: fitFrom, hostClassName: 'prescription-pdf-export' });
              html = fitted.html;
              fit = fitted;
            }
            flow = await previewer.preview(html, [pageRulesUrl, contentRulesUrl], pagesHost);
            if (!fit) {
              setFitResult(null);
              break;
            }
            const pageCount = container.querySelectorAll('.pagedjs_page').length;
            if (pageCount > 1 && fit.index < PRINT_FIT_STEPS.length - 1) {
              fitFrom = fit.index + 1;
              pagesHost.innerHTML = '';
              previewer = new Previewer();
              pagedInstanceRef.current = previewer;
              continue;
            }
            setFitResult({ fontPx: PRINT_FIT_STEPS[fit.index].fontPx, fits: pageCount <= 1, pages: pageCount });
            break;
          }
        } finally {
          URL.revokeObjectURL(pageRulesUrl);
          URL.revokeObjectURL(contentRulesUrl);
        }
        
        console.log('📦 Paged.js flow result:', flow);
        
        // Update total pages count
        const pages = container.querySelectorAll('.pagedjs_page');
        setTotalPreviewPages(pages.length);
        console.log('✅ Paged.js processing complete - Generated', pages.length, 'pages');
        
        // Mark initial render as done and update content hash to prevent flickering
        initialRenderDoneRef.current = true;
        lastContentHashRef.current = contentHash;
        setRenderedSignatureUrl(printedSignatureUrl);
        setRenderedTeleVideo(isTeleVideo);
        console.log('📏 Container dimensions:', {
          width: container.offsetWidth,
          height: container.offsetHeight,
          scrollHeight: container.scrollHeight,
          childElementCount: container.childElementCount,
          innerHTML_length: container.innerHTML.length
        });
        
        // Check if pages are actually in the DOM with the right margins
        if (pages.length > 0) {
          const firstPage = pages[0] as HTMLElement;
          const pageStyle = window.getComputedStyle(firstPage);
          console.log('🎨 First page computed styles:', {
            width: pageStyle.width,
            height: pageStyle.height,
            display: pageStyle.display,
            visibility: pageStyle.visibility,
            marginTop: pageStyle.marginTop,
            marginBottom: pageStyle.marginBottom,
            marginLeft: pageStyle.marginLeft,
            marginRight: pageStyle.marginRight
          });
          
          // Check the page box (content area) margins
          const pageBox = firstPage.querySelector('.pagedjs_pagebox') as HTMLElement;
          if (pageBox) {
            const boxStyle = window.getComputedStyle(pageBox);
            console.log('📦 First page box margins:', {
              paddingTop: boxStyle.paddingTop,
              paddingBottom: boxStyle.paddingBottom,
              paddingLeft: boxStyle.paddingLeft,
              paddingRight: boxStyle.paddingRight
            });
          }
        }
        
        // Note: Avoid forcing React re-render here to prevent resize races

        const findFirstTextElement = (root: HTMLElement | null): HTMLElement | null => {
          if (!root) return null;
          const walker = document.createTreeWalker(
            root,
            NodeFilter.SHOW_TEXT,
            {
              acceptNode(node) {
                return node.textContent?.trim()
                  ? NodeFilter.FILTER_ACCEPT
                  : NodeFilter.FILTER_SKIP;
              },
            },
          );

          let textNode = walker.nextNode();
          while (textNode) {
            const parent = textNode.parentElement;
            if (parent) {
              return parent;
            }
            textNode = walker.nextNode();
          }
          return null;
        };

        // Bottom of the lowest element that prints text or an image. Element
        // boxes include their padding, so this errs on the safe side.
        const lowestContentBottom = (root: HTMLElement) => {
          let bottom = -Infinity;
          root.querySelectorAll<HTMLElement>('*').forEach(el => {
            const printsText = Array.from(el.childNodes).some(n => n.nodeType === Node.TEXT_NODE && n.textContent?.trim());
            if (!printsText && el.tagName !== 'IMG') return;
            const rect = el.getBoundingClientRect();
            if (rect.height > 0) bottom = Math.max(bottom, rect.bottom);
          });
          return bottom;
        };

        // Match continuation pages to page 1 by copying the vertical offset of
        // the first rendered text block, then nudge continuation pages down by
        // about one line so the second page breathes a bit more under the
        // letterhead.
        const continuationExtraOffsetPx = CONTINUATION_NUDGE_PX;
        let firstPageTextOffsetPx = 0;
        const firstPageContent = pages[0]?.querySelector('.pagedjs_page_content') as HTMLElement | null;
        const firstPageBox = pages[0]?.querySelector('.pagedjs_pagebox') as HTMLElement | null;
        const firstPageText = findFirstTextElement(firstPageContent);
        if (firstPageBox && firstPageText) {
          const pageBoxRect = firstPageBox.getBoundingClientRect();
          const textRect = firstPageText.getBoundingClientRect();
          const measuredOffset = Math.round(textRect.top - pageBoxRect.top);
          firstPageTextOffsetPx = Math.max(0, Math.min(measuredOffset + continuationExtraOffsetPx, 240));
          console.log('↕️ First text offset copied from page 1:', {
            measuredOffset,
            continuationExtraOffsetPx,
            appliedOffset: firstPageTextOffsetPx,
          });
        }
        
        // Apply custom overlays to each page
        pages.forEach((page, idx) => {
          const pagebox = page.querySelector('.pagedjs_pagebox');
          if (!pagebox) {
            console.warn(`⚠️ Page ${idx} has no pagebox!`);
            return;
          }
          
          // Log the page content area dimensions
          const pageContent = page.querySelector('.pagedjs_page_content') as HTMLElement;
          if (pageContent && idx === 0) {
            console.log('📄 First page content area:', {
              marginTop: window.getComputedStyle(pageContent).marginTop,
              marginBottom: window.getComputedStyle(pageContent).marginBottom,
              paddingTop: window.getComputedStyle(pageContent).paddingTop,
              paddingBottom: window.getComputedStyle(pageContent).paddingBottom,
              height: pageContent.offsetHeight
            });
          }
          
          // Apply content offset (for design positioning)
          const contentArea = page.querySelector('.pagedjs_page_content');
          if (contentArea) {
            const offsetX = activeProfileId ? (printerProfiles.find((p:any)=>p.id===activeProfileId)?.contentOffsetXPx ?? contentOffsetXPx ?? 0) : (contentOffsetXPx ?? 0);
            let continuationOffsetY = 0;
            if (idx > 0 && firstPageTextOffsetPx > 0 && nudgesContinuationPages) {
              const pageBox = page.querySelector('.pagedjs_pagebox') as HTMLElement | null;
              const firstText = findFirstTextElement(contentArea as HTMLElement);
              if (pageBox && firstText) {
                const pageBoxRect = pageBox.getBoundingClientRect();
                const textRect = firstText.getBoundingClientRect();
                const currentOffset = Math.round(textRect.top - pageBoxRect.top);
                continuationOffsetY = Math.max(0, Math.min(firstPageTextOffsetPx - currentOffset, 240));
                // Never move the last line into the bottom margin: cap the
                // nudge at the free space left under this page's content.
                const scale = pageBoxRect.height / (pageBox.offsetHeight || pageBoxRect.height) || 1;
                const limitPx = (pageBoxRect.bottom - pageBoxRect.top) / scale - bottomMarginMm * PRINT_PX_PER_MM - Math.max(0, baseOffsetYPx);
                const contentBottomPx = (lowestContentBottom(contentArea as HTMLElement) - pageBoxRect.top) / scale;
                continuationOffsetY = Math.max(0, Math.min(continuationOffsetY, Math.floor(limitPx - contentBottomPx - 1)));
              }
            }
            const effectiveOffsetY = baseOffsetYPx + continuationOffsetY;
            (contentArea as HTMLElement).style.transform = `translate(${offsetX}px, ${effectiveOffsetY}px)`;
            (contentArea as HTMLElement).style.transformOrigin = 'top left';
          }
          
          // Add bleed-safe overlay if enabled
          if (bleedSafe?.enabled) {
            const safeOverlay = document.createElement('div');
            safeOverlay.style.cssText = `
              position: absolute;
              inset: 0;
              outline: ${Math.max(0, bleedSafe.safeMarginMm) / 3.78}mm solid rgba(255,0,0,0.15);
              outline-offset: -${Math.max(0, bleedSafe.safeMarginMm) / 3.78}mm;
              pointer-events: none;
              z-index: 100;
            `;
            safeOverlay.setAttribute('aria-hidden', 'true');
            safeOverlay.setAttribute('data-preview-overlay', '');
            (pagebox as HTMLElement).style.position = 'relative';
            pagebox.appendChild(safeOverlay);
          }
          
          // Add frame overlays if enabled
          if (frames?.enabled) {
            // Header frame - positioned from top of page box
            const headerFrame = document.createElement('div');
            headerFrame.style.cssText = `
              position: absolute;
              left: 0;
              right: 0;
              top: ${topMarginMm}mm;
              height: ${Math.max(0, (frames.headerHeightMm || 0))}mm;
              background: rgba(0, 123, 255, 0.06);
              outline: 1px dashed rgba(0,123,255,0.5);
              pointer-events: none;
              z-index: 99;
            `;
            headerFrame.setAttribute('aria-hidden', 'true');
            headerFrame.setAttribute('data-preview-overlay', '');
            headerFrame.setAttribute('data-frame', 'header');
            (pagebox as HTMLElement).style.position = 'relative';
            pagebox.appendChild(headerFrame);
            
            // Footer frame - positioned from bottom of page box
            const footerFrame = document.createElement('div');
            footerFrame.style.cssText = `
              position: absolute;
              left: 0;
              right: 0;
              bottom: ${bottomMarginMm}mm;
              height: ${Math.max(0, (frames.footerHeightMm || 0))}mm;
              background: rgba(0, 123, 255, 0.06);
              outline: 1px dashed rgba(0,123,255,0.5);
              pointer-events: none;
              z-index: 99;
            `;
            footerFrame.setAttribute('aria-hidden', 'true');
            footerFrame.setAttribute('data-preview-overlay', '');
            footerFrame.setAttribute('data-frame', 'footer');
            pagebox.appendChild(footerFrame);
          }
          
          // Add design aids if enabled
          if (designAids?.enabled) {
            const designContainer = document.createElement('div');
            designContainer.style.cssText = `
              position: absolute;
              inset: 0;
              pointer-events: none;
              z-index: 98;
            `;
            designContainer.setAttribute('aria-hidden', 'true');
            designContainer.setAttribute('data-preview-overlay', '');
            
            if (designAids.showGrid) {
              const gridOverlay = document.createElement('div');
              gridOverlay.style.cssText = `
                position: absolute;
                inset: -200px;
                background-image: linear-gradient(to right, rgba(0,0,0,0.06) 1px, transparent 1px),
                                  linear-gradient(to bottom, rgba(0,0,0,0.06) 1px, transparent 1px);
                background-size: ${Math.max(2, designAids.gridSizePx || 8)}px ${Math.max(2, designAids.gridSizePx || 8)}px;
              `;
              designContainer.appendChild(gridOverlay);
            }
            
            if (designAids.showRulers) {
              // Horizontal ruler
              const hRuler = document.createElement('div');
              hRuler.style.cssText = `
                position: absolute;
                left: 0;
                top: 0;
                right: 0;
                height: 20px;
                background: linear-gradient(to right, rgba(0,0,0,0.08) 1px, transparent 1px);
                background-size: 40px 20px;
              `;
              designContainer.appendChild(hRuler);
              
              // Vertical ruler
              const vRuler = document.createElement('div');
              vRuler.style.cssText = `
                position: absolute;
                top: 0;
                left: 0;
                width: 20px;
                bottom: 0;
                background: linear-gradient(to bottom, rgba(0,0,0,0.08) 1px, transparent 1px);
                background-size: 20px 40px;
              `;
              designContainer.appendChild(vRuler);
            }
            
            (pagebox as HTMLElement).style.position = 'relative';
            pagebox.appendChild(designContainer);
          }
          
          // Add refill stamp to first page if enabled
          if (idx === 0 && showRefillStamp) {
            const stamp = document.createElement('div');
            stamp.style.cssText = `
              position: absolute;
              right: 12px;
              top: 12px;
              padding: 4px 8px;
              border: 1px dashed rgba(0,0,0,0.4);
              color: #0a0a0a;
              background: rgba(255,255,255,0.8);
              font-size: 12px;
              pointer-events: none;
              z-index: 101;
            `;
            stamp.textContent = 'Refill eligible';
            stamp.setAttribute('aria-hidden', 'true');
            (pagebox as HTMLElement).style.position = 'relative';
            pagebox.appendChild(stamp);
          }
        });
        
      } catch (error) {
        console.error('❌ Paged.js processing error:', error);
        console.error('Error stack:', error instanceof Error ? error.stack : 'No stack trace');
        toast({
          title: 'Pagination Error',
          description: 'Failed to process document. Please check your content and try again.',
          variant: 'destructive',
        });
      } finally {
        console.log('🏁 Paged.js processing finished (finally block)');
        // Remove the error handlers
        if (errorHandler) {
          window.removeEventListener('error', errorHandler as EventListener);
          window.removeEventListener('unhandledrejection', errorHandler as EventListener);
          errorHandler = null;
        }
        
        setPagedJsProcessing(false);
        pagedJsRunningRef.current = false;
        if (pagedJsPendingRef.current) {
          // Clear flag and immediately re-run with the latest state
          pagedJsPendingRef.current = false;
          // Run in microtask to let state settle
          setTimeout(() => void pagedJsProcessRef.current?.(), 0);
        }
      }
    };
    pagedJsProcessRef.current = processWithPagedJs;
    
    // Wait for container to mount if needed, then process
    let cancelled = false;
    const ensureAndProcess = () => {
      const container = pagedJsContainerRef.current || document.getElementById('pagedjs-container');
      if (!container) {
        if (!cancelled) setTimeout(ensureAndProcess, 50);
        return;
      }
      void processWithPagedJs();
    };
    const justOpened = (previewOpen && !prevPreviewOpenRef.current);
    // Reduced debounce from 300ms to 100ms for faster response
    const timer = setTimeout(ensureAndProcess, justOpened ? 0 : 100);
    
    return () => {
      cancelled = true;
      clearTimeout(timer);
      // Only clear the reference, not the container content
      // The container will be cleared by processWithPagedJs when it runs next
    };
  }, [isTeleVideo, previewOpen, itemsStringified, diagnosis, chiefComplaints, personalHistory, spaceOptimized, fitToPage, lineSpacing, investigationsStringified, customSectionsStringified, followUpInstructions,
      paperPreset, effectiveTopMarginMm, effectiveBottomMarginMm, overrideTopMarginPx, overrideBottomMarginPx,
      activeProfileId, printerProfiles, printLeftMarginPx, printRightMarginPx, contentOffsetXPx, contentOffsetYPx, 
      designAids, frames, bleedSafe, showRefillStamp, printedSignatureUrl, letterheadOption, resolvedPrintBgUrl, grayscale, translationsMap,
      rxPrintFormat, includeSections, breakBeforeMedications, breakBeforeInvestigations, breakBeforeFollowUp, breakBeforeSignature]);

  // Handle page navigation
  useEffect(() => {
    if (!pagedJsContainerRef.current) return;
    
    const pages = pagedJsContainerRef.current.querySelectorAll('.pagedjs_page');
    if (pages.length === 0 || currentPreviewPage < 1 || currentPreviewPage > pages.length) return;
    
    const targetPage = pages[currentPreviewPage - 1];
    if (targetPage) {
      targetPage.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
  }, [currentPreviewPage]);

  // Autosave & history
  const draftKey = useMemo(() => `rxDraft:${patientId}:${visitId || 'standalone'}`, [patientId, visitId]);
  /** The review date is only part of steps that change it, so undo never reverts a date edit made outside the history. */
  const historySnapshot = useCallback((withReviewDate: boolean): HistorySnapshot => {
    const { reviewDate: date, ...rest } = historyStateRef.current;
    return JSON.parse(JSON.stringify(withReviewDate ? { ...rest, reviewDate: date } : rest));
  }, []);
  /** Call before a user change. Repeated calls with the same burst key less than 1.5s apart share one undo step. */
  const recordHistory = useCallback((burstKey?: string, withReviewDate = false) => {
    const now = Date.now();
    const burst = historyBurstRef.current;
    historyBurstRef.current = burstKey ? { key: burstKey, at: now } : null;
    if (burstKey && burst?.key === burstKey && now - burst.at < 1500) return;
    undoStackRef.current.push(historySnapshot(withReviewDate));
    if (undoStackRef.current.length > 50) undoStackRef.current.shift();
    redoStackRef.current = [];
  }, [historySnapshot]);
  /**
   * @cc [owner:nareshshah139,label:product] discarded-prescription-draft
   * When the parent has discarded this editor, persistence MUST NOT recreate
   * its local draft, including during unmount cleanup.
   */
  const saveDraftNow = useCallback(() => {
    if (shouldPersistDraft?.() === false) return;
    // A saved prescription without a visit has no recoverable draft: restoring
    // one would start a second prescription from these medicines.
    if (!visitId && createdPrescriptionIdRef.current) return;
    try {
      const data = {
        dosageSchemaVersion: 1,
        dirtyClinicalFields: Array.from(dirtyClinicalFields.current),
        visitVersion: visitVersionRef.current,
        items,
        carried,
        followUpInstructions,
        chiefComplaints,
        diagnosis,
        pastHistory,
        personalHistory,
        medicationHistory,
        menstrualHistory,
        exObjective,
        procedures,
        procedurePlanned,
        investigations,
        customInvestigationOptions,
        vitalsHeightCm,
        vitalsWeightKg,
        vitalsBmi,
        vitalsBpSys,
        vitalsBpDia,
        vitalsPulse,
        skinConcerns: Array.from(skinConcerns),
        exSkinType,
        exMorphology: Array.from(exMorphology),
        exDistribution: Array.from(exDistribution),
        exAcneSeverity,
        exItchScore,
        familyHistoryDM,
        familyHistoryHTN,
        familyHistoryThyroid,
        familyHistoryOthers,
        customSections,
        procedureMetrics,
        exDermDx: Array.from(exDermDx),
        familyHistoryTouched,
        language,
        // Customization settings
        overrideTopMarginPx,
        overrideBottomMarginPx,
        activeProfileId,
        showRefillStamp,
        letterheadOption,
        breakBeforeMedications,
        breakBeforeInvestigations,
        breakBeforeFollowUp,
        breakBeforeSignature,
        avoidBreakInsideTables,
      };
      localStorage.setItem(draftKey, JSON.stringify(data));
    } catch {}
  }, [shouldPersistDraft, visitId, draftKey, procedureMetrics, exDermDx, familyHistoryTouched, language, items, carried, followUpInstructions, chiefComplaints, diagnosis, pastHistory, personalHistory, medicationHistory, menstrualHistory, exObjective, procedures, procedurePlanned, investigations, customInvestigationOptions, vitalsHeightCm, vitalsWeightKg, vitalsBmi, vitalsBpSys, vitalsBpDia, vitalsPulse, skinConcerns, exSkinType, exMorphology, exDistribution, exAcneSeverity, exItchScore, familyHistoryDM, familyHistoryHTN, familyHistoryThyroid, familyHistoryOthers, customSections, overrideTopMarginPx, overrideBottomMarginPx, activeProfileId, showRefillStamp, letterheadOption, breakBeforeMedications, breakBeforeInvestigations, breakBeforeFollowUp, breakBeforeSignature, avoidBreakInsideTables]);
  useEffect(() => {
    const t = setTimeout(() => { saveDraftNow(); }, 600);
    return () => clearTimeout(t);
  }, [saveDraftNow]);
  const draftLoadedRef = useRef(false);
  useEffect(() => {
    if (draftLoadedRef.current) return;
    draftLoadedRef.current = true;
    try {
      const raw = localStorage.getItem(draftKey);
      if (raw) {
        const data = JSON.parse(raw);
        if (visitVersionRef.current === undefined && data.visitVersion !== undefined) visitVersionRef.current = data.visitVersion;
        if (Array.isArray(data?.items)) {
          hydrateItems(data.dosageSchemaVersion === 1 ? data.items : data.items.map((item: PrescriptionItemForm) => ({
            ...item,
            dosage: restoreLegacyDosage(item.dosage),
          })), data.dirtyClinicalFields ?? 'populated');
        }
        if (typeof data?.carried?.source === 'string' && typeof data.carried.badge === 'string' && Array.isArray(data.carried.kinds) && data.carried.values && data.carried.rows) setCarried(data.carried);
        if (typeof data?.followUpInstructions === 'string') hydrateFollowUpInstructions(data.followUpInstructions, data.dirtyClinicalFields ?? 'populated');
        if (typeof data?.chiefComplaints === 'string') hydrateChiefComplaints(data.chiefComplaints, data.dirtyClinicalFields ?? 'populated');
        if (typeof data?.diagnosis === 'string') hydrateDiagnosis(data.diagnosis, data.dirtyClinicalFields ?? 'populated');
        if (typeof data?.pastHistory === 'string') hydratePastHistory(data.pastHistory, data.dirtyClinicalFields ?? 'populated');
        if (typeof data?.personalHistory === 'string') setPersonalHistory(data.personalHistory);
        if (typeof data?.medicationHistory === 'string') hydrateMedicationHistory(data.medicationHistory, data.dirtyClinicalFields ?? 'populated');
        if (typeof data?.menstrualHistory === 'string') hydrateMenstrualHistory(data.menstrualHistory, data.dirtyClinicalFields ?? 'populated');
        if (typeof data?.exObjective === 'string') hydrateExObjective(data.exObjective, data.dirtyClinicalFields ?? 'populated');
        if (typeof data?.procedures === 'string') hydrateProcedures(data.procedures, data.dirtyClinicalFields ?? 'populated');
        if (typeof data?.procedurePlanned === 'string') hydrateProcedurePlanned(data.procedurePlanned, data.dirtyClinicalFields ?? 'populated');
        if (Array.isArray(data?.investigations)) {
          hydrateInvestigations(data.investigations, data.dirtyClinicalFields ?? 'populated');
          // Extract custom investigations that aren't in the default list
          const customInvs = data.investigations.filter((inv: string) => !defaultInvestigationOptions.includes(inv));
          if (customInvs.length > 0) {
            setCustomInvestigationOptions(customInvs);
          }
        }
        // Also load saved custom investigation options (in case they were added but not selected)
        if (Array.isArray(data?.customInvestigationOptions)) {
          const savedCustomInvs = data.customInvestigationOptions.filter((inv: string) => !defaultInvestigationOptions.includes(inv));
          if (savedCustomInvs.length > 0) {
            setCustomInvestigationOptions((prev) => {
              const combined = [...prev, ...savedCustomInvs];
              // Remove duplicates
              return Array.from(new Set(combined));
            });
          }
        }
        if (data?.vitalsHeightCm !== undefined) hydrateVitalsHeightCm(data.vitalsHeightCm, data.dirtyClinicalFields ?? 'populated');
        if (data?.vitalsWeightKg !== undefined) hydrateVitalsWeightKg(data.vitalsWeightKg, data.dirtyClinicalFields ?? 'populated');
        if (data?.vitalsBmi !== undefined) setVitalsBmi(data.vitalsBmi);
        if (data?.vitalsBpSys !== undefined) hydrateVitalsBpSys(data.vitalsBpSys, data.dirtyClinicalFields ?? 'populated');
        if (data?.vitalsBpDia !== undefined) hydrateVitalsBpDia(data.vitalsBpDia, data.dirtyClinicalFields ?? 'populated');
        if (data?.vitalsPulse !== undefined) hydrateVitalsPulse(data.vitalsPulse, data.dirtyClinicalFields ?? 'populated');
        if (Array.isArray(data?.skinConcerns)) hydrateSkinConcerns(new Set(data.skinConcerns), data.dirtyClinicalFields ?? 'populated');
        if (typeof data?.exSkinType === 'string') hydrateExSkinType(data.exSkinType, data.dirtyClinicalFields ?? 'populated');
        if (Array.isArray(data?.exMorphology)) hydrateExMorphology(new Set(data.exMorphology), data.dirtyClinicalFields ?? 'populated');
        if (Array.isArray(data?.exDistribution)) hydrateExDistribution(new Set(data.exDistribution), data.dirtyClinicalFields ?? 'populated');
        if (typeof data?.exAcneSeverity === 'string') hydrateExAcneSeverity(data.exAcneSeverity, data.dirtyClinicalFields ?? 'populated');
        if (typeof data?.exItchScore === 'string') hydrateExItchScore(data.exItchScore, data.dirtyClinicalFields ?? 'populated');
        if (typeof data?.familyHistoryDM === 'boolean') hydrateFamilyHistoryDM(data.familyHistoryDM, data.dirtyClinicalFields ?? 'populated');
        if (typeof data?.familyHistoryHTN === 'boolean') hydrateFamilyHistoryHTN(data.familyHistoryHTN, data.dirtyClinicalFields ?? 'populated');
        if (typeof data?.familyHistoryThyroid === 'boolean') hydrateFamilyHistoryThyroid(data.familyHistoryThyroid, data.dirtyClinicalFields ?? 'populated');
        if (typeof data?.familyHistoryOthers === 'string') hydrateFamilyHistoryOthers(data.familyHistoryOthers, data.dirtyClinicalFields ?? 'populated');
        if (Array.isArray(data?.customSections)) hydrateCustomSections(data.customSections, data.dirtyClinicalFields ?? 'populated');
        if (data?.procedureMetrics) hydrateProcedureMetrics(data.procedureMetrics, data.dirtyClinicalFields ?? 'populated');
        if (Array.isArray(data?.exDermDx)) hydrateExDermDx(new Set(data.exDermDx), data.dirtyClinicalFields ?? 'populated');
        if (Array.isArray(data?.familyHistoryTouched)) setFamilyHistoryTouched(data.familyHistoryTouched);
        if (data?.language) setLanguage(data.language);
        // Restore customization settings
        if (typeof data?.overrideTopMarginPx === 'number') setOverrideTopMarginPx(data.overrideTopMarginPx);
        if (typeof data?.overrideBottomMarginPx === 'number') setOverrideBottomMarginPx(data.overrideBottomMarginPx);
        if (typeof data?.activeProfileId === 'string') setActiveProfileId(data.activeProfileId);
        if (typeof data?.showRefillStamp === 'boolean') setShowRefillStamp(data.showRefillStamp);
        if (data?.letterheadOption === 'default' || data?.letterheadOption === 'none') setLetterheadOption(data.letterheadOption);
        if (typeof data?.breakBeforeMedications === 'boolean') setBreakBeforeMedications(data.breakBeforeMedications);
        if (typeof data?.breakBeforeInvestigations === 'boolean') setBreakBeforeInvestigations(data.breakBeforeInvestigations);
        if (typeof data?.breakBeforeFollowUp === 'boolean') setBreakBeforeFollowUp(data.breakBeforeFollowUp);
        if (typeof data?.breakBeforeSignature === 'boolean') setBreakBeforeSignature(data.breakBeforeSignature);
        if (typeof data?.avoidBreakInsideTables === 'boolean') setAvoidBreakInsideTables(data.avoidBreakInsideTables);
      }
    } catch {}
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [draftKey]);
  const latestDraftWriter = useRef(saveDraftNow);
  latestDraftWriter.current = saveDraftNow;
  useEffect(() => () => latestDraftWriter.current(), []);
  const previousDraftKey = useRef(draftKey);
  useEffect(() => {
    const previous = previousDraftKey.current;
    previousDraftKey.current = draftKey;
    if (previous === draftKey || previous !== `rxDraft:${patientId}:standalone`) return;
    saveDraftNow();
    try { localStorage.removeItem(previous); } catch {}
  }, [draftKey, patientId, saveDraftNow]);

  // Flush draft on nav/unload/back
  useEffect(() => {
    const handler = () => saveDraftNow();
    const visHandler = () => { if (document.visibilityState === 'hidden') saveDraftNow(); };
    window.addEventListener('pagehide', handler);
    window.addEventListener('beforeunload', handler);
    document.addEventListener('visibilitychange', visHandler);
    return () => {
      window.removeEventListener('pagehide', handler);
      window.removeEventListener('beforeunload', handler);
      document.removeEventListener('visibilitychange', visHandler);
    };
  }, [saveDraftNow]);
  const stepHistory = useCallback((from: React.MutableRefObject<HistorySnapshot[]>, to: React.MutableRefObject<HistorySnapshot[]>) => {
    const target = from.current.pop();
    if (!target) return;
    to.current.push(historySnapshot(target.reviewDate !== undefined));
    historyBurstRef.current = null;
    setItems(target.items);
    setFollowUpInstructions(target.followUpInstructions);
    if (target.reviewDate !== undefined) onChangeReviewDate?.(target.reviewDate);
  }, [setFollowUpInstructions, onChangeReviewDate, historySnapshot]);
  const undo = useCallback(() => stepHistory(undoStackRef, redoStackRef), [stepHistory]);
  const redo = useCallback(() => stepHistory(redoStackRef, undoStackRef), [stepHistory]);

  const learnedPlanTitle = useMemo(() => {
    if (!diagnosis.trim()) return 'Enter a diagnosis to see treatment suggestions.';
    if (learningSourcesStatus === 'loading' && !learnedPlan) return 'Reading recent plans, patterns, and saved order sets…';
    if (learnedPlanSuppressed) return 'Autofill paused for this diagnosis.';
    if (learnedPlanMerged) return 'Missing treatment details filled from a saved plan';
    if (learnedPlanApplied) return 'Treatment prefilled from previous plans';
    if (learnedPlanCustomized) return 'Customized after autofill.';
    if (learnedPlanBlocked) return 'Learned plan ready. Your manual edits were preserved.';
    if (learnedPlan) return 'A learned plan is ready to prefill.';
    if (learningSourcesError) return 'Pattern learning is partially offline right now.';
    return 'No strong pattern yet for this diagnosis.';
  }, [diagnosis, learningSourcesStatus, learnedPlan, learnedPlanSuppressed, learnedPlanMerged, learnedPlanApplied, learnedPlanCustomized, learnedPlanBlocked, learningSourcesError]);
  const learnedPlanDescription = useMemo(() => {
    if (!diagnosis.trim()) {
      return 'Suggestions use similar patient visits, previous prescriptions, and saved treatment plans.';
    }
    if (learningSourcesStatus === 'loading' && !learnedPlan) {
      return 'Scanning live prescription history. The full row editor remains editable underneath.';
    }
    if (learnedPlanSuppressed) {
      return 'You cleared the suggested draft. Autofill is paused for this diagnosis. Reapply the suggestion or change the diagnosis to resume.';
    }
    if (learnedPlanMerged) {
      return 'Only blank medication details, missing medications, and empty follow-up fields were filled from the learned plan.';
    }
    if (learnedPlanApplied) {
      return learnedPlan?.sourceLabel || '';
    }
    if (learnedPlanCustomized) {
      return 'The suggested regimen is still available, but your edits now take precedence.';
    }
    if (learnedPlanBlocked) {
      return 'A stronger pattern exists for this diagnosis, but the builder already contains doctor-entered treatment so nothing was overwritten.';
    }
    if (learnedPlan) {
      return learnedPlan.sourceLabel;
    }
    if (learningSourcesError) {
      return learningSourcesError;
    }
    return 'Keep building manually once. As more prescriptions land in the database, this section becomes a faster diagnosis-to-treatment shortcut.';
  }, [diagnosis, learningSourcesStatus, learnedPlan, learnedPlanSuppressed, learnedPlanMerged, learnedPlanApplied, learnedPlanCustomized, learnedPlanBlocked, learningSourcesError]);
  const learnedPlanVisibleComboNames = learnedPlan?.comboDrugNames.slice(0, 4) || [];
  const learnedPlanHiddenComboCount = Math.max(0, (learnedPlan?.comboDrugNames.length || 0) - learnedPlanVisibleComboNames.length);
  const followUpPresetTexts = useMemo(() => [
    'Follow up in 7 days',
    'Follow up in 14 days',
    'Follow up in 21 days',
    'Follow up in 30 days',
    'Follow up in 6 weeks',
  ], []);
  const parseFollowUpDays = useCallback((value: string): number | null => {
    const normalized = String(value || '').trim().toLowerCase();
    if (!normalized) return null;
    const match = normalized.match(/(\d+)\s*(day|days|d|week|weeks|w|month|months|mo)\b/);
    if (!match) return null;
    const amount = Number(match[1]);
    if (!Number.isFinite(amount) || amount <= 0) return null;
    const unit = match[2];
    if (unit.startsWith('w')) return amount * 7;
    if (unit.startsWith('m')) return amount * 30;
    return amount;
  }, []);
  const followUpSuggestions = useMemo(() => {
    const learnedFollowUp = (learnedPlan?.followUpInstructions || '').trim()
      || (learnedPlan?.reviewDays ? `Follow up in ${learnedPlan.reviewDays} days` : '');
    const seen = new Set<string>();
    const merged = [
      learnedFollowUp,
      ...getLocalSuggestions('followUp', followUpInstructions, 6),
      ...followUpPresetTexts,
    ].filter(Boolean).filter((entry) => {
      const key = String(entry).trim().toLowerCase();
      if (!key || seen.has(key)) return false;
      seen.add(key);
      return true;
    });
    return rankByQuery(
      merged.filter((entry) => entry.toLowerCase() !== followUpInstructions.trim().toLowerCase()),
      followUpInstructions
    ).slice(0, 6);
  }, [learnedPlan, followUpInstructions, followUpPresetTexts]);
  const reviewDateShortcutDays = useMemo(() => {
    const candidates = [
      parseFollowUpDays(followUpInstructions),
      learnedPlan?.reviewDays ?? null,
      7,
      14,
      21,
      30,
      42,
    ].filter((entry): entry is number => typeof entry === 'number' && Number.isFinite(entry) && entry > 0);
    return Array.from(new Set(candidates)).slice(0, 6);
  }, [followUpInstructions, learnedPlan, parseFollowUpDays]);
  const applyFollowUpShortcut = useCallback((value: string) => {
    const days = parseFollowUpDays(value);
    recordHistory(undefined, Boolean(days && onChangeReviewDate));
    setFollowUpInstructions(value);
    if (days && onChangeReviewDate) {
      onChangeReviewDate(formatSuggestedReviewDate(days));
    }
  }, [parseFollowUpDays, onChangeReviewDate, formatSuggestedReviewDate, recordHistory]);
  const applyReviewDateShortcut = useCallback((days: number) => {
    if (!onChangeReviewDate || days <= 0) return;
    recordHistory(undefined, true);
    onChangeReviewDate(formatSuggestedReviewDate(days));
    if (!followUpInstructions.trim()) {
      const label = days % 7 === 0 && days >= 14
        ? `Follow up in ${days / 7} weeks`
        : `Follow up in ${days} days`;
      setFollowUpInstructions(label);
    }
  }, [onChangeReviewDate, formatSuggestedReviewDate, followUpInstructions, recordHistory]);
  /**
   * @cc [owner:nareshshah139,label:product] visit-voice-preview-is-pure
   * Building the registry and previewing a draft MUST NOT change the form, and the preview MUST list only the registry
   * fields and medicine rows that `applyVoiceFill` handles.
   */
  const buildVisitVoiceRegistry = () => {
    const touchFamilyHistory = (key: string) => setFamilyHistoryTouched((prev) => Array.from(new Set([...prev, key])));
    const previousReviewDate = reviewDate || '';
    return visitVoiceRegistry({
      heightCm: [vitalsHeightCm, setVitalsHeightCm],
      weightKg: [vitalsWeightKg, setVitalsWeightKg],
      bpSystolic: [vitalsBpSys, setVitalsBpSys],
      bpDiastolic: [vitalsBpDia, setVitalsBpDia],
      pulse: [vitalsPulse, setVitalsPulse],
      chiefComplaints: [chiefComplaints, setChiefComplaints],
      skinConcerns: [skinConcerns, setSkinConcerns],
      diagnosis: [diagnosis, setDiagnosis],
      pastHistory: [pastHistory, setPastHistory],
      medicationHistory: [medicationHistory, setMedicationHistory],
      menstrualHistory: [menstrualHistory, setMenstrualHistory],
      familyHistoryDiabetes: [familyHistoryDM, (next) => { setFamilyHistoryDM(next); touchFamilyHistory('dm'); }],
      familyHistoryHypertension: [familyHistoryHTN, (next) => { setFamilyHistoryHTN(next); touchFamilyHistory('htn'); }],
      familyHistoryThyroid: [familyHistoryThyroid, (next) => { setFamilyHistoryThyroid(next); touchFamilyHistory('thyroid'); }],
      familyHistoryOthers: [familyHistoryOthers, setFamilyHistoryOthers],
      examination: [exObjective, setExObjective],
      fitzpatrickSkinType: [exSkinType, setExSkinType],
      acneSeverity: [exAcneSeverity, setExAcneSeverity],
      itchScore: [exItchScore, setExItchScore],
      procedures: [procedures, setProcedures],
      procedurePlanned: [procedurePlanned, setProcedurePlanned],
      investigations: [investigations, (next) => {
        setInvestigations(next);
        setCustomInvestigationOptions((prev) => mergeInvestigationOptions(prev, next.filter((entry) => !defaultInvestigationOptions.includes(entry))));
      }, setInvestigations],
      followUpInstructions: [followUpInstructions, applyFollowUpShortcut, (previous) => {
        setFollowUpInstructions(previous);
        onChangeReviewDate?.(previousReviewDate);
      }],
      applyExtraVitals,
    });
  };
  const applyVoiceFill = async ({ prescriptionItems, ...fields }: VoiceFillFields) => {
    const filledFields = applyVoiceFillRegistry(buildVisitVoiceRegistry(), fields);
    const medicines = await applySpokenPrescriptionItems(prescriptionItems, {
      lookup: async (q) => {
        const res: any = await apiClient.get('/prescriptions/drugs/autocomplete', { q, limit: 30 });
        return Array.isArray(res) ? res : Array.isArray(res?.data) ? res.data : [];
      },
      select: (row, drug) => {
        const selection = nextRegimenSelection();
        followDrugSelection(drug, selection);
        return selectDrugOnRow(row, drug, selection);
      },
      createBlank: createBlankItem,
      inferFrequency: inferFrequencyFromDosePattern,
      setItems: (update) => flushSync(() => setItems(update)),
      suggest: (rowDrugName, drug) => setSpokenSuggestions((prev) => ({ ...prev, [rowDrugName]: drug as { name?: string } })),
    });
    return {
      filled: [...filledFields.filled, ...medicines.filled],
      undo: () => { medicines.undo(); filledFields.undo(); },
    };
  };
  const { busy: voiceFillBusy } = useVoiceBarForm(readOnly ? null : {
    form: 'visit-consultation',
    label: 'Visit notes',
    hint: 'Say or type the visit notes',
    scope: `${patientId}:${visitId || 'standalone'}:${doctorId}`,
    preview: ({ prescriptionItems, ...fields }) => [
      ...voiceDraftLines(buildVisitVoiceRegistry(), fields),
      ...spokenPrescriptionDraftLines(prescriptionItems),
    ],
    apply: applyVoiceFill,
  });
  const VoiceButton = useCallback(({ fieldName }: { fieldName: VoiceField }) => (
    <Button
      type="button"
      variant="ghost"
      size="sm"
      className={`ml-2 ${activeVoiceField === fieldName ? 'bg-destructive-soft text-destructive-text' : ''}`}
      onClick={() => void startVoiceInput(fieldName)}
      disabled={isTranscribing || voiceFillBusy || ((isConnecting || isListening) && activeVoiceField !== fieldName)}
      aria-label={
        activeVoiceField === fieldName
          ? isConnecting
            ? 'Connecting microphone'
            : isListening
              ? 'Stop voice input'
              : 'Transcribing recording'
          : 'Start voice input'
      }
      title={
        activeVoiceField === fieldName
          ? isConnecting
            ? 'Connecting microphone'
            : isListening
              ? 'Stop voice input'
              : 'Transcribing recording'
          : 'Start voice input'
      }
    >
      {activeVoiceField === fieldName ? (
        isListening ? <MicOff className="h-4 w-4" /> : <Spinner className="h-4 w-4 " />
      ) : (
        <Mic className="h-4 w-4" />
      )}
    </Button>
  ), [activeVoiceField, isConnecting, isListening, isTranscribing, startVoiceInput, voiceFillBusy]);

  return (
    <div className="space-y-6 overflow-visible">
      {confirmDialog}
      <div className="space-y-6">
        <div className="space-y-4">
          {!readOnly && (() => {
            const templatesBar = hydrated && showTemplatesBar && templatesReady && allTemplates.length > 0 ? (
              <div className="flex flex-wrap items-center gap-2">
                <div className="w-56">
                  <DropdownMenu>
                    <DropdownMenuTrigger asChild disabled={!templatesReady || loadingTemplates}>
                      <Button variant="outline" size="sm" className="w-full justify-between font-normal" aria-label={`Prescription template: ${loadingTemplates ? 'loading' : selectedTemplateName}`}>
                        <span className="truncate">{loadingTemplates ? 'Loading templates…' : selectedTemplateName}</span>
                        <ChevronDown className="ml-2 h-4 w-4 shrink-0 opacity-50" />
                      </Button>
                    </DropdownMenuTrigger>
                    <DropdownMenuContent className="min-w-[240px] max-h-[320px] overflow-y-auto" align="start">
                      <DropdownMenuItem onClick={() => handleTemplateSelect({ id: 'none', source: 'none', tpl: { items: [], metadata: {} } })}>
                        <span className="text-muted-foreground">No template</span>
                      </DropdownMenuItem>
                      <DropdownMenuSeparator />
                      {allTemplates.filter(t => t.source === 'server').length > 0 && (
                        <DropdownMenuLabel className="text-xs text-muted-foreground">Saved templates</DropdownMenuLabel>
                      )}
                      {allTemplates.filter(t => t.source === 'server').map((t) => (
                        <DropdownMenuItem key={t.id} className="flex items-center justify-between gap-2 pr-1" onSelect={() => handleTemplateSelect(t)}>
                          <span className="truncate flex-1">{t.name}</span>
                          <button
                            type="button"
                            className="shrink-0 rounded-md p-1 text-muted-foreground hover:text-destructive hover:bg-destructive/10 transition-colors"
                            onClick={(e) => handleDeleteTemplate(t.id, e)}
                            disabled={deletingTemplateId === t.id}
                            title="Delete template"
                          >
                            <Trash2 className={`h-3.5 w-3.5 ${deletingTemplateId === t.id ? 'animate-pulse' : ''}`} />
                          </button>
                        </DropdownMenuItem>
                      ))}
                      {allTemplates.filter(t => t.source === 'default').length > 0 && (
                        <>
                          <DropdownMenuSeparator />
                          <DropdownMenuLabel className="text-xs text-muted-foreground">Default templates</DropdownMenuLabel>
                        </>
                      )}
                      {allTemplates.filter(t => t.source === 'default').map((t) => (
                        <DropdownMenuItem key={t.id} onSelect={() => handleTemplateSelect(t)}>
                          {t.name}
                        </DropdownMenuItem>
                      ))}
                    </DropdownMenuContent>
                  </DropdownMenu>
                </div>
                <Button variant="ghost" size="sm" onClick={undo}>Undo</Button>
                <Button variant="ghost" size="sm" onClick={redo}>Redo</Button>
                <DropdownMenu>
                  <DropdownMenuTrigger asChild>
                    <Button variant="ghost" size="sm" aria-label="More prescription actions"><MoreHorizontal className="h-4 w-4" aria-hidden="true" /></Button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="start">
                    <DropdownMenuItem onSelect={() => void loadTemplates()} disabled={loadingTemplates}>Reload templates</DropdownMenuItem>
                    <DropdownMenuItem onSelect={() => setTemplatePromptOpen(true)}>Save as template</DropdownMenuItem>
                    <DropdownMenuItem onSelect={() => setFieldTemplatePromptOpen(true)}>Save fields as template</DropdownMenuItem>
                    <DropdownMenuSeparator />
                    <DropdownMenuItem
                      className="text-destructive-text"
                      onSelect={async () => {
                        const ok = await confirm({
                          title: 'Clear this prescription?',
                          description: 'Every medicine and the follow-up instructions are removed from this prescription.',
                          confirmLabel: 'Clear prescription',
                          destructive: true,
                        });
                        if (!ok) return;
                        try { localStorage.removeItem(`rxDraft:${patientId}:${visitId || 'standalone'}`); } catch {}
                        recordHistory();
                        setItems([]);
                        setFollowUpInstructions('');
                      }}
                    >
                      Clear prescription…
                    </DropdownMenuItem>
                  </DropdownMenuContent>
                </DropdownMenu>
                <Button variant="outline" size="sm" onClick={() => setNewTemplateOpen(true)}>New template</Button>
              </div>
            ) : (
              <div className="flex items-center gap-2 text-sm text-muted-foreground">
                {loadingTemplates ? 'Loading templates…' : 'Templates will appear once loaded.'}
              </div>
            );
            const toolbar = (
              <>
                {templatesBar}
              </>
            );
            return toolbarTarget ? createPortal(toolbar, toolbarTarget) : toolbar;
          })()}

            <fieldset disabled={readOnly} className="min-w-0 space-y-4">
            {/* Basic Information */}
            {/* Moved to bottom of builder; removed Doctor's Personal Notes field */}

            <div data-last-visit-slot className="[&:empty]:mb-0">
              {carried ? (
                <CarriedForwardNotice source={carried.source} carried={carried.kinds} onUndo={undoLastVisitCarry} />
              ) : lastVisit && !readOnly && !complaintRecorded && !diagnosisRecorded && !validItems.length ? (
                <LastVisitOffer visit={lastVisit} medicineCount={lastVisitMedicines.length} onStart={startFromLastVisit} />
              ) : null}
            </div>

            {/* Clinical Details */}
            <CollapsibleSection title="Vitals" section="clinical">
              <div className="space-y-3">
                {/* Vitals */}
                <div className="grid grid-cols-3 md:grid-cols-8 gap-2">
                  <div>
                    <label className="text-xs text-muted-foreground">Height (cm)</label>
                    <Input key="vitals-height" id="visit-vitals-height" aria-label="Height" type="number" value={vitalsHeightCm ?? ''} onChange={(e) => setVitalsHeightCm(e.target.value === '' ? '' : Number(e.target.value))} />
                  </div>
                  <div>
                    <label className="text-xs text-muted-foreground">Weight (kg)</label>
                    <Input key="vitals-weight" id="visit-vitals-weight" aria-label="Weight" type="number" value={vitalsWeightKg ?? ''} onChange={(e) => setVitalsWeightKg(e.target.value === '' ? '' : Number(e.target.value))} />
                  </div>
                  <div>
                    <label className="text-xs text-muted-foreground">BMI</label>
                    <Input key="vitals-bmi" aria-label="BMI" value={vitalsBmi ?? ''} readOnly />
                  </div>
                  <div>
                    <label className="text-xs text-muted-foreground">BP (Sys)</label>
                    <Input key="vitals-bp-sys" id="visit-vitals-bp-sys" aria-label="Systolic blood pressure" type="number" value={vitalsBpSys ?? ''} onChange={(e) => setVitalsBpSys(e.target.value === '' ? '' : Number(e.target.value))} />
                  </div>
                  <div>
                    <label className="text-xs text-muted-foreground">BP (Dia)</label>
                    <Input key="vitals-bp-dia" id="visit-vitals-bp-dia" aria-label="Diastolic blood pressure" type="number" value={vitalsBpDia ?? ''} onChange={(e) => setVitalsBpDia(e.target.value === '' ? '' : Number(e.target.value))} />
                  </div>
                  <div>
                    <label className="text-xs text-muted-foreground">Pulse (bpm)</label>
                    <Input key="vitals-pulse" id="visit-vitals-pulse" aria-label="Pulse" type="number" value={vitalsPulse ?? ''} onChange={(e) => setVitalsPulse(e.target.value === '' ? '' : Number(e.target.value))} />
                  </div>
                  {vitalsExtra}
                </div>

                
              </div>
            </CollapsibleSection>

            {/* Add Drug to DB Dialog */}
            <Dialog open={addDrugOpen} onOpenChange={setAddDrugOpen}>
              <DialogContent>
                <DialogHeader>
                  <DialogTitle>Add Drug to Database</DialogTitle>
                  <DialogDescription>Quickly add a new drug record and insert into this prescription.</DialogDescription>
                </DialogHeader>
                <div className="space-y-3">
                  <div>
                    <label className="text-xs text-muted-foreground">Name</label>
                    <Input value={newDrugForm.name} onChange={(e) => setNewDrugForm((p) => ({ ...p, name: e.target.value }))} placeholder="e.g., Paracetamol 500mg Tablet" />
                  </div>
                  <div>
                    <label className="text-xs text-muted-foreground">Manufacturer</label>
                    <Input value={newDrugForm.manufacturerName} onChange={(e) => setNewDrugForm((p) => ({ ...p, manufacturerName: e.target.value }))} placeholder="e.g., Sun Pharmaceuticals" />
                  </div>
                  <div className="grid grid-cols-2 gap-2">
                    <div>
                      <label className="text-xs text-muted-foreground">Price (₹)</label>
                      <Input type="number" value={newDrugForm.price} onChange={(e) => setNewDrugForm((p) => ({ ...p, price: e.target.value }))} placeholder="e.g., 25" />
                    </div>
                    <div>
                      <label className="text-xs text-muted-foreground">Pack Size Label</label>
                      <Input value={newDrugForm.packSizeLabel} onChange={(e) => setNewDrugForm((p) => ({ ...p, packSizeLabel: e.target.value }))} placeholder="e.g., strip of 10 tablets" />
                    </div>
                  </div>
                </div>
                <DialogFooter>
                  <Button variant="outline" onClick={() => setAddDrugOpen(false)}>Cancel</Button>
                  <Button onClick={handleCreateDrug}>Save & Add</Button>
                </DialogFooter>
              </DialogContent>
            </Dialog>

            {/* Custom Option Dialog (frequency / dose pattern / timing / duration unit) */}
            <Dialog open={customDialogType !== null} onOpenChange={(open: boolean) => { if (!open) setCustomDialogType(null); }}>
              <DialogContent className="max-w-sm">
                {customDialogType && (
                  <>
                    <DialogHeader>
                      <DialogTitle>{customDialogMeta[customDialogType].title}</DialogTitle>
                      <DialogDescription>Enter a custom option. It will be saved for future use.</DialogDescription>
                    </DialogHeader>
                    <div className="space-y-3">
                      <div>
                        <label className="text-xs text-muted-foreground">Value</label>
                        <Input
                          value={customDialogInput}
                          onChange={(e) => setCustomDialogInput(e.target.value)}
                          placeholder={customDialogMeta[customDialogType].placeholder}
                          onKeyDown={(e) => { if (e.key === 'Enter') handleAddCustomOption(); }}
                          autoFocus
                        />
                        <p className="text-xs text-muted-foreground mt-1">{customDialogMeta[customDialogType].hint}</p>
                      </div>
                    </div>
                    <DialogFooter>
                      <Button variant="outline" onClick={() => setCustomDialogType(null)}>Cancel</Button>
                      <Button onClick={handleAddCustomOption} disabled={!customDialogInput.trim()}>Add & Apply</Button>
                    </DialogFooter>
                  </>
                )}
              </DialogContent>
            </Dialog>

            {/* Chief Complaints - dedicated card */}
            <CollapsibleSection 
              title="Chief Complaints" 
              section="chief-complaints" 
              highlight={hasChiefComplaints}
              badge={stillCarried('chiefComplaints') ? `From ${carriedFrom}` : hasChiefComplaints ? 'Has Data' : ''}
            >
              <div className="opacity-100">
                <label className="text-xs text-muted-foreground flex items-center gap-1">Chief Complaints{language !== 'EN' && (<Languages className="h-3 w-3 text-info-text" aria-label="Translated on print" />)}</label>
                <div
                  className="relative complaint-autocomplete flex items-start"
                  onFocus={() => setComplaintFieldFocused(true)}
                  onBlur={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setComplaintFieldFocused(false); }}
                >
                  <Textarea key="chief-complaints" id="visit-chief-complaints" aria-label="Chief complaints" rows={2} value={chiefComplaints} onChange={(e) => setChiefComplaints(e.target.value)} />
                  <VoiceButton fieldName="chiefComplaints" />
                  {complaintFieldFocused && complaintOptions.length > 0 && (
                    <ul aria-label="Complaint suggestions" className="absolute left-0 top-full z-10 mt-1 w-full bg-white border rounded-md shadow-sm max-h-40 overflow-auto" onMouseDown={(e) => e.preventDefault()}>
                      {complaintOptions.map((opt) => (
                        <li key={opt}>
                          <button type="button" className={SUGGESTION_CLASS} onClick={() => { setChiefComplaints(opt); setComplaintOptions([]); pushRecent('chiefComplaints', opt); }}>
                            {opt}
                          </button>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
                {renderVoicePreview('chiefComplaints')}
                <div className="mt-2">
                  <div className="text-xs text-muted-foreground mb-1">Skin Concerns</div>
                  <div className="flex flex-wrap gap-2">
                    {SKIN_CONCERNS.map((c) => (
                      <Button
                        key={c}
                        type="button"
                        variant={skinConcerns.has(c) ? 'default' : 'outline'}
                        aria-pressed={skinConcerns.has(c)}
                        size="sm"
                        onClick={() => toggleSet(skinConcerns, c, setSkinConcerns)}
                      >
                        {c}
                      </Button>
                    ))}
                  </div>
                </div>
              </div>
            </CollapsibleSection>

            {/* Diagnosis */}
            <CollapsibleSection 
              title="Diagnosis" 
              section="diagnosis" 
              highlight={hasDiagnosis}
              badge={stillCarried('diagnosis') ? `From ${carriedFrom}` : hasDiagnosis ? 'Has Data' : ''}
            >
              <div className="opacity-100">
                <label className="text-xs text-muted-foreground flex items-center gap-1">Diagnosis{language !== 'EN' && (<Languages className="h-3 w-3 text-info-text" aria-label="Translated on print" />)}</label>
                <div className="relative diag-autocomplete">
                  <Input key="diagnosis" id="visit-diagnosis" autoComplete="off" aria-label="Diagnosis" placeholder="e.g., Acne vulgaris" value={diagnosis} onChange={(e) => setDiagnosis(e.target.value)} onFocus={() => setDiagnosisFieldFocused(true)} onBlur={() => setDiagnosisFieldFocused(false)} />
                  {diagnosisFieldFocused && diagOptions.length > 0 && (
                    <ul aria-label="Diagnosis suggestions" className="absolute z-10 mt-1 w-full bg-white border rounded-md shadow-sm max-h-48 overflow-auto" onMouseDown={(e) => e.preventDefault()}>
                      {diagOptions.map((opt) => (
                        <li key={opt}>
                          <button type="button" className={SUGGESTION_CLASS} onClick={() => { setDiagnosis(opt); setDiagOptions([]); pushRecent('diagnosis', opt); }}>
                            {opt}
                          </button>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              </div>
            </CollapsibleSection>

            {/* Histories */}
            <CollapsibleSection 
              title="Patient History" 
              section="histories" 
              highlight={hasHistories}
              badge={stillCarried('pastHistory', 'medicationHistory', 'menstrualHistory', 'familyDM', 'familyHTN', 'familyThyroid', 'familyOthers') ? `From ${carriedFrom}` : hasHistories ? "Has Data" : ""}
            >
              <div className="opacity-100">
                <div className="grid grid-cols-1 md:grid-cols-4 gap-3">
                  <div>
                    <label className="text-xs text-muted-foreground flex items-center gap-1">Past History{language !== 'EN' && (<Languages className="h-3 w-3 text-info-text" aria-label="Translated on print" />)}</label>
                    <Textarea key="past-history" id="visit-past-history" aria-label="Past history" rows={2} value={pastHistory} onChange={(e) => setPastHistory(e.target.value)} onBlur={(e) => pushRecent('pastHistory', e.target.value)} />
                  </div>
                  <div>
                    <label className="text-xs text-muted-foreground flex items-center gap-1">Medication History{language !== 'EN' && (<Languages className="h-3 w-3 text-info-text" aria-label="Translated on print" />)}</label>
                    <Textarea key="medication-history" id="visit-medication-history" aria-label="Medication history" rows={2} value={medicationHistory} onChange={(e) => setMedicationHistory(e.target.value)} onBlur={(e) => pushRecent('medicationHistory', e.target.value)} />
                  </div>
                  <div>
                    <label className="text-xs text-muted-foreground flex items-center gap-1">Menstrual History{language !== 'EN' && (<Languages className="h-3 w-3 text-info-text" aria-label="Translated on print" />)}</label>
                    <Textarea key="menstrual-history" id="visit-menstrual-history" aria-label="Menstrual history" rows={2} value={menstrualHistory} onChange={(e) => setMenstrualHistory(e.target.value)} onBlur={(e) => pushRecent('menstrualHistory', e.target.value)} />
                  </div>
                  <div>
                    <label className="text-xs text-muted-foreground flex items-center gap-1">Family History{language !== 'EN' && (<Languages className="h-3 w-3 text-info-text" aria-label="Translated on print" />)}</label>
                    <div className="flex flex-wrap gap-2 text-xs mt-1">
                      <label className="flex items-center gap-1"><input type="checkbox" checked={familyHistoryDM} onChange={(e) => { setFamilyHistoryDM(e.target.checked); setFamilyHistoryTouched(prev => Array.from(new Set([...prev, 'dm']))); }} /> Diabetes</label>
                      <label className="flex items-center gap-1"><input type="checkbox" checked={familyHistoryHTN} onChange={(e) => { setFamilyHistoryHTN(e.target.checked); setFamilyHistoryTouched(prev => Array.from(new Set([...prev, 'htn']))); }} /> Hypertension</label>
                      <label className="flex items-center gap-1"><input type="checkbox" checked={familyHistoryThyroid} onChange={(e) => { setFamilyHistoryThyroid(e.target.checked); setFamilyHistoryTouched(prev => Array.from(new Set([...prev, 'thyroid']))); }} /> Thyroid</label>
                    </div>
                    <Input key="family-history-others" id="visit-family-history-others" className="mt-1" placeholder="Others" value={familyHistoryOthers} onChange={(e) => setFamilyHistoryOthers(e.target.value)} onBlur={(e) => pushRecent('familyHistoryOthers', e.target.value)} />
                  </div>
                </div>
                <div className="mt-3">
                  <label htmlFor="personal-history" className="text-xs text-muted-foreground flex items-center gap-1">Personal history{language !== 'EN' && (<Languages className="h-3 w-3 text-info-text" aria-label="Translated on print" />)}</label>
                  <Textarea id="personal-history" rows={2} placeholder="Diet, sleep, habits, occupation, cosmetics/products used" value={personalHistory ?? ''} onChange={(e) => setPersonalHistory(e.target.value)} />
                </div>
              </div>
            </CollapsibleSection>

            {/* On Examination - Dermatology */}
            <CollapsibleSection
              title="On Examination"
              section="on-examination"
              open={onExamination.open}
              onOpenChange={onExamination.setOpen}
              badge={!onExamination.open && hasExamination ? 'filled' : undefined}
            >
              <div className="space-y-3">
                <div className="grid grid-cols-2 md:grid-cols-4 gap-2">
                  <div>
                    <label className="text-xs text-muted-foreground">Fitzpatrick Skin Type</label>
                    <div className="flex flex-wrap gap-2 mt-1">
                      {FITZPATRICK.map(ft => (
                        <Button key={ft} type="button" variant={exSkinType === ft ? 'default' : 'outline'} aria-pressed={exSkinType === ft} size="sm" onClick={() => setExSkinType(exSkinType === ft ? '' : ft)}>{ft}</Button>
                      ))}
                    </div>
                  </div>
                  <div>
                    <label className="text-xs text-muted-foreground">Acne Severity</label>
                    <Input id="visit-acne-severity" placeholder="mild/moderate/severe" value={exAcneSeverity} onChange={(e) => setExAcneSeverity(e.target.value)} />
                  </div>
                  <div>
                    <label className="text-xs text-muted-foreground">Itch Score (0-10)</label>
                    <Input id="visit-itch-score" placeholder="0-10" value={exItchScore} onChange={(e) => setExItchScore(e.target.value)} />
                  </div>
                </div>

                <div>
                  <label className="text-xs text-muted-foreground">Morphology</label>
                  <div className="flex flex-wrap gap-2 mt-1">
                    {MORPHOLOGY.map(m => (
                      <div key={m} className="relative">
                        <Button type="button" variant={exMorphology.has(m) ? 'default' : 'outline'} aria-pressed={exMorphology.has(m)} size="sm" onClick={() => toggleSet(exMorphology, m, setExMorphology)}>{m}</Button>
                        {customMorphology.some(x => x.toLowerCase() === m.toLowerCase()) && (
                          <button
                            type="button"
                            aria-label="Remove custom morphology"
                            className="absolute -top-2 -right-2 h-6 w-6 rounded-full bg-white border shadow-sm flex items-center justify-center hover:bg-accent"
                            onClick={(e) => {
                              e.stopPropagation();
                              const lowered = m.toLowerCase();
                              setCustomMorphology(prev => prev.filter(x => x.toLowerCase() !== lowered));
                              setExMorphology(prev => {
                                const next = new Set(prev);
                                // also unselect if currently selected
                                for (const val of Array.from(next)) {
                                  if (String(val).toLowerCase() === lowered) next.delete(val);
                                }
                                return next;
                              });
                            }}
                          >
                            <X className="h-3 w-3" />
                          </button>
                        )}
                      </div>
                    ))}
                  </div>
                  <div className="mt-2 flex items-center gap-2">
                    <Input
                      placeholder="Type and press Enter to add"
                      value={newMorphology}
                      onChange={(e) => setNewMorphology(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') {
                          const val = (newMorphology || '').trim();
                          if (val) {
                            setExMorphology(prev => { const next = new Set(prev); next.add(val); return next; });
                            setCustomMorphology(prev => {
                              const lowered = val.toLowerCase();
                              if (prev.some((x) => x.toLowerCase() === lowered)) return prev;
                              return [val, ...prev].slice(0, 100);
                            });
                            setNewMorphology('');
                          }
                          e.preventDefault();
                        }
                      }}
                    />
                    <Button
                      type="button"
                      variant="outline"
                      onClick={() => {
                        const val = (newMorphology || '').trim();
                        if (!val) return;
                        setExMorphology(prev => { const next = new Set(prev); next.add(val); return next; });
                        setCustomMorphology(prev => {
                          const lowered = val.toLowerCase();
                          if (prev.some((x) => x.toLowerCase() === lowered)) return prev;
                          return [val, ...prev].slice(0, 100);
                        });
                        setNewMorphology('');
                      }}
                    >Add</Button>
                  </div>
                </div>

                <div>
                  <label className="text-xs text-muted-foreground">Distribution / Body Areas</label>
                  <div className="flex flex-wrap gap-2 mt-1">
                    {DISTRIBUTION.map(d => (
                      <div key={d} className="relative">
                        <Button type="button" variant={exDistribution.has(d) ? 'default' : 'outline'} aria-pressed={exDistribution.has(d)} size="sm" onClick={() => toggleSet(exDistribution, d, setExDistribution)}>{d}</Button>
                        {customDistribution.some(x => x.toLowerCase() === d.toLowerCase()) && (
                          <button
                            type="button"
                            aria-label="Remove custom distribution"
                            className="absolute -top-2 -right-2 h-6 w-6 rounded-full bg-white border shadow-sm flex items-center justify-center hover:bg-accent"
                            onClick={(e) => {
                              e.stopPropagation();
                              const lowered = d.toLowerCase();
                              setCustomDistribution(prev => prev.filter(x => x.toLowerCase() !== lowered));
                              setExDistribution(prev => {
                                const next = new Set(prev);
                                for (const val of Array.from(next)) {
                                  if (String(val).toLowerCase() === lowered) next.delete(val);
                                }
                                return next;
                              });
                            }}
                          >
                            <X className="h-3 w-3" />
                          </button>
                        )}
                      </div>
                    ))}
                  </div>
                  <div className="mt-2 flex items-center gap-2">
                    <Input
                      placeholder="Type and press Enter to add"
                      value={newDistribution}
                      onChange={(e) => setNewDistribution(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') {
                          const val = (newDistribution || '').trim();
                          if (val) {
                            setExDistribution(prev => { const next = new Set(prev); next.add(val); return next; });
                            setCustomDistribution(prev => {
                              const lowered = val.toLowerCase();
                              if (prev.some((x) => x.toLowerCase() === lowered)) return prev;
                              return [val, ...prev].slice(0, 100);
                            });
                            setNewDistribution('');
                          }
                          e.preventDefault();
                        }
                      }}
                    />
                    <Button
                      type="button"
                      variant="outline"
                      onClick={() => {
                        const val = (newDistribution || '').trim();
                        if (!val) return;
                        setExDistribution(prev => { const next = new Set(prev); next.add(val); return next; });
                        setCustomDistribution(prev => {
                          const lowered = val.toLowerCase();
                          if (prev.some((x) => x.toLowerCase() === lowered)) return prev;
                          return [val, ...prev].slice(0, 100);
                        });
                        setNewDistribution('');
                      }}
                    >Add</Button>
                  </div>
                </div>

                

                <div>
                  <label className="text-xs text-muted-foreground">Dermatology Diagnoses</label>
                  <div className="flex flex-wrap gap-2 mt-1">
                    {DERM_DIAGNOSES.map(dx => (
                      <Button key={dx} type="button" variant={exDermDx.has(dx) ? 'default' : 'outline'} aria-pressed={exDermDx.has(dx)} size="sm" onClick={() => setExDermDx(prev => { const next = new Set(prev); next.has(dx) ? next.delete(dx) : next.add(dx); return next; })}>{dx}</Button>
                    ))}
                  </div>
                </div>

                <div>
                  <label className="text-xs text-muted-foreground">Detailed Examination</label>
                  <div className="flex items-center">
                    <Textarea id="visit-examination" placeholder="Detailed physical examination findings..." value={exObjective} onChange={(e) => setExObjective(e.target.value)} rows={3} />
                    <VoiceButton fieldName="objective" />
                  </div>
                  {renderVoicePreview('objective')}
                </div>
              </div>
            </CollapsibleSection>

            {/* Treatment */}
            <CollapsibleSection title="Treatment" section="treatment" badge={carriedMedicineCount > 0 ? `${carriedMedicineCount} ${carriedMedicineCount === 1 ? 'medicine' : 'medicines'} from ${carriedFrom}` : ''}>
              <div className="space-y-3 overflow-visible">
                {!learnedPlan ? (
                  <section aria-label="Treatment suggestions" title={learnedPlanDescription} className="flex min-w-0 items-center gap-2 rounded-lg border bg-card px-3 py-2 text-sm text-muted-foreground shadow-sm">
                    <Sparkles className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                    <span className="shrink-0 font-semibold">Treatment suggestions</span>
                    <span className={`min-w-0 truncate ${learningSourcesStatus === 'loading' ? 'animate-pulse' : ''}`}>{learnedPlanTitle}</span>
                    {learningSourcesError && (
                      <span className="ml-auto inline-flex min-w-0 items-center gap-1 text-xs text-warning-text">
                        <AlertCircle className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                        <span className="truncate">{learningSourcesError}</span>
                      </span>
                    )}
                  </section>
                ) : (
                  <div className="rounded-lg border bg-card px-5 py-5 text-foreground shadow-sm">
                    <div className="flex flex-col gap-4 xl:flex-row xl:items-start xl:justify-between">
                      <div className="space-y-3">
                        <div className="inline-flex items-center gap-2 text-sm font-semibold text-muted-foreground">
                          <Sparkles className="h-3.5 w-3.5" />
                          Treatment suggestions
                        </div>
                        <div>
                          <div className="text-xl font-semibold tracking-tight">{learnedPlanTitle}</div>
                          <div className={`mt-1 max-w-3xl text-sm leading-6 ${learningSourcesStatus === 'loading' && !learnedPlan ? 'text-muted-foreground animate-pulse' : 'text-muted-foreground'}`}>
                            {learnedPlanDescription}
                          </div>
                        </div>

                        <div className="flex flex-wrap gap-2 text-xs">
                          <span className="inline-flex items-center rounded-full border bg-muted px-3 py-1 font-medium text-muted-foreground">
                            {learnedPlan.sourceLabel}
                          </span>
                          {learnedPlan.diagnosisMatch === 'exact' ? (
                            <span className="inline-flex items-center rounded-full border border-success-border bg-success-soft px-3 py-1 font-medium text-success-text">
                              Exact diagnosis match
                            </span>
                          ) : (
                            <span className="inline-flex items-center rounded-full border border-warning-border bg-warning-soft px-3 py-1 font-medium text-warning-text">
                              Partial diagnosis match
                            </span>
                          )}
                          {learnedPlan.diagnosisText && (
                            <span className="inline-flex items-center rounded-full border bg-muted px-3 py-1 font-medium text-muted-foreground">
                              Matched on {learnedPlan.diagnosisText}
                            </span>
                          )}
                        </div>

                        {learnedPlanVisibleComboNames.length > 0 && (
                          <div className="flex flex-wrap gap-2">
                            {learnedPlanVisibleComboNames.map((drugName) => (
                              <div
                                key={drugName}
                                className="inline-flex items-center gap-2 rounded-lg border bg-card px-3 py-2 text-sm font-medium text-foreground"
                              >
                                <Pill className="h-3.5 w-3.5 text-muted-foreground" />
                                <span>{drugName}</span>
                              </div>
                            ))}
                            {learnedPlanHiddenComboCount > 0 && (
                              <div className="inline-flex items-center rounded-lg border bg-muted px-3 py-2 text-sm font-medium text-muted-foreground">
                                +{learnedPlanHiddenComboCount} more
                              </div>
                            )}
                          </div>
                        )}

                        {learnedPlan.supportingLabel && (
                          <div className="text-xs text-muted-foreground">{learnedPlan.supportingLabel}</div>
                        )}
                      </div>

                      <div className="xl:min-w-[280px]">
                        <div className="grid grid-cols-2 gap-2">
                          <div className="rounded-lg border bg-muted/60 p-3">
                            <div className="flex items-center gap-2 text-xs text-muted-foreground">
                              <Pill className="h-3.5 w-3.5" />
                              Combo
                            </div>
                            <div className="mt-2 text-lg font-semibold">{learnedPlan.comboDrugNames.length}</div>
                            <div className="text-xs text-muted-foreground">meds prefilled</div>
                          </div>
                          <div className="rounded-lg border bg-muted/60 p-3">
                            <div className="flex items-center gap-2 text-xs text-muted-foreground">
                              <CalendarDays className="h-3.5 w-3.5" />
                              Review
                            </div>
                            <div className="mt-2 text-lg font-semibold">{learnedPlan.reviewDays ? `${learnedPlan.reviewDays}d` : '—'}</div>
                            <div className="text-xs text-muted-foreground">suggested window</div>
                          </div>
                          <div className="rounded-lg border bg-muted/60 p-3">
                            <div className="flex items-center gap-2 text-xs text-muted-foreground">
                              <FlaskConical className="h-3.5 w-3.5" />
                              Labs
                            </div>
                            <div className="mt-2 text-lg font-semibold">{learnedPlan.investigations.length}</div>
                            <div className="text-xs text-muted-foreground">auto-suggested</div>
                          </div>
                          <div className="rounded-lg border bg-muted/60 p-3">
                            <div className="flex items-center gap-2 text-xs text-muted-foreground">
                              <Wand2 className="h-3.5 w-3.5" />
                              Evidence
                            </div>
                            <div className="mt-2 text-lg font-semibold">{learnedPlan.evidenceCount}</div>
                            <div className="text-xs text-muted-foreground">matching plans</div>
                          </div>
                        </div>

                        <div className="mt-3 flex flex-wrap gap-2">
                          <Button
                            type="button"
                            size="sm"
                            disabled={!learnedPlanSettled}
                            onClick={() => { void applyLearnedPlan(learnedPlan, { force: true }); }}
                          >
                            <Wand2 className="mr-2 h-4 w-4" />
                            Reapply learned plan
                          </Button>
                          {treatmentHasMeaningfulData && !learnedPlanCurrent && (
                            <Button
                              type="button"
                              size="sm"
                              variant="outline"
                              disabled={!learnedPlanSettled}
                              onClick={() => { void mergeLearnedPlanMissingFields(learnedPlan); }}
                            >
                              <Sparkles className="mr-2 h-4 w-4" />
                              Fill missing only
                            </Button>
                          )}
                          {autofillUndoSnapshot && learnedPlanCurrent && (
                            <Button
                              type="button"
                              size="sm"
                              variant="outline"
                              onClick={undoLearnedAutofill}
                            >
                              <RotateCcw className="mr-2 h-4 w-4" />
                              {lastAutofillMode === 'merge' ? 'Undo quick-fill' : 'Undo autofill'}
                            </Button>
                          )}
                        </div>

                        {learningSourcesError && (
                          <div className="mt-3 flex items-start gap-2 rounded-lg border border-warning-border bg-warning-soft px-3 py-2 text-xs text-warning-text">
                            <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                            <span>{learningSourcesError}</span>
                          </div>
                        )}
                      </div>
                    </div>
                  </div>
                )}
                {lastPrescription && (() => {
                  const open = lastRxOpenId === lastPrescription.visitId;
                  const count = lastPrescription.items.length;
                  return (
                    <section aria-label="Last prescription" className="rounded-lg border border-border bg-muted/40 text-sm">
                      <div className="flex items-center gap-2 pr-3">
                        <button
                          type="button"
                          aria-expanded={open}
                          onClick={() => setLastRxOpenId(open ? null : lastPrescription.visitId)}
                          className="flex min-w-0 flex-1 items-center gap-2 px-3 py-2 text-left text-sm font-medium leading-5"
                        >
                          {open ? <ChevronDown className="h-4 w-4 shrink-0" aria-hidden="true" /> : <ChevronRight className="h-4 w-4 shrink-0" aria-hidden="true" />}
                          <span className="min-w-0 break-words">{`Last prescription · ${displayClinicDate(new Date(lastPrescription.date))} · ${count} ${count === 1 ? 'medicine' : 'medicines'}`}</span>
                        </button>
                        <Button size="sm" variant="outline" className="shrink-0" aria-label="Copy to this prescription" onClick={copyLastPrescription}>Copy</Button>
                      </div>
                      {open && (
                        <div className="px-3 pb-2">
                          <ul className="space-y-1">
                            {lastPrescription.items.map((m, i) => (
                              <li key={`${m.drugName}-${i}`} className="break-words">
                                <span className="font-medium">{m.drugName}</span>
                                {[m.dosePattern || String(m.frequency || '').replace(/_/g, ' ').toLowerCase(), m.timing ? String(m.timing).replace(/_/g, ' ').toLowerCase() : '', m.duration !== '' && m.duration != null ? `${m.duration} ${String(m.durationUnit || '').toLowerCase()}` : '', m.instructions || '']
                                  .filter((part, idx, parts) => part && parts.findIndex((p) => p.toLowerCase() === part.toLowerCase()) === idx).map((part) => ` • ${part}`).join('')}
                              </li>
                            ))}
                          </ul>
                        </div>
                      )}
                    </section>
                  );
                })()}
                <div className="flex justify-between items-center">
                  <div className="text-sm text-muted-foreground">Total items: {items.length}</div>
                  <div className="flex gap-2">
                    {canAddDrugToDB && (
                      <Button size="sm" variant="ghost" onClick={openAddDrugDialog}>+ Add to Drug Database</Button>
                    )}
                    <Button size="sm" variant="outline" onClick={addRowAndFocus}>Add Row</Button>
                  </div>
                </div>
                <div className="flex flex-col gap-2 text-xs">
                  {(recentDrugsForPatient.length > 0 || recentDrugsGlobal.length > 0) && (
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-muted-foreground">Recent meds:</span>
                      {(recentDrugsForPatient.length ? recentDrugsForPatient : recentDrugsGlobal).map((d) => (
                        <Button key={d} size="sm" variant="outline" onClick={() => {
                          const activeIsBlank = activeRowIdx !== null && items[activeRowIdx] && !items[activeRowIdx].drugName.trim();
                          const target = activeIsBlank ? activeRowIdx : hasTrailingBlank(items) ? items.length - 1 : items.length;
                          applyDrugSelectionToRow(target, { name: d }, { showToast: false });
                        }}>
                          {d}
                        </Button>
                      ))}
                    </div>
                  )}
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-muted-foreground">Presets:</span>
                    {frequencyPresets.map((p) => (
                      <Button
                        key={p.label}
                        size="sm"
                        variant="ghost"
                        onClick={() => {
                          const target = activeRowIdx ?? (items.length > 0 ? items.length - 1 : 0);
                          const presetFreq = p.frequency ?? (p.pattern ? inferFrequencyFromDosePattern(p.pattern) ?? 'ONCE_DAILY' : undefined);
                          const rawTiming = p.pattern ? inferTimingFromDosePattern(p.pattern) || undefined : undefined;
                          const allowed = presetFreq ? getTimingOptionsForFrequency(presetFreq) : TIMING_OPTIONS;
                          const timing = p.timing ?? (rawTiming && allowed.includes(rawTiming) ? rawTiming : undefined);
                          applyPresetToRow(target, {
                            dosePattern: p.pattern,
                            frequency: presetFreq,
                            timing,
                          });
                        }}
                      >
                        {p.label}
                      </Button>
                    ))}
                    {durationPresets.map((p) => (
                      <Button
                        key={p.label}
                        size="sm"
                        variant="ghost"
                        onClick={() => {
                          const target = activeRowIdx ?? (items.length > 0 ? items.length - 1 : 0);
                          applyPresetToRow(target, { duration: p.duration, durationUnit: p.unit });
                        }}
                      >
                        {p.label}
                      </Button>
                    ))}
                  </div>
                </div>
                <div className="overflow-visible border rounded-md">
                  <div className={rx.wrapper}>
                    <table data-own-cell-spacing className={rx.table}>
                    <colgroup className={rx.columns}>
                      <col className="w-[24%]" />
                      <col className="w-[8.75rem]" />
                      <col className="w-[11.25rem]" />
                      <col className="w-[10.5rem]" />
                      <col />
                      <col className="w-[6rem]" />
                    </colgroup>
                    <thead className={rx.head}>
                      <tr className={rx.headRow}>
                        <th className={`${rx.medicine} text-left font-medium`}>Medicine</th>
                        <th className={`${rx.frequency} text-left font-medium`}>Frequency<span className="hidden @6xl:inline"> (0-1-0)</span></th>
                        <th className={`${rx.when} text-left font-medium`}>When</th>
                        <th className={`${rx.duration} text-left font-medium`}>Duration</th>
                        <th className={`${rx.instructions} text-left font-medium`}>Instructions</th>
                        <th className={`${rx.actionsHead} text-right font-medium`}>Actions</th>
                      </tr>
                    </thead>
                    <tbody className={rx.body}>
                      {items.length === 0 && (
                        <tr>
                          <td colSpan={6} className={rx.empty}>No items added yet</td>
                        </tr>
                      )}
                      {items.map((it, idx) => (
                        <tr key={idx} className={rx.row} data-carried={carriedRowStays(it) || undefined}>
                          <td className={rx.medicine} onMouseEnter={() => it.inventoryItemId ? prefetchDrugStockById(it.drugId, it.inventoryItemId) : prefetchDrugStockByName(it.drugName)} title={(() => { const key = it.inventoryItemId ? `inventory:${it.inventoryItemId}` : `name:${(it.drugName || '').trim().toLowerCase()}`; const stock = drugStockByKey[key]; return `Remaining stock: ${stock ?? '—'}`; })()}>
                            <div className="relative flex items-center gap-2">
                              <Input 
                                ref={(el) => { inputRefs.current[idx] = el; }}
                                id={`rx-row-${idx}-drug`}
                                autoComplete="off"
                                value={it.drugName} 
                                onChange={(e) => {
                                  const val = e.target.value;
                                  updateItem(idx, { drugName: val });
                                  searchDrugsForRow(idx, val);
                                }}
                                onFocus={() => {
                                  setActiveRowIdx(idx);
                                  if (it.drugName.trim().length >= 2) {
                                    searchDrugsForRow(idx, it.drugName);
                                  }
                                }}
                                onBlur={() => {
                                  if (it.drugName.trim()) {
                                    pushRecent('drugNames', it.drugName);
                                    if (patientId) pushRecent(`drugNames:${patientId}`, it.drugName);
                                  }
                                  setTimeout(() => {
                                    if (activeSearchRow === idx) setActiveSearchRow(null);
                                  }, 200);
                                }}
                                role="combobox"
                                aria-autocomplete="list"
                                aria-expanded={drugListOpen && activeSearchRow === idx}
                                aria-controls="rx-drug-listbox"
                                aria-activedescendant={drugListOpen && activeSearchRow === idx && drugMatchesForRow(idx)?.[activeDrugOption] ? drugOptionId(activeDrugOption) : undefined}
                                onKeyDown={(e) => handleDrugInputKeyDown(e, idx)}
                                placeholder="Search medicine name..." 
                                className="min-w-0 flex-1"
                              />
                              <span className={rxStock}>
                                Stock:{' '}
                                {(() => { const key = it.inventoryItemId ? `inventory:${it.inventoryItemId}` : `name:${(it.drugName || '').trim().toLowerCase()}`; const stock = drugStockByKey[key]; return stock != null ? <span className={stock <= 5 ? 'text-destructive-text' : 'text-foreground'}>{stock}</span> : <span className="text-muted-foreground">—</span>; })()}
                              </span>
                            </div>
                            {(() => {
                              const suggested = !it.inventoryItemId && !it.drugId ? spokenSuggestions[it.drugName] : undefined;
                              if (!suggested) return null;
                              const suggestedName = String(suggested.name || '');
                              return (
                                <p className="mt-1 flex flex-wrap items-center gap-x-1.5 gap-y-1 text-sm text-muted-foreground" role="status">
                                  <span>Did you mean <span className="font-medium text-foreground">{suggestedName}</span>?</span>
                                  <button type="button" className="rounded-md border border-border bg-background px-2 py-0.5 text-xs font-medium text-foreground hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring" aria-label={`Use ${suggestedName}`}
                                    onClick={() => { applyDrugSelectionToRow(idx, suggested, { clearSearch: true }); forgetSpokenSuggestion(it.drugName); }}>
                                    Use
                                  </button>
                                  <button type="button" className="rounded p-1 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring" aria-label={`Dismiss suggestion ${suggestedName}`}
                                    onClick={() => forgetSpokenSuggestion(it.drugName)}>
                                    <X className="h-3.5 w-3.5" aria-hidden="true" />
                                  </button>
                                </p>
                              );
                            })()}
                            {it.regimenState?.loading && <p className="mt-1 text-xs text-muted-foreground" role="status">Loading usual values…</p>}
                            {it.regimenState?.failed && <p className="mt-1 text-xs text-warning-text" role="status">Suggestions unavailable. Enter values or select the medicine again to retry.</p>}
                          </td>
                          <td className={rx.frequency}>
                            <div>
                              <Select value={it.dosePattern || it.frequency || ''} onOpenChange={() => setActiveRowIdx(idx)} onValueChange={(v: string) => {
                                if (v === '__CUSTOM__') { openCustomDialog('dosePattern', idx); return; }
                                if ((PERIODIC_FREQUENCY_OPTIONS as readonly string[]).includes(v)) { updateItem(idx, { frequency: v, dosePattern: '' }); return; }
                                const inferred = inferFrequencyFromDosePattern(v);
                                const inferredTiming = inferTimingFromDosePattern(v);
                                const patch: any = { dosePattern: v };
                                patch.frequency = inferred || v;
                                const effectiveFreq = inferred || it.frequency;
                                const allowedTimings = getTimingOptionsForFrequency(effectiveFreq);
                                if (!it.timing && inferredTiming && allowedTimings.includes(inferredTiming)) {
                                  patch.timing = inferredTiming;
                                }
                                updateItem(idx, patch);
                              }}>
                                <SelectTrigger className={rxSelect} aria-label={`Frequency for ${rowDescription(it.drugName, idx)}`}><SelectValue placeholder="Frequency" /></SelectTrigger>
                                <SelectContent>
                                  {Array.from(new Set([...dosePatternOptions, ...PERIODIC_FREQUENCY_OPTIONS, it.dosePattern || it.frequency].filter(Boolean))).map(p => (
                                    <SelectItem key={p} value={p}>{prescriptionLabel('frequency', p)}</SelectItem>
                                  ))}
                                  <SelectItem value="__CUSTOM__" className="text-info-text border-t mt-1 pt-1">+ Custom...</SelectItem>
                                </SelectContent>
                              </Select>
                            </div>
                            {regimenHint(it, idx, 'frequency')}
                          </td>
                          <td className={rx.when}>
                            <Select value={it.timing || ''} onOpenChange={() => setActiveRowIdx(idx)} onValueChange={(v: string) => {
                              if (v === '__CUSTOM__') { openCustomDialog('timing', idx); return; }
                              updateItem(idx, { timing: v });
                            }}>
                              <SelectTrigger className={rxSelect} aria-label={`When for ${rowDescription(it.drugName, idx)}`}><SelectValue placeholder="When" /></SelectTrigger>
                              <SelectContent>
                                {Array.from(new Set([...getTimingOptionsForFrequency(it.frequency), it.timing].filter((t): t is string => Boolean(t)))).map(t => (
                                  <SelectItem key={t} value={t}>{t}</SelectItem>
                                ))}
                                <SelectItem value="__CUSTOM__" className="text-info-text border-t mt-1 pt-1">+ Custom...</SelectItem>
                              </SelectContent>
                            </Select>
                            {regimenHint(it, idx, 'timing')}
                          </td>
                          <td className={rx.duration}>
                            <div className="flex items-start gap-1">
                              <Input type="number" className="w-10 shrink-0 px-1 text-center [appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none" aria-label={`Duration for ${it.drugName || 'new medicine'}`} value={it.duration} onFocus={() => setActiveRowIdx(idx)} onChange={(e) => updateItem(idx, { duration: e.target.value === '' ? '' : Number(e.target.value) })} placeholder="#" />
                              <Select value={it.durationUnit} onOpenChange={() => setActiveRowIdx(idx)} onValueChange={(v: DurationUnit) => {
                                if (v === '__CUSTOM__') { openCustomDialog('durationUnit', idx); return; }
                                updateItem(idx, { durationUnit: v });
                              }}>
                                <SelectTrigger className={`${rxSelect} min-w-0 flex-1`} aria-label={`Duration unit for ${rowDescription(it.drugName, idx)}`}><SelectValue /></SelectTrigger>
                                <SelectContent>
                                  {Array.from(new Set([...durationUnitOptions, it.durationUnit].filter(Boolean))).map(u => (
                                    <SelectItem key={u} value={u}>{prescriptionLabel('durationUnit', u)}</SelectItem>
                                  ))}
                                  <SelectItem value="__CUSTOM__" className="text-info-text border-t mt-1 pt-1">+ Custom...</SelectItem>
                                </SelectContent>
                              </Select>
                            </div>
                            {regimenHint(it, idx, 'duration')}
                          </td>
                          <td className={rx.instructions}>
                            <div className="space-y-1">
                              <WrappingTextField
                                aria-label={`Instructions for ${it.drugName || 'new medicine'}`}
                                value={it.instructions || ''}
                                onFocus={() => { setInstrFocusIdx(idx); setActiveRowIdx(idx); }}
                                onBlur={(e) => {
                                  setTimeout(() => setInstrFocusIdx((cur) => (cur === idx ? null : cur)), 120);
                                  pushRecent('instructions', e.target.value);
                                  const byDrugKey = 'instr:' + (it.drugName || '').trim().toLowerCase();
                                  pushRecent(byDrugKey, e.target.value);
                                }}
                                onValueChange={(value) => updateItem(idx, { instructions: value })}
                                placeholder="e.g., Avoid alcohol"
                              />
                              {regimenHint(it, idx, 'instructions')}
                              {instrFocusIdx === idx && !!getInstructionSuggestions(it.drugName, it.instructions || '').length && (
                                <div tabIndex={-1} className="absolute z-50 mt-1 w-[260px] bg-white border rounded-md shadow-sm max-h-48 overflow-auto">
                                  {getInstructionSuggestions(it.drugName, it.instructions || '').map((s) => (
                                    <div
                                      key={s}
                                      className="px-3 py-1 text-sm hover:bg-accent cursor-pointer"
                                      onMouseDown={() => {
                                        updateItem(idx, { instructions: s });
                                        const byDrugKey = 'instr:' + (it.drugName || '').trim().toLowerCase();
                                        pushRecent('instructions', s);
                                        pushRecent(byDrugKey, s);
                                        setInstrFocusIdx(null);
                                      }}
                                    >
                                      {s}
                                    </div>
                                  ))}
                                </div>
                              )}
                            </div>
                          </td>
                          <td className={rx.actions}>
                            <div className="flex items-start justify-end gap-1">
                              <AddRowBelowButton medicineName={it.drugName} index={idx} onClick={() => insertRowBelow(idx)} />
                              <RemoveRowButton medicineName={it.drugName} index={idx} onClick={() => removeItem(idx)} />
                            </div>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                  </div>
                </div>
              </div>
            </CollapsibleSection>


            {/* Procedures */}
            <CollapsibleSection 
              title="Procedures" 
              section="procedures" 
              highlight={hasProcedures || hasProcedurePlanned}
              badge={(hasProcedures || hasProcedurePlanned) ? "Has Data" : ""}
            >
              <div className="space-y-3 opacity-100">
                <div>
                  <label className="text-xs text-muted-foreground flex items-center gap-1">Procedures{language !== 'EN' && (<Languages className="h-3 w-3 text-info-text" aria-label="Translated on print" />)}</label>
                  <Textarea id="visit-procedures" aria-label="Procedures performed" rows={2} value={procedures} onChange={(e) => setProcedures(e.target.value)} onBlur={(e) => pushRecent('procedures', e.target.value)} />
                </div>
                <div>
                  <label className="text-xs text-muted-foreground flex items-center gap-1">Procedure Planned{language !== 'EN' && (<Languages className="h-3 w-3 text-info-text" aria-label="Translated on print" />)}</label>
                  <Textarea id="visit-procedure-planned" aria-label="Procedures planned" rows={2} value={procedurePlanned} onChange={(e) => setProcedurePlanned(e.target.value)} onBlur={(e) => pushRecent('procedurePlanned', e.target.value)} />
                </div>
              </div>
            </CollapsibleSection>

            {/* Investigations */}
            <CollapsibleSection 
              title={`Investigations${language !== 'EN' ? ' (translates)' : ''}`} 
              section="investigations" 
              highlight={hasInvestigations}
              badge={hasInvestigations ? "Has Data" : ""}
            >
              <div className="opacity-100 space-y-3">
                <div className="grid grid-cols-2 md:grid-cols-4 gap-2">
                  {investigationOptions.map((opt) => (
                    <label key={opt} className="flex items-center gap-2 text-sm">
                      <input type="checkbox" checked={hasInvestigation(investigations, opt)} onChange={(e) => setInvestigations((prev) => e.target.checked ? [...prev, opt] : prev.filter((x) => !sameInvestigation(x, opt)))} />
                      <span>{opt}</span>
                    </label>
                  ))}
                </div>
                <div className="flex gap-2 items-end pt-2 border-t">
                  <div className="flex-1">
                    <label htmlFor="custom-investigation-name" className="text-xs text-muted-foreground mb-1 block">Add Custom Investigation</label>
                    <Input
                      id="custom-investigation-name"
                      placeholder="e.g., MRI Brain, CT Scan"
                      value={newCustomInvestigation}
                      onChange={(e) => setNewCustomInvestigation(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') {
                          e.preventDefault();
                          void addCustomInvestigation();
                        }
                      }}
                    />
                  </div>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={() => void addCustomInvestigation()}
                    aria-label="Add custom investigation"
                    disabled={!newCustomInvestigation.trim() || hasInvestigation(listedInvestigations, newCustomInvestigation)}
                  >
                    <Plus className="h-4 w-4 mr-1" />
                    Add
                  </Button>
                </div>
                <ManageClinicInvestigations saved={clinicInvestigations.saved} onRename={renameClinicInvestigation} onRemove={removeClinicInvestigation} />
                {investigationResults?.(investigations)}
              </div>
            </CollapsibleSection>

            {/* Custom Sections (moved print toggles to Customization tab) */}
            {customSections.length > 0 && (
                <div className="mt-3 space-y-3">
                  {customSections.map((s) => (
                    <Card key={s.id} className="gap-0 py-0">
                      <CardContent className="p-3 space-y-2">
                        <div className="grid grid-cols-1 md:grid-cols-6 gap-2 items-end">
                          <div className="md:col-span-2">
                            <label className="text-xs text-muted-foreground">Section Title</label>
                            <Input value={s.title} onChange={(e) => updateCustomSection(s.id, { title: e.target.value })} />
                          </div>
                          <div className="md:col-span-3">
                            <label className="text-xs text-muted-foreground">Content</label>
                            <Input value={s.content} onChange={(e) => updateCustomSection(s.id, { content: e.target.value })} />
                          </div>
                          <div className="md:col-span-1 flex justify-end">
                            <Button variant="outline" onClick={() => removeCustomSection(s.id)}>Remove</Button>
                          </div>
                        </div>
                      </CardContent>
                    </Card>
                  ))}
                </div>
              )}
              <div className="flex items-center justify-between mt-2">
                <Button size="sm" variant="outline" onClick={addCustomSection}>Add Custom Section</Button>
              </div>
            

            {/* Basic Information */}
            <CollapsibleSection title="Follow-up and language" section="basic">
              <div className="space-y-4">
                <div className="grid grid-cols-1 md:grid-cols-4 gap-3">
                  <div>
                    <label htmlFor="rx-language" className="text-sm text-foreground">Language</label>
                    <Select value={language} onValueChange={(v: Language) => setLanguage(v)}>
                      <SelectTrigger id="rx-language"><SelectValue /></SelectTrigger>
                      <SelectContent>
                        <SelectItem value="EN">English</SelectItem>
                        <SelectItem value="TE">Telugu</SelectItem>
                        <SelectItem value="HI">Hindi</SelectItem>
                      </SelectContent>
                    </Select>
                  </div>
                </div>

                {language !== 'EN' && (
                  <div className="rounded-md border border-info-border bg-info-soft p-3 text-xs text-info-text">
                    <div className="font-medium mb-1">Translation enabled</div>
                    <div>
                      On print preview, free‑form fields will be translated to {language === 'HI' ? 'Hindi' : 'Telugu'}.
                      This includes: Diagnosis, Chief complaints, Histories, Family history (other), Post‑procedure care,
                      Procedures, Procedure planned, Investigations, Custom sections, and per‑medication notes. Medication names,
                      numbers, and units remain unchanged.
                    </div>
                  </div>
                )}

                <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                  <div>
                    <label className="text-sm text-foreground flex items-center gap-1">Follow-up Instructions{language !== 'EN' && (<Languages className="h-3.5 w-3.5 text-info-text" aria-label="Translated on print" />)}</label>
                    <Input key="followup-instructions" id="visit-followup-instructions" aria-label="Follow-up instructions" autoComplete="off" placeholder="e.g., Review in 4 weeks" value={followUpInstructions} onChange={(e) => { recordHistory('followUp'); setFollowUpInstructions(e.target.value); }} onBlur={(e) => pushRecent('followUp', e.target.value)} />
                    {followUpSuggestions.length > 0 && (
                      <div className="mt-2 flex flex-wrap gap-2">
                        {followUpSuggestions.map((suggestion) => (
                          <Button
                            key={suggestion}
                            type="button"
                            size="sm"
                            variant="outline"
                            className="h-7 text-xs"
                            onClick={() => applyFollowUpShortcut(suggestion)}
                          >
                            {suggestion}
                          </Button>
                        ))}
                      </div>
                    )}
                  </div>
                </div>
              </div>
            </CollapsibleSection>

            {/* Review Date (bottom of builder) */}
                          <div className="grid grid-cols-1 md:grid-cols-3 gap-3 opacity-100">
              <div className="md:col-span-1">
                <label className="text-sm text-foreground">Review Date</label>
                <Input aria-label="Review date" type="date" min={earliestReviewDate} aria-invalid={reviewDatePassed} aria-describedby="review-date-help" value={reviewDate || ''} onChange={(e) => onChangeReviewDate?.(e.target.value)} />
                <p id="review-date-help" className={`mt-1 text-xs ${reviewDatePassed ? 'text-destructive' : 'text-muted-foreground'}`}>
                  {reviewDatePassed ? 'This date has passed. Pick today or a later date.' : 'When you complete the visit, the first free slot that day is booked.'}
                </p>
                {reviewDateShortcutDays.length > 0 && (
                  <div className="mt-2 flex flex-wrap gap-2">
                    {reviewDateShortcutDays.map((days) => (
                      <Button
                        key={`review-${days}`}
                        type="button"
                        size="sm"
                        variant="ghost"
                        className="h-7 px-2 text-xs"
                        onClick={() => applyReviewDateShortcut(days)}
                      >
                        {days % 7 === 0 && days >= 14 ? `${days / 7}w` : `${days}d`}
                      </Button>
                    ))}
                  </div>
                )}
              </div>
            </div>
            </fieldset>

            <div ref={keepToastsAbove} data-rx-actions data-tour="rx-actions" className="sticky -bottom-4 z-20 flex items-center justify-between gap-3 border-t bg-background pb-4 pt-2 md:-bottom-6 md:pb-6">
              <div className="text-sm text-muted-foreground">Total items: {validItems.length} • Total qty: {totalQuantity}</div>
              <div className="flex gap-2">
                <div className="hidden sm:flex items-center gap-2">
                  <span className="text-sm text-foreground">Print</span>
                  <Select value={rxPrintFormat} onValueChange={(v: 'TEXT' | 'TABLE') => setRxPrintFormat(v)} disabled={printCompact}>
                    <SelectTrigger className="w-36 h-9" aria-label="Print format">
                      <SelectValue placeholder="Format" />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="TABLE">Table</SelectItem>
                      <SelectItem value="TEXT" disabled={printCompact}>Text</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
                <Button
                  variant="outline"
                  onClick={async () => {
                    if (language === 'EN') {
                      setTranslationsMap({});
                      setPreviewOpen(true);
                      return;
                    }
                    setTranslatingPreview(true);
                    try {
                      await translateForPreview();
                      setPreviewOpen(true);
                    } finally {
                      setTranslatingPreview(false);
                    }
                  }}
                >
                  {translatingPreview ? 'Preparing…' : 'Print Preview'}
                </Button>
                {!readOnly && (
                  <Button onClick={() => void create()} disabled={!canCreate || savingFromPreview || savingForExport}>
                    {(visitId || standalone || ensureVisitId) ? 'Create Prescription' : 'Save visit first'}
                  </Button>
                )}
                {!standalone && validItems.length > 0 && (
                  <Button
                    variant="outline"
                    onClick={() => {
                      const url = billHref({ prefill: { patientId, doctorId, visitId: visitId || undefined } });
                      window.location.href = url;
                    }}
                  >
                    Go to Pharmacy
                  </Button>
                )}
              </div>
            </div>
        </div>

        {/* Print Preview Dialog */}
        <Dialog open={previewOpen} onOpenChange={setPreviewOpen}>
          <DialogContent data-prescription-preview-dialog className="max-w-[100vw] sm:max-w-[100vw] md:max-w-[100vw] lg:max-w-[100vw] 2xl:max-w-[100vw] w-[100vw] h-[100vh] max-h-none p-0 overflow-hidden rounded-none border-0">
            <DialogHeader className="sr-only">
              <DialogTitle>Prescription Preview</DialogTitle>
            </DialogHeader>
            <div data-prescription-preview-main className="h-full min-h-0 min-w-0 flex flex-col sm:flex-row">
              {/* Scoped print CSS to only print the preview container */}
              <style dangerouslySetInnerHTML={{
                __html: `
                @import url('https://fonts.googleapis.com/css2?family=Fira+Sans:wght@400;500;600&display=swap');
                @page {
                  size: ${paperPreset === 'LETTER' ? '8.5in 11in' : 'A4'};
                  margin: 0;
                }
                /* Browser print uses a body-level clone of the rendered pages to avoid dialog offsets. */
                /* Ensure a print-safe font stack with bullet glyph support */
                #prescription-print-host {
                  display: none !important;
                }
                #pagedjs-container,
                #pagedjs-container *,
                #prescription-print-host .prescription-print-pages,
                #prescription-print-host .prescription-print-pages *,
                .prescription-pdf-export,
                .prescription-pdf-export * {
                  font-family: 'Fira Sans', 'Segoe UI Symbol', 'Arial Unicode MS', system-ui, sans-serif !important;
                }
                #prescription-print-root, #prescription-print-root * {
                  font-family: 'Fira Sans', 'Segoe UI Symbol', 'Arial Unicode MS', system-ui, sans-serif !important;
                  /* Ensure source content is never hidden - Paged.js needs full content */
                  visibility: visible !important;
                }
                #prescription-print-root {
                  display: none !important; /* Only hide the root container itself */
                }
                [data-line-spacing="compact"],
                [data-line-spacing="compact"] * {
                  line-height: 1.3 !important;
                }
                [data-line-spacing="tight"],
                [data-line-spacing="tight"] * {
                  line-height: 1.2 !important;
                }
                /* Fit to 1 page: the chosen fit step sets these variables on the content root. */
                [data-fit-to-page][data-fit-to-page],
                [data-fit-to-page][data-fit-to-page] * {
                  font-size: var(--fit-font-size, 14px) !important;
                  line-height: var(--fit-line-height, 1.45) !important;
                }
                [data-fit-to-page] .print-fit-block {
                  padding-top: var(--fit-block-pad, 2px) !important;
                  padding-bottom: var(--fit-block-pad, 2px) !important;
                }
                [data-fit-to-page] .print-fit-sign {
                  margin-top: var(--fit-sign-gap, 8px) !important;
                  padding-top: var(--fit-sign-gap, 8px) !important;
                }
                
                /* Unified Paged.js styling */
                #pagedjs-container .pagedjs_page,
                #prescription-print-host .prescription-print-pages .pagedjs_page {
                  margin: 20px auto !important;
                  box-shadow: 0 4px 20px rgba(0,0,0,0.15);
                  background: white;
                  ${grayscale ? 'filter: grayscale(100%);' : ''}
                }
                
                #pagedjs-container .pagedjs_pagebox,
                #prescription-print-host .prescription-print-pages .pagedjs_pagebox {
                  background-image: ${letterheadOption === 'none' || !resolvedPrintBgUrl ? 'none' : `url('${resolvedPrintBgUrl}')`};
                  background-repeat: no-repeat;
                  background-position: top left;
                  background-size: ${paperPreset === 'LETTER' ? '216mm 279mm' : '210mm 297mm'};
                }
                
                /* Ensure paged.js respects @page margins */
                #pagedjs-container .pagedjs_page_content,
                #prescription-print-host .prescription-print-pages .pagedjs_page_content {
                  box-sizing: border-box !important;
                }

                @media print {
                  body.prescription-preview-printing {
                    background: white !important;
                  }
                  body.prescription-preview-printing > *:not(#prescription-print-host) {
                    display: none !important;
                  }
                  body.prescription-preview-printing #prescription-print-host,
                  body.prescription-preview-printing #prescription-print-host * {
                    visibility: visible !important;
                  }
                  body.prescription-preview-printing #prescription-print-host {
                    display: block !important;
                    position: static !important;
                    inset: auto !important;
                    width: auto !important;
                    min-width: 0 !important;
                    max-width: none !important;
                    height: auto !important;
                    min-height: 0 !important;
                    max-height: none !important;
                    overflow: visible !important;
                    margin: 0 !important;
                    padding: 0 !important;
                    border: 0 !important;
                    background: white !important;
                  }
                  body.prescription-preview-printing #prescription-print-host .prescription-print-pages {
                    min-height: 0 !important;
                    width: auto !important;
                  }
                  body.prescription-preview-printing #prescription-print-host .pagedjs_pages {
                    width: ${pagedPrintPageWidth} !important;
                    margin: 0 auto !important;
                  }
                  body.prescription-preview-printing #prescription-print-host .pagedjs_page {
                    margin: 0 !important;
                    box-shadow: none !important;
                    break-after: page !important;
                    page-break-after: always !important;
                  }
                  body.prescription-preview-printing #prescription-print-host .pagedjs_page:last-child {
                    break-after: auto !important;
                    page-break-after: auto !important;
                  }
                }
                `
              }} />
            <div id="print-preview-scroll" data-prescription-preview-scroll tabIndex={0} role="region" aria-label="Prescription pages" className="flex-1 min-h-0 min-w-0 overflow-auto overflow-x-auto focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring" style={{ position: 'relative' }}>
              <div data-prescription-preview-toolbar className="sticky top-0 z-30 flex flex-wrap items-center justify-between gap-3 px-3 py-2 bg-white/90 backdrop-blur border-b text-sm">
                <div className="space-y-0.5">
                  <div className="flex flex-wrap gap-2 items-center text-foreground">
                    <span className="font-semibold">{previewPatientName}</span>
                    <span className="text-muted-foreground">•</span>
                    <span>{printedDoctorName || 'Doctor'}</span>
                  </div>
                  <div className="text-xs text-muted-foreground">
                    Date: {displayClinicDate(new Date())} {isTeleVideo ? '• Consultation: Tele-video' : ''} {standaloneReason ? `• Reason: ${standaloneReason}` : ''}
                  </div>
                </div>
                <div className="flex flex-wrap gap-2">
                  {summaryChips.map((chip) => (
                    <Badge key={chip.label} variant="secondary" className="text-xs">
                      {chip.label}: {chip.value}
                    </Badge>
                  ))}
                </div>
              </div>
              {previewJustUpdated && (
                <div data-prescription-preview-status className="absolute top-2 right-3 z-20 text-xs px-2 py-1 rounded-md bg-success-soft text-success-text border border-success-border">Updated</div>
              )}
              {/* Page indicator */}
              {totalPreviewPages > 1 && (
                <div data-prescription-preview-status className="absolute top-2 left-1/2 transform -translate-x-1/2 z-20 text-xs px-3 py-1.5 rounded-full bg-foreground text-white shadow-sm">
                  Page {currentPreviewPage} of {totalPreviewPages}
                </div>
              )}
              <div data-prescription-preview-scale style={{ 
                transform: `scale(${previewZoom})`, 
                transformOrigin: 'top left'
              }}>
              
              {/* Unified Paged.js Container (always shown) */}
                <div 
                  ref={pagedJsContainerRef}
                  id="pagedjs-container"
                  className="w-full"
                  style={{
                    minHeight: '100vh',
                  }}
                />
              
              {/* Hidden source content for Paged.js processing (overlays applied to Paged.js output) */}
              <div
                id="prescription-print-root"
                ref={printRef}
                className="bg-white text-foreground"
                style={{
                  display: 'none', // Hidden - used only as source for Paged.js
                  fontFamily: "Fira Sans, 'Segoe UI Symbol', 'Arial Unicode MS', system-ui, sans-serif",
                  fontSize: '14px',
                }}
              >
                <div id="prescription-print-content" data-line-spacing={lineSpacing} data-fit-to-page={fitToPage ? '' : undefined}>
                  {(!printCompact || isTeleVideo) && (
                    <div className="text-sm text-foreground mb-2">{todayStr}{isTeleVideo && <span data-consultation-label> • Consultation: Tele-video</span>}</div>
                  )}
                  {/* Patient Info */}
                  {includeSections.patientInfo && (
                    printCompact ? (
                      <div className={`${fitToPage ? 'print-fit-block' : 'py-1'} text-sm flex flex-wrap gap-x-4 gap-y-1 items-baseline`}>
                        <span className="text-foreground">{todayStr}</span>
                        <span className="font-semibold">{patientName}</span>
                        {patientAgeSex ? <span className="text-foreground">{patientAgeSex}</span> : null}
                        {patientCodeDisplay ? <span className="text-foreground">{patientCodeDisplay}</span> : <span className="text-muted-foreground">—</span>}
                      </div>
                    ) : (
                      <div className="flex justify-between text-sm py-3">
                        <div>
                          <div className="text-muted-foreground">Patient</div>
                          <div className="font-medium">{patientName}</div>
                        </div>
                        <div>
                          <div className="text-muted-foreground">Patient Code</div>
                          <div className="font-medium">{patientCodeDisplay || '—'}</div>
                        </div>
                        <div>
                          <div className="text-muted-foreground">Gender / Age</div>
                          <div className="font-medium">{patientAgeSex || '—'}</div>
                        </div>
                      </div>
                    )
                  )}

                {/* Vitals (manual override) */}
                {includeSections.vitals && (vitalsHeightCm || vitalsWeightKg || vitalsBmi || vitalsBpSys || vitalsBpDia || vitalsPulse) && (
                  (() => {
                    const entries: Array<{ label: string; value: React.ReactNode }> = [];
                    if ((vitalsHeightCm !== '' && vitalsHeightCm != null)) {
                      entries.push({ label: 'Height', value: <>{vitalsHeightCm} cm</> });
                    }
                    if ((vitalsWeightKg !== '' && vitalsWeightKg != null)) {
                      entries.push({ label: 'Weight', value: <>{vitalsWeightKg} kg</> });
                    }
                    const h = (vitalsHeightCm !== '' && vitalsHeightCm != null) ? Number(vitalsHeightCm) : 0;
                    const w = (vitalsWeightKg !== '' && vitalsWeightKg != null) ? Number(vitalsWeightKg) : 0;
                    const bmi = (vitalsBmi !== '' && vitalsBmi != null) ? vitalsBmi : (h > 0 && w > 0 ? Number((w / ((h/100)*(h/100))).toFixed(1)) : '');
                    if (bmi !== '' && bmi != null) {
                      entries.push({ label: 'BMI', value: <>{bmi}</> });
                    }
                    if (((vitalsBpSys !== '' && vitalsBpSys != null) || (vitalsBpDia !== '' && vitalsBpDia != null))) {
                      entries.push({ label: 'BP', value: <>{(vitalsBpSys !== '' && vitalsBpSys != null) ? vitalsBpSys : '—'}/{(vitalsBpDia !== '' && vitalsBpDia != null) ? vitalsBpDia : '—'} mmHg</> });
                    }
                    if ((vitalsPulse !== '' && vitalsPulse != null)) {
                      entries.push({ label: 'PR', value: <>{vitalsPulse} bpm</> });
                    }
                    return (
                      <div className={`${printBlockPadding} ${printCompact ? 'flex items-baseline gap-2' : ''}`}>
                        <div className={`font-semibold ${printCompact ? 'shrink-0 text-sm' : 'mb-1'}`}>Vitals{printCompact ? ':' : ''}</div>
                        {printCompact ? (
                          <div className="min-w-0 flex-1 flex flex-wrap items-baseline gap-x-3 gap-y-1 text-sm">
                            {entries.map((e, idx) => (
                              <span key={`vitals-${idx}`} className="text-foreground"><span className="text-muted-foreground mr-1">{e.label}:</span>{e.value}</span>
                            ))}
                          </div>
                        ) : (
                          <div className="grid grid-cols-2 md:grid-cols-3 gap-2 text-sm">
                            {entries.map((e, idx) => (
                              <div key={`vitals-${idx}`}><span className="text-muted-foreground mr-1">{e.label}:</span><span className="font-medium">{e.value}</span></div>
                            ))}
                          </div>
                        )}
                      </div>
                    );
                  })()
                )}

                {/* Diagnosis */}
                {includeSections.diagnosis && !!diagnosis?.trim() && (
                  <div className={`${printBlockPadding} text-sm`} data-print-diagnosis>
                    <div className={`flex flex-wrap gap-2 items-start ${printCompact ? '' : 'mb-1'}`}>
                      <span className="font-semibold">Diagnosis:</span>
                      <span className="flex-1 min-w-[200px] whitespace-pre-wrap">{tt('diagnosis', diagnosis)}</span>
                    </div>
                  </div>
                )}

                {/* Chief Complaints */}
                {(chiefComplaints?.trim()?.length > 0) && (
                  <div className={`${printBlockPadding} ${printCompact ? 'flex items-baseline gap-2 text-sm' : ''}`}>
                    <div className={`font-semibold ${printCompact ? 'shrink-0' : 'mb-1'}`}>Chief Complaints{printCompact ? ':' : ''}</div>
                    <div className={`text-sm whitespace-pre-wrap ${printCompact ? 'min-w-0 flex-1 [overflow-wrap:anywhere]' : ''}`}>{tt('chiefComplaints', chiefComplaints)}</div>
                  </div>
                )}

                {/* Histories */}
                {!!(pastHistory?.trim()?.length || medicationHistory?.trim()?.length || menstrualHistory?.trim()?.length) && (
                  <div className={`${printBlockPadding} text-sm`}>
                    <div className="flex flex-wrap gap-2 items-start">
                      <span className="font-semibold">History:</span>
                      <span className="flex-1 min-w-[200px] whitespace-pre-wrap">{historyLine || '—'}</span>
                    </div>
                  </div>
                )}

                {/* Personal history */}
                {!!personalHistory?.trim() && (
                  <div className={`${printBlockPadding} text-sm`} data-personal-history>
                    <div className={printCompact ? 'flex flex-wrap gap-2 items-start' : ''}>
                      <div className={`font-semibold ${printCompact ? '' : 'mb-1'}`}>Personal history{printCompact ? ':' : ''}</div>
                      <div className={printCompact ? 'flex-1 min-w-[200px] whitespace-pre-wrap' : 'whitespace-pre-wrap'}>{tt('personalHistory', personalHistory)}</div>
                    </div>
                  </div>
                )}

                {/* Family History */}
                {(familyHistoryDM || familyHistoryHTN || familyHistoryThyroid || !!familyHistoryOthers?.trim()?.length) && (
                  <div className={`${printBlockPadding} text-sm`}>
                    <div className="flex flex-wrap gap-2 items-start">
                      <span className="font-semibold">Family History:</span>
                      <span className="flex-1 min-w-[200px] whitespace-pre-wrap">{familyHistoryLine || '—'}</span>
                    </div>
                  </div>
                )}

                {/* Medications */}
                {includeSections.medications && (
                  <div className={`${printBlockPadding} ${pageBreakClass(breakBeforeMedications)}`}>
                    <div className={`font-semibold ${printCompact ? 'mb-0.5' : 'mb-2'}`}>Rx</div>
                    {validItems.length > 0 ? (
                      rxPrintFormat === 'TABLE' ? (
                        <div className="text-sm" style={{ width: '100%' }}>
                          <div style={{ display: 'flex', gap: 0, borderBottom: '1px solid #d1d5db', background: '#f9fafb', fontWeight: 500, padding: rxRowPadding }}>
                            <div style={{ flex: rxColumnFlex.medicine, padding: rxCellPadding }}>Medicine</div>
                            <div style={{ flex: rxColumnFlex.frequency, padding: rxCellPadding }}>Frequency</div>
                            <div style={{ flex: rxColumnFlex.timing, padding: rxCellPadding }}>When</div>
                            <div style={{ flex: rxColumnFlex.duration, padding: rxCellPadding }}>Duration</div>
                            <div style={{ flex: rxColumnFlex.instructions, padding: rxCellPadding }}>Instructions</div>
                          </div>
                          {validItems.map((it: any, idx: number) => (
                            <div key={`rx-row-${idx}`} className="rx-row" style={{ display: 'flex', gap: 0, borderBottom: '1px solid #e5e7eb', padding: rxRowPadding }}>
                              <div style={{ flex: rxColumnFlex.medicine, padding: rxCellPadding, overflowWrap: 'anywhere' }}>{printedMedicineName(it.drugName)}</div>
                              <div style={{ flex: rxColumnFlex.frequency, padding: rxCellPadding }}>{titleCaseDisplay((it.dosePattern || '').trim() || it.frequency.replaceAll('_',' '))}</div>
                              <div style={{ flex: rxColumnFlex.timing, padding: rxCellPadding }}>{titleCaseDisplay(it.timing) || '—'}</div>
                              <div style={{ flex: rxColumnFlex.duration, padding: rxCellPadding }}>{printedDuration(it) || '—'}</div>
                              <div style={{ flex: rxColumnFlex.instructions, padding: rxCellPadding, overflowWrap: 'anywhere' }}>{it.instructions ? printedInstructions(tt(`items.${items.indexOf(it)}.instructions`, it.instructions)) : '—'}</div>
                            </div>
                          ))}
                        </div>
                      ) : (
                        <div className="text-sm" style={{ width: '100%' }}>
                          {validItems.map((it: any, idx: number) => (
                            <div key={`rx-${idx}`} className="rx-row" style={{ padding: '3px 0' }}>
                              <span style={{ fontWeight: 500 }}>{idx + 1}. {printedMedicineName(it.drugName)}</span>
                              {it.dosage ? ` ${it.dosage}${it.dosageUnit ? ' ' + it.dosageUnit.toLowerCase() : ''}` : ''} — {it.frequency.replaceAll('_',' ').toLowerCase()}{printedDuration(it) && ` × ${printedDuration(it)}`}
                              {it.instructions && <span> — {printedInstructions(tt(`items.${items.indexOf(it)}.instructions`, it.instructions))}</span>}
                            </div>
                          ))}
                        </div>
                      )
                    ) : (
                      <div className="text-sm text-muted-foreground">—</div>
                    )}
                  </div>
                )}

                {/* Topicals removed */}

        {/* Post Procedure removed */}

                {/* Investigations */}
                {(Array.isArray(investigations) && investigations.length > 0) && (
                  <div className={`${printBlockPadding} ${pageBreakClass(breakBeforeInvestigations)}`}>
                    <div className="text-sm flex flex-wrap gap-2 items-start">
                      <span className="font-semibold">Investigations:</span>
                      <span className="flex-1 min-w-[200px] whitespace-pre-wrap">{investigations.map((inv, i) => tt(`investigations.${i}`, inv)).join(', ')}</span>
                    </div>
                  </div>
                )}

                {/* Counseling / Advice */}
                {(counselingText?.trim()?.length) ? (
                  <div className={`${printBlockPadding} ${printCompact ? 'flex items-baseline gap-2 text-sm' : ''}`}>
                    <div className={`font-semibold ${printCompact ? 'shrink-0' : 'mb-1'}`}>Counseling{printCompact ? ':' : ''}</div>
                    <div className={`text-sm whitespace-pre-wrap ${printCompact ? 'min-w-0 flex-1 [overflow-wrap:anywhere]' : ''}`}>{tt('counseling', counselingText)}</div>
                  </div>
                ) : null}

                {/* Procedures */}
                {(procedures?.trim()?.length > 0) && (
                  <div className={`${printBlockPadding} text-sm`}>
                    <div className="flex flex-wrap gap-2 items-start">
                      <span className="font-semibold">Procedures:</span>
                      <span className="flex-1 min-w-[200px] whitespace-pre-wrap">{tt('procedures', procedures)}</span>
                    </div>
                  </div>
                )}

                {/* Procedure Planned */}
        {(procedurePlanned?.trim()?.length > 0) && (
                  <div className={`${printBlockPadding} text-sm`}>
                    <div className="flex flex-wrap gap-2 items-start">
                      <span className="font-semibold">Procedure Planned:</span>
                      <span className="flex-1 min-w-[200px] whitespace-pre-wrap">{tt('procedurePlanned', procedurePlanned)}</span>
                    </div>
                  </div>
                )}

                {/* Custom Sections */}
                {customSections.length > 0 && customSections.map((s, i) => (
                  (s.title?.trim() || s.content?.trim()) ? (
                    <div key={`cs-${s.id}`} className={`${printBlockPadding} ${printCompact ? 'flex items-baseline gap-2 text-sm' : ''}`}>
                      {!printCompact || s.title?.trim() ? <div className={`font-semibold ${printCompact ? 'shrink-0' : 'mb-1'}`}>{tt(`custom.${i}.title`, s.title)}{printCompact && s.content?.trim() ? ':' : ''}</div> : null}
                      <div className={`text-sm whitespace-pre-wrap ${printCompact ? 'min-w-0 flex-1 [overflow-wrap:anywhere]' : ''}`}>{tt(`custom.${i}.content`, s.content)}</div>
                    </div>
                  ) : null
                ))}

                {/* Review Date and Follow-up */}
                {(() => {
                  const hasFollowUp = !!followUpInstructions?.trim()?.length;
                  const reviewDate = reviewDateDisplay ? (
                    <div className={printCompact ? 'flex items-baseline gap-2 shrink-0' : undefined}>
                      <div className={`font-semibold ${printCompact ? 'shrink-0' : 'mb-1'}`}>Review Date{printCompact ? ':' : ''}</div>
                      <div className={`text-sm ${printCompact ? 'min-w-0 flex-1 [overflow-wrap:anywhere]' : ''}`}>{reviewDateDisplay}</div>
                    </div>
                  ) : null;
                  const followUp = hasFollowUp ? (
                    <div className={printCompact ? 'flex items-baseline gap-2 min-w-[55%] flex-1' : undefined}>
                      <div className={`font-semibold ${printCompact ? 'shrink-0' : 'mb-1'}`}>{printCompact ? 'Follow-up:' : 'Follow-up Instructions'}</div>
                      <div className={`text-sm whitespace-pre-wrap ${printCompact ? 'min-w-0 flex-1 [overflow-wrap:anywhere]' : ''}`}>{tt('followUpInstructions', followUpInstructions)}</div>
                    </div>
                  ) : null;
                  if (printCompact && reviewDate && followUp && !pageBreakClass(breakBeforeFollowUp)) {
                    return <div className={`${printBlockPadding} flex flex-wrap items-baseline gap-x-6 gap-y-0.5 text-sm`}>{reviewDate}{followUp}</div>;
                  }
                  return (
                    <>
                      {reviewDate ? <div className={`${printBlockPadding} ${printCompact ? 'text-sm' : ''}`}>{reviewDate}</div> : null}
                      {followUp ? <div className={`${printBlockPadding} ${printCompact ? 'text-sm' : ''} ${pageBreakClass(breakBeforeFollowUp)}`}>{followUp}</div> : null}
                    </>
                  );
                })()}

                {/* Keep the required disclaimer with the signature, independently of signature visibility. */}
                <div data-prescription-signoff className={pageBreakClass(breakBeforeSignature) || undefined} style={{ breakInside: 'avoid', pageBreakInside: 'avoid' }}>
                {isTeleVideo && <p data-tele-video-disclaimer className="mt-4 border-t pt-3 text-sm text-foreground">{TELE_VIDEO_DISCLAIMER}</p>}
                {/* Signature */}
                {includeSections.doctorSignature && (
                  <div className={`doctor-signature-block border-t ${fitToPage ? 'print-fit-sign' : printCompact ? 'pt-2 mt-2' : 'pt-6 mt-4'}`} style={{ breakInside: 'avoid', pageBreakInside: 'avoid' }}>
                    <div className="flex justify-end text-sm">
                      <div className="text-right">
                        {printedSignatureUrl ? (
                          // eslint-disable-next-line @next/next/no-img-element
                          <img data-doctor-signature src={printedSignatureUrl} alt="Doctor’s signature" width={signatureWidth} height={signatureHeight} style={{ display: 'block', width: signatureWidth, height: signatureHeight, marginLeft: 'auto', marginBottom: 4 }} />
                        ) : <div className="h-10" />}
                        {printedDoctorName && <div className="font-medium">{printedDoctorName}</div>}
                        {!printCompact && <div className="text-muted-foreground">Signature</div>}
                      </div>
                    </div>
                  </div>
                )}
                </div>
              </div>
            </div>
              </div>
            </div>
            {/* Right Sidebar Controls */}
            <div data-prescription-preview-sidebar className="print:hidden w-full sm:w-96 shrink-0 border-t sm:border-t-0 sm:border-l h-1/2 sm:h-full min-h-0 overflow-auto">
              <div data-prescription-preview-actions className="sticky top-0 z-10 flex items-center gap-2 border-b bg-background px-4 py-3">
                <TooltipProvider delayDuration={200}>
                  <Tooltip>
                    <TooltipTrigger asChild>
                      <span className="inline-flex">
                        <Button size="sm" disabled={validItems.length === 0 || savingForExport || savingFromPreview || sharingEmail || exportPreviewPending || pagedJsProcessing} onClick={printPreviewInPlace}>Print</Button>
                      </span>
                    </TooltipTrigger>
                    {validItems.length === 0 && <TooltipContent><p>Add at least one medicine to print</p></TooltipContent>}
                  </Tooltip>
                </TooltipProvider>
                <TooltipProvider delayDuration={200}>
                  <Tooltip>
                    <TooltipTrigger asChild>
                      <span className="inline-flex">
                        <Button size="sm" variant="outline" disabled={savingForExport || savingFromPreview || sharingEmail || exportPreviewPending || pagedJsProcessing} onClick={async () => {
                          try {
                            const saved = await saveBeforeExport();
                            if (!saved) return;
                            const prescId = saved.prescriptionId;
                            toast({ title: 'Generating PDF…', description: 'Capturing prescription preview.' });
                            const pdfBlob = await renderPreviewPdf();

                            const blobUrl = URL.createObjectURL(pdfBlob);
                            const a = document.createElement('a');
                            a.href = blobUrl;
                            a.download = prescriptionPdfName;
                            document.body.appendChild(a);
                            a.click();
                            a.remove();
                            URL.revokeObjectURL(blobUrl);

                            try { if (prescId) await apiClient.recordPrescriptionPrintEvent(prescId, { eventType: 'PRINT_PREVIEW_PDF' }); } catch {}
                            toast({ title: 'PDF ready', description: 'Prescription PDF downloaded.' });
                          } catch (e) {
                            console.error('PDF generation failed', e);
                            toast({ variant: 'destructive', title: 'PDF failed', description: 'Could not generate PDF. Your saved details are retained; please retry.' });
                          }
                        }}>Download PDF</Button>
                      </span>
                    </TooltipTrigger>
                    <TooltipContent><p>{readOnly ? 'Exports the saved prescription' : 'Saves the latest visit details before exporting'}</p></TooltipContent>
                  </Tooltip>
                </TooltipProvider>
                <Button size="sm" variant="ghost" className="ml-auto" onClick={() => setPreviewOpen(false)}>Close</Button>
              </div>
              <div className="p-4 space-y-4">
                <div className="space-y-3">
                  {/* Unified Pagination Info */}
                  {pagedJsProcessing && (
                    <div className="p-2 bg-info-soft border border-info-border rounded-md text-xs text-info-text">
                      <div className="flex items-center gap-2">
                        <Spinner label="Processing pagination…" />
                        <span>Processing pagination...</span>
                      </div>
                    </div>
                  )}

                  {/* Page Navigation Controls */}
                  {totalPreviewPages > 1 && (
                    <div className="space-y-2 p-3 bg-muted border border-border rounded-lg">
                      <div className="flex items-center justify-between">
                        <span className="text-sm font-medium text-foreground">Page Navigation</span>
                        <span className="text-xs text-muted-foreground">{currentPreviewPage} / {totalPreviewPages}</span>
                      </div>
                      <div className="flex gap-2">
                        <Button 
                          variant="outline" 
                          size="sm" 
                          onClick={() => setCurrentPreviewPage(p => Math.max(1, p - 1))}
                          disabled={currentPreviewPage <= 1}
                          className="flex-1"
                        >
                          ← Prev
                        </Button>
                        <Button 
                          variant="outline" 
                          size="sm" 
                          onClick={() => setCurrentPreviewPage(p => Math.min(totalPreviewPages, p + 1))}
                          disabled={currentPreviewPage >= totalPreviewPages}
                          className="flex-1"
                        >
                          Next →
                        </Button>
                      </div>
                      <div className="flex items-center gap-2">
                        <span className="text-xs text-muted-foreground">Go to:</span>
                        <input 
                          type="number" 
                          min={1} 
                          max={totalPreviewPages} 
                          value={currentPreviewPage}
                          onChange={(e) => {
                            const page = parseInt(e.target.value, 10);
                            if (page >= 1 && page <= totalPreviewPages) {
                              setCurrentPreviewPage(page);
                            }
                          }}
                          className="flex-1 px-2 py-1 text-sm border border-border rounded-md"
                        />
                      </div>
                    </div>
                  )}
                  
                  <div className="flex items-center gap-2 text-sm text-foreground">
                    <label htmlFor="rx-preview-zoom">Zoom</label>
                    <input id="rx-preview-zoom" className="flex-1" type="range" min={0.6} max={1.4} step={0.05} value={previewZoom} onChange={(e) => setPreviewZoom(Number(e.target.value))} aria-valuetext={`${Math.round(previewZoom * 100)}%`} />
                    <span className="w-10 text-right">{Math.round(previewZoom * 100)}%</span>
                  </div>
                  <details className="rounded-md border border-border text-sm text-foreground">
                    <summary className="cursor-pointer px-3 py-2 font-medium">Page setup</summary>
                    <div className="space-y-2 border-t px-3 py-3">
                    <p className="text-xs text-muted-foreground">
                      For a clean print, turn off <strong>Headers and footers</strong> under <strong>More settings</strong> in the browser&apos;s print dialog.
                    </p>
                    <div className="flex items-center justify-between">
                      <label htmlFor="rx-preview-top-margin" className="block">Top margin</label>
                      <span className="tabular-nums">{effectiveTopMarginMm} mm</span>
                    </div>
                    <input
                      id="rx-preview-top-margin"
                      aria-valuetext={`${effectiveTopMarginMm} mm`}
                      type="range"
                      min={0}
                      max={300}
                      step={1}
                      value={topMarginSliderValue}
                      onChange={(e) => setOverrideTopMarginPx(Number(e.target.value))}
                    />
                    <div className="flex items-center justify-between">
                      <label htmlFor="rx-preview-bottom-margin" className="block">Bottom margin</label>
                      <span className="tabular-nums">{effectiveBottomMarginMm} mm</span>
                    </div>
                    <input
                      id="rx-preview-bottom-margin"
                      aria-valuetext={`${effectiveBottomMarginMm} mm`}
                      type="range"
                      min={0}
                      max={200}
                      step={1}
                      value={bottomMarginSliderValue}
                      onChange={(e) => setOverrideBottomMarginPx(Number(e.target.value))}
                    />
                    <div className="flex gap-2">
                      <Button type="button" variant="outline" size="sm" onClick={() => { setOverrideTopMarginPx(null); setOverrideBottomMarginPx(null); }}>Reset margins</Button>
                    </div>
                    </div>
                  </details>
                  <div className="space-y-1">
                    <label className="flex items-center gap-2 text-sm text-foreground">
                      <input type="checkbox" checked={printCompact} disabled={fitToPage} onChange={(e) => setSpaceOptimized(e.target.checked)} />
                      Space-optimized layout
                    </label>
                    <p className="text-xs text-muted-foreground">Inline headers for patient info, vitals, diagnosis, histories, and procedures. Forces Rx table format.</p>
                  </div>
                  <div className="space-y-1">
                    <label className="flex items-center gap-2 text-sm text-foreground">
                      <input type="checkbox" checked={fitToPage} onChange={(e) => setFitToPage(e.target.checked)} />
                      Fit to 1 page
                    </label>
                    <p className="text-xs text-muted-foreground">Uses the space-optimized layout, then picks the roomiest spacing and largest text that fit on one page. Text never goes below {PRINT_FIT_MIN_FONT_PX} px. Page breaks and line spacing are set automatically.</p>
                    {fitToPage && fitResult && !pagedJsProcessing && (
                      fitResult.fits ? (
                        <p data-fit-status className="text-xs text-success-text">Fits on 1 page{fitResult.fontPx < 14 ? ` with text at ${fitResult.fontPx} px` : ''}.</p>
                      ) : (
                        <p data-fit-status role="status" className="text-xs text-warning-text">Too much content for one page at a readable size. Printing on {fitResult.pages} pages with text at {fitResult.fontPx} px.</p>
                      )
                    )}
                  </div>
                  <div className="space-y-1">
                    <span className="text-sm text-foreground">Line spacing</span>
                    <Select value={lineSpacing} onValueChange={(v: PrintLineSpacing) => setLineSpacing(v)} disabled={fitToPage}>
                      <SelectTrigger className="w-full" aria-label="Line spacing">
                        <SelectValue placeholder="Select line spacing" />
                      </SelectTrigger>
                      <SelectContent>
                        {PRINT_LINE_SPACING_OPTIONS.map((option) => (
                          <SelectItem key={option.value} value={option.value}>{option.label}</SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                    <p className="text-xs text-muted-foreground">Reduces the gap between lines on the printout. Text size stays the same.</p>
                  </div>
                  <div className="space-y-1">
                    <span className="text-sm text-foreground">Print Format</span>
                    <Select value={rxPrintFormat} onValueChange={(v: 'TEXT' | 'TABLE') => setRxPrintFormat(v)} disabled={printCompact}>
                      <SelectTrigger className="w-full" aria-label="Print format">
                        <SelectValue placeholder="Select format" />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="TABLE">Table</SelectItem>
                        <SelectItem value="TEXT" disabled={printCompact}>Text</SelectItem>
                      </SelectContent>
                    </Select>
                  </div>
                  <div className="space-y-1">
                    <span className="text-sm text-foreground">Letterhead</span>
                    <Select value={letterheadOption} onValueChange={(v: 'default' | 'none') => setLetterheadOption(v)}>
                      <SelectTrigger className="w-full" aria-label="Letterhead">
                        <SelectValue placeholder="Select letterhead" />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="default">Letterhead ({letterheadLabel})</SelectItem>
                        <SelectItem value="none">None (Plain)</SelectItem>
                      </SelectContent>
                    </Select>
                    <p className="text-xs text-muted-foreground">Applies to preview and PDF download.</p>
                  </div>
                  <div className="space-y-1">
                    <span className="text-sm text-foreground">Page Breaks</span>
                    <div className="space-y-2 text-sm text-foreground">
                      <label className="flex items-center gap-2"><input type="checkbox" checked={breakBeforeMedications} disabled={fitToPage} onChange={(e) => setBreakBeforeMedications(e.target.checked)} /> Break before Rx</label>
                      <label className="flex items-center gap-2"><input type="checkbox" checked={breakBeforeInvestigations} disabled={fitToPage} onChange={(e) => setBreakBeforeInvestigations(e.target.checked)} /> Break before Investigations</label>
                      <label className="flex items-center gap-2"><input type="checkbox" checked={breakBeforeFollowUp} disabled={fitToPage} onChange={(e) => setBreakBeforeFollowUp(e.target.checked)} /> Break before Follow-up</label>
                      <label className="flex items-center gap-2"><input type="checkbox" checked={breakBeforeSignature} disabled={fitToPage} onChange={(e) => setBreakBeforeSignature(e.target.checked)} /> Break before Signature</label>
                      <label className="flex items-center gap-2"><input type="checkbox" checked={avoidBreakInsideTables} onChange={(e) => setAvoidBreakInsideTables(e.target.checked)} /> Avoid breaks inside tables</label>
                    </div>
                  </div>
                  <div className="space-y-1">
                    <span className="text-sm text-foreground">Printer profile</span>
                    <Select value={activeProfileId || ''} onValueChange={(v: string) => setActiveProfileId(v)}>
                      <SelectTrigger className="w-full" aria-label="Printer profile">
                        <SelectValue placeholder="Select profile" />
                      </SelectTrigger>
                      <SelectContent>
                        {printerProfiles.map((p: any) => (
                          <SelectItem key={p.id} value={p.id}>{p.name}{p.isDefault ? ' (Default)' : ''}</SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>
                  <label className="text-sm text-foreground flex items-center gap-2">
                    <input type="checkbox" checked={showRefillStamp} onChange={(e) => setShowRefillStamp(e.target.checked)} />
                    Refill stamp
                  </label>
                  <label className="text-sm text-foreground flex items-center gap-2">
                    <input type="checkbox" checked={showSignature} disabled={savingForExport || sharingEmail || (!showSignature && (signatureLoading || !signatureUrl))} onChange={event => setShowSignature(event.target.checked)} aria-describedby="signature-preview-help" />
                    Show signature
                  </label>
                  <div id="signature-preview-help" className="text-xs text-muted-foreground">
                    {signatureLoading ? 'Loading signature…' : signatureError ? (
                      <><span role="alert">{signatureError}</span> <button type="button" className="underline" onClick={reloadSignature}>Retry</button></>
                    ) : !signatureUrl ? 'No signature uploaded. The doctor can add one in My Settings → Doctor signature.' : 'Remembered for this doctor on this browser. Applies to print, PDF, WhatsApp and Email.'}
                  </div>
                </div>
                <div className="pt-2 grid grid-cols-2 gap-2">
                  {!readOnly && (
                    <Button
                      className="col-span-2 bg-success hover:bg-success/90 text-white"
                      disabled={!canCreate || savingFromPreview || savingForExport}
                      onClick={() => void create(true)}
                    >
                      {savingFromPreview ? 'Saving…' : canCreate ? 'Save Prescription' : 'Add medications to save'}
                    </Button>
                  )}
                  <Button variant="outline" onClick={() => void openInteractions()}>Interactions</Button>
                  <TooltipProvider delayDuration={200}>
                    <Tooltip>
                      <TooltipTrigger asChild>
                        <span className={!hasSavedPrescription ? 'cursor-not-allowed' : ''}>
                          <Button variant="secondary" disabled={!hasSavedPrescription || savingForExport || savingFromPreview || sharingEmail || exportPreviewPending || pagedJsProcessing} className={!hasSavedPrescription ? 'pointer-events-none opacity-50' : ''} onClick={async () => {
                            setSharingEmail(true);
                            try {
                              const to = (visitData?.patient?.email || patientData?.email)?.trim();
                              if (!to) throw new Error('Patient has no email address on file.');
                              const saved = await saveBeforeExport();
                              if (!saved?.prescriptionId) return;
                              const pdfBlob = await renderPreviewPdf();
                              const file = new File([pdfBlob], prescriptionPdfName, { type: 'application/pdf' });
                              await apiClient.sharePrescriptionPreview(saved.prescriptionId, file, { channel: 'EMAIL', to, message: 'Your prescription is attached.' });
                              toast({ title: 'Email sent', description: 'Prescription PDF sent by email.' });
                            } catch (e) {
                              toast({ variant: 'destructive', title: 'Email failed', description: getErrorMessage(e) || 'Could not send email.' });
                            } finally {
                              setSharingEmail(false);
                            }
                          }}>{sharingEmail ? 'Sending…' : 'Email'}</Button>
                        </span>
                      </TooltipTrigger>
                      {!hasSavedPrescription && <TooltipContent><p>Save the prescription first</p></TooltipContent>}
                    </Tooltip>
                  </TooltipProvider>
                  <TooltipProvider delayDuration={200}>
                    <Tooltip>
                      <TooltipTrigger asChild>
                        <span >
                          <Button variant="secondary" disabled={savingForExport || savingFromPreview || sharingEmail || exportPreviewPending || pagedJsProcessing} onClick={async () => {
                            try {
                              const saved = await saveBeforeExport();
                              if (!saved) return;
                              const prescId = saved.prescriptionId;
                              const phone = (visitData?.patient?.phone || patientData?.phone || '').replace(/\s+/g, '');
                              if (!phone) {
                                toast({ variant: 'destructive', title: 'No phone number', description: 'Patient has no phone number on file.' });
                                return;
                              }
                              toast({ title: 'Generating PDF…', description: 'Preparing prescription for WhatsApp.' });
                              const fileName = prescriptionPdfName;
                              const pdfBlob = await renderPreviewPdf();

                              try { if (prescId) await apiClient.recordPrescriptionPrintEvent(prescId, { eventType: 'WHATSAPP_SHARE' }); } catch {}

                              const pdfFile = new File([pdfBlob], fileName, { type: 'application/pdf' });
                              const canShareFile = typeof navigator.share === 'function' && typeof navigator.canShare === 'function' && navigator.canShare({ files: [pdfFile] });

                              if (canShareFile) {
                                await navigator.share({ files: [pdfFile], title: 'Prescription', text: 'Your prescription is ready.' });
                                toast({ title: 'Shared', description: 'Prescription shared successfully.' });
                              } else {
                                const a = document.createElement('a');
                                a.href = URL.createObjectURL(pdfBlob);
                                a.download = fileName;
                                document.body.appendChild(a);
                                a.click();
                                a.remove();
                                URL.revokeObjectURL(a.href);

                                const indianMobile = localMobile(phone);
                                const digits = indianMobile ? `91${indianMobile}` : phone.replace(/[^\d]/g, '');
                                window.open(`https://wa.me/${digits}?text=${encodeURIComponent('Hi, please find your prescription attached.')}`, '_blank');
                                toast({ title: 'PDF downloaded', description: 'Attach the downloaded PDF in the WhatsApp chat that just opened.' });
                              }
                            } catch (e: any) {
                              if (e?.name === 'AbortError') return;
                              console.error('WhatsApp share failed', e);
                              toast({ variant: 'destructive', title: 'WhatsApp failed', description: 'Could not share prescription PDF.' });
                            }
                          }}>
                            <svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="currentColor" className="mr-1"><path d="M17.472 14.382c-.297-.149-1.758-.867-2.03-.967-.273-.099-.471-.148-.67.15-.197.297-.767.966-.94 1.164-.173.199-.347.223-.644.075-.297-.15-1.255-.463-2.39-1.475-.883-.788-1.48-1.761-1.653-2.059-.173-.297-.018-.458.13-.606.134-.133.298-.347.446-.52.149-.174.198-.298.298-.497.099-.198.05-.371-.025-.52-.075-.149-.669-1.612-.916-2.207-.242-.579-.487-.5-.669-.51-.173-.008-.371-.01-.57-.01-.198 0-.52.074-.792.372-.272.297-1.04 1.016-1.04 2.479 0 1.462 1.065 2.875 1.213 3.074.149.198 2.096 3.2 5.077 4.487.709.306 1.262.489 1.694.625.712.227 1.36.195 1.871.118.571-.085 1.758-.719 2.006-1.413.248-.694.248-1.289.173-1.413-.074-.124-.272-.198-.57-.347m-5.421 7.403h-.004a9.87 9.87 0 01-5.031-1.378l-.361-.214-3.741.982.998-3.648-.235-.374a9.86 9.86 0 01-1.51-5.26c.001-5.45 4.436-9.884 9.888-9.884 2.64 0 5.122 1.03 6.988 2.898a9.825 9.825 0 012.893 6.994c-.003 5.45-4.437 9.884-9.885 9.884m8.413-18.297A11.815 11.815 0 0012.05 0C5.495 0 .16 5.335.157 11.892c0 2.096.547 4.142 1.588 5.945L.057 24l6.305-1.654a11.882 11.882 0 005.683 1.448h.005c6.554 0 11.89-5.335 11.893-11.893a11.821 11.821 0 00-3.48-8.413z"/></svg>
                            PDF via WhatsApp
                          </Button>
                        </span>
                      </TooltipTrigger>
                      <TooltipContent><p>{readOnly ? 'Exports the saved prescription' : 'Saves the latest visit details before exporting'}</p></TooltipContent>
                    </Tooltip>
                  </TooltipProvider>
                  <Button variant="ghost" className="col-span-2" onClick={() => document.body.classList.toggle('high-contrast')}>High contrast</Button>
            </div>
            </div>
            </div>
            </div>
          </DialogContent>
        </Dialog>
        <Dialog open={interactionsOpen} onOpenChange={setInteractionsOpen}>
          <DialogContent className="sm:max-w-xl">
            <DialogHeader>
              <DialogTitle>Interaction Summary</DialogTitle>
              <DialogDescription>Preview potential interactions based on current items.</DialogDescription>
            </DialogHeader>
            <div className="max-h-[60vh] overflow-auto text-sm">
              {interactions === 'failed' ? (
                <div role="alert" className="flex items-center justify-between gap-3 rounded-md border border-destructive-border bg-destructive-soft p-3 text-destructive-text">
                  <span>Couldn’t check interactions. This is not an all-clear.</span>
                  <Button size="sm" variant="outline" onClick={() => void openInteractions()}>Retry</Button>
                </div>
              ) : interactions.length === 0 ? (
                <div className="text-muted-foreground">No interactions found.</div>
              ) : (
                <ul className="space-y-2">
                  {interactions.map((it, idx) => (
                    <li key={`ix-${idx}`} className="border rounded-md p-2">
                      <div className="font-medium">{it.drug1} × {it.drug2}</div>
                      <div className="text-xs text-muted-foreground">Severity: {it.severity}</div>
                      <div className="mt-1">{it.description}</div>
                      {it.recommendation && <div className="mt-1 text-xs text-foreground">Recommendation: {it.recommendation}</div>}
                    </li>
                  ))}
                </ul>
              )}
            </div>
            <DialogFooter>
              <Button variant="outline" onClick={() => setInteractionsOpen(false)}>Close</Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
        {/* New Template Dialog */}
        <Dialog open={newTemplateOpen} onOpenChange={(open: boolean) => {
          setNewTemplateOpen(open);
          if (!open) {
            setNewTplName('');
            setNewTplNameError('');
            setNewTplChiefComplaints('');
            setNewTplDiagnosis('');
            setNewTplExObjective('');
            setNewTplSkinType('');
            setNewTplMorphology(new Set());
            setNewTplDistribution(new Set());
            setNewTplItchScore('');
            setNewTplSkinConcerns(new Set());
            setNewTplItems([{ drugName: '', dosage: '', dosageUnit: 'TABLET', frequency: 'ONCE_DAILY', duration: '', durationUnit: 'DAYS', route: '', instructions: '' }]);
          }
        }}>
          <DialogContent className="sm:max-w-5xl xl:max-w-6xl w-full max-h-[90vh] overflow-auto">
            <DialogHeader>
              <DialogTitle>Create New Template</DialogTitle>
              <DialogDescription>Define a reusable template for Chief Complaints, Diagnosis, On Examination, and Treatment.</DialogDescription>
            </DialogHeader>
            <div className="space-y-4">
              <div>
                <label className="text-xs text-muted-foreground">Name</label>
                <Input 
                  value={newTplName} 
                  onChange={(e) => { setNewTplName(e.target.value); if (newTplNameError) setNewTplNameError(''); }} 
                  placeholder="e.g., Acne follow-up (Derm)"
                  aria-invalid={!!newTplNameError}
                  aria-describedby={newTplNameError ? 'new-tpl-name-error' : undefined}
                />
                {newTplNameError ? (
                  <p id="new-tpl-name-error" className="text-sm text-destructive-text">{newTplNameError}</p>
                ) : null}
              </div>
              <div>
                <label className="text-xs text-muted-foreground">Chief Complaints</label>
                <Textarea rows={2} value={newTplChiefComplaints} onChange={(e) => setNewTplChiefComplaints(e.target.value)} />
              </div>
              <div>
                <label className="text-xs text-muted-foreground">Diagnosis</label>
                <Input value={newTplDiagnosis} onChange={(e) => setNewTplDiagnosis(e.target.value)} placeholder="e.g., Acne vulgaris" />
              </div>
              <div className="space-y-2">
                <div className="text-sm font-medium">On Examination</div>
                <div>
                  <label className="text-xs text-muted-foreground">General Appearance</label>
                  <Textarea rows={2} value={newTplExObjective} onChange={(e) => setNewTplExObjective(e.target.value)} />
                </div>
                <div className="grid grid-cols-1 md:grid-cols-3 gap-2">
                  <div>
                    <label htmlFor="rx-template-skin-type" className="text-xs text-muted-foreground">Skin Type</label>
                    <Select value={newTplSkinType} onValueChange={setNewTplSkinType}>
                      <SelectTrigger id="rx-template-skin-type"><SelectValue placeholder="Select" /></SelectTrigger>
                      <SelectContent>
                        {FITZPATRICK.map((s) => (<SelectItem key={s} value={s}>{s}</SelectItem>))}
                      </SelectContent>
                    </Select>
                  </div>
                  <div className="md:col-span-1">
                    <label className="text-xs text-muted-foreground">Itch Score (0-10)</label>
                    <Input value={newTplItchScore} onChange={(e) => setNewTplItchScore(e.target.value)} placeholder="e.g., 4" />
                  </div>
                </div>
                <div>
                  <div className="text-xs text-muted-foreground mb-1">Morphology</div>
                  <div className="flex flex-wrap gap-2">
                    {MORPHOLOGY.map(m => (
                      <Button key={m} type="button" variant={newTplMorphology.has(m) ? 'default' : 'outline'} aria-pressed={newTplMorphology.has(m)} size="sm" onClick={() => toggleSet(newTplMorphology, m, setNewTplMorphology)}>{m}</Button>
                    ))}
                  </div>
                </div>
                <div>
                  <div className="text-xs text-muted-foreground mb-1">Distribution</div>
                  <div className="flex flex-wrap gap-2">
                    {DISTRIBUTION.map(d => (
                      <Button key={d} type="button" variant={newTplDistribution.has(d) ? 'default' : 'outline'} aria-pressed={newTplDistribution.has(d)} size="sm" onClick={() => toggleSet(newTplDistribution, d, setNewTplDistribution)}>{d}</Button>
                    ))}
                  </div>
                </div>
                <div>
                  <div className="text-xs text-muted-foreground mb-1">Skin Concerns</div>
                  <div className="flex flex-wrap gap-2">
                    {SKIN_CONCERNS.map((c) => (
                      <Button key={c} type="button" variant={newTplSkinConcerns.has(c) ? 'default' : 'outline'} aria-pressed={newTplSkinConcerns.has(c)} size="sm" onClick={() => toggleSet(newTplSkinConcerns, c, setNewTplSkinConcerns)}>{c}</Button>
                    ))}
                  </div>
                </div>
                </div>
              </div>
              <div className="space-y-3">
                <div>
                  <label className="text-sm text-foreground">Add Medicine</label>
                  <Input 
                    key="newtpl-drug-search"
                    autoComplete="off"
                    placeholder="Search drug name or brand (min 2 chars)" 
                    value={newTplDrugQuery}
                    onChange={(e) => setNewTplDrugQuery(e.target.value)}
                  />
                  {newTplDrugQuery.trim().length >= 2 && (
                    <div className="mt-2 border rounded-md divide-y max-h-48 overflow-auto" onMouseDown={(e) => e.preventDefault()}>
                      {newTplLoadingDrugs && (
                        <div className="px-3 py-2 text-xs text-muted-foreground">Searching…</div>
                      )}
                      {!newTplLoadingDrugs && newTplDrugResults.length === 0 && (
                        <div className="px-3 py-2 text-xs text-muted-foreground">No results</div>
                      )}
                      {!newTplLoadingDrugs && newTplDrugResults.length > 0 && (
                        <>
                          {newTplDrugResults.map((d: any, index: number) => (
                            <div 
                              key={`${d.id}-${d.name}`} 
                              className={`px-3 py-2 text-sm flex items-center justify-between hover:bg-accent ${
                                index === 0 ? 'bg-success-soft' :
                                index < 3 ? 'bg-info-soft' : ''
                              }`}
                              onMouseEnter={() => prefetchDrugStockById(d.id, d.inventoryItemId)}
                            >
                              <div className="flex-1">
                                <div className="font-medium">{d.name}</div>
                                <div className="text-xs text-muted-foreground">{d.manufacturer || d.manufacturerName || d.genericName || ''} {d.packSizeLabel ? ` • ${d.packSizeLabel}` : ''}</div>
                              </div>
                              <Button size="sm" variant="outline" onClick={() => { addItemFromDrugToNewTpl(d); }}>Add</Button>
                            </div>
                          ))}
                        </>
                      )}
                    </div>
                  )}
                </div>
                <div className="flex justify-between items-center">
                  <div className="text-sm text-muted-foreground">Total items: {newTplItems.length}</div>
                  <Button size="sm" variant="outline" onClick={addNewTplItem}>Add Row</Button>
                </div>
                <div className={`${rxTemplate.wrapper} border rounded-md`}>
                  <table data-own-cell-spacing className={rxTemplate.table}>
                    <colgroup className={rxTemplate.columns}>
                      <col className="w-[22%]" />
                      <col className="w-[16.5rem]" />
                      <col className="w-[11.25rem]" />
                      <col className="w-[10.5rem]" />
                      <col />
                      <col className="w-[6rem]" />
                    </colgroup>
                    <thead className={rxTemplate.head}>
                      <tr className={rxTemplate.headRow}>
                        <th className={`${rxTemplate.medicine} text-left font-medium`}>Medicine</th>
                        <th className={`${rxTemplate.frequency} text-left font-medium`}>Frequency (0-1-0)</th>
                        <th className={`${rxTemplate.when} text-left font-medium`}>When</th>
                        <th className={`${rxTemplate.duration} text-left font-medium`}>Duration</th>
                        <th className={`${rxTemplate.instructions} text-left font-medium`}>Instructions</th>
                        <th className={`${rxTemplate.actionsHead} text-right font-medium`}>Actions</th>
                      </tr>
                    </thead>
                    <tbody className={rxTemplate.body}>
                      {newTplItems.length === 0 && (
                        <tr>
                          <td colSpan={6} className={rxTemplate.empty}>No items added yet</td>
                        </tr>
                      )}
                      {newTplItems.map((it: any, idx: number) => (
                        <tr key={`newtpl-row-${idx}`} className={rxTemplate.row}>
                          <td className={rxTemplate.medicine}>
                            <Input ref={(el) => { newTplMedicineRefs.current[idx] = el; }} value={it.drugName} onChange={(e) => updateNewTplItem(idx, { drugName: e.target.value })} placeholder="Medicine name" />
                          </td>
                          <td className={rxTemplate.frequency}>
                            <div className="grid grid-cols-[5.75rem_minmax(0,1fr)] gap-1">
                              <Select value={it.dosePattern || ''} onValueChange={(v: string) => {
                                if (v === '__CUSTOM__') { openCustomDialog('dosePattern', idx, true); return; }
                                const inferred = inferFrequencyFromDosePattern(v);
                                const inferredTiming = inferTimingFromDosePattern(v);
                                const patch: any = { dosePattern: v, frequency: inferred || v };
                                const effectiveFreq = inferred || it.frequency;
                                const allowedTimings = getTimingOptionsForFrequency(effectiveFreq);
                                if (!it.timing && inferredTiming && allowedTimings.includes(inferredTiming)) {
                                  patch.timing = inferredTiming;
                                }
                                updateNewTplItem(idx, patch);
                              }}>
                                <SelectTrigger className={rxSelect} aria-label={`Dose pattern for ${rowDescription(it.drugName, idx)}`}><SelectValue placeholder="Pattern" /></SelectTrigger>
                                <SelectContent>
                                  {dosePatternOptions.map(p => (
                                    <SelectItem key={p} value={p}>{prescriptionLabel('frequency', p)}</SelectItem>
                                  ))}
                                  <SelectItem value="__CUSTOM__" className="text-info-text border-t mt-1 pt-1">+ Custom...</SelectItem>
                                </SelectContent>
                              </Select>
                              <Select value={it.frequency} onValueChange={(v: Frequency) => {
                                if (v === '__CUSTOM__') { openCustomDialog('frequency', idx, true); return; }
                                const patch: Partial<PrescriptionItemForm> = { frequency: v };
                                const allowed = getTimingOptionsForFrequency(v);
                                if (it.timing && !allowed.includes(it.timing)) patch.timing = '';
                                updateNewTplItem(idx, patch);
                              }}>
                                <SelectTrigger className={rxSelect} aria-label={`Frequency for ${rowDescription(it.drugName, idx)}`}><SelectValue /></SelectTrigger>
                                <SelectContent>
                                  {frequencyOptions.map(f => (
                                    <SelectItem key={f} value={f}>{prescriptionLabel('frequency', f)}</SelectItem>
                                  ))}
                                  <SelectItem value="__CUSTOM__" className="text-info-text border-t mt-1 pt-1">+ Custom...</SelectItem>
                                </SelectContent>
                              </Select>
                            </div>
                          </td>
                          <td className={rxTemplate.when}>
                            <Select value={it.timing || ''} onValueChange={(v: string) => {
                              if (v === '__CUSTOM__') { openCustomDialog('timing', idx, true); return; }
                              updateNewTplItem(idx, { timing: v });
                            }}>
                              <SelectTrigger className={rxSelect} aria-label={`When for ${rowDescription(it.drugName, idx)}`}><SelectValue placeholder="When" /></SelectTrigger>
                              <SelectContent>
                                {getTimingOptionsForFrequency(it.frequency).map(t => (
                                  <SelectItem key={t} value={t}>{t}</SelectItem>
                                ))}
                                <SelectItem value="__CUSTOM__" className="text-info-text border-t mt-1 pt-1">+ Custom...</SelectItem>
                              </SelectContent>
                            </Select>
                          </td>
                          <td className={rxTemplate.duration}>
                            <div className="flex items-start gap-1">
                              <Input type="number" className="w-10 shrink-0 px-1 text-center [appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none" aria-label={`Duration for ${it.drugName || 'new medicine'}`} value={it.duration ?? ''} onChange={(e) => updateNewTplItem(idx, { duration: e.target.value === '' ? '' : Number(e.target.value) })} placeholder="#" />
                              <Select value={it.durationUnit} onValueChange={(v: DurationUnit) => {
                                if (v === '__CUSTOM__') { openCustomDialog('durationUnit', idx, true); return; }
                                updateNewTplItem(idx, { durationUnit: v });
                              }}>
                                <SelectTrigger className={`${rxSelect} min-w-0 flex-1`} aria-label={`Duration unit for ${rowDescription(it.drugName, idx)}`}><SelectValue /></SelectTrigger>
                                <SelectContent>
                                  {durationUnitOptions.map(u => (
                                    <SelectItem key={u} value={u}>{prescriptionLabel('durationUnit', u)}</SelectItem>
                                  ))}
                                  <SelectItem value="__CUSTOM__" className="text-info-text border-t mt-1 pt-1">+ Custom...</SelectItem>
                                </SelectContent>
                              </Select>
                            </div>
                          </td>
                          <td className={rxTemplate.instructions}>
                            <WrappingTextField aria-label={`Instructions for ${it.drugName || 'new medicine'}`} value={it.instructions || ''} onValueChange={(value) => updateNewTplItem(idx, { instructions: value })} placeholder="e.g., Avoid alcohol" />
                          </td>
                          <td className={rxTemplate.actions}>
                            <div className="flex items-start justify-end gap-1">
                              <AddRowBelowButton medicineName={it.drugName} index={idx} onClick={() => insertNewTplRowBelow(idx)} />
                              <RemoveRowButton medicineName={it.drugName} index={idx} onClick={() => removeNewTplRxItem(idx)} />
                            </div>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            <DialogFooter>
              <Button variant="outline" onClick={() => setNewTemplateOpen(false)}>Cancel</Button>
              <Button
                disabled={creatingTemplate}
                onClick={async () => {
                  const name = newTplName.trim();
                  if (!name) {
                    toast({ variant: 'warning', title: 'Name required', description: 'Please enter a template name.' });
                    setNewTplNameError('Template name is required');
                    return;
                  }
                  const payload: any = {
                    name,
                    description: '',
                    items: newTplItems.filter(it => (it.drugName || '').trim()).map(it => ({
                      drugName: it.drugName,
                      dosage: it.dosage === '' || it.dosage == null ? undefined : Number(it.dosage),
                      dosageUnit: it.dosageUnit || 'TABLET',
                      frequency: it.frequency || 'ONCE_DAILY',
                      duration: it.duration === '' ? undefined : Number(it.duration),
                      durationUnit: it.durationUnit || 'DAYS',
                      route: it.route || undefined,
                      instructions: it.instructions || undefined,
                    })),
                    category: 'Dermatology',
                    specialty: 'Dermatology',
                    isPublic: true,
                    metadata: {
                      chiefComplaints: newTplChiefComplaints || undefined,
                      diagnosis: newTplDiagnosis || undefined,
                      examination: {
                        generalAppearance: newTplExObjective || undefined,
                        dermatology: {
                          skinType: newTplSkinType || undefined,
                          morphology: Array.from(newTplMorphology),
                          distribution: Array.from(newTplDistribution),
                          acneSeverity: undefined,
                          itchScore: newTplItchScore ? Number(newTplItchScore) : undefined,
                          skinConcerns: Array.from(newTplSkinConcerns),
                        }
                      },
                    },
                  };
                  try {
                    setCreatingTemplate(true);
                    const idemKey = `tpl-${name}-${String(Date.now())}`;
                    const doCreate = async () => {
                      await apiClient.post('/prescriptions/templates', payload, { idempotencyKey: idemKey });
                      await loadTemplates();
                      toast({ variant: 'success', title: 'Template created', description: 'New template is ready to use.' });
                      setNewTemplateOpen(false);
                      setNewTplName('');
                      setNewTplNameError('');
                    };
                    await doCreate();
                  } catch (e: any) {
                    // Inline highlighting on common errors
                    if (e?.status === 409) {
                      setNewTplNameError('A template with this name already exists.');
                    } else if (e?.status === 400) {
                      const msg = getErrorMessage(e);
                      if (msg && /name/i.test(String(msg))) setNewTplNameError(msg);
                    }
                    showTemplateCreateError(e, async () => {
                      try {
                        await apiClient.createPrescriptionTemplate(payload);
                        await loadTemplates();
                        toast({ variant: 'success', title: 'Template created', description: 'New template is ready to use.' });
                        setNewTemplateOpen(false);
                        setNewTplName('');
                        setNewTplNameError('');
                      } catch (err) {
                        showTemplateCreateError(err);
                      }
                    });
                  } finally {
                    setCreatingTemplate(false);
                  }
                }}
              >
                Create Template
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
        <Dialog
          open={fieldTemplatePromptOpen}
          onOpenChange={(open: boolean) => {
            setFieldTemplatePromptOpen(open);
            if (!open) setFieldTemplateName('');
          }}
        >
          <DialogContent>
            <DialogHeader>
              <DialogTitle>Save Fields as Template</DialogTitle>
              <DialogDescription>Save only Chief Complaints, Diagnosis, and Examination as a reusable template on this device.</DialogDescription>
            </DialogHeader>
            <div className="space-y-3">
              <Input
                placeholder="E.g., Derm Fields: Acne follow-up"
                value={fieldTemplateName}
                onChange={(e) => setFieldTemplateName(e.target.value)}
                autoFocus
              />
            </div>
            <DialogFooter>
              <Button
                variant="outline"
                onClick={() => {
                  setFieldTemplatePromptOpen(false);
                  setFieldTemplateName('');
                }}
              >
                Cancel
              </Button>
              <Button
                onClick={async () => {
                  const trimmed = fieldTemplateName.trim();
                  if (!trimmed) {
                    toast({
                      variant: 'warning',
                      title: 'Template name required',
                      description: 'Please enter a name for the fields template.',
                    });
                    return;
                  }
                  await persistLocalFieldTemplate(trimmed);
                  setFieldTemplatePromptOpen(false);
                  setFieldTemplateName('');
                }}
              >
                Save Fields Template
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>

        <Dialog open={confirmPharmacy.open} onOpenChange={(open: boolean) => setConfirmPharmacy((prev) => ({ ...prev, open }))}>
          <DialogContent>
            <DialogHeader>
              <DialogTitle>Go to Pharmacy?</DialogTitle>
              <DialogDescription>
                {confirmPharmacy.summary?.medicationsCount || 0} medications were added to this prescription. Continue to
                the pharmacy module to bill them now?
              </DialogDescription>
            </DialogHeader>
            <DialogFooter>
              <Button
                variant="outline"
                onClick={() => setConfirmPharmacy({ open: false, prescriptionId: '', summary: null })}
              >
                Stay Here
              </Button>
              <Button
                onClick={() => {
                  if (!confirmPharmacy.prescriptionId) {
                    setConfirmPharmacy({ open: false, prescriptionId: '', summary: null });
                    return;
                  }
                  const url = billHref({ prefill: { patientId, prescriptionId: confirmPharmacy.prescriptionId, doctorId } });
                  window.location.href = url;
                }}
              >
                Yes, go to Pharmacy
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>

        <Dialog
          open={templatePromptOpen}
          onOpenChange={(open: boolean) => {
            setTemplatePromptOpen(open);
            if (!open) setTemplateName('');
          }}
        >
          <DialogContent>
            <DialogHeader>
              <DialogTitle>Save as Template</DialogTitle>
              <DialogDescription>Provide a name to reuse this prescription layout later.</DialogDescription>
            </DialogHeader>
            <div className="space-y-3">
              <Input
                placeholder="Dermatology follow-up"
                value={templateName}
              onChange={(e) => { setTemplateName(e.target.value); if (templateNameError) setTemplateNameError(''); }}
                autoFocus
              aria-invalid={!!templateNameError}
              aria-describedby={templateNameError ? 'template-name-error' : undefined}
              />
            {templateNameError ? (
              <p id="template-name-error" className="text-sm text-destructive-text">{templateNameError}</p>
            ) : null}
            </div>
            <DialogFooter>
              <Button
                variant="outline"
                onClick={() => {
                  setTemplatePromptOpen(false);
                  setTemplateName('');
                setTemplateNameError('');
                }}
              >
                Cancel
              </Button>
              <Button
                disabled={creatingTemplate}
                onClick={async () => {
                  const trimmed = templateName.trim();
                  if (!trimmed) {
                    toast({
                      variant: 'warning',
                      title: 'Template name required',
                      description: 'Please enter a name for the template.',
                    });
                  setTemplateNameError('Template name is required');
                    return;
                  }
                  await persistTemplate(trimmed);
                  setTemplatePromptOpen(false);
                  setTemplateName('');
                setTemplateNameError('');
                }}
              >
                Save Template
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      </div>

      {/* Fixed position drug search dropdown - rendered outside table structure */}
      {drugListOpen && activeSearchRow !== null && dropdownPosition && (
        <div 
          className="fixed z-[10000] bg-popover text-popover-foreground border-2 border-info rounded-lg shadow-sm overflow-auto"
          style={{ 
            ...dropdownPosition,
            boxShadow: '0 25px 50px -12px rgba(0, 0, 0, 0.5)'
          }}
          onMouseDown={(e) => e.preventDefault()}
        >
          {!activeDrugMatches && (
            <div className="px-3 py-2 text-xs text-muted-foreground">Searching…</div>
          )}
          {activeDrugMatches?.length === 0 && (
            <div className="px-3 py-2 text-xs text-muted-foreground">No results found</div>
          )}
          <div id="rx-drug-listbox" role="listbox" aria-label="Medicine matches">
            {(activeDrugMatches ?? []).map((d: any, index: number) => (
              <div 
                key={`${d.id}-${d.name}`} 
                id={drugOptionId(index)}
                role="option"
                aria-selected={index === activeDrugOption}
                className={`px-3 py-2 text-sm flex items-center justify-between hover:bg-accent aria-selected:bg-accent aria-selected:ring-2 aria-selected:ring-inset aria-selected:ring-ring cursor-pointer border-b last:border-b-0 ${
                  index === 0 ? 'bg-success-soft' :
                  index < 3 ? 'bg-info-soft' : ''
                }`}
                onMouseEnter={() => { setActiveDrugOption(index); prefetchDrugStockById(d.id, d.inventoryItemId); }}
                onClick={() => { addItemFromDrugToRow(activeSearchRow, d); }}
                title={((): string => {
                  const stock = drugStockByKey[d.inventoryItemId ? `inventory:${d.inventoryItemId}` : `id:${d.id}`] ?? d.totalStock;
                  if (stock === undefined) return 'Checking stock…';
                  return `Remaining stock: ${stock ?? '—'}`;
                })()}
              >
                <div className="flex-1">
                  <div className="flex items-center">
                    <div className="font-medium">
                      {highlightMatch(d.name, rowDrugQueries[activeSearchRow])}
                    </div>
                    {getRelevanceBadge(activeDrugMatches ?? [], index)}
                  </div>
                  {d.strengthMissing && <div className="text-xs text-warning-text">Strength missing</div>}
                  <div className="text-xs text-muted-foreground">
                    {highlightMatch(d.manufacturer || d.manufacturerName || d.genericName || '', rowDrugQueries[activeSearchRow])}
                    {d.packSizeLabel ? ` • ${d.packSizeLabel}` : ''}
                  </div>
                  <div className="text-xs mt-0.5">
                    <span className="text-muted-foreground">Stock:</span>{' '}
                    {(() => {
                      const stock = drugStockByKey[d.inventoryItemId ? `inventory:${d.inventoryItemId}` : `id:${d.id}`] ?? d.totalStock;
                      return stock != null
                        ? <span className={stock <= 5 ? 'text-destructive-text' : 'text-foreground'}>{stock}</span>
                        : <span className="text-muted-foreground">—</span>;
                    })()}
                  </div>
                </div>
                <Button
                  size="sm"
                  variant="outline"
                  onClick={(e) => { e.stopPropagation(); addItemFromDrugToRow(activeSearchRow, d); }}
                >
                  Select
                </Button>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

export default React.memo(PrescriptionBuilder);
