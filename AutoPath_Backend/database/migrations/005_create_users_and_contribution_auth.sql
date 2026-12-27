-- AutoPath PostgreSQL Schema Migration: 005_create_users_and_contribution_auth.sql
-- Adds persistent Google-authenticated users table and optional contributor
-- ownership tracking on contributions, routes, and stops.
-- Existing anonymous records remain valid (contributed_by_user_id is nullable).

-- 1. Create USERS table
CREATE TABLE IF NOT EXISTS users (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    google_id VARCHAR(255) UNIQUE NOT NULL,
    email VARCHAR(255) UNIQUE NOT NULL,
    display_name VARCHAR(255) NOT NULL,
    profile_image_url TEXT,
    role VARCHAR(50) NOT NULL DEFAULT 'user' CHECK (role IN ('user', 'admin')),
    is_active BOOLEAN NOT NULL DEFAULT TRUE,
    last_login_at TIMESTAMP WITH TIME ZONE,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_users_google_id ON users(google_id);
CREATE INDEX IF NOT EXISTS idx_users_email ON users(email);
CREATE INDEX IF NOT EXISTS idx_users_role ON users(role);

-- 2. Extend route_submissions with optional contributor reference and updated_at
ALTER TABLE route_submissions ADD COLUMN IF NOT EXISTS contributed_by_user_id UUID REFERENCES users(id) ON DELETE SET NULL;
ALTER TABLE route_submissions ADD COLUMN IF NOT EXISTS updated_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP;
CREATE INDEX IF NOT EXISTS idx_route_submissions_user ON route_submissions(contributed_by_user_id);

-- 3. Extend routes with optional contributor reference
ALTER TABLE routes ADD COLUMN IF NOT EXISTS contributed_by_user_id UUID REFERENCES users(id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS idx_routes_contributor ON routes(contributed_by_user_id);

-- 4. Extend stops with optional contributor reference
ALTER TABLE stops ADD COLUMN IF NOT EXISTS contributed_by_user_id UUID REFERENCES users(id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS idx_stops_contributor ON stops(contributed_by_user_id);

-- 5. Enable Row Level Security (RLS) for Supabase (skipped automatically on standard PostgreSQL / pg-mem)
ALTER TABLE users ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Restrict users to service role" ON users;
CREATE POLICY "Restrict users to service role"
    ON users
    FOR ALL
    TO service_role
    USING (true);
