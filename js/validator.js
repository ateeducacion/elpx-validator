/**
 * eXeLearning Package Validator – main module.
 *
 * This module orchestrates all validation sub-modules and exposes both
 * the new structured-finding API and the original legacy helpers so
 * that existing tests and consumers continue to work.
 *
 * @module ELPValidator
 */
(function (global, factory) {
    if (typeof module === 'object' && module.exports) {
        var rulesModule = require('./core/rules');
        var modelModule = require('./core/model');
        var packageRules = require('./validators/package-rules');
        var xmlRules = require('./validators/xml-rules');
        var navRules = require('./validators/nav-rules');
        var ideviceRules = require('./validators/idevice-rules');
        var assetRules = require('./validators/asset-rules');
        var ideviceRegistry = require('./registries/idevice-types');
        module.exports = factory(
            rulesModule,
            modelModule,
            packageRules,
            xmlRules,
            navRules,
            ideviceRules,
            assetRules,
            ideviceRegistry
        );
    } else {
        global.ELPValidator = factory(
            global.ELPXRules,
            global.ELPXModel,
            global.ELPXPackageRules,
            global.ELPXXmlRules,
            global.ELPXNavRules,
            global.ELPXIdeviceRules,
            global.ELPXAssetRules,
            global.ELPXIdeviceRegistry
        );
    }
})(
    typeof self !== 'undefined' ? self : this,
    function (rulesModule, modelModule, packageRules, xmlRules, navRules, ideviceRules, assetRules, ideviceRegistry) {
        'use strict';

        /* ================================================================== */
        /*  New structured validation API                                     */
        /* ================================================================== */

        /**
         * Load a package the way eXeLearning opens it: out of the only folder of the ZIP, and out
         * of the only package at its root. The result also has what JSZip leaves out, for
         * runFullValidation(): `packageFindings`, with the repeated entries and the wrappers.
         *
         * @param {Function} JSZip - The JSZip constructor.
         * @param {ArrayBuffer|Uint8Array} data - The bytes of the file.
         * @returns {Promise<object>} A JSZip instance.
         */
        async function loadPackage(JSZip, data) {
            var zip = await loadZip(JSZip, data);
            unwrapFolder(zip);
            if (zip.file('content.xml') || zip.file('contentv3.xml')) return zip;

            var nested = Object.keys(zip.files).filter(function (name) {
                return !zip.files[name].dir && name.indexOf('/') === -1 && /\.elpx?$/i.test(name);
            });
            if (nested.length !== 1) return zip;
            // Only one level, as eXeLearning does.
            var inner = await loadZip(JSZip, await zip.file(nested[0]).async('uint8array'));
            // What is wrong in the outer ZIP counts too; PKG022 is among it.
            inner.packageFindings = zip.packageFindings
                .concat(packageRules.validatePackage(zip.files, 'unknown').findings)
                .concat(inner.packageFindings);
            return inner;
        }

        /** JSZip keeps the last of the entries with one name: note the repeated ones as it adds them. */
        async function loadZip(JSZip, data) {
            var zip = new JSZip();
            var seen = new Set();
            var repeated = new Set();
            var addFile = zip.file;
            zip.file = function (name, content, options) {
                if (arguments.length > 1 && !options.dir) {
                    if (seen.has(name)) repeated.add(name);
                    seen.add(name);
                }
                return addFile.apply(this, arguments);
            };
            await zip.loadAsync(data);
            delete zip.file; // back to the one of the prototype
            zip.packageFindings = Array.from(repeated).map(function (name) {
                return rulesModule.createFinding('PKG023', {
                    details: 'The ZIP has more than one entry for "' + name + '".',
                    location: { path: name },
                    suggestion:
                        'Each program may read a different one. Open the project in eXeLearning, check it and save it again.'
                });
            });
            return zip;
        }

        function unwrapFolder(zip) {
            var names = Object.keys(zip.files);
            var folder = names.length ? names[0].split('/')[0] + '/' : '';
            var isWrapped = names.every(function (name) {
                return name.indexOf(folder) === 0;
            });
            if (!names.length || !isWrapped) return;
            names.forEach(function (name) {
                var entry = zip.files[name];
                delete zip.files[name];
                entry.name = name.slice(folder.length);
                if (entry.name) zip.files[entry.name] = entry;
            });
            zip.packageFindings.push(
                rulesModule.createFinding('PKG025', {
                    details: 'All the files are inside the folder "' + folder + '".',
                    evidence: { folder: folder },
                    suggestion: 'eXeLearning opens it, but other programs expect content.xml at the root of the ZIP.'
                })
            );
        }

        var CRC_TABLE = Array.from({ length: 256 }, function (_, n) {
            for (var k = 0; k < 8; k++) n = n & 1 ? 0xedb88320 ^ (n >>> 1) : n >>> 1;
            return n;
        });

        function crc32(bytes) {
            var crc = -1;
            for (var i = 0; i < bytes.length; i++) crc = CRC_TABLE[(crc ^ bytes[i]) & 255] ^ (crc >>> 8);
            return ~crc;
        }

        /** Files whose bytes do not match the CRC the ZIP has for them. JSZip reads them without a word. */
        async function findDamagedFiles(zipFiles) {
            var findings = [];
            // One at a time: only one file is in memory unpacked.
            for (var name of Object.keys(zipFiles)) {
                var entry = zipFiles[name];
                // Entries added by hand (not read from a ZIP) have no CRC yet.
                if (entry.dir || !entry._data || typeof entry._data.crc32 !== 'number') continue;
                var isDamaged;
                try {
                    isDamaged = crc32(await entry.async('uint8array')) !== (entry._data.crc32 | 0);
                } catch {
                    isDamaged = true;
                }
                if (isDamaged) {
                    findings.push(
                        rulesModule.createFinding('PKG024', {
                            details: 'The contents of "' + name + '" do not match their checksum in the ZIP.',
                            location: { path: name },
                            suggestion: 'The file was damaged. Get another copy of the package, or replace this file.'
                        })
                    );
                }
            }
            return findings;
        }

        /**
         * Run the full validation pipeline on a loaded ZIP.
         *
         * @param {object} zip      - A JSZip instance, better from loadPackage(): JSZip alone hides
         *                            repeated entries and does not open wrapped packages.
         * @param {object} [opts]   - Optional settings.
         * @returns {Promise<object>} The complete validation report.
         */
        async function runFullValidation(zip, opts) {
            var options = opts || {};
            var report = {
                format: 'unknown',
                findings: [],
                model: null,
                metadata: null,
                packageInfo: null,
                ideviceSummary: null,
                assetInventory: [],
                assetSummary: null,
                pageTitles: [],
                counts: { errors: 0, warnings: 0, infos: 0 }
            };

            var zipFiles = zip.files;

            /* -------------------------------------------------------------- */
            /*  1. Package-level validation                                   */
            /* -------------------------------------------------------------- */

            var hasContentXml = !!zip.file('content.xml');
            var hasContentV3 = !!zip.file('contentv3.xml');

            if (hasContentXml) {
                report.format = 'elpx';
            } else if (hasContentV3) {
                report.format = 'elp';
            }

            var pkgResult = packageRules.validatePackage(zipFiles, report.format);
            report.findings = report.findings.concat(
                zip.packageFindings || [],
                pkgResult.findings,
                await findDamagedFiles(zipFiles)
            );
            report.packageInfo = pkgResult.packageInfo;

            var elpxManifest = zip.file('libs/elpx-manifest.js');
            if (elpxManifest) {
                var manifestText = await elpxManifest.async('string').catch(function () {
                    return '';
                });
                report.findings = report.findings.concat(packageRules.validateElpxManifest(manifestText));
            }

            /* -------------------------------------------------------------- */
            /*  2. Read and parse manifest XML                                */
            /* -------------------------------------------------------------- */

            var manifestName = report.format === 'elp' ? 'contentv3.xml' : 'content.xml';
            var manifestFile = zip.file(manifestName);

            if (!manifestFile) {
                // Already reported by package rules; add compatibility finding
                report.findings.push(
                    rulesModule.createFinding(report.format === 'elp' ? 'COMPAT001' : 'PKG002', {
                        details: 'No usable manifest file was found in the package.'
                    })
                );
                tallyFindings(report);
                return report;
            }

            var xmlString;
            try {
                xmlString = await manifestFile.async('string');
            } catch (e) {
                report.findings.push(
                    rulesModule.createFinding('XML001', {
                        details: 'Unable to read ' + manifestName + ' from the archive: ' + e.message
                    })
                );
                tallyFindings(report);
                return report;
            }

            if (report.format === 'elpx' && !isUtf8(await manifestFile.async('uint8array'))) {
                report.findings.push(
                    rulesModule.createFinding('XML009', {
                        details:
                            'content.xml has bytes that are not UTF-8, so some letters are lost when it is opened.',
                        location: { path: 'content.xml' },
                        suggestion: 'Save content.xml as UTF-8, or export the project again from eXeLearning.'
                    })
                );
            }

            var parseResult = xmlRules.parseAndValidateXml(xmlString);
            report.findings = report.findings.concat(parseResult.findings);

            if (!parseResult.document) {
                tallyFindings(report);
                return report;
            }

            var xmlDoc = parseResult.document;

            /* -------------------------------------------------------------- */
            /*  3. Legacy .elp handling                                       */
            /* -------------------------------------------------------------- */

            if (report.format === 'elp') {
                report.findings.push(
                    rulesModule.createFinding('COMPAT001', {
                        details:
                            'This is a legacy .elp package using contentv3.xml. Structural and semantic validation is limited.'
                    })
                );
                report.metadata = normalizeLegacyMetadata(extractLegacyMetadata(xmlDoc));
                tallyFindings(report);
                return report;
            }

            /* -------------------------------------------------------------- */
            /*  4. XML schema validation (modern .elpx)                       */
            /* -------------------------------------------------------------- */

            report.findings.push(
                rulesModule.createFinding('COMPAT002', {
                    details: 'Modern .elpx package detected with content.xml ODE 2.0 format.'
                })
            );

            var schemaFindings = xmlRules.validateSchema(xmlDoc, xmlString);
            report.findings = report.findings.concat(schemaFindings);

            /* -------------------------------------------------------------- */
            /*  5. Build project model                                        */
            /* -------------------------------------------------------------- */

            var model = modelModule.buildModel(xmlDoc);
            report.model = model;

            if (!model) {
                tallyFindings(report);
                return report;
            }

            /* -------------------------------------------------------------- */
            /*  6. Extract metadata                                           */
            /* -------------------------------------------------------------- */

            report.metadata = {
                properties: model.properties || {},
                resources: model.resources || {}
            };

            // Metadata & ID validation
            var metaFindings = navRules.validateMetadata(model.properties);
            report.findings = report.findings.concat(metaFindings);

            var idFindings = navRules.validateIdFormats(model.resources);
            report.findings = report.findings.concat(idFindings);

            /* -------------------------------------------------------------- */
            /*  7. Navigation & reference validation                          */
            /* -------------------------------------------------------------- */

            var navFindings = navRules.validateNavigation(model);
            report.findings = report.findings.concat(navFindings);

            // Extract page titles
            report.pageTitles = model.pages.map(function (p) {
                return p.pageName || p.odePageId || '(untitled)';
            });

            /* -------------------------------------------------------------- */
            /*  8. iDevice validation                                         */
            /* -------------------------------------------------------------- */

            var idevResult = ideviceRules.validateIdevices(model, zipFiles);
            report.findings = report.findings.concat(idevResult.findings);
            report.ideviceSummary = idevResult.ideviceSummary;

            /* -------------------------------------------------------------- */
            /*  9. Asset inventory & validation                               */
            /* -------------------------------------------------------------- */

            report.assetInventory = assetRules.buildInventory(zipFiles);

            // Optionally read exported HTML for cross-references
            var htmlContents = {};
            if (!options.skipHtmlCrossCheck) {
                var htmlFiles = Object.keys(zipFiles).filter(function (name) {
                    return (name === 'index.html' || name.startsWith('html/')) && name.endsWith('.html');
                });
                for (var i = 0; i < htmlFiles.length; i++) {
                    try {
                        htmlContents[htmlFiles[i]] = await zip.file(htmlFiles[i]).async('string');
                    } catch {
                        // Skip unreadable files
                    }
                }
            }

            // Read CSS files for url(...) cross-references
            var cssContents = {};
            if (!options.skipHtmlCrossCheck) {
                var cssFiles = Object.keys(zipFiles).filter(function (name) {
                    return name.endsWith('.css') && !zipFiles[name].dir;
                });
                for (var j = 0; j < cssFiles.length; j++) {
                    try {
                        cssContents[cssFiles[j]] = await zip.file(cssFiles[j]).async('string');
                    } catch {
                        // Skip unreadable files
                    }
                }
            }

            var refResult = assetRules.extractReferences(model, htmlContents, cssContents);
            var assetResult = assetRules.validateAssets(report.assetInventory, refResult.referencesByPath, zipFiles);
            report.findings = report.findings.concat(assetResult.findings);
            report.assetSummary = assetResult.assetSummary;

            /* -------------------------------------------------------------- */
            /*  10. Tally                                                     */
            /* -------------------------------------------------------------- */

            tallyFindings(report);
            return report;
        }

        function isUtf8(bytes) {
            try {
                new TextDecoder('utf-8', { fatal: true }).decode(bytes);
                return true;
            } catch {
                return false;
            }
        }

        function tallyFindings(report) {
            report.counts = { errors: 0, warnings: 0, infos: 0 };
            report.findings.forEach(function (f) {
                if (f.severity === 'error') report.counts.errors++;
                else if (f.severity === 'warning') report.counts.warnings++;
                else report.counts.infos++;
            });
        }

        /* ================================================================== */
        /*  Legacy API (backward-compatible)                                  */
        /* ================================================================== */

        var REQUIRED_NAV_FIELDS = ['odePageId', 'pageName', ['odeNavStructureSyncOrder', 'odeNavStructureOrder']];
        var REQUIRED_BLOCK_FIELDS = ['odeBlockId', 'blockName'];
        var REQUIRED_COMPONENT_FIELDS = ['odeIdeviceId', 'odeIdeviceTypeName', 'htmlView', 'jsonProperties'];

        function parseContentXml(xmlString) {
            if (typeof xmlString !== 'string') {
                return { status: 'error', message: 'The provided XML payload is not a string.' };
            }

            var parser = new DOMParser();
            var xmlDoc = parser.parseFromString(xmlString, 'application/xml');
            var parserError = xmlDoc.querySelector('parsererror');

            if (parserError) {
                var detail = (parserError.textContent || '').trim();
                var message = detail
                    ? 'The XML document is not well-formed: ' + detail
                    : 'The XML document is not well-formed.';
                return { status: 'error', message: message };
            }

            return { status: 'success', document: xmlDoc };
        }

        function checkRootElement(xmlDoc) {
            if (!xmlDoc || !xmlDoc.documentElement) {
                return { status: 'error', message: 'Unable to read the XML root element.' };
            }

            var tagName = xmlDoc.documentElement.tagName;
            if (!tagName) {
                return { status: 'error', message: 'The XML root element is missing a tag name.' };
            }

            if (tagName.toLowerCase() !== 'ode') {
                return {
                    status: 'error',
                    message: 'Expected the root element to be <ode>, found <' + tagName + '> instead.'
                };
            }

            return { status: 'success', message: 'The root element is <ode>.' };
        }

        function checkNavStructures(xmlDoc) {
            var navStructures = xmlDoc.getElementsByTagName('odeNavStructures');
            if (!navStructures || navStructures.length === 0) {
                return { status: 'error', message: 'The <odeNavStructures> element is missing.' };
            }

            return { status: 'success', message: 'Navigation structures found.' };
        }

        function checkPagePresence(xmlDoc) {
            var pages = xmlDoc.getElementsByTagName('odeNavStructure');
            if (!pages || pages.length === 0) {
                return {
                    status: 'warning',
                    message: 'No <odeNavStructure> entries were found. The project appears to be empty.'
                };
            }

            return {
                status: 'success',
                message: 'Found ' + pages.length + ' page' + (pages.length === 1 ? '' : 's') + '.'
            };
        }

        function extractPageTitles(xmlDoc) {
            if (!xmlDoc) {
                return [];
            }
            var navStructures = Array.from(xmlDoc.getElementsByTagName('odeNavStructure'));
            return navStructures.map(function (nav) {
                var nameNode = nav.getElementsByTagName('pageName')[0];
                var idNode = nav.getElementsByTagName('odePageId')[0];
                var title = nameNode && nameNode.textContent ? nameNode.textContent.trim() : '';
                if (title) return title;
                var fallback = idNode && idNode.textContent ? idNode.textContent.trim() : '';
                return fallback || '(untitled)';
            });
        }

        function formatRequirement(requirement) {
            return Array.isArray(requirement) ? requirement.join(' / ') : requirement;
        }

        function ensureChildTags(node, requiredTags) {
            var missing = [];
            requiredTags.forEach(function (requirement) {
                var tags = Array.isArray(requirement) ? requirement : [requirement];
                var hasAny = tags.some(function (tag) {
                    return node.getElementsByTagName(tag)[0];
                });
                if (!hasAny) {
                    missing.push(formatRequirement(requirement));
                }
            });
            return missing;
        }

        function validateStructuralIntegrity(xmlDoc) {
            var issues = [];
            var navStructures = Array.from(xmlDoc.getElementsByTagName('odeNavStructure'));

            navStructures.forEach(function (navStructure, index) {
                var missingNavFields = ensureChildTags(navStructure, REQUIRED_NAV_FIELDS);
                if (missingNavFields.length > 0) {
                    issues.push(
                        'Navigation structure #' + (index + 1) + ' is missing fields: ' + missingNavFields.join(', ')
                    );
                }

                var pageStructures = navStructure.getElementsByTagName('odePagStructure');
                Array.from(pageStructures).forEach(function (pageStructure, blockIndex) {
                    var missingBlockFields = ensureChildTags(pageStructure, REQUIRED_BLOCK_FIELDS);
                    if (missingBlockFields.length > 0) {
                        issues.push(
                            'Block #' +
                                (blockIndex + 1) +
                                ' in page #' +
                                (index + 1) +
                                ' is missing fields: ' +
                                missingBlockFields.join(', ')
                        );
                    }

                    var components = pageStructure.getElementsByTagName('odeComponent');
                    Array.from(components).forEach(function (component, componentIndex) {
                        var missingComponentFields = ensureChildTags(component, REQUIRED_COMPONENT_FIELDS);
                        if (missingComponentFields.length > 0) {
                            issues.push(
                                'Component #' +
                                    (componentIndex + 1) +
                                    ' in block #' +
                                    (blockIndex + 1) +
                                    ' of page #' +
                                    (index + 1) +
                                    ' is missing fields: ' +
                                    missingComponentFields.join(', ')
                            );
                        }
                    });
                });
            });

            if (issues.length > 0) {
                return {
                    status: 'error',
                    message: issues.join(' ')
                };
            }

            return { status: 'success', message: 'The internal XML structure matches the expected layout.' };
        }

        function extractResourcePaths(xmlDoc) {
            var resourcePaths = new Set();
            var htmlNodes = Array.from(xmlDoc.getElementsByTagName('htmlView'));
            var jsonNodes = Array.from(xmlDoc.getElementsByTagName('jsonProperties'));
            var attributeRegex = /(?:src|href)=["']([^"']+)["']/gi;
            var resourceRegex = /(content|custom)\//i;

            htmlNodes.forEach(function (node) {
                var text = node.textContent || '';
                var match;
                while ((match = attributeRegex.exec(text)) !== null) {
                    var value = match[1];
                    if (resourceRegex.test(value)) {
                        resourcePaths.add(normalizeResourcePath(value));
                    }
                }
            });

            jsonNodes.forEach(function (node) {
                var text = node.textContent || '';
                try {
                    var json = JSON.parse(text);
                    collectPathsFromJson(json, resourcePaths);
                } catch {
                    var match;
                    while ((match = attributeRegex.exec(text)) !== null) {
                        var value = match[1];
                        if (resourceRegex.test(value)) {
                            resourcePaths.add(normalizeResourcePath(value));
                        }
                    }
                }
            });

            return Array.from(resourcePaths);
        }

        function collectPathsFromJson(value, accumulator) {
            if (!value) {
                return;
            }

            if (typeof value === 'string') {
                if (/(content|custom)\//i.test(value)) {
                    accumulator.add(normalizeResourcePath(value));
                }
                return;
            }

            if (Array.isArray(value)) {
                value.forEach(function (item) {
                    collectPathsFromJson(item, accumulator);
                });
                return;
            }

            if (typeof value === 'object') {
                Object.values(value).forEach(function (item) {
                    collectPathsFromJson(item, accumulator);
                });
            }
        }

        function normalizeResourcePath(path) {
            return decodeURIComponent(path.trim()).replace(/^\.\//, '').replace(/^\//, '').replace(/\\/g, '/');
        }

        function findMissingResources(paths, zip) {
            if (!paths || paths.length === 0) {
                return [];
            }

            var missing = [];
            paths.forEach(function (path) {
                var normalized = normalizeResourcePath(path);
                if (!zip.file(normalized)) {
                    var encoded = encodeURI(normalized);
                    if (!zip.file(encoded)) {
                        missing.push(path);
                    }
                }
            });
            return missing;
        }

        function extractMetadata(xmlDoc) {
            var metadata = { properties: {}, resources: {} };

            var propertyNodes = Array.from(xmlDoc.getElementsByTagName('odeProperty'));
            propertyNodes.forEach(function (property) {
                var keyNode = property.getElementsByTagName('key')[0];
                if (!keyNode || !keyNode.textContent) {
                    return;
                }
                var valueNode = property.getElementsByTagName('value')[0];
                var key = keyNode.textContent.trim();
                var value = valueNode && valueNode.textContent ? valueNode.textContent.trim() : '';
                if (key) {
                    metadata.properties[key] = value;
                }
            });

            var resourceNodes = Array.from(xmlDoc.getElementsByTagName('odeResource'));
            resourceNodes.forEach(function (resource) {
                var keyNode = resource.getElementsByTagName('key')[0];
                if (!keyNode || !keyNode.textContent) {
                    return;
                }
                var valueNode = resource.getElementsByTagName('value')[0];
                var key = keyNode.textContent.trim();
                var value = valueNode && valueNode.textContent ? valueNode.textContent.trim() : '';
                if (key) {
                    metadata.resources[key] = value;
                }
            });

            return metadata;
        }

        function extractLegacyMetadata(xmlDoc) {
            if (!xmlDoc || !xmlDoc.documentElement) {
                return null;
            }

            var metadata = { properties: {}, resources: {} };
            var root = xmlDoc.documentElement;
            var topDictionary = findFirstChildByLocalName(root, 'dictionary');

            if (!topDictionary) {
                return metadata;
            }

            metadata.properties = extractLegacyDictionary(topDictionary);

            var version = root.getAttribute('version');
            if (version) {
                metadata.properties.legacy_manifest_version = version;
            }

            var legacyClass = root.getAttribute('class');
            if (legacyClass) {
                metadata.properties.legacy_manifest_class = legacyClass;
            }

            return metadata;
        }

        function normalizeLegacyMetadata(metadata) {
            if (!metadata) {
                return null;
            }

            var normalized = {
                properties: {},
                resources: Object.assign({}, metadata.resources || {})
            };

            var properties = Object.assign({}, metadata.properties || {});

            if (properties._title && !properties.pp_title) {
                properties.pp_title = properties._title;
            }
            if (properties._author && !properties.pp_author) {
                properties.pp_author = properties._author;
            }
            if (properties._lang && !properties.pp_lang) {
                properties.pp_lang = properties._lang;
            }
            if (properties._description && !properties.pp_description) {
                properties.pp_description = properties._description;
            }
            if (properties._newlicense && !properties.license) {
                properties.license = properties._newlicense;
            }

            normalized.properties = properties;
            return normalized;
        }

        function findFirstChildByLocalName(node, localName) {
            if (!node || !node.children) {
                return null;
            }
            return Array.from(node.children).find(function (child) {
                return child.localName === localName;
            });
        }

        function extractLegacyDictionary(dictionaryNode) {
            var result = {};
            if (!dictionaryNode || !dictionaryNode.children) {
                return result;
            }

            var children = Array.from(dictionaryNode.children);
            for (var index = 0; index < children.length; index += 1) {
                var child = children[index];
                if (!child.getAttribute) {
                    continue;
                }
                var role = child.getAttribute('role');
                if (role !== 'key') {
                    continue;
                }

                var key = child.getAttribute('value') || child.textContent || '';
                if (!key) {
                    continue;
                }

                var valueNode = children[index + 1];
                if (valueNode) {
                    result[key] = extractLegacyValue(valueNode);
                    index += 1;
                }
            }

            return result;
        }

        function extractLegacyInstance(instanceNode) {
            if (!instanceNode || !instanceNode.children) {
                return {};
            }

            var dictionary = findFirstChildByLocalName(instanceNode, 'dictionary');
            return dictionary ? extractLegacyDictionary(dictionary) : {};
        }

        function extractLegacyList(listNode) {
            if (!listNode || !listNode.children) {
                return [];
            }
            return Array.from(listNode.children).map(function (child) {
                return extractLegacyValue(child);
            });
        }

        function extractLegacyValue(node) {
            if (!node) {
                return '';
            }

            var name = node.localName || node.tagName;
            switch (name) {
                case 'unicode':
                case 'string':
                case 'bool':
                case 'int':
                    return node.getAttribute('value') !== null ? node.getAttribute('value') : node.textContent || '';
                case 'list':
                    return extractLegacyList(node);
                case 'dictionary':
                    return extractLegacyDictionary(node);
                case 'instance':
                    return extractLegacyInstance(node);
                default:
                    return node.textContent || '';
            }
        }

        /* ================================================================== */
        /*  Public API                                                        */
        /* ================================================================== */

        return {
            // New structured API
            loadPackage: loadPackage,
            runFullValidation: runFullValidation,

            // Sub-modules (for direct access)
            rules: rulesModule,
            model: modelModule,
            packageRules: packageRules,
            xmlRules: xmlRules,
            navRules: navRules,
            ideviceRules: ideviceRules,
            assetRules: assetRules,
            ideviceRegistry: ideviceRegistry,

            // Legacy API (backward-compatible)
            parseContentXml: parseContentXml,
            checkRootElement: checkRootElement,
            checkNavStructures: checkNavStructures,
            checkPagePresence: checkPagePresence,
            validateStructuralIntegrity: validateStructuralIntegrity,
            extractResourcePaths: extractResourcePaths,
            findMissingResources: findMissingResources,
            normalizeResourcePath: normalizeResourcePath,
            extractMetadata: extractMetadata,
            extractLegacyMetadata: extractLegacyMetadata,
            normalizeLegacyMetadata: normalizeLegacyMetadata,
            extractPageTitles: extractPageTitles
        };
    }
);
