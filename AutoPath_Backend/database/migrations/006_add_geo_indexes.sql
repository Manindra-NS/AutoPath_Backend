-- AutoPath PostgreSQL Schema Migration: 006_add_geo_indexes.sql
-- Adds B-tree coordinate indexes to accelerate bounding-box nearby discovery queries
-- without loading entire tables into memory.

CREATE INDEX IF NOT EXISTS idx_stops_active_stand_coords
    ON stops(is_active, is_stand, latitude, longitude);

CREATE INDEX IF NOT EXISTS idx_route_points_coords
    ON route_points(latitude, longitude);

CREATE INDEX IF NOT EXISTS idx_route_stops_coords
    ON route_stops(latitude, longitude);
