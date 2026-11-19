-- AutoPath PostgreSQL Schema Migration: 003_create_admin_activity_logs.sql
-- Administrative Audit Logging & Admin Metadata Extension

-- 1. Extend admins table with last_login timestamp if not present
ALTER TABLE admins ADD COLUMN IF NOT EXISTS last_login TIMESTAMP WITH TIME ZONE;

-- 2. Create ADMIN_ACTIVITY_LOGS table
-- Stores permanent audit records of administrative actions
CREATE TABLE IF NOT EXISTS admin_activity_logs (
    id SERIAL PRIMARY KEY,
    admin_id INTEGER REFERENCES admins(id) ON DELETE SET NULL,
    admin_username VARCHAR(100),
    action VARCHAR(100) NOT NULL,
    entity_type VARCHAR(50) NOT NULL,
    entity_id VARCHAR(100) NOT NULL,
    details JSONB DEFAULT '{}'::jsonb,
    ip_address VARCHAR(50),
    user_agent TEXT,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
);

-- 3. Indexes for Audit Log Queries, Filtering & Reporting
CREATE INDEX IF NOT EXISTS idx_admin_logs_admin_id ON admin_activity_logs(admin_id);
CREATE INDEX IF NOT EXISTS idx_admin_logs_entity ON admin_activity_logs(entity_type, entity_id);
CREATE INDEX IF NOT EXISTS idx_admin_logs_action ON admin_activity_logs(action);
CREATE INDEX IF NOT EXISTS idx_admin_logs_created_at ON admin_activity_logs(created_at DESC);

-- 4. Enable Row Level Security (RLS) for Supabase
ALTER TABLE admin_activity_logs ENABLE ROW LEVEL SECURITY;

-- Allow read and write only for backend service role
DROP POLICY IF EXISTS "Restrict admin_activity_logs to service role" ON admin_activity_logs;
CREATE POLICY "Restrict admin_activity_logs to service role"
    ON admin_activity_logs
    FOR ALL
    TO service_role
    USING (true);
