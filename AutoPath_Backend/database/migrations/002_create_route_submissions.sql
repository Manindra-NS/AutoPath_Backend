-- AutoPath PostgreSQL Schema Migration: 002_create_route_submissions.sql
-- Community-Based Auto Route Contribution System

-- 1. Create ROUTE_SUBMISSIONS table
-- Stores public crowdsourced route contributions pending administrative review
CREATE TABLE IF NOT EXISTS route_submissions (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    start_name VARCHAR(255) NOT NULL,
    end_name VARCHAR(255) NOT NULL,
    start_latitude NUMERIC(10, 7) NOT NULL CHECK (start_latitude >= -90 AND start_latitude <= 90),
    start_longitude NUMERIC(10, 7) NOT NULL CHECK (start_longitude >= -180 AND start_longitude <= 180),
    end_latitude NUMERIC(10, 7) NOT NULL CHECK (end_latitude >= -90 AND end_latitude <= 90),
    end_longitude NUMERIC(10, 7) NOT NULL CHECK (end_longitude >= -180 AND end_longitude <= 180),
    route_points JSONB NOT NULL,
    description TEXT,
    route_name VARCHAR(255),
    estimated_fare VARCHAR(100),
    distance_km NUMERIC(6, 2) DEFAULT 0.00,
    submitted_by VARCHAR(255),
    is_bidirectional BOOLEAN DEFAULT TRUE,
    direction VARCHAR(50) DEFAULT 'bidirectional',
    status VARCHAR(50) DEFAULT 'pending' NOT NULL CHECK (status IN ('pending', 'approved', 'rejected')),
    verification_notes TEXT,
    approved_route_id VARCHAR(64) REFERENCES routes(id) ON DELETE SET NULL,
    contributed_by_user_id UUID,
    metadata JSONB DEFAULT '{}'::jsonb,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP,
    reviewed_at TIMESTAMP WITH TIME ZONE,
    reviewed_by INTEGER REFERENCES admins(id) ON DELETE SET NULL
);

-- 2. Indexes for High-Performance Querying & Admin Filtering
CREATE INDEX IF NOT EXISTS idx_route_submissions_status ON route_submissions(status);
CREATE INDEX IF NOT EXISTS idx_route_submissions_created_at ON route_submissions(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_route_submissions_start_name ON route_submissions(start_name);
CREATE INDEX IF NOT EXISTS idx_route_submissions_end_name ON route_submissions(end_name);
CREATE INDEX IF NOT EXISTS idx_route_submissions_corridor ON route_submissions(start_name, end_name);
CREATE INDEX IF NOT EXISTS idx_route_submissions_reviewed_by ON route_submissions(reviewed_by);

-- 3. Row-Level Security (RLS) Configuration for Supabase
ALTER TABLE route_submissions ENABLE ROW LEVEL SECURITY;

-- Allow public and authenticated users to submit new pending routes
DROP POLICY IF EXISTS "Allow public submissions" ON route_submissions;
CREATE POLICY "Allow public submissions"
    ON route_submissions
    FOR INSERT
    TO anon, authenticated
    WITH CHECK (
        status = 'pending' AND
        reviewed_at IS NULL AND
        reviewed_by IS NULL
    );

-- Allow reading public submissions (pending or approved)
DROP POLICY IF EXISTS "Allow read submissions" ON route_submissions;
CREATE POLICY "Allow read submissions"
    ON route_submissions
    FOR SELECT
    TO anon, authenticated
    USING (true);

-- Restrict updates and deletions: only backend service_role can update or delete
DROP POLICY IF EXISTS "Restrict update to service role" ON route_submissions;
CREATE POLICY "Restrict update to service role"
    ON route_submissions
    FOR UPDATE
    TO service_role
    USING (true);

DROP POLICY IF EXISTS "Restrict delete to service role" ON route_submissions;
CREATE POLICY "Restrict delete to service role"
    ON route_submissions
    FOR DELETE
    TO service_role
    USING (true);

