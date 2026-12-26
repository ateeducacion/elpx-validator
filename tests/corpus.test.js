// The shared corpus of .elpx packages (https://github.com/ateeducacion/elpx-test-corpus), with the
// result each one is expected to give.
const { loadIndex, readCorpusFile } = require('elpx-test-corpus');

const { validateBuffer } = require('../js/cli');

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

// Packages that a platform must refuse. eXeLearning opens them, so this only covers what a rule already sees.
test.each([
    ['hostile/server-script', 'warning', 'PKG012', 'libs/shell.php'],
    ['hostile/false-size', 'error', 'PKG024', 'content/resources/zeros.txt']
])('%s gives the %s %s', async (id, severity, code, path) => {
    const { findings } = await validateBuffer(readCorpusFile(`${id}.elpx`));
    expect(findings).toContainEqual(expect.objectContaining({ severity, code, location: { path } }));
});
