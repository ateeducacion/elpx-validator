// The shared corpus of .elpx packages (https://github.com/ateeducacion/elpx-test-corpus), with the
// result each one is expected to give.
const { unzipSync, zipSync } = require('fflate');
const { loadEntryNames, loadIndex, readCorpusFile } = require('elpx-test-corpus');

const { validateBuffer } = require('../js/cli');
const { validatePackage } = require('../js/validators/package-rules');

const index = loadIndex();

/** The rules that report each error of the corpus. A code that is not here fails the test. */
const RULES_FOR = {
    ZIP_INVALID: ['PKG001'],
    ZIP_ENCRYPTED: ['PKG001'],
    UNSAFE_PATH: ['PKG010', 'PKG011'],
    NESTED_PACKAGE_AMBIGUOUS: ['PKG021'],
    DUPLICATE_ENTRY: ['PKG023'],
    RESOURCE_CORRUPTED: ['PKG024'],
    CONTENT_XML_MISSING: ['PKG002'],
    XML_MALFORMED: ['XML001'],
    EXTERNAL_ENTITY: ['XML001'],
    ENCODING_MISMATCH: ['XML009'],
    MISSING_ROOT: ['XML002'],
    MISSING_NAV_STRUCTURES: ['XML007'],
    PAGE_CYCLE: ['NAV007'],
    DUPLICATE_ID: ['NAV005', 'NAV010', 'NAV015'],
    MISSING_PAGE_ID: ['NAV002'],
    MISSING_BLOCK_ID: ['NAV009'],
    MISSING_IDEVICE_ID: ['NAV014'],
    MISSING_IDEVICE_TYPE: ['NAV016'],
    // The id is reported once, on the page or block that lacks it, not on each thing inside.
    MISSING_BLOCK_PAGE_ID: ['NAV002'],
    MISSING_COMP_PAGE_ID: ['NAV002'],
    MISSING_COMP_BLOCK_ID: ['NAV009']
};

const validate = async (c) => (await validateBuffer(readCorpusFile(c.file))).findings;
const codes = (findings, severity) => findings.filter((f) => f.severity === severity).map((f) => f.code);

test('the corpus index has the schema this test reads', () => expect(index.schemaVersion).toBe(1));

test.each(index.cases.filter((c) => c.expected.valid).map((c) => [c.id, c]))('%s has no errors', async (_, c) => {
    expect(codes(await validate(c), 'error')).toEqual([]);
});

test.each(index.cases.filter((c) => !c.expected.valid).map((c) => [c.id, c]))(
    '%s is reported with its own rule',
    async (_, c) => {
        const errors = codes(await validate(c), 'error');
        expect(errors.length).toBeGreaterThan(0);
        c.expected.errors.forEach((code) => {
            expect({ code, reported: (RULES_FOR[code] || []).some((rule) => errors.includes(rule)) }).toEqual({
                code,
                reported: true
            });
        });
    }
);

test('edge/orphan-parent: the page without a parent is a warning', async () => {
    const orphan = index.cases.find((c) => c.id === 'edge/orphan-parent');
    expect(codes(await validate(orphan), 'warning')).toContain('NAV006');
});

test.each([
    ['edge/nested-package', 'PKG022'],
    ['edge/wrapped-in-folder', 'PKG025']
])('%s: the package inside is validated, and %s says so', async (id, code) => {
    const c = index.cases.find((x) => x.id === id);
    const result = await validateBuffer(readCorpusFile(c.file));
    expect(result.format).toBe('elpx');
    expect(result.pages.length).toBe(c.expected.pages);
    expect(codes(result.findings, 'info')).toContain(code);
});

test('a folder compressed in Finder: the __MACOSX/ folder that macOS adds is not a second folder', async () => {
    const c = index.cases.find((x) => x.id === 'valid/small-export');
    const finder = {};
    for (const [name, data] of Object.entries(unzipSync(readCorpusFile(c.file)))) {
        finder['curso/' + name] = data;
        finder['__MACOSX/curso/' + name.replace(/[^/]*$/, '._$&')] = new Uint8Array(1);
    }
    const result = await validateBuffer(zipSync(finder));
    expect(result.format).toBe('elpx');
    expect(result.pages.length).toBe(c.expected.pages);
    expect(codes(result.findings, 'error')).toEqual([]);
    expect(codes(result.findings, 'info')).toContain('PKG025');
});

// Packages that a platform must refuse. eXeLearning opens them, so they are warnings unless the ZIP is wrong.
const HOSTILE = {
    SERVER_SCRIPT: ['warning', 'PKG012'],
    SERVER_CONFIG: ['warning', 'PKG012'],
    PATH_TOO_DEEP: ['warning', 'PKG026'],
    SYMLINK: ['warning', 'PKG027'],
    COMPRESSION_BOMB: ['warning', 'PKG028'],
    FALSE_SIZE: ['error', 'PKG024']
};

test.each(index.hostile.map((h) => [h.id, h]))('%s is reported once with its own rule', async (_, h) => {
    const [severity, code] = HOSTILE[h.expected.refuse];
    expect(codes(await validate(h), severity).filter((c) => c === code)).toEqual([code]);
});

test.each(index.cases.filter((c) => c.category === 'valid').map((c) => [c.id, c]))(
    '%s gives no warning of a hostile package',
    async (_, c) => {
        const found = (await validate(c)).map((f) => f.code);
        expect(found.filter((code) => /^PKG0(12|26|27|28)$/.test(code))).toEqual([]);
    }
);

test.each(loadEntryNames().names.filter((n) => n.refuse !== 'UNSAFE_PATH'))('the name $name: $why', (n) => {
    const { findings } = validatePackage({ [n.name]: { dir: false } }, 'elpx');
    const found = findings.map((f) => f.code).filter((code) => /^PKG0(12|26)$/.test(code));
    expect(found).toEqual(n.refuse ? [HOSTILE[n.refuse][1]] : []);
});
