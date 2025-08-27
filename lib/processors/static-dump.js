/**
 * Static Dump Processor - Convert FSD Lite static cache files to JSON
 * 
 * Handles running the Python static dump loader to convert cached game data files
 */

import fs from 'fs';
import path from 'path';
import { 
    logger, 
    projectRoot, 
    processes, 
    files 
} from '../utils.js';

/**
 * Run static dump conversion using our Python script
 */
export async function runStaticDumpConversion() {
    try {
        logger.info('\n🔄 Converting FSD Lite static cache files to JSON...');
        
        const pythonScript = path.join(projectRoot, 'scripts/execute_static_dump.py');
        
        // Verify the Python script exists
        files.requireExists(pythonScript, 'execute_static_dump.py not found');
        
        // Run the Python conversion
        await processes.runPython(pythonScript);
        
        logger.success('Static dump conversion completed successfully');
        
        // Check for any JSON files that were created in data/json/
        const jsonDir = path.join(projectRoot, 'data/json');
        const results = {};
        
        if (files.exists(jsonDir)) {
            const jsonFiles = fs.readdirSync(jsonDir)
                .filter(file => file.endsWith('.json'))
                .filter(file => {
                    // Look for files that might have been created by static dump
                    // (exclude known FSDBinary outputs like types.json, blueprints.json)
                    const knownFsdbFiles = ['types.json', 'blueprints.json'];
                    return !knownFsdbFiles.includes(file);
                });
            
            logger.info(`Found ${jsonFiles.length} static dump JSON files:`);
            
            for (const fileName of jsonFiles) {
                const fullPath = path.join(jsonDir, fileName);
                if (files.exists(fullPath)) {
                    const stats = fs.statSync(fullPath);
                    results[fileName] = {
                        size: `${(stats.size / 1024).toFixed(1)}KB`,
                        created: stats.birthtime.toISOString(),
                        modified: stats.mtime.toISOString()
                    };
                    logger.success(`✓ Generated ${fileName} (${results[fileName].size})`);
                }
            }
            
            if (jsonFiles.length === 0) {
                logger.warning('⚠️  No static dump JSON files found - may indicate no .static cache files were available');
            }
        } else {
            logger.warning('⚠️  JSON output directory not found');
        }
        
        return results;
        
    } catch (error) {
        logger.error(`Static dump conversion failed: ${error.message}`);
        throw error;
    }
}

/**
 * Check if static cache files are available for processing
 */
export function checkStaticCacheAvailability() {
    const possiblePaths = [
        'data/staticdata',
        'staticdata', 
        'data'
    ];
    
    for (const checkPath of possiblePaths) {
        const fullPath = path.join(projectRoot, checkPath);
        if (files.exists(fullPath)) {
            // Look for .static files
            try {
                const hasStaticFiles = fs.readdirSync(fullPath, { recursive: true })
                    .some(file => typeof file === 'string' && file.endsWith('.static'));
                
                if (hasStaticFiles) {
                    logger.info(`✓ Found potential static cache files in ${checkPath}`);
                    return true;
                }
            } catch (error) {
                // Ignore errors from recursive read
            }
        }
    }
    
    logger.warning('⚠️  No .static cache files found in expected locations');
    return false;
} 