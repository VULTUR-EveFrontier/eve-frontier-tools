import json
import os
import sqlite3
import glob
import re
from pathlib import Path

# Create output directory
os.makedirs("data/json", exist_ok=True)

def get_container_name(file_path):
    """
    Extract container name from file path.
    Expects files like: staticdata/something.static
    """
    # Convert to Path object for easier manipulation
    path_obj = Path(file_path)
    
    # Check if it's in a staticdata directory and has .static extension
    if 'staticdata' in path_obj.parts and path_obj.suffix == '.static':
        # Return the stem (filename without extension)
        return path_obj.stem
    
    return None

def check_cache_table(file_path):
    """
    Check if file is actually SQLite database and has cache table.
    """
    try:
        with sqlite3.connect(file_path) as conn:
            cursor = conn.cursor()
            cursor.execute("SELECT count(*) FROM sqlite_master WHERE type = 'table' AND name = 'cache'")
            result = cursor.fetchone()
            return bool(result[0]) if result else False
    except Exception:
        return False

def extract_cache_data(file_path):
    """
    Extract JSON data from SQLite cache table.
    """
    rows = {}
    try:
        with sqlite3.connect(file_path) as conn:
            cursor = conn.cursor()
            cursor.execute("SELECT key, value FROM cache")
            
            for sqlite_row in cursor:
                key = sqlite_row[0]
                value = sqlite_row[1]
                try:
                    # Parse the JSON value
                    row = json.loads(value)
                    rows[key] = row
                except json.JSONDecodeError as e:
                    print(f"Warning: Failed to parse JSON for key {key}: {e}")
                    continue
                    
    except Exception as e:
        print(f"Error reading cache from {file_path}: {e}")
        return None
        
    return rows

def find_static_cache_files():
    """
    Find all .static files that contain SQLite cache data.
    """
    cache_files = {}
    
    # Search for .static files in data directory
    search_patterns = [
        "data/static/*.static"
    ]
    
    for pattern in search_patterns:
        for file_path in glob.glob(pattern, recursive=True):
            if os.path.isfile(file_path):
                # Check if it's a valid cache file
                if check_cache_table(file_path):
                    container_name = get_container_name(file_path)
                    if container_name:
                        cache_files[container_name] = file_path
                        print(f"Found cache file: {container_name} -> {file_path}")
    
    return cache_files

def main():
    print("🔄 Processing FSD Lite static cache files...")
    
    # Find all static cache files
    cache_files = find_static_cache_files()
    
    if not cache_files:
        print("No static cache files found. Looking for files matching:")
        print("  - data/**/*.static")
        print("  - data/staticdata/**/*.static") 
        print("  - staticdata/**/*.static")
        return
    
    print(f"Found {len(cache_files)} cache files to process")
    
    processed_count = 0
    failed_count = 0
    
    # Process each cache file
    for container_name, file_path in cache_files.items():
        print(f"\nProcessing '{container_name}' from '{file_path}'...")
        
        try:
            # Extract cache data
            rows = extract_cache_data(file_path)
            
            if rows is None:
                print(f"Failed to extract data from {file_path}")
                failed_count += 1
                continue
            
            # Save to JSON
            output_file = f"data/json/{container_name}.json"
            with open(output_file, "w") as f:
                json.dump(rows, f, indent=4)
            
            print(f"Successfully converted {container_name} to {output_file}")
            print(f"  - {len(rows)} entries extracted")
            
            # Show file size
            file_size = os.path.getsize(output_file)
            print(f"  - Output size: {file_size / 1024:.1f}KB")
            
            processed_count += 1
            
        except Exception as e:
            print(f"Error processing {container_name}: {e}")
            failed_count += 1
            continue
    
    print(f"\n✅ Processing complete!")
    print(f"  - Successfully processed: {processed_count} files")
    if failed_count > 0:
        print(f"  - Failed: {failed_count} files")

if __name__ == "__main__":
    main()
