import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { query, checkConnection, closePool, isInMemory } from '../src/config/database.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export async function runMigrations() {
  console.log('🔄 [Migration] Running database schema migrations...');
  const connStatus = await checkConnection();
  const usingMemory = connStatus?.inMemory || isInMemory;

  const migrationsDir = path.join(__dirname, 'migrations');
  const files = fs.readdirSync(migrationsDir)
    .filter(f => f.endsWith('.sql'))
    .sort();

  for (const file of files) {
    const migrationPath = path.join(migrationsDir, file);
    let sql = fs.readFileSync(migrationPath, 'utf8');

    // For live PostgreSQL databases (not in-memory), protect existing tables from being dropped
    if (!usingMemory && file === '001_init_schema.sql') {
      try {
        const checkStops = await query("SELECT 1 FROM information_schema.tables WHERE table_schema = 'public' AND table_name = 'stops'");
        if (checkStops.rows && checkStops.rows.length > 0) {
          console.log(`ℹ️  [Migration] Preserving existing production tables: Skipping destructive 001_init_schema.sql`);
          continue;
        }
      } catch (err) {
        // If query fails, continue with migration
      }
    }

    // If using in-memory pg-mem adapter during tests, strip RLS/POLICY statements unsupported by pg-mem
    if (usingMemory) {
      sql = sql
        .split('\n')
        .filter(line => {
          const trimmed = line.trim().toUpperCase();
          if (trimmed.startsWith('ALTER TABLE') && trimmed.includes('ROW LEVEL SECURITY')) return false;
          if (trimmed.startsWith('ALTER TABLE') && trimmed.includes('ADD COLUMN')) return false;
          return true;
        })
        .join('\n')
        .replace(/DROP\s+POLICY[\s\S]*?;/gi, '-- skipped drop policy for pg-mem')
        .replace(/CREATE\s+POLICY[\s\S]*?;/gi, '-- skipped policy for pg-mem');
    }

    const withoutComments = sql.replace(/--.*$/gm, '').trim();
    if (!withoutComments) {
      console.log(`ℹ️  [Migration] Skipped (empty or unsupported in pg-mem): ${file}`);
      continue;
    }

    console.log(`🔄 [Migration] Executing: ${file}...`);
    await query(sql);
    console.log(`✅ [Migration] Schema migration completed successfully: ${file}`);
  }
}

// If executed directly from CLI: npm run migrate
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  runMigrations()
    .then(async () => {
      await closePool();
      process.exit(0);
    })
    .catch(async (err) => {
      console.error('❌ Migration failed:', err);
      await closePool();
      process.exit(1);
    });
}
