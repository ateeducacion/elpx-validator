/**
 * Package-level validation rules for .elpx / .elp packages.
 *
 * Validates ZIP structure: required files, recommended directories,
 * suspicious paths, duplicates, and path traversal attempts.
 */
(function (global, factory) {
    if (typeof module === 'object' && module.exports) {
        var rules = require('../core/rules');
        module.exports = factory(rules);
    } else {
        global.ELPXPackageRules = factory(global.ELPXRules);
    }
})(typeof self !== 'undefined' ? self : this, function (rules) {
    'use strict';

    var createFinding = rules.createFinding;

    /* Required files for modern .elpx */
    var REQUIRED_FILES = [
        { path: 'content.xml', rule: 'PKG002', label: 'manifest' },
        { path: 'content.dtd', rule: 'PKG003', label: 'DTD schema' },
        { path: 'index.html', rule: 'PKG004', label: 'entry page' }
    ];

    /* Loaded by every exported page (BASE_LIBRARIES in eXeLearning's src/shared/export/constants.ts) */
    var BASE_LIBRARIES = [
        'jquery/jquery.min.js',
        'common_i18n.js',
        'common.js',
        'exe_export.js',
        'bootstrap/bootstrap.bundle.min.js',
        'bootstrap/bootstrap.min.css'
    ];

    /* Recommended directories */
    var RECOMMENDED_DIRS = [
        { prefix: 'html/', rule: 'PKG005', label: 'rendered pages' },
        { prefix: 'content/resources/', rule: 'PKG006', label: 'project assets' },
        { prefix: 'theme/', rule: 'PKG007', label: 'theme files' },
        { prefix: 'libs/', rule: 'PKG008', label: 'library files' },
        { prefix: 'idevices/', rule: 'PKG009', label: 'iDevice assets' }
    ];

    /* Suspicious filename patterns */
    var SUSPICIOUS_PATTERNS = [
        /^\.DS_Store$/i,
        /^Thumbs\.db$/i,
        /^desktop\.ini$/i,
        /\.exe$/i,
        /\.bat$/i,
        /\.cmd$/i,
        /\.sh$/i,
        // What a web server runs or obeys. .php counts in any position: Apache may run "a.php.txt".
        // .py and .pl are left out: a programming course can offer them as downloads.
        /\.(php\d?|phtml|pht|phar|shtml)(\.|\s*$)/i,
        /\.(cgi|jspx?|aspx?)[.\s]*$/i,
        /^(\.htaccess|\.htpasswd|\.user\.ini|php\.ini|web\.config)[.\s]*$/i
    ];

    /** What macOS adds to the ZIPs it makes: the __MACOSX/ folder and the "._" files. */
    function isMacExtra(name) {
        return name.indexOf('__MACOSX/') === 0 || /(^|\/)\._[^/]*$/.test(name);
    }

    /* Real courses nest up to 6 folders; the platforms that host packages accept 20. */
    var MAX_FOLDERS = 20;

    /* Text shrinks 3 to 20 times. DEFLATE cannot pass 1032. */
    var BOMB_RATIO = 100;
    var BOMB_BYTES = 10 * 1024 * 1024;

    /* The file type in the Unix mode of a ZIP entry */
    var S_IFMT = 0xf000;
    var S_IFLNK = 0xa000;

    /**
     * Legacy v3 per-asset UUID subfolder under content/resources/.
     *
     * eXeLearning v3 placed every uploaded asset inside its own subfolder
     * named after an ODE identifier (14 digits + 6 uppercase alphanumeric
     * characters, e.g. `20251009090601DKVACR`). v4 replaced this with a
     * flat layout where assets live directly under `content/resources/`,
     * optionally inside user-created folders preserved verbatim from the
     * file-manager UI. The legacy pattern is normalised away by the
     * `scripts/flatten-elpx.ts` tool in the eXeLearning repository, which
     * collapses ONLY folders matching this exact pattern.
     */
    var LEGACY_UUID_FOLDER_RE = /^content\/resources\/[0-9]{14}[A-Z0-9]{6}\//;

    /* PNG magic bytes (ISO/IEC 15948) */
    var PNG_MAGIC = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

    /**
     * Best-effort check that a ZIP entry contains a valid PNG.
     *
     * The function only inspects bytes already present on the entry — it does
     * NOT decompress on demand, so it returns `null` (= unable to determine)
     * when the entry's binary contents are not directly accessible. The
     * caller must treat `null` as "skip the magic-byte check".
     *
     * @param {object} entry - An entry of the ZIP (js/core/zip.js).
     * @returns {boolean|null} true = valid PNG; false = bytes present but not PNG; null = unknown.
     */
    function isPngEntryMagicValid(entry) {
        var bytes = entry.uint8array;
        if (!bytes || bytes.length < PNG_MAGIC.length) {
            return null;
        }
        for (var i = 0; i < PNG_MAGIC.length; i++) {
            if (bytes[i] !== PNG_MAGIC[i]) return false;
        }
        return true;
    }

    /**
     * Validate the ZIP package structure.
     *
     * @param {object} zipFiles  - Map of filenames to ZIP entries (zip.files).
     * @param {string} format    - 'elpx' or 'elp'.
     * @returns {{ findings: object[], packageInfo: object }}
     */
    function validatePackage(zipFiles, format) {
        var findings = [];
        var fileNames = Object.keys(zipFiles);
        var fileNameSet = new Set(fileNames);

        var packageInfo = {
            totalFiles: fileNames.length,
            totalDirs: 0,
            hasContentXml: fileNameSet.has('content.xml'),
            hasContentV3Xml: fileNameSet.has('contentv3.xml'),
            hasContentDtd: fileNameSet.has('content.dtd'),
            hasIndexHtml: fileNameSet.has('index.html'),
            hasScreenshotPng: fileNameSet.has('screenshot.png'),
            directories: {},
            format: format || 'unknown'
        };

        // Count directories vs files
        fileNames.forEach(function (name) {
            if (zipFiles[name].dir) {
                packageInfo.totalDirs++;
            }
        });

        // Detect format if not specified
        if (!format) {
            if (packageInfo.hasContentXml) {
                packageInfo.format = 'elpx';
            } else if (packageInfo.hasContentV3Xml) {
                packageInfo.format = 'elp';
            }
        }

        // Check required files (only for modern elpx)
        if (packageInfo.format === 'elpx') {
            REQUIRED_FILES.forEach(function (req) {
                if (req.path === 'content.xml' && packageInfo.hasContentXml) return;
                if (req.path !== 'content.xml' && !fileNameSet.has(req.path)) {
                    findings.push(
                        createFinding(req.rule, {
                            details: 'The file "' + req.path + '" (' + req.label + ') was not found in the package.',
                            suggestion:
                                'This file is expected in a standard .elpx package. Re-export from eXeLearning if possible.'
                        })
                    );
                }
            });
        }

        // Check recommended directories
        RECOMMENDED_DIRS.forEach(function (dir) {
            var hasDir = fileNames.some(function (name) {
                return name.startsWith(dir.prefix) || name === dir.prefix.slice(0, -1);
            });
            packageInfo.directories[dir.prefix] = hasDir;
            if (!hasDir && packageInfo.format === 'elpx') {
                findings.push(
                    createFinding(dir.rule, {
                        details: 'The directory "' + dir.prefix + '" (' + dir.label + ') was not found.',
                        suggestion: 'This directory is recommended for a complete .elpx package.'
                    })
                );
            }
        });

        /*
         * v4 packages must ship a project thumbnail at the archive root
         * (`screenshot.png`, 1280×720 PNG). The importer does not require
         * it, but tooling (LMS thumbnails, file-manager previews,
         * repository indexes) does. A package without one can be patched
         * with the eXeLearning repository's `scripts/add-screenshot.ts`.
         */
        if (packageInfo.format === 'elpx' && !packageInfo.hasScreenshotPng) {
            findings.push(
                createFinding('PKG015', {
                    details: 'The file "screenshot.png" was not found at the archive root.',
                    suggestion:
                        'v4 packages should include a 1280×720 PNG thumbnail at the ZIP root. ' +
                        'Patch existing packages with `bun run scripts/add-screenshot.ts <file>.elpx` ' +
                        'or set a screenshot in Project Properties before exporting.'
                })
            );
        } else if (packageInfo.format === 'elpx' && packageInfo.hasScreenshotPng) {
            // Best-effort PNG magic-byte check
            var magic = isPngEntryMagicValid(zipFiles['screenshot.png']);
            if (magic === false) {
                findings.push(
                    createFinding('PKG016', {
                        details:
                            'The file "screenshot.png" exists at the archive root but does not start with the PNG magic bytes (89 50 4E 47 0D 0A 1A 0A).',
                        location: { path: 'screenshot.png' },
                        suggestion:
                            'Ensure the file is a valid PNG. The exporter validates magic bytes before writing it.'
                    })
                );
            }
        }

        /*
         * Legacy v3 per-asset UUID subfolders inside content/resources/ are
         * not a v4 feature. Flag any such entry but do NOT flag user-created
         * folders (any subfolder whose first segment is not 14 digits + 6
         * uppercase alphanumeric chars is a user folder and is valid).
         */
        var legacyFoldersSeen = {};
        fileNames.forEach(function (name) {
            var m = name.match(LEGACY_UUID_FOLDER_RE);
            if (!m) return;
            var folder = name.split('/').slice(0, 3).join('/'); // content/resources/<UUID>
            legacyFoldersSeen[folder] = true;
        });
        Object.keys(legacyFoldersSeen).forEach(function (folder) {
            findings.push(
                createFinding('PKG017', {
                    details:
                        'Found legacy v3 per-asset UUID subfolder "' +
                        folder +
                        '/". v4 stores assets directly under content/resources/ (optionally inside user-created folders).',
                    location: { path: folder + '/' },
                    evidence: { folder: folder },
                    suggestion:
                        'Run `bun run scripts/flatten-elpx.ts <file>.elpx` from the eXeLearning repository to normalise this layout. The script preserves user folders and only collapses subfolders matching the ODE-ID pattern (14 digits + 6 uppercase alphanumeric chars).'
                })
            );
        });

        // The ZIP reader cleans the names ("../a" is listed as "a") and keeps the one in the archive here.
        var archiveNames = fileNames.map(function (name) {
            return zipFiles[name].unsafeOriginalName || name;
        });

        // Check for path traversal
        archiveNames.forEach(function (name) {
            if (/\.\.[\\/]/.test(name) || /[\\/]\.\.[\\/]/.test(name) || /[\\/]\.\.$/.test(name)) {
                findings.push(
                    createFinding('PKG010', {
                        details: 'Path traversal sequence found in archive entry.',
                        location: { path: name },
                        evidence: { filename: name },
                        suggestion: 'This may indicate a malicious or corrupted archive. Do not extract to disk.'
                    })
                );
            }
        });

        // Check for absolute paths
        archiveNames.forEach(function (name) {
            if (/^[A-Za-z]:[\\/]/.test(name) || (name.startsWith('/') && name.length > 1)) {
                findings.push(
                    createFinding('PKG011', {
                        details: 'Absolute path found in archive entry.',
                        location: { path: name },
                        evidence: { filename: name },
                        suggestion: 'Archive entries should use relative paths.'
                    })
                );
            }
        });

        // Once for the package: macOS adds one for each file.
        var macExtras = fileNames.filter(function (name) {
            return isMacExtra(name) && !zipFiles[name].dir;
        });
        if (macExtras.length) {
            findings.push(
                createFinding('PKG012', {
                    details: 'Files that macOS adds when it compresses: ' + macExtras.length + '.',
                    location: { path: macExtras[0] },
                    evidence: { count: macExtras.length, sample: macExtras.slice(0, 5) },
                    suggestion: 'They are not part of the project and can be removed.'
                })
            );
        }

        // Check for suspicious filenames
        fileNames.forEach(function (name) {
            if (isMacExtra(name)) return;
            var baseName = name.split('/').pop();
            SUSPICIOUS_PATTERNS.forEach(function (pattern) {
                if (pattern.test(baseName) || pattern.test(name)) {
                    findings.push(
                        createFinding('PKG012', {
                            details: 'Suspicious or unexpected file found in the package.',
                            location: { path: name },
                            evidence: { filename: baseName, pattern: pattern.toString() },
                            suggestion:
                                'This file is typically not part of an .elpx package and may have been included accidentally.'
                        })
                    );
                }
            });
        });

        // Once for the package: one deep folder can hold thousands of files.
        var deep = archiveNames.filter(function (name) {
            return name.split('/').length - 1 > MAX_FOLDERS;
        });
        if (deep.length) {
            findings.push(
                createFinding('PKG026', {
                    details: 'Files inside more than ' + MAX_FOLDERS + ' folders: ' + deep.length + '.',
                    location: { path: deep[0] },
                    evidence: { files: deep.length },
                    suggestion: 'The platforms that host packages may refuse it. Move the files to fewer folders.'
                })
            );
        }

        fileNames.forEach(function (name) {
            var entry = zipFiles[name];
            if ((entry.unixPermissions & S_IFMT) === S_IFLNK) {
                findings.push(
                    createFinding('PKG027', {
                        details: 'The entry is a symbolic link, not a file.',
                        location: { path: name },
                        suggestion:
                            'A link can point outside the package. Replace it with the file, and extract the package with care.'
                    })
                );
            }
            var size = entry.size || 0;
            var packed = entry.compressedSize || 0;
            if (size > BOMB_BYTES && size > packed * BOMB_RATIO) {
                findings.push(
                    createFinding('PKG028', {
                        details:
                            'The file takes ' + packed + ' bytes in the ZIP and ' + size + ' bytes once extracted.',
                        location: { path: name },
                        evidence: { compressedSize: packed, uncompressedSize: size },
                        suggestion:
                            'It may be made to fill the disk or the memory. Check the file before extracting it.'
                    })
                );
            }
        });

        // Check for duplicate normalized paths
        var normalizedMap = {};
        fileNames.forEach(function (name) {
            if (zipFiles[name].dir) return;
            var normalized = name.toLowerCase().replace(/\\/g, '/');
            if (!normalizedMap[normalized]) {
                normalizedMap[normalized] = [];
            }
            normalizedMap[normalized].push(name);
        });
        Object.keys(normalizedMap).forEach(function (key) {
            if (normalizedMap[key].length > 1) {
                findings.push(
                    createFinding('PKG013', {
                        details: 'Multiple archive entries resolve to the same normalized path.',
                        evidence: { normalizedPath: key, entries: normalizedMap[key] },
                        suggestion: 'This may cause issues on case-insensitive file systems.'
                    })
                );
            }
        });

        var isFile = function (name) {
            return fileNameSet.has(name) && !zipFiles[name].dir;
        };
        var hasFolder = function (prefix) {
            return fileNames.some(function (name) {
                return name.indexOf(prefix) === 0;
            });
        };

        /*
         * A theme needs its config.xml and at least one stylesheet. Custom themes name their
         * files freely (content.css, default.js…), so style.css / style.js are not required.
         */
        if (hasFolder('theme/')) {
            var missingTheme = [];
            if (!isFile('theme/config.xml')) missingTheme.push('theme/config.xml');
            var hasThemeCss = fileNames.some(function (name) {
                return /^theme\/[^/]+\.css$/i.test(name);
            });
            if (!hasThemeCss) missingTheme.push('theme/*.css');
            if (missingTheme.length) {
                findings.push(
                    createFinding('PKG018', {
                        details: 'The theme/ folder is missing: ' + missingTheme.join(', ') + '.',
                        evidence: { missing: missingTheme },
                        suggestion: 'Export the project again from eXeLearning, or choose another style and export.'
                    })
                );
            }
        }

        /* The libraries every export loads (BASE_LIBRARIES in eXeLearning). */
        if (hasFolder('libs/')) {
            var missingLibs = BASE_LIBRARIES.filter(function (lib) {
                return !isFile('libs/' + lib);
            });
            if (missingLibs.length) {
                findings.push(
                    createFinding('PKG019', {
                        details: 'The libs/ folder is missing: ' + missingLibs.join(', ') + '.',
                        evidence: { missing: missingLibs },
                        suggestion:
                            'Without them the exported pages do not work. Export the project again from eXeLearning.'
                    })
                );
            }
        }

        /*
         * A ZIP with no manifest but with packages at its root: eXeLearning opens the nested
         * one when there is exactly one, and refuses when there are several.
         */
        if (!packageInfo.hasContentXml && !packageInfo.hasContentV3Xml) {
            var nested = fileNames.filter(function (name) {
                return name.indexOf('/') === -1 && /\.elpx?$/i.test(name);
            });
            if (nested.length > 1) {
                findings.push(
                    createFinding('PKG021', {
                        details: 'The ZIP has ' + nested.length + ' packages at its root: ' + nested.join(', ') + '.',
                        evidence: { packages: nested },
                        suggestion:
                            'eXeLearning refuses this file. Extract the ZIP and open the packages one at a time.'
                    })
                );
            } else if (nested.length === 1) {
                findings.push(
                    createFinding('PKG022', {
                        details: 'The ZIP is not a package itself: it contains "' + nested[0] + '".',
                        evidence: { packages: nested },
                        suggestion: 'eXeLearning opens the nested package.'
                    })
                );
            }
        }

        return { findings: findings, packageInfo: packageInfo };
    }

    /**
     * libs/elpx-manifest.js lists the files of the package so the "download source file"
     * iDevice can rebuild the .elpx in the browser.
     *
     * @param {string} text - The contents of libs/elpx-manifest.js.
     * @returns {object[]} Findings.
     */
    function validateElpxManifest(text) {
        var invalid = function (details) {
            return [
                createFinding('PKG020', {
                    details: details,
                    location: { path: 'libs/elpx-manifest.js' },
                    suggestion:
                        'Export the project again from eXeLearning: the source download of the published pages depends on this file.'
                })
            ];
        };
        var match = /window\.__ELPX_MANIFEST__\s*=\s*(\{[\s\S]*\})\s*;?\s*$/.exec(String(text).trim());
        if (!match) return invalid('It does not assign an object to window.__ELPX_MANIFEST__.');
        var manifest;
        try {
            manifest = JSON.parse(match[1]);
        } catch (error) {
            return invalid('The manifest is not valid JSON: ' + error.message);
        }
        if (!Array.isArray(manifest.files)) return invalid('The manifest has no "files" list.');
        if (typeof manifest.projectTitle !== 'string') return invalid('The manifest has no "projectTitle" text.');
        // The listed files are not checked against the ZIP: a manifest survives re-imports and
        // re-exports, and eXeLearning's own reference packages carry lists that no longer match.
        return [];
    }

    return {
        validatePackage: validatePackage,
        validateElpxManifest: validateElpxManifest,
        isMacExtra: isMacExtra,
        BASE_LIBRARIES: BASE_LIBRARIES,
        REQUIRED_FILES: REQUIRED_FILES,
        RECOMMENDED_DIRS: RECOMMENDED_DIRS
    };
});
