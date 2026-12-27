import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { query, checkConnection, closePool } from '../src/config/database.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export async function runMigrations() {
  console.log('🔄 [Migration] Running database schema migrations...');
  await checkConnection();

  const migrationsDir = path.join(__dirname, 'migrations');
  const files = fs.readdirSync(migrationsDir)
    .filter(f => f.endsWith('.sql'))
    .sort();

  let hasSupabaseRoles = false;
  try {
    const rolesRes = await query(
      "SELECT rolname FROM pg_roles WHERE rolname IN ('anon', 'authenticated', 'service_role')"
    );
    const foundRoles = new Set((rolesRes.rows || []).map(r => r.rolname));
    hasSupabaseRoles = foundRoles.has('anon') && foundRoles.has('authenticated') && foundRoles.has('service_role');
  } catch {
    hasSupabaseRoles = false;
  }

  for (const file of files) {
    const migrationPath = path.join(migrationsDir, file);
    let sql = fs.readFileSync(migrationPath, 'utf8');

    // Protect existing production tables from being dropped
    if (file === '001_init_schema.sql') {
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

    // Strip Supabase-only RLS/POLICY statements only when Supabase roles are absent
    if (!hasSupabaseRoles) {
      sql = sql
        .split('\n')
        .filter(line => {
          const trimmed = line.trim().toUpperCase();
          if (trimmed.startsWith('ALTER TABLE') && trimmed.includes('ROW LEVEL SECURITY')) return false;
          return true;
        })
        .join('\n')
        .replace(/DROP\s+POLICY[\s\S]*?;/gi, '-- skipped drop policy (no Supabase roles)')
        .replace(/CREATE\s+POLICY[\s\S]*?;/gi, '-- skipped create policy (no Supabase roles)');
    }

    const withoutComments = sql.replace(/--.*$/gm, '').trim();
    if (!withoutComments) {
      console.log(`ℹ️  [Migration] Skipped empty migration: ${file}`);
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
