/**
 * ZIP reader: lists the entries of a package from the central directory and inflates them, on
 * demand, with the decoder of the platform (DecompressionStream).
 */
(function (global, factory) {
    if (typeof module === 'object' && module.exports) {
        module.exports = factory(require('fflate'));
    } else {
        global.ELPXZip = factory(global.fflate);
    }
})(typeof self !== 'undefined' ? self : this, function (fflate) {
    'use strict';

    var LOCAL_HEADER = 0x04034b50;
    var DIRECTORY_ENTRY = 0x02014b50;
    var DIRECTORY_END = 0x06054b50;
    var DIRECTORY_END_64 = 0x06064b50;

    /* Extra fields of an entry */
    var EXTRA_ZIP64 = 0x0001;
    var EXTRA_UNICODE_NAME = 0x7075;

    /* The file type in the Unix mode of an entry */
    var S_IFMT = 0xf000;
    var S_IFDIR = 0x4000;

    /* DEFLATE cannot pass this ratio: a file that declares more is lying. */
    var MAX_RATIO = 1032;
    /* What the decoder is given at a time */
    var PIECE = 64 * 1024;

    // The byte order mark stays, to see the text as it is in the file.
    var utf8 = new TextDecoder('utf-8', { ignoreBOM: true });

    var CRC_TABLE = Array.from({ length: 256 }, function (_, n) {
        for (var k = 0; k < 8; k++) n = n & 1 ? 0xedb88320 ^ (n >>> 1) : n >>> 1;
        return n;
    });

    function crc32(bytes) {
        var crc = -1;
        for (var i = 0; i < bytes.length; i++) crc = CRC_TABLE[(crc ^ bytes[i]) & 255] ^ (crc >>> 8);
        return ~crc >>> 0;
    }

    /** One character for each byte. */
    function latin1(bytes) {
        return fflate.strFromU8(bytes, true);
    }

    function viewOf(bytes) {
        return new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    }

    function uint64(view, offset) {
        return Number(view.getBigUint64(offset, true));
    }

    function findLast(view, signature, from) {
        while (from >= 0 && view.getUint32(from, true) !== signature) from--;
        return from;
    }

    function findExtra(extra, id) {
        var view = viewOf(extra);
        for (var p = 0, size; p + 4 <= extra.length; p += 4 + size) {
            size = view.getUint16(p + 2, true);
            if (view.getUint16(p, true) === id) return extra.subarray(p + 4, p + 4 + size);
        }
        return null;
    }

    /** "./a//b" and "x/../a/b" are the file "a/b". */
    function cleanName(name) {
        var parts = name.split('/');
        return parts
            .reduce(function (path, part, i) {
                if (part === '..') path.pop();
                else if (part !== '.' && (part || i === 0 || i === parts.length - 1)) path.push(part);
                return path;
            }, [])
            .join('/');
    }

    /**
     * The bytes of a file. The decoder of the platform inflates them: it refuses damaged DEFLATE data
     * that fflate reads, such as a stored block whose two lengths do not match. Nothing is inflated
     * past the size that the directory declares.
     */
    async function inflate(packed, isStored, size) {
        var wrongSize = 'its size is not the one that the ZIP declares';
        if (size > packed.length * MAX_RATIO || (isStored && packed.length !== size)) throw new Error(wrongSize);
        if (isStored) return packed;
        var bytes = new Uint8Array(size);
        var length = 0;
        var ignore = function () {};
        var decoder = new DecompressionStream('deflate-raw');
        var writer = decoder.writable.getWriter();
        var reader = decoder.readable.getReader();
        // A piece at a time, each when the one before is read: the decoder inflates all of what it is
        // given before the size is looked at, and a piece cannot give more than 1032 times its size.
        // What goes wrong here is also an error of read(), below.
        (async function () {
            for (var p = 0; p < packed.length; p += PIECE) await writer.write(packed.subarray(p, p + PIECE));
            await writer.close();
        })().catch(ignore);
        for (;;) {
            var chunk = await reader.read().catch(function () {
                throw new Error('its DEFLATE data is damaged');
            });
            if (chunk.done) break;
            if (length + chunk.value.length > size) {
                reader.cancel().catch(ignore);
                throw new Error(wrongSize);
            }
            bytes.set(chunk.value, length);
            length += chunk.value.length;
        }
        if (length !== size) throw new Error(wrongSize);
        return bytes;
    }

    /**
     * @param {Uint8Array} bytes - The whole ZIP.
     * @param {number} p         - Where the entry is in the central directory.
     * @param {number} start     - Where the ZIP starts: its offsets count from there.
     */
    function readEntry(bytes, p, start) {
        var view = viewOf(bytes);
        var flags = view.getUint16(p + 8, true);
        var method = view.getUint16(p + 10, true);
        var nameEnd = p + 46 + view.getUint16(p + 28, true);
        var attributes = view.getUint32(p + 38, true);
        var rawName = bytes.subarray(p + 46, nameEnd);
        var extra = bytes.subarray(nameEnd, nameEnd + view.getUint16(p + 30, true));

        // Some Windows tools write the name in their own code page, and in UTF-8 here.
        var unicode = flags & 0x800 ? null : findExtra(extra, EXTRA_UNICODE_NAME);
        if (unicode && unicode[0] === 1 && viewOf(unicode).getUint32(1, true) === crc32(rawName)) {
            rawName = unicode.subarray(5);
        }
        var originalName = utf8.decode(rawName);
        if (flags & 1) throw new Error('Encrypted ZIP files are not supported');
        if (method !== 0 && method !== 8) {
            throw new Error('Unknown compression method ' + method + ' in "' + originalName + '"');
        }

        // ZIP64 has here, in this order, the numbers that do not fit in their place.
        var zip64 = findExtra(extra, EXTRA_ZIP64);
        var next = 0;
        var sizes = [p + 24, p + 20, p + 42].map(function (offset) {
            var value = view.getUint32(offset, true);
            return zip64 && value === 0xffffffff ? uint64(viewOf(zip64), 8 * next++) : value;
        });
        var size = sizes[0];
        var compressedSize = sizes[1];
        var local = start + sizes[2];

        if (local + 30 > bytes.length || view.getUint32(local, true) !== LOCAL_HEADER) {
            throw new Error('Corrupted ZIP: "' + originalName + '" is not where the directory says');
        }
        var localNameEnd = local + 30 + view.getUint16(local + 26, true);
        // Some programs read one name and some the other: a "../" in only one of them would go unseen.
        if (latin1(bytes.subarray(local + 30, localNameEnd)) !== latin1(bytes.subarray(p + 46, nameEnd))) {
            throw new Error('Corrupted ZIP: "' + originalName + '" has another name in its own header');
        }
        var from = localNameEnd + view.getUint16(local + 28, true);
        if (from + compressedSize > bytes.length) {
            throw new Error('Corrupted ZIP: "' + originalName + '" is cut short');
        }
        var packed = bytes.subarray(from, from + compressedSize);

        // Only the tools for Unix (3) write a Unix mode.
        var unixPermissions = view.getUint8(p + 5) === 3 ? attributes >>> 16 : null;
        var isDir = !!(attributes & 0x10) || /\/$/.test(originalName) || (unixPermissions & S_IFMT) === S_IFDIR;
        var name = cleanName(originalName);
        return {
            name: isDir ? name.replace(/\/?$/, '/') : name,
            unsafeOriginalName: originalName,
            dir: isDir,
            size: size,
            compressedSize: compressedSize,
            crc32: view.getUint32(p + 16, true),
            unixPermissions: unixPermissions,
            // Only when they are in the ZIP as they are: nothing is inflated to list the entries.
            uint8array: method === 0 && compressedSize === size ? packed : null,
            /** Its contents as a 'string', in 'base64' or, for any other type, a Uint8Array. */
            async: async function (type) {
                var contents = await inflate(packed, method === 0, size);
                if (type === 'string') return utf8.decode(contents);
                if (type === 'base64') return btoa(latin1(contents));
                return contents;
            }
        };
    }

    /**
     * List the entries of a ZIP.
     *
     * @param {ArrayBuffer|Uint8Array} data - The bytes of the file.
     * @returns {{ files: object, file: function(string): object|null, repeated: string[] }} `files` has
     *   the entries by name (of the ones that share it, the last), `file()` finds one that is not a
     *   folder, and `repeated` has the names that are more than once.
     */
    function readZip(data) {
        var bytes = ArrayBuffer.isView(data)
            ? new Uint8Array(data.buffer, data.byteOffset, data.byteLength)
            : new Uint8Array(data);
        var view = viewOf(bytes);

        var end = findLast(view, DIRECTORY_END, bytes.length - 22);
        if (end < 0) throw new Error("Can't find the end of the central directory: is this a ZIP file?");
        if (end + 22 + view.getUint16(end + 20, true) > bytes.length) throw new Error('Corrupted ZIP: it is cut short');
        var count = view.getUint16(end + 10, true);
        var size = view.getUint32(end + 12, true);
        var offset = view.getUint32(end + 16, true);
        if (count === 0xffff || size === 0xffffffff || offset === 0xffffffff) {
            end = findLast(view, DIRECTORY_END_64, end - 56);
            if (end < 0) throw new Error("Corrupted ZIP: can't find the end of the ZIP64 central directory");
            count = uint64(view, end + 32);
            size = uint64(view, end + 40);
            offset = uint64(view, end + 48);
        }
        // More than 0 when there is something else before the ZIP.
        var start = end - size - offset;
        if (start < 0) throw new Error('Corrupted ZIP: missing ' + -start + ' bytes');

        var files = Object.create(null);
        var repeated = new Set();
        var p = end - size;
        while (p < end && view.getUint32(p, true) === DIRECTORY_ENTRY) {
            var entry = readEntry(bytes, p, start);
            if (!entry.dir && files[entry.name]) repeated.add(entry.name);
            files[entry.name] = entry;
            p += 46 + view.getUint16(p + 28, true) + view.getUint16(p + 30, true) + view.getUint16(p + 32, true);
        }
        // Fewer entries than it declares are read as they are, as JSZip did; none at all is not a directory.
        if (p !== end || (count > 0 && size === 0)) {
            throw new Error('Corrupted ZIP: the central directory is damaged');
        }

        return {
            files: files,
            file: function (name) {
                var entry = files[name];
                return entry && !entry.dir ? entry : null;
            },
            repeated: Array.from(repeated)
        };
    }

    return { readZip: readZip, crc32: crc32 };
});
