/**
 * Frontier Assets Processor - Extract EVE Frontier-specific assets
 * 
 * Identifies frontier-specific items using iconids.json and types.json,
 * copies PNG files to extracted/icons/, and creates a collated JSON index
 * 
 * Included icons:
 *   1. Any icon whose iconFile contains "frontier" (case-insensitive), as before, plus
 *      frontier-named files outside the Frontier/ folder (frontierToken.png, ...).
 *   2. Any icon referenced by a type in types.json that is an EVE Frontier item
 *      (published !== 0, or Frontier-era typeID >= 70000) and whose PNG exists on disk.
 *      Legacy unpublished EVE Online types (mannequin parts, old inventory icons, ...)
 *      are not pulled in.
 * 
 * Every typeID sharing an iconID is recorded (typeIDs on each asset), and a top-level
 * typeIcons map (String(typeID) -> uploaded relative path) covers every mapped type.
 */

import fs from 'fs';
import path from 'path';
import { 
    logger, 
    projectRoot, 
    json,
    files,
    StatsCollector,
    ensureDirectories 
} from '../utils.js';

/** Lowest typeID range used by EVE Frontier-era content. */
const FRONTIER_TYPE_ID_MIN = 70000;

/**
 * Identify frontier-specific icon paths (case-insensitive "frontier" anywhere)
 */
function isFrontierIcon(iconFile) {
    if (!iconFile) return false;
    return iconFile.toLowerCase().includes('frontier');
}

/**
 * Convert a res:/ icon path to a path relative to data/raw (POSIX separators)
 */
function toRelativePath(iconFile) {
    return iconFile.replace(/^res:\//i, '').replace(/\\/g, '/');
}

/**
 * Extract filename from icon path
 */
function extractIconFilename(iconFile) {
    if (!iconFile) return null;
    
    // Handle both forward and backward slashes
    const normalizedPath = iconFile.replace(/\\/g, '/');
    const parts = normalizedPath.split('/');
    return parts[parts.length - 1];
}

/**
 * Build a map of iconID -> every type that uses it (in types.json order)
 */
function buildTypesByIconId(types) {
    const typesByIconId = new Map();
    
    for (const [typeId, typeData] of Object.entries(types)) {
        if (typeData.iconID === undefined || typeData.iconID === null) continue;
        
        const key = String(typeData.iconID);
        if (!typesByIconId.has(key)) {
            typesByIconId.set(key, []);
        }
        
        typesByIconId.get(key).push({
            typeID: parseInt(typeId),
            typeName: typeData.typeNameID || 'Type ' + typeId,
            groupID: typeData.groupID,
            published: typeData.published,
            basePrice: typeData.basePrice || 0,
            volume: typeData.volume || 0,
            marketGroupID: typeData.marketGroupID
        });
    }
    
    return typesByIconId;
}

/**
 * Resolve the on-disk relative path (real casing) of a copied icon.
 * Windows is case-insensitive, so e.g. "icons/frontier/MedicalKit.png" may be stored
 * as "icons/Frontier/MedicalKit.png" when another icon created that folder first.
 * The deploy script uploads files under their on-disk names, and Spaces keys are
 * case-sensitive, so typeIcons must use the on-disk casing.
 */
function resolveDiskRelativePath(iconsDir, relativePath) {
    try {
        const realFile = fs.realpathSync.native(path.join(iconsDir, relativePath));
        const realRoot = fs.realpathSync.native(iconsDir);
        return path.relative(realRoot, realFile).replace(/\\/g, '/');
    } catch {
        return relativePath;
    }
}

/**
 * Copy icon file from source to destination, preserving directory structure
 */
async function copyIconFile(sourceBasePath, iconFile, destinationDir) {
    try {
        const filename = extractIconFilename(iconFile);
        if (!filename) return null;
        
        // Convert res:/ path to actual file path, preserving POSIX format
        const actualPath = toRelativePath(iconFile);
        const sourcePath = path.join(sourceBasePath, actualPath);
        
        // Preserve directory structure in destination
        const destinationPath = path.join(destinationDir, actualPath);
        const destinationDirPath = path.dirname(destinationPath);
        
        // Check if source file exists
        if (!fs.existsSync(sourcePath)) {
            logger.debug('Source icon not found: ' + sourcePath);
            return null;
        }
        
        // Ensure destination directory exists
        await fs.promises.mkdir(destinationDirPath, { recursive: true });
        
        // Copy the file
        await fs.promises.copyFile(sourcePath, destinationPath);
        logger.debug('Copied icon: ' + actualPath);
        
        return {
            originalPath: iconFile,
            relativePath: actualPath,
            filename: filename,
            diskRelativePath: resolveDiskRelativePath(destinationDir, actualPath)
        };
        
    } catch (error) {
        logger.error('Failed to copy icon ' + iconFile + ': ' + error.message);
        return null;
    }
}

/**
 * Case-insensitive index of files under data/raw (lowercase relative path -> actual relative path).
 * Built lazily and only used for graphicID icon lookups.
 */
let rawFileIndex = null;
function buildRawFileIndex(dir, baseDir, index) {
    let entries;
    try {
        entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
        return;
    }
    for (const entry of entries) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) {
            // ResFiles holds content-addressed blobs, not logical paths
            if (dir === baseDir && entry.name.toLowerCase() === 'resfiles') continue;
            buildRawFileIndex(full, baseDir, index);
        } else {
            const rel = path.relative(baseDir, full).replace(/\\/g, '/');
            index.set(rel.toLowerCase(), rel);
        }
    }
}

/**
 * Fallback: resolve logical res:/ paths through resfileindex.txt to content-addressed ResFiles blobs.
 * Returns lowercase logical path -> absolute blob path.
 */
let resfileIndexMap = null;
function loadResfileIndex(sourceBasePath) {
    if (resfileIndexMap) return resfileIndexMap;
    resfileIndexMap = new Map();
    const candidates = [
        path.join(sourceBasePath, 'resfileindex.txt'),
        path.join(sourceBasePath, 'stillness', 'resfileindex.txt')
    ];
    const indexFile = candidates.find((f) => fs.existsSync(f));
    if (!indexFile) return resfileIndexMap;
    const resFilesRoot = fs.existsSync(path.join(sourceBasePath, 'ResFiles'))
        ? path.join(sourceBasePath, 'ResFiles')
        : path.dirname(indexFile);
    for (const line of fs.readFileSync(indexFile, 'utf8').split(/\r?\n/)) {
        if (!line) continue;
        const [logical, blob] = line.split(',');
        if (!logical || !blob) continue;
        resfileIndexMap.set(logical.replace(/^res:\//i, '').replace(/\\/g, '/').toLowerCase(), path.join(resFilesRoot, blob.replace(/\\/g, '/')));
    }
    return resfileIndexMap;
}

/**
 * Locate a source icon by logical relative path, case-insensitively.
 * Prefers data/raw, falls back to resfileindex.txt -> ResFiles.
 * Returns { sourcePath, relativePath } or null.
 */
function locateSourceIcon(sourceBasePath, relativePath) {
    if (!rawFileIndex) {
        rawFileIndex = new Map();
        buildRawFileIndex(sourceBasePath, sourceBasePath, rawFileIndex);
    }
    const key = relativePath.toLowerCase();
    const actual = rawFileIndex.get(key);
    if (actual) {
        return { sourcePath: path.join(sourceBasePath, actual), relativePath: actual };
    }
    const blob = loadResfileIndex(sourceBasePath).get(key);
    if (blob && fs.existsSync(blob)) {
        return { sourcePath: blob, relativePath };
    }
    return null;
}

/**
 * Pick the best pre-rendered icon PNG for a graphicID from graphicids.json iconInfo.folder.
 * Preference: <graphicID>_128.png, _64.png, _32.png, <graphicID>.png
 */
function findGraphicIcon(sourceBasePath, graphicId, graphicids) {
    const graphic = graphicids[String(graphicId)];
    const folder = graphic && graphic.iconInfo && graphic.iconInfo.folder;
    if (!folder) return null;
    const folderRel = toRelativePath(folder).replace(/\/+$/, '');
    const names = [graphicId + '_128.png', graphicId + '_64.png', graphicId + '_32.png', graphicId + '.png'];
    for (const name of names) {
        const found = locateSourceIcon(sourceBasePath, folderRel + '/' + name);
        if (found) return found;
    }
    return null;
}

/**
 * Copy a located source icon into extracted/icons, preserving directory structure.
 */
async function copyLocatedIcon(located, destinationDir) {
    try {
        const destinationPath = path.join(destinationDir, located.relativePath);
        await fs.promises.mkdir(path.dirname(destinationPath), { recursive: true });
        await fs.promises.copyFile(located.sourcePath, destinationPath);
        return {
            originalPath: 'res:/' + located.relativePath,
            relativePath: located.relativePath,
            filename: extractIconFilename(located.relativePath),
            diskRelativePath: resolveDiskRelativePath(destinationDir, located.relativePath)
        };
    } catch (error) {
        logger.error('Failed to copy icon ' + located.relativePath + ': ' + error.message);
        return null;
    }
}

function typeInfoFromType(typeId, typeData) {
    return {
        typeID: parseInt(typeId),
        typeName: typeData.typeNameID || 'Type ' + typeId,
        groupID: typeData.groupID,
        published: typeData.published,
        basePrice: typeData.basePrice || 0,
        volume: typeData.volume || 0,
        marketGroupID: typeData.marketGroupID
    };
}

/**
 * Run frontier assets extraction
 */
export async function runFrontierAssetExtraction() {
    try {
        logger.info('\n🎯 Extracting EVE Frontier-specific assets...');
        
        const iconidsFile = path.join(projectRoot, 'data/json/iconids.json');
        const typesFile = path.join(projectRoot, 'data/json/types.json');
        const outputDir = path.join(projectRoot, 'data/extracted');
        const iconsDir = path.join(outputDir, 'icons');
        
        // Verify input files exist
        files.requireExists(iconidsFile, 'iconids.json not found. Run FSDBinary conversion first.');
        files.requireExists(typesFile, 'types.json not found. Run FSDBinary conversion first.');
        
        // Ensure output directories exist
        ensureDirectories(['data/extracted/icons']);
        
        // Load source data
        logger.info('Loading source data...');
        const iconids = json.load(iconidsFile);
        const types = json.load(typesFile);
        const graphicidsFile = path.join(projectRoot, 'data/json/graphicids.json');
        const graphicids = fs.existsSync(graphicidsFile) ? json.load(graphicidsFile) : null;
        
        logger.info('Loaded ' + Object.keys(iconids).length + ' icon definitions');
        logger.info('Loaded ' + Object.keys(types).length + ' type definitions');
        if (graphicids) {
            logger.info('Loaded ' + Object.keys(graphicids).length + ' graphic definitions');
        } else {
            logger.warning('graphicids.json not found; skipping graphicID icon extraction');
        }
        
        // Statistics tracking
        const stats = new StatsCollector();
        
        // Get source path
        const sourceBasePath = path.join(projectRoot, 'data/raw');
        if (!fs.existsSync(sourceBasePath)) {
            logger.error('Data directory not found. Make sure setup and file indexing have been completed.');
            throw new Error('Data directory not found');
        }
        
        // Map every iconID to all types that share it
        const typesByIconId = buildTypesByIconId(types);
        
        // Process icons and identify frontier assets
        const frontierAssets = [];
        const copiedIcons = [];
        const typeIcons = {};
        const uniqueCopiedPngs = new Set();
        
        logger.info('Processing icons and identifying frontier assets...');
        
        for (const [iconId, iconData] of Object.entries(iconids)) {
            const iconFile = iconData.iconFile;
            if (!iconFile) continue;
            
            const matchingTypes = typesByIconId.get(String(parseInt(iconId))) || [];
            const frontierPath = isFrontierIcon(iconFile);
            const referencedByFrontierItem = matchingTypes.some(
                (t) => Boolean(t.published) || t.typeID >= FRONTIER_TYPE_ID_MIN
            );
            
            if (!frontierPath && !referencedByFrontierItem) continue;
            
            const actualPath = toRelativePath(iconFile);
            
            // Non-frontier icons are only included when the source PNG exists on disk
            if (!frontierPath && !fs.existsSync(path.join(sourceBasePath, actualPath))) {
                stats.increment('referencedIconsMissingOnDisk');
                continue;
            }
            
            if (frontierPath) {
                stats.increment('frontierIconsFound');
            } else {
                stats.increment('referencedItemIconsFound');
            }
            
            // Copy the icon file
            const copiedIcon = await copyIconFile(sourceBasePath, iconFile, iconsDir);
            
            if (copiedIcon) {
                stats.increment('iconsCopied');
                uniqueCopiedPngs.add(copiedIcon.diskRelativePath.toLowerCase());
                const { diskRelativePath, ...copiedIconPublic } = copiedIcon;
                copiedIcons.push(copiedIconPublic);
            }
            
            // First match kept as typeInfo for backward compatibility
            const typeInfo = matchingTypes.length > 0 ? matchingTypes[0] : null;
            const typeIDs = matchingTypes.map((t) => t.typeID);
            
            const frontierAsset = {
                iconID: parseInt(iconId),
                iconFile: iconFile,
                relativePath: actualPath,
                filename: extractIconFilename(iconFile),
                copied: copiedIcon !== null,
                typeInfo: typeInfo,
                typeIDs: typeIDs
            };
            if (copiedIcon) {
                frontierAsset.uploadedPath = copiedIcon.diskRelativePath;
            }
            
            frontierAssets.push(frontierAsset);
            stats.increment('frontierAssetsProcessed');
            
            if (typeInfo) {
                stats.increment('assetsWithTypeInfo');
            }
            
            // Map every typeID sharing this icon to the uploaded (on-disk casing) path
            if (copiedIcon) {
                for (const typeID of typeIDs) {
                    const key = String(typeID);
                    if (!(key in typeIcons)) {
                        typeIcons[key] = copiedIcon.diskRelativePath;
                    }
                }
            }
        }
        
// Graphic-only types: pre-rendered 2D icons referenced via graphicids.json iconInfo.folder
        if (graphicids) {
            logger.info('Processing graphicID icons for types without an iconID mapping...');

            const typesByGraphicId = new Map();
            for (const [typeId, typeData] of Object.entries(types)) {
                if (typeData.graphicID === undefined || typeData.graphicID === null) continue;
                const key = String(typeData.graphicID);
                if (!typesByGraphicId.has(key)) typesByGraphicId.set(key, []);
                typesByGraphicId.get(key).push(typeInfoFromType(typeId, typeData));
            }

            // graphicIDs needed by in-scope types (published or Frontier-era) that are not mapped yet
            const neededGraphicIds = new Set();
            for (const [typeId, typeData] of Object.entries(types)) {
                if (typeData.graphicID === undefined || typeData.graphicID === null) continue;
                if (String(typeId) in typeIcons) continue;
                if (!(Boolean(typeData.published) || parseInt(typeId) >= FRONTIER_TYPE_ID_MIN)) continue;
                neededGraphicIds.add(String(typeData.graphicID));
            }

            for (const graphicKey of neededGraphicIds) {
                const graphicId = parseInt(graphicKey);
                const located = findGraphicIcon(sourceBasePath, graphicId, graphicids);
                if (!located) {
                    stats.increment('graphicIconsNotFound');
                    continue;
                }
                stats.increment('graphicIconsFound');

                const copiedIcon = await copyLocatedIcon(located, iconsDir);
                if (!copiedIcon) continue;

                stats.increment('iconsCopied');
                stats.increment('graphicIconsCopied');
                uniqueCopiedPngs.add(copiedIcon.diskRelativePath.toLowerCase());
                const { diskRelativePath, ...copiedIconPublic } = copiedIcon;
                copiedIcons.push(copiedIconPublic);

                const matchingTypes = typesByGraphicId.get(graphicKey) || [];
                const typeInfo = matchingTypes.length > 0 ? matchingTypes[0] : null;
                const typeIDs = matchingTypes.map((t) => t.typeID);

                const graphicAsset = {
                    iconID: null,
                    graphicID: graphicId,
                    iconFile: copiedIcon.originalPath,
                    relativePath: located.relativePath,
                    filename: copiedIcon.filename,
                    copied: true,
                    typeInfo: typeInfo,
                    typeIDs: typeIDs,
                    uploadedPath: diskRelativePath
                };
                frontierAssets.push(graphicAsset);
                stats.increment('frontierAssetsProcessed');
                if (typeInfo) stats.increment('assetsWithTypeInfo');

                for (const typeID of typeIDs) {
                    const key = String(typeID);
                    if (!(key in typeIcons)) {
                        typeIcons[key] = diskRelativePath;
                    }
                }
            }
        }


        // Organize assets by category
        const assetsByCategory = {};
        const assetsWithoutTypes = [];
        
        for (const asset of frontierAssets) {
            if (asset.typeInfo) {
                const category = asset.typeInfo.groupID || 'unknown';
                if (!assetsByCategory[category]) {
                    assetsByCategory[category] = [];
                }
                assetsByCategory[category].push(asset);
            } else {
                assetsWithoutTypes.push(asset);
            }
        }
        
        const sortedTypeIcons = {};
        for (const key of Object.keys(typeIcons).sort((a, b) => Number(a) - Number(b))) {
            sortedTypeIcons[key] = typeIcons[key];
        }
        
        // Create comprehensive frontier assets index
        const frontierAssetsIndex = {
            metadata: {
                extractedAt: new Date().toISOString(),
                totalAssets: frontierAssets.length,
                copiedIcons: copiedIcons.length,
                assetsWithTypeInfo: stats.get('assetsWithTypeInfo'),
                assetsWithoutTypes: assetsWithoutTypes.length,
                uniqueIconsCopied: uniqueCopiedPngs.size,
                typeIconMappings: Object.keys(sortedTypeIcons).length
            },
            summary: {
                totalFrontierAssets: frontierAssets.length,
                categorizedAssets: Object.keys(assetsByCategory).length,
                iconsCopied: copiedIcons.length
            },
            assets: frontierAssets,
            assetsByCategory: assetsByCategory,
            assetsWithoutTypes: assetsWithoutTypes,
            copiedIcons: copiedIcons,
            typeIcons: sortedTypeIcons
        };
        
        // Write outputs
        const outputs = [
            {
                file: 'frontier_assets.json',
                data: frontierAssetsIndex,
                description: 'EVE Frontier-specific assets index (' + frontierAssets.length + ' assets, ' + Object.keys(sortedTypeIcons).length + ' type icon mappings)'
            },
            {
                file: 'frontier_assets_summary.json',
                data: {
                    ...frontierAssetsIndex.metadata,
                    ...frontierAssetsIndex.summary,
                    categories: Object.keys(assetsByCategory).map(categoryId => ({
                        categoryId: parseInt(categoryId),
                        assetCount: assetsByCategory[categoryId].length
                    }))
                },
                description: 'Summary of frontier assets extraction'
            }
        ];
        
        for (const output of outputs) {
            const outputPath = path.join(outputDir, output.file);
            json.save(outputPath, output.data, output.description);
        }
        
        // Generate summary statistics
        const summary = stats.summary();
        
        const summaryPath = path.join(outputDir, 'frontier_extraction_summary.json');
        json.save(summaryPath, summary, 'Frontier asset extraction summary and statistics');
        
        logger.info('\n📊 Frontier Asset Extraction Summary:');
        logger.info('   Frontier-path icons found: ' + stats.get('frontierIconsFound'), 'green');
        logger.info('   Referenced item icons found: ' + stats.get('referencedItemIconsFound'), 'green');
        logger.info('   graphicID icons copied: ' + stats.get('graphicIconsCopied') + ' (not found: ' + stats.get('graphicIconsNotFound') + ')', 'green');
        logger.info('   Icons copied: ' + stats.get('iconsCopied') + ' (' + uniqueCopiedPngs.size + ' unique PNGs)', 'green');
        logger.info('   Assets with type info: ' + stats.get('assetsWithTypeInfo'), 'green');
        logger.info('   Total assets: ' + stats.get('frontierAssetsProcessed'), 'green');
        logger.info('   Type icon mappings: ' + Object.keys(sortedTypeIcons).length, 'green');
        logger.info('   Asset categories: ' + Object.keys(assetsByCategory).length, 'cyan');
        
        logger.success('\n🎯 Frontier assets extracted successfully!');
        
        return summary;
        
    } catch (error) {
        logger.error('Frontier asset extraction failed: ' + error.message);
        throw error;
    }
}

