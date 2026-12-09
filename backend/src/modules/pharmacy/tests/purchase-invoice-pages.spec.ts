import { HttpException } from '@nestjs/common';
import sharp from 'sharp';
import { PharmacyPurchaseInvoiceService } from '../pharmacy-purchase-invoice.service';
import { PURCHASE_INVOICE_EXTRACTION_PROMPT, PURCHASE_INVOICE_VERIFICATION_PROMPT } from '../purchase-invoice-ocr.prompts';
import { scanProgress, trackScan } from '../purchase-scan-progress';

jest.mock('../../../shared/codex/codex-oauth', () => ({
  extractWithCodexOAuth: jest.fn(),
  purchaseOcrCodexConfig: () => ({ model: 'test', reasoningEffort: 'medium' }),
}));
import { extractWithCodexOAuth } from '../../../shared/codex/codex-oauth';

const photo = async (background: string, width = 640, height = 900) => ({
  originalname: `${background}.png`, mimetype: 'image/png',
  buffer: await sharp({ create: { width, height, channels: 3, background } }).png().toBuffer(),
} as Express.Multer.File);

const twoPagePdf = { originalname: 'two.pdf', mimetype: 'application/pdf', buffer: Buffer.from('%PDF two pages') } as Express.Multer.File;

const renderedPdf = (pages: Buffer[]) => Object.assign((async function* () { yield* pages; })(), { length: pages.length });

describe('Multi-page purchase invoice intake', () => {
  let service: PharmacyPurchaseInvoiceService;
  let archived: Express.Multer.File[];

  beforeEach(() => {
    jest.mocked(extractWithCodexOAuth).mockReset().mockResolvedValue(JSON.stringify({ draft: { items: [] } }));
    delete process.env.PHARMACY_PURCHASE_OCR_MAX_PAGES;
    archived = [];
    service = new PharmacyPurchaseInvoiceService({} as any);
    jest.spyOn(service, 'archiveOriginal').mockImplementation(async file => {
      archived.push(file);
      return { id: `doc-${archived.length}`, purchaseInvoiceId: null } as any;
    });
    jest.spyOn(service as any, 'extractArchivedDocument').mockImplementation(async (file: any, branchId: any, sourceDocument: any) =>
      ({ ...(await service.extractDocumentDraft(file, branchId)), sourceDocument }));
    jest.spyOn(service, 'suggestMasterMatches').mockResolvedValue({ matches: [] } as any);
    jest.spyOn(service as any, 'openOcrPdf').mockImplementation(async (buffer: any) => {
      if (!twoPagePdf.buffer.equals(buffer)) throw new Error('OCR re-rendered an assembled PDF instead of the original pages');
      return renderedPdf([(await photo('white')).buffer, (await photo('#eeeeee')).buffer]);
    });
  });
  afterAll(() => { delete process.env.PHARMACY_PURCHASE_OCR_MAX_PAGES; });

  const extractionImages = () => (jest.mocked(extractWithCodexOAuth).mock.calls as unknown as [string, string[]][])
    .filter(([prompt]) => prompt === PURCHASE_INVOICE_EXTRACTION_PROMPT).map(([, images]) => images);

  it('sends OCR each page exactly as it would read that page uploaded alone', async () => {
    const [first, second] = [await photo('white'), await photo('#f0f0f0', 700, 500)];
    for (const file of [first, second]) await service.extractMany([file], 'branch-1', 'user-1');
    const alone = extractionImages().flat();
    jest.mocked(extractWithCodexOAuth).mockClear();

    await service.extractMany([first, second], 'branch-1', 'user-1');

    expect(extractionImages()).toEqual([alone]);
  });

  it('keeps every original when there are more files than OCR can read', async () => {
    process.env.PHARMACY_PURCHASE_OCR_MAX_PAGES = '2';
    const files = [await photo('white'), await photo('white'), await photo('white')];
    const failure = await service.extractMany(files, 'branch-1', 'user-1').catch(error => error);
    expect(failure).toBeInstanceOf(HttpException);
    expect(failure.getStatus()).toBe(400);
    expect(failure.getResponse()).toMatchObject({ code: 'PURCHASE_OCR_PAGE_LIMIT', pageCount: 3, maxPages: 2,
      sourceDocuments: [{ id: 'doc-1' }, { id: 'doc-2' }, { id: 'doc-3' }] });
    expect(archived).toEqual(files);
    expect(extractWithCodexOAuth).not.toHaveBeenCalled();
  });

  it('stops at the page limit across files without assembling pages, and returns the retained originals', async () => {
    process.env.PHARMACY_PURCHASE_OCR_MAX_PAGES = '2';
    const failure = await service.extractMany([twoPagePdf, await photo('white')], 'branch-1', 'user-1').catch(error => error);
    expect(failure.getStatus()).toBe(400);
    expect(failure.getResponse()).toMatchObject({ code: 'PURCHASE_OCR_PAGE_LIMIT', pageCount: 3, maxPages: 2,
      sourceDocuments: [{ id: 'doc-1' }, { id: 'doc-2' }] });
    expect(archived).toHaveLength(2);
    expect(extractWithCodexOAuth).not.toHaveBeenCalled();
  });

  it('returns the retained originals when a page cannot be read', async () => {
    const unreadable = { originalname: 'broken.jpg', mimetype: 'image/jpeg', buffer: Buffer.from('not an image') } as Express.Multer.File;
    const failure = await service.extractMany([await photo('white'), unreadable], 'branch-1', 'user-1').catch(error => error);
    expect(failure.getStatus()).toBe(400);
    expect(failure.getResponse()).toMatchObject({ sourceDocuments: [{ id: 'doc-1' }, { id: 'doc-2' }] });
    expect(extractWithCodexOAuth).not.toHaveBeenCalled();
  });

  it('shows the second read as its own step of a running scan', async () => {
    const id = '0b6f3c4e-9d1a-4f2b-8c7e-123456789abc';
    const steps: Record<string, string | undefined> = {};
    jest.mocked(extractWithCodexOAuth).mockImplementation(async (prompt: string) => {
      if (prompt === PURCHASE_INVOICE_EXTRACTION_PROMPT) steps.read = scanProgress(id, 'branch-1', 'user-1')?.stage;
      if (prompt === PURCHASE_INVOICE_VERIFICATION_PROMPT) steps.check = scanProgress(id, 'branch-1', 'user-1')?.stage;
      return JSON.stringify({ draft: { items: [] } });
    });

    await trackScan(id, 'branch-1', 'user-1', async () => service.extractDocumentDraft(await photo('white'), 'branch-1'));

    expect(steps).toEqual({ read: 'reading', check: 'checking' });
  });
});
