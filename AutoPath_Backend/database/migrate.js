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

  let hasSupabaseRoles = false;
  if (!usingMemory) {
    try {
      const rolesRes = await query(
        "SELECT rolname FROM pg_roles WHERE rolname IN ('anon', 'authenticated', 'service_role')"
      );
      const foundRoles = new Set((rolesRes.rows || []).map(r => r.rolname));
      hasSupabaseRoles = foundRoles.has('anon') && foundRoles.has('authenticated') && foundRoles.has('service_role');
    } catch {
      hasSupabaseRoles = false;
    }
  }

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

    // Strip Supabase-only RLS/POLICY statements when running on in-memory pg-mem
    // or standard PostgreSQL instances without Supabase roles (anon/authenticated/service_role).
    if (usingMemory || !hasSupabaseRoles) {
      sql = sql
        .split('\n')
        .filter(line => {
          const trimmed = line.trim().toUpperCase();
          if (trimmed.startsWith('ALTER TABLE') && trimmed.includes('ROW LEVEL SECURITY')) return false;
          if (usingMemory && trimmed.startsWith('ALTER TABLE') && trimmed.includes('ADD COLUMN')) return false;
          return true;
        })
        .join('\n')
        .replace(/DROP\s+POLICY[\s\S]*?;/gi, '-- skipped drop policy (no Supabase roles)')
        .replace(/CREATE\s+POLICY[\s\S]*?;/gi, '-- skipped create policy (no Supabase roles)');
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
