// The ZIP reader (js/core/zip.js) with what the corpus does not have: the ZIPs here are written by hand.
const { randomBytes } = require('node:crypto');
const { constants, deflateRawSync } = require('node:zlib');

const { deflateSync, strToU8 } = require('fflate');

const { readZip, crc32 } = require('../js/core/zip');
const { loadPackage, runFullValidation } = require('../js/validator');

const uint = (size, value) => {
    const bytes = Buffer.alloc(size);
    if (size === 8) bytes.writeBigUInt64LE(BigInt(value));
    else bytes.writeUIntLE(value, 0, size);
    return bytes;
};
const extraField = (id, ...data) => Buffer.concat([uint(2, id), uint(2, Buffer.concat(data).length), ...data]);

/** A ZIP with these entries: { name, localName, data, extra, and any field of the directory to write as it is }. */
function makeZip(entries, { zip64 = false, before = '' } = {}) {
    const files = [];
    const directory = [];
    let offset = 0;
    entries.forEach((entry) => {
        const name = Buffer.from(entry.name);
        const localName = Buffer.from(entry.localName || entry.name);
        const data = strToU8(entry.data || '');
        const e = Object.assign(
            { method: 8, flags: 0x800, crc: crc32(data), size: data.length, madeBy: 0, attributes: 0 },
            { extra: Buffer.alloc(0), offset },
            entry
        );
        const packed = Buffer.from(e.packed || (e.method === 8 ? deflateSync(data) : data));
        const compressedSize = e.compressedSize === undefined ? packed.length : e.compressedSize;
        const common = [uint(2, 20), uint(2, e.flags), uint(2, e.method), uint(4, 0), uint(4, e.crc)];
        common.push(uint(4, compressedSize), uint(4, e.size));
        const extra = typeof e.extra === 'function' ? e.extra(packed.length, offset) : e.extra;
        const local = Buffer.concat([
            uint(4, 0x04034b50),
            ...common,
            uint(2, localName.length),
            uint(2, 0),
            localName,
            packed
        ]);
        directory.push(
            uint(4, 0x02014b50),
            uint(1, 20),
            uint(1, e.madeBy),
            ...common,
            uint(2, name.length),
            uint(2, extra.length)
        );
        directory.push(uint(6, 0), uint(4, e.attributes), uint(4, e.offset), name, extra);
        files.push(local);
        offset += local.length;
    });
    const size = Buffer.concat(directory).length;
    const end64 = [uint(4, 0x06064b50), uint(8, 44), uint(4, 0), uint(8, 0)];
    end64.push(uint(8, entries.length), uint(8, entries.length), uint(8, size), uint(8, offset));
    end64.push(uint(4, 0x07064b50), uint(4, 0), uint(8, offset + size), uint(4, 1));
    const end = [uint(4, 0x06054b50), uint(4, 0), uint(2, entries.length), uint(2, entries.length)];
    end.push(uint(4, zip64 ? 0xffffffff : size), uint(4, zip64 ? 0xffffffff : offset), uint(2, 0));
    return Buffer.concat([Buffer.from(before), ...files, ...directory, ...(zip64 ? end64 : []), ...end]);
}

const names = (zip) => Object.keys(zip.files);

describe('ZIP reader', () => {
    test('gives the contents as text, bytes and base64, and null for a folder or a missing file', async () => {
        const text = '\ufeffaño';
        const zip = readZip(
            makeZip([
                { name: 'a.txt', data: text },
                { name: 'b/', method: 0 },
                { name: 'almacén.txt', data: text, method: 0 }
            ])
        );
        expect(await zip.file('a.txt').async('string')).toBe(text); // the byte order mark stays
        expect(await zip.file('almacén.txt').async('string')).toBe(text);
        expect(Buffer.from(await zip.file('a.txt').async('uint8array')).toString()).toBe(text);
        expect(await zip.file('a.txt').async('base64')).toBe(Buffer.from(text).toString('base64'));
        expect(zip.files['b/'].dir).toBe(true);
        expect(zip.file('b/')).toBeNull();
        expect(zip.file('constructor')).toBeNull();
    });

    test('takes an ArrayBuffer, and an empty ZIP has no files', () => {
        const bytes = makeZip([]);
        expect(names(readZip(new Uint8Array(bytes).buffer))).toEqual([]);
    });

    test('cleans the names, keeps the original ones and lists the repeated ones', async () => {
        const zip = readZip(
            makeZip([
                { name: './a//b.txt', data: 'first' },
                { name: 'x/../a/b.txt', data: 'last' },
                { name: '../up.txt', data: '' },
                { name: '/root.txt', data: '' }
            ])
        );
        expect(names(zip)).toEqual(['a/b.txt', 'up.txt', '/root.txt']);
        expect(zip.repeated).toEqual(['a/b.txt']);
        expect(await zip.file('a/b.txt').async('string')).toBe('last');
        expect(zip.file('up.txt').unsafeOriginalName).toBe('../up.txt');
    });

    test('an entry with the attribute or the Unix mode of a folder is a folder', () => {
        const zip = readZip(
            makeZip([
                { name: 'dos', attributes: 0x10 },
                { name: 'unix', madeBy: 3, attributes: (0o40755 << 16) >>> 0 },
                { name: 'file', madeBy: 3, attributes: (0o100644 << 16) >>> 0 }
            ])
        );
        expect(names(zip)).toEqual(['dos/', 'unix/', 'file']);
        expect(zip.file('file').unixPermissions).toBe(0o100644);
    });

    test('a directory that declares entries and has none is damaged, and an empty ZIP is not', () => {
        const empty = makeZip([]);
        expect(names(readZip(empty))).toEqual([]);
        empty.writeUInt16LE(1, empty.length - 12); // entries in the directory
        expect(() => readZip(empty)).toThrow('central directory');
    });

    test('a stored DEFLATE block must give its length twice, as zlib checks', async () => {
        const read = (packed) => readZip(makeZip([{ name: 'a.txt', data: 'hello', packed }])).file('a.txt');
        const good = [1, 5, 0, 0xfa, 0xff, ...strToU8('hello')];
        expect(await read(good).async('string')).toBe('hello');
        // fflate reads these two: the second length is not the complement of the first.
        await expect(read([1, 5, 0, 0, 0, ...strToU8('hello')]).async('string')).rejects.toThrow('DEFLATE');
        const second = [0, 2, 0, 0xfd, 0xff, ...strToU8('he'), 1, 3, 0, 0, 0, ...strToU8('llo')];
        await expect(read(second).async('string')).rejects.toThrow('DEFLATE');
        const zip = await loadPackage(
            makeZip([{ name: 'a.txt', data: 'hello', packed: [1, 5, 0, 0, 0, ...strToU8('hello')] }])
        );
        const { findings } = await runFullValidation(zip);
        expect(findings.filter((f) => f.code === 'PKG024').map((f) => f.location.path)).toEqual(['a.txt']);
    });

    test('a "._" file inside the only folder comes out of it with the rest, and __MACOSX/ stays', async () => {
        const names = ['curso/content.xml', 'curso/content/resources/._logo.png', '__MACOSX/curso/._content.xml'];
        const zip = await loadPackage(makeZip(names.map((name) => ({ name, data: '<ode/>' }))));
        expect(Object.keys(zip.files).sort()).toEqual([
            '__MACOSX/curso/._content.xml',
            'content.xml',
            'content/resources/._logo.png'
        ]);
    });

    test('a stored block after a compressed one must give its length twice too', async () => {
        const data = 'hello '.repeat(200);
        // A compressed block, the empty stored block of a sync flush and a last empty stored block.
        const head = deflateRawSync(data, { finishFlush: constants.Z_SYNC_FLUSH });
        const read = (packed) => readZip(makeZip([{ name: 'a.txt', data, packed }])).file('a.txt');
        const good = [...head, 1, 0, 0, 0xff, 0xff];
        expect(await read(good).async('string')).toBe(data);
        const bad = [...good];
        bad[head.length - 1] ^= 1;
        await expect(read(bad).async('string')).rejects.toThrow('DEFLATE');
    });

    test('a "../" in the name of a folder is path traversal too', async () => {
        const folder = { name: '../outside', madeBy: 3, attributes: (0o40755 << 16) >>> 0 };
        const zip = await loadPackage(makeZip([{ name: 'content.xml', data: '<ode/>' }, folder]));
        expect(zip.files['outside/'].unsafeOriginalName).toBe('../outside');
        const { findings } = await runFullValidation(zip);
        expect(findings.map((finding) => finding.code)).toContain('PKG010');
    });

    test('reads a ZIP with other data before it, and a ZIP64', async () => {
        const entry = { name: 'a.txt', data: 'hello' };
        const after = readZip(makeZip([entry], { before: 'something else' }));
        expect(await after.file('a.txt').async('string')).toBe('hello');

        const wide = Object.assign({}, entry, { size: 0xffffffff, compressedSize: 0xffffffff, offset: 0xffffffff });
        wide.extra = (packed, offset) =>
            Buffer.concat([
                extraField(0x5455, uint(1, 0)),
                extraField(1, uint(8, 5), uint(8, packed), uint(8, offset))
            ]);
        const zip64 = readZip(makeZip([{ name: 'first', data: 'x' }, wide], { zip64: true }));
        expect(zip64.file('a.txt').size).toBe(5);
        expect(await zip64.file('a.txt').async('string')).toBe('hello');
    });

    test('takes the UTF-8 name of the extra field while it is the one of that entry', () => {
        const unicodeName = (oldName) =>
            extraField(0x7075, uint(1, 1), uint(4, crc32(Buffer.from(oldName))), Buffer.from('año.txt'));
        const zip = readZip(
            makeZip([
                { name: 'a_o.txt', flags: 0, extra: unicodeName('a_o.txt') },
                { name: 'new.txt', flags: 0, extra: unicodeName('old.txt') }
            ])
        );
        expect(names(zip)).toEqual(['año.txt', 'new.txt']);
    });

    test.each([
        ['smaller than the file', { size: 3 }],
        ['0', { size: 0 }],
        ['larger than the file', { size: 6 }],
        ['impossible for its compressed bytes', { size: 0xfffffffe }],
        ['larger than the stored file', { size: 6, method: 0 }]
    ])('a size that is %s is an error when it is read', async (_, fields) => {
        const zip = readZip(makeZip([Object.assign({ name: 'a.txt', data: 'hello' }, fields)]));
        await expect(zip.file('a.txt').async('string')).rejects.toThrow('size');
    });

    test('the decoder gets a file a piece at a time, so a false size stops it before it inflates it all', async () => {
        const packed = deflateRawSync(randomBytes(300000));
        const pieces = [];
        const write = WritableStreamDefaultWriter.prototype.write;
        WritableStreamDefaultWriter.prototype.write = function (chunk) {
            pieces.push(chunk.length);
            return write.call(this, chunk);
        };
        try {
            const zip = readZip(makeZip([{ name: 'a.bin', packed, size: 10 }]));
            await expect(zip.file('a.bin').async('uint8array')).rejects.toThrow('size');
        } finally {
            WritableStreamDefaultWriter.prototype.write = write;
        }
        expect(pieces.length).toBeGreaterThan(0);
        expect(Math.max(...pieces)).toBeLessThanOrEqual(64 * 1024);
        expect(pieces.reduce((sum, length) => sum + length)).toBeLessThan(packed.length);
    });

    test('a false size is a damaged file, even with the checksum of the part that it declares', async () => {
        const crc = crc32(strToU8('hel'));
        const zip = await loadPackage(makeZip([{ name: 'a.txt', data: 'hello', size: 3, crc }]));
        const { findings } = await runFullValidation(zip);
        expect(findings.filter((f) => f.code === 'PKG024').map((f) => f.location.path)).toEqual(['a.txt']);
    });

    test.each([
        ['encrypted', () => makeZip([{ name: 'a', flags: 1 }]), 'Encrypted'],
        ['with another compression method', () => makeZip([{ name: 'a', method: 9 }]), 'method 9'],
        ['with an entry out of place', () => makeZip([{ name: 'a', offset: 1 }]), 'not where'],
        ['with an entry that is cut short', () => makeZip([{ name: 'a', compressedSize: 999 }]), 'cut short'],
        ['with another name in a local header', () => makeZip([{ name: 'a', localName: 'b' }]), 'another name'],
        ['with "../" only in a local header', () => makeZip([{ name: 'a', localName: '../a' }]), 'another name'],
        ['with "../" only in the directory', () => makeZip([{ name: '../a', localName: 'a' }]), 'another name'],
        ['without its beginning', () => makeZip([{ name: 'a' }]).subarray(5), 'missing 5 bytes'],
        ['with a comment that is cut short', () => makeZip([]).fill(1, 20), 'cut short'],
        ['without the ZIP64 directory', () => makeZip([]).fill(0xff, 12, 20), 'ZIP64'],
        [
            'with a damaged directory',
            () => {
                const bytes = makeZip([{ name: 'a' }, { name: 'b' }]);
                return bytes.fill(0, bytes.lastIndexOf('PK\x01\x02'), bytes.lastIndexOf('PK\x01\x02') + 1);
            },
            'directory is damaged'
        ],
        ['that is not a ZIP', () => Buffer.from('nothing'), 'is this a ZIP file?']
    ])('refuses a file %s', (_, bytes, message) => {
        expect(() => readZip(bytes())).toThrow(message);
    });
});
