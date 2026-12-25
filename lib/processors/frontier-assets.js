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
        
        logger.info('Loaded ' + Object.keys(iconids).length + ' icon definitions');
        logger.info('Loaded ' + Object.keys(types).length + ' type definitions');
        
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

