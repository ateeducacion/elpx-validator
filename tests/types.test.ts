// The declarations (js/*.d.ts) against the code. `bun run typecheck` wants here every field that they
// declare, with its type, and this test wants the same ones in a real report: a change on one side only
// fails in one of the two.
import { readCorpusFile } from 'elpx-test-corpus';
import validator, { type Finding, type Severity } from 'elpx-validator';
import { EXIT, main, validateBuffer } from 'elpx-validator/cli';

// What this file uses of Bun, to do without its types.
declare const test: (name: string, run: () => Promise<void>) => void;
declare const expect: (value: unknown) => { toEqual(expected: unknown): void };

type Kind<T> = T extends string
    ? 'string'
    : T extends number
      ? 'number'
      : T extends boolean
        ? 'boolean'
        : T extends null
          ? 'null'
          : T extends undefined
            ? 'undefined'
            : T extends (...args: never[]) => unknown
              ? 'function'
              : T extends unknown[]
                ? 'array'
                : 'object';
type Shape<T> = { [Field in keyof T]-?: Kind<T[Field]> };

const kind = (value: unknown) => (value === null ? 'null' : Array.isArray(value) ? 'array' : typeof value);
const kinds = (value: object) => Object.fromEntries(Object.entries(value).map(([field, v]) => [field, kind(v)]));
const expectShape = <T extends object>(value: T | null | undefined, shape: Shape<T>) =>
    expect(kinds(value || {})).toEqual(shape);

// The members of a union, as a list: one missing or one more does not compile.
const members = <T extends string>(all: Record<T, true>) => Object.keys(all).sort();

const data = readCorpusFile('valid/small-export.elpx');

test('the declarations of elpx-validator are the ones of its exports', async () => {
    const { loadPackage, runFullValidation } = validator;
    const helpers: Shape<typeof validator> = {
        loadPackage: 'function',
        runFullValidation: 'function',
        parseContentXml: 'function',
        checkRootElement: 'function',
        checkNavStructures: 'function',
        checkPagePresence: 'function',
        validateStructuralIntegrity: 'function',
        extractResourcePaths: 'function',
        findMissingResources: 'function',
        normalizeResourcePath: 'function',
        extractMetadata: 'function',
        extractLegacyMetadata: 'function',
        normalizeLegacyMetadata: 'function',
        extractPageTitles: 'function'
    };
    const untyped = 'rules model packageRules xmlRules navRules ideviceRules assetRules ideviceRegistry'.split(' ');
    expect(kinds(validator)).toEqual({ ...helpers, ...Object.fromEntries(untyped.map((name) => [name, 'object'])) });

    // The unions of a finding against the catalog of rules, which has no types.
    const { SEVERITY, CATEGORY } = (validator as unknown as { rules: Record<string, Record<string, string>> }).rules;
    expect(Object.values(SEVERITY || {}).sort()).toEqual(members<Severity>({ error: true, warning: true, info: true }));
    expect(Object.values(CATEGORY || {}).sort()).toEqual(
        members<Finding['category']>({
            package: true,
            xml: true,
            navigation: true,
            metadata: true,
            idevice: true,
            asset: true,
            compatibility: true
        })
    );

    const zip = await loadPackage(data);
    expectShape(zip, { files: 'object', file: 'function', repeated: 'array', packageFindings: 'array' });
    expectShape(zip.file('content.xml'), {
        name: 'string',
        unsafeOriginalName: 'string',
        dir: 'boolean',
        size: 'number',
        compressedSize: 'number',
        crc32: 'number',
        unixPermissions: 'null',
        uint8array: 'null',
        async: 'function'
    });
    const text: string | undefined = await zip.file('content.xml')?.async('string');
    const bytes: Uint8Array | undefined = await zip.file('content.xml')?.async('uint8array');
    expect([kind(text), bytes instanceof Uint8Array]).toEqual(['string', true]);

    const report = await runFullValidation(zip, { skipHtmlCrossCheck: false });
    expectShape(report, {
        format: 'string',
        findings: 'array',
        model: 'object',
        metadata: 'object',
        packageInfo: 'object',
        ideviceSummary: 'object',
        assetInventory: 'array',
        assetSummary: 'object',
        pageTitles: 'array',
        counts: 'object'
    });
    expectShape(report.packageInfo, {
        totalFiles: 'number',
        totalDirs: 'number',
        hasContentXml: 'boolean',
        hasContentV3Xml: 'boolean',
        hasContentDtd: 'boolean',
        hasIndexHtml: 'boolean',
        hasScreenshotPng: 'boolean',
        directories: 'object',
        format: 'string'
    });
    expectShape(report.assetInventory[0], {
        path: 'string',
        normalizedPath: 'string',
        baseName: 'string',
        extension: 'string',
        mimeType: 'string',
        previewType: 'string',
        size: 'null',
        referenced: 'boolean',
        referencedBy: 'array',
        isAssetDir: 'boolean'
    });
    expectShape(report.model, {
        rootTag: 'string',
        namespace: 'string',
        version: 'string',
        resources: 'object',
        properties: 'object',
        pages: 'array',
        allPageIds: 'object',
        allBlockIds: 'object',
        allIdeviceIds: 'object',
        componentsByPage: 'object',
        componentsByBlock: 'object',
        rootChildOrder: 'array',
        userPreferences: 'object'
    });
    const page = report.model?.pages[0];
    expectShape(page, {
        odePageId: 'string',
        pageName: 'string',
        odeParentPageId: 'string',
        order: 'string',
        properties: 'object',
        blocks: 'array'
    });
    expectShape(page?.blocks[0], {
        odePageId: 'string',
        odeBlockId: 'string',
        blockName: 'string',
        iconName: 'string',
        order: 'string',
        containingPageId: 'string',
        properties: 'object',
        components: 'array'
    });
    expectShape(page?.blocks[0]?.components[0], {
        odePageId: 'string',
        odeBlockId: 'string',
        odeIdeviceId: 'string',
        odeIdeviceTypeName: 'string',
        htmlView: 'string',
        jsonProperties: 'string',
        order: 'string',
        containingPageId: 'string',
        containingBlockId: 'string',
        properties: 'object'
    });
});

test('the declarations of elpx-validator/cli are the ones of its results', async () => {
    let printed = '';
    const io = { stdout: (text: string) => void (printed += text), stderr: () => {}, env: {}, color: false };
    expect([await main(['--version'], io), kind(printed)]).toEqual([EXIT.OK, 'string']);

    const result = await validateBuffer(data, { edia: true });
    expectShape(result, {
        format: 'string',
        verdict: 'string',
        counts: 'object',
        findings: 'array',
        metadata: 'object',
        pages: 'array',
        ideviceSummary: 'object',
        assetSummary: 'object',
        edia: 'object'
    });
    expectShape(result.counts, { errors: 'number', warnings: 'number', infos: 'number' });
    expectShape(result.findings[0], {
        code: 'string',
        severity: 'string',
        category: 'string',
        message: 'string',
        details: 'string',
        location: 'object',
        evidence: 'object',
        suggestion: 'string'
    });
    expectShape(result.metadata, { properties: 'object', resources: 'object' });
    expectShape(result.ideviceSummary, {
        total: 'number',
        knownDeep: 'number',
        knownShallow: 'number',
        unknown: 'number',
        typeCounts: 'object',
        parseErrors: 'number'
    });
    expectShape(result.assetSummary, {
        totalAssets: 'number',
        referencedAssets: 'number',
        missingAssets: 'number',
        orphanedAssets: 'number',
        totalReferences: 'number'
    });
    expectShape(result.edia, { green: 'number', orange: 'number', red: 'number', criteria: 'array' });
    expectShape(result.edia?.criteria[0], {
        id: 'string',
        section: 'string',
        title: 'string',
        description: 'string',
        validationType: 'string',
        links: 'array',
        sectionLabel: 'string',
        sectionIcon: 'string',
        status: 'string',
        statusLabel: 'string',
        evidence: 'string',
        details: 'string',
        recommendation: 'string'
    });
});
