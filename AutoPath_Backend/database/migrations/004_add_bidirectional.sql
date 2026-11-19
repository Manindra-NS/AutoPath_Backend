-- AutoPath PostgreSQL Schema Migration: 004_add_bidirectional.sql
-- Adds bidirectional routing support to routes and route_submissions tables

ALTER TABLE routes ADD COLUMN IF NOT EXISTS is_bidirectional BOOLEAN DEFAULT TRUE;
ALTER TABLE route_submissions ADD COLUMN IF NOT EXISTS is_bidirectional BOOLEAN DEFAULT TRUE;
ALTER TABLE route_submissions ADD COLUMN IF NOT EXISTS direction VARCHAR(50) DEFAULT 'bidirectional';

