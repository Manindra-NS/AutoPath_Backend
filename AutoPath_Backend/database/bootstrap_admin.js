import { checkConnection, closePool, query } from '../src/config/database.js';
import { config } from '../src/config/environment.js';
import { ensureDefaultAdmin, resetAdminPassword } from '../src/services/adminService.js';

async function main() {
  console.log('🔐 [AutoPath] Starting administrator account setup...');
  await checkConnection();

  const isReset = process.argv.includes('--reset') || process.argv.includes('-r');
  const targetUsername = config.admin.username;
  const targetEmail = config.admin.email;
  const targetPassword = config.admin.password;

  if (!targetUsername || !targetPassword) {
    console.error('❌ Missing admin credentials in environment (.env). Check ADMIN_BOOTSTRAP_USERNAME / ADMIN_DEFAULT_USERNAME.');
    process.exit(1);
  }

  // Check if target administrator already exists
  const existingRes = await query(
    'SELECT id, username, email, role, is_active FROM admins WHERE LOWER(username) = LOWER($1) OR LOWER(email) = LOWER($2)',
    [targetUsername, targetEmail]
  );

  if (existingRes.rows.length > 0) {
    const admin = existingRes.rows[0];
    if (isReset) {
      console.log(`🔄 Resetting password for existing administrator '${admin.username}'...`);
      await resetAdminPassword(admin.username, targetPassword);
      console.log(`✅ Password successfully reset for administrator '${admin.username}' (${admin.email}).`);
    } else {
      console.log(`ℹ️  Administrator account already exists: username='${admin.username}', email='${admin.email}'.`);
      console.log(`💡 To reset this administrator's password to the one configured in .env, run:`);
      console.log(`   node database/bootstrap_admin.js --reset`);
    }
  } else {
    console.log(`👤 Initializing new administrator account: '${targetUsername}' (${targetEmail})...`);
    await ensureDefaultAdmin();
    console.log(`✅ Administrator account successfully created.`);
  }

  await closePool();
  console.log('🎉 Setup finished.');
}

main().catch(async (err) => {
  console.error('❌ Bootstrap failed:', err.message || err);
  await closePool();
  process.exit(1);
});

