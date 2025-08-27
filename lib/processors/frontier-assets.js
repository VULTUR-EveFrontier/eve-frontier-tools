/**
 * Frontier Assets Processor - Extract EVE Frontier-specific assets
 * 
 * Identifies frontier-specific items using iconids.json and types.json,
 * copies PNG files to extracted/icons/, and creates a collated JSON index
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

/**
 * Identify frontier-specific icon paths
 */
function isFrontierIcon(iconFile) {
    if (!iconFile) return false;
    
    const lowerIconFile = iconFile.toLowerCase();
    
    // Primary frontier asset patterns
    const frontierPatterns = [
        '/ui/texture/icons/frontier/',
        '/ui/texture/icons/eve_frontier/',
        '/ui/texture/icons/evefrontier/',
        '/frontier/',
        'frontier_',
        'frontier/',
    ];
    
    return frontierPatterns.some(pattern => lowerIconFile.includes(pattern));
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
 * Copy icon file from source to destination, preserving directory structure
 */
async function copyIconFile(sourceBasePath, iconFile, destinationDir) {
    try {
        const filename = extractIconFilename(iconFile);
        if (!filename) return null;
        
        // Convert res:/ path to actual file path, preserving POSIX format
        const actualPath = iconFile.replace(/^res:\//, '').replace(/\\/g, '/');
        const sourcePath = path.join(sourceBasePath, actualPath);
        
        // Preserve directory structure in destination
        const destinationPath = path.join(destinationDir, actualPath);
        const destinationDirPath = path.dirname(destinationPath);
        
        // Check if source file exists
        if (!fs.existsSync(sourcePath)) {
            logger.debug(`Source icon not found: ${sourcePath}`);
            return null;
        }
        
        // Ensure destination directory exists
        await fs.promises.mkdir(destinationDirPath, { recursive: true });
        
        // Copy the file
        await fs.promises.copyFile(sourcePath, destinationPath);
        logger.debug(`Copied icon: ${actualPath}`);
        
        return {
            originalPath: iconFile,
            relativePath: actualPath,
            filename: filename
        };
        
    } catch (error) {
        logger.error(`Failed to copy icon ${iconFile}: ${error.message}`);
        return null;
    }
}

/**
 * Find type information for an icon ID
 */
function findTypeForIcon(iconId, types) {
    const iconIdNum = parseInt(iconId);
    
    // Search through types to find one that uses this icon
    for (const [typeId, typeData] of Object.entries(types)) {
        if (typeData.iconID === iconIdNum) {
            return {
                typeID: parseInt(typeId),
                typeName: typeData.typeNameID || `Type ${typeId}`,
                groupID: typeData.groupID,
                published: typeData.published,
                basePrice: typeData.basePrice || 0,
                volume: typeData.volume || 0,
                marketGroupID: typeData.marketGroupID
            };
        }
    }
    
    return null;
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
        
        logger.info(`Loaded ${Object.keys(iconids).length} icon definitions`);
        logger.info(`Loaded ${Object.keys(types).length} type definitions`);
        
        // Statistics tracking
        const stats = new StatsCollector();
        
        // Get source path
        const sourceBasePath = path.join(projectRoot, 'data/raw');
        if (!fs.existsSync(sourceBasePath)) {
            logger.error('Data directory not found. Make sure setup and file indexing have been completed.');
            throw new Error('Data directory not found');
        }
        
        // Process icons and identify frontier assets
        const frontierAssets = [];
        const copiedIcons = [];
        
        logger.info('Processing icons and identifying frontier assets...');
        
        for (const [iconId, iconData] of Object.entries(iconids)) {
            const iconFile = iconData.iconFile;
            
            if (isFrontierIcon(iconFile)) {
                stats.increment('frontierIconsFound');
                
                // Get the relative path for the asset (always generate this)
                const actualPath = iconFile.replace(/^res:\//, '').replace(/\\/g, '/');
                
                // Copy the icon file
                const copiedIcon = await copyIconFile(sourceBasePath, iconFile, iconsDir);
                
                if (copiedIcon) {
                    stats.increment('iconsCopied');
                    copiedIcons.push(copiedIcon);
                }
                
                // Find associated type information
                const typeInfo = findTypeForIcon(iconId, types);
                
                const frontierAsset = {
                    iconID: parseInt(iconId),
                    iconFile: iconFile,
                    relativePath: actualPath,
                    filename: extractIconFilename(iconFile),
                    copied: copiedIcon !== null,
                    typeInfo: typeInfo
                };
                
                frontierAssets.push(frontierAsset);
                stats.increment('frontierAssetsProcessed');
                
                if (typeInfo) {
                    stats.increment('assetsWithTypeInfo');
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
        
        // Create comprehensive frontier assets index
        const frontierAssetsIndex = {
            metadata: {
                extractedAt: new Date().toISOString(),
                totalAssets: frontierAssets.length,
                copiedIcons: copiedIcons.length,
                assetsWithTypeInfo: stats.get('assetsWithTypeInfo'),
                assetsWithoutTypes: assetsWithoutTypes.length
            },
            summary: {
                totalFrontierAssets: frontierAssets.length,
                categorizedAssets: Object.keys(assetsByCategory).length,
                iconsCopied: copiedIcons.length
            },
            assets: frontierAssets,
            assetsByCategory: assetsByCategory,
            assetsWithoutTypes: assetsWithoutTypes,
            copiedIcons: copiedIcons
        };
        
        // Write outputs
        const outputs = [
            {
                file: 'frontier_assets.json',
                data: frontierAssetsIndex,
                description: `EVE Frontier-specific assets index (${frontierAssets.length} assets)`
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
        logger.info(`   Frontier icons found: ${stats.get('frontierIconsFound')}`, 'green');
        logger.info(`   Icons copied: ${stats.get('iconsCopied')}`, 'green');
        logger.info(`   Assets with type info: ${stats.get('assetsWithTypeInfo')}`, 'green');
        logger.info(`   Total frontier assets: ${stats.get('frontierAssetsProcessed')}`, 'green');
        logger.info(`   Asset categories: ${Object.keys(assetsByCategory).length}`, 'cyan');
        
        logger.success('\n🎯 Frontier assets extracted successfully!');
        
        return summary;
        
    } catch (error) {
        logger.error(`Frontier asset extraction failed: ${error.message}`);
        throw error;
    }
}
