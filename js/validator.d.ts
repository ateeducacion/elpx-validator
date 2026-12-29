// The types of js/validator.js, written by hand: tests/types.test.ts checks them against the code.
// Node does not see the functions as named exports of an ES module: there, `import validator from
// 'elpx-validator'`. The rule modules that the validator also exports are internal and have no types.

export type Format = 'elpx' | 'elp' | 'unknown';
export type Severity = 'error' | 'warning' | 'info';

export interface Finding {
    /** The code of the rule, as 'PKG001'. */
    readonly code: string;
    readonly severity: Severity;
    readonly category: 'package' | 'xml' | 'navigation' | 'metadata' | 'idevice' | 'asset' | 'compatibility';
    readonly message: string;
    /** What was found; '' when the message says it all. */
    readonly details: string;
    /** Where: `path`, `pageId`, `blockId`, `ideviceId`… Each rule fills in the ones that it knows. */
    readonly location: { readonly [key: string]: unknown };
    readonly evidence: { readonly [key: string]: unknown };
    readonly suggestion: string;
}

export interface Counts {
    errors: number;
    warnings: number;
    infos: number;
}

export interface Metadata {
    /** Texts in an .elpx; an old .elp also has lists and nested dictionaries. */
    properties: Record<string, unknown>;
    resources: Record<string, string>;
}

export interface IdeviceSummary {
    total: number;
    knownDeep: number;
    knownShallow: number;
    unknown: number;
    typeCounts: Record<string, number>;
    parseErrors: number;
}

export interface AssetSummary {
    totalAssets: number;
    referencedAssets: number;
    missingAssets: number;
    orphanedAssets: number;
    totalReferences: number;
}

export interface Asset {
    path: string;
    normalizedPath: string;
    baseName: string;
    /** In lower case and with its dot; '' when it has none. */
    extension: string;
    mimeType: string;
    previewType: 'image' | 'audio' | 'video' | 'pdf' | 'code' | 'binary';
    size: null;
    referenced: boolean;
    /** The page, block and iDevice, or the HTML or CSS file, of each reference. */
    referencedBy: { readonly [key: string]: unknown }[];
    isAssetDir: boolean;
}

export interface PackageInfo {
    totalFiles: number;
    totalDirs: number;
    hasContentXml: boolean;
    hasContentV3Xml: boolean;
    hasContentDtd: boolean;
    hasIndexHtml: boolean;
    hasScreenshotPng: boolean;
    /** Whether the package has each of the usual folders, as 'content/resources/'. */
    directories: Record<string, boolean>;
    format: Format;
}

export interface Component {
    odePageId: string;
    odeBlockId: string;
    odeIdeviceId: string;
    odeIdeviceTypeName: string;
    htmlView: string;
    jsonProperties: string;
    order: string;
    containingPageId: string;
    containingBlockId: string;
    properties: Record<string, string>;
}

export interface Block {
    odePageId: string;
    odeBlockId: string;
    blockName: string;
    iconName: string;
    order: string;
    containingPageId: string;
    properties: Record<string, string>;
    components: Component[];
}

export interface Page {
    odePageId: string;
    pageName: string;
    odeParentPageId: string;
    order: string;
    properties: Record<string, string>;
    blocks: Block[];
}

export interface ProjectModel {
    rootTag: string;
    namespace: string;
    version: string;
    resources: Record<string, string>;
    properties: Record<string, string>;
    pages: Page[];
    allPageIds: Set<string>;
    allBlockIds: Set<string>;
    allIdeviceIds: Set<string>;
    componentsByPage: Record<string, Component[]>;
    componentsByBlock: Record<string, Component[]>;
    rootChildOrder: string[];
    userPreferences: Record<string, string>;
}

export interface Report {
    format: Format;
    findings: Finding[];
    /** null in an old .elp, or when content.xml cannot be read. */
    model: ProjectModel | null;
    metadata: Metadata | null;
    packageInfo: PackageInfo;
    ideviceSummary: IdeviceSummary | null;
    assetInventory: Asset[];
    assetSummary: AssetSummary | null;
    pageTitles: string[];
    counts: Counts;
}

/** An entry of the ZIP. */
export interface PackageEntry {
    name: string;
    /** The name as it is in the ZIP, before cleaning it. */
    unsafeOriginalName: string;
    dir: boolean;
    /** Its size once extracted, as the ZIP declares it. */
    size: number;
    compressedSize: number;
    crc32: number;
    unixPermissions: number | null;
    /** Its bytes, when the ZIP has them without compressing. */
    uint8array: Uint8Array | null;
    /** Its contents. Rejected when they are damaged or their size is not the declared one. */
    async(type: 'string' | 'base64'): Promise<string>;
    async(type: 'uint8array'): Promise<Uint8Array>;
}

export interface Package {
    files: Record<string, PackageEntry>;
    /** null when it is not there or it is a folder. */
    file(name: string): PackageEntry | null;
    /** The names that more than one file has. */
    repeated: string[];
    packageFindings: Finding[];
}

/** Open a package. Rejected when the file is not a ZIP that can be read. */
export function loadPackage(data: ArrayBuffer | Uint8Array): Promise<Package>;

/** Validate what loadPackage() gives. Needs a global DOMParser. */
export function runFullValidation(
    zip: Package,
    options?: {
        /** Do not look for references to assets in the HTML and CSS files. */
        skipHtmlCrossCheck?: boolean;
    }
): Promise<Report>;

/* The first API, by parts. The documents are the ones that DOMParser gives. */

/** A Document where the types of the DOM are loaded; without them, an object, so that this file needs none. */
export type XmlDocument = typeof globalThis extends { Document: { prototype: infer D } } ? D : object;

export interface Check {
    status: 'success' | 'warning' | 'error';
    message: string;
}

export function parseContentXml(
    xml: string
): { status: 'success'; document: XmlDocument } | { status: 'error'; message: string };
export function checkRootElement(document: object): Check;
export function checkNavStructures(document: object): Check;
export function checkPagePresence(document: object): Check;
export function validateStructuralIntegrity(document: object): Check;
export function extractResourcePaths(document: object): string[];
export function findMissingResources(paths: string[], zip: Pick<Package, 'file'>): string[];
export function normalizeResourcePath(path: string): string;
export function extractMetadata(document: object): Metadata;
export function extractLegacyMetadata(document: object): Metadata | null;
export function normalizeLegacyMetadata(metadata: Metadata | null): Metadata | null;
export function extractPageTitles(document: object): string[];
