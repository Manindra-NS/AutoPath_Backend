import swaggerUi from 'swagger-ui-express';

export const swaggerSpec = {
  openapi: '3.0.3',
  info: {
    title: 'AutoPath Backend REST API',
    version: '1.0.0',
    description: `
**AutoPath** is a comprehensive transit discovery platform for Kolkata's shared auto-rickshaw network.
This API provides access to registered auto stands, fixed fare structures, intermediate boarding/alighting stops,
and exact road-following polyline coordinates.

### Key Architectural Notes:
- **Zero Coordinate Distortion**: All road coordinates and sequence numbers are preserved exactly as provided by the administration.
- **Dual Support**: GeoJSON \`[longitude, latitude]\` and Leaflet \`[latitude, longitude]\` coordinate ordering are both provided.
- **Dual Endpoint Mounting**: Both \`/api/stops\` and \`/api/stands\` are supported for seamless frontend integration.
    `,
    contact: {
      name: 'AutoPath Support',
      email: 'support@autopath.kolkata.in'
    }
  },
  servers: [
    {
      url: 'http://localhost:5000/api',
      description: 'Local Development Server'
    }
  ],
  components: {
    securitySchemes: {
      bearerAuth: {
        type: 'http',
        scheme: 'bearer',
        bearerFormat: 'JWT',
        description: 'Enter your JWT token obtained from POST /api/admin/auth/login'
      }
    },
    schemas: {
      Stop: {
        type: 'object',
        properties: {
          id: { type: 'string', example: 'ruby-more' },
          name: { type: 'string', example: 'Ruby More' },
          bengaliName: { type: 'string', example: 'রুবি মোড়' },
          fullName: { type: 'string', example: 'Ruby More Auto Stand' },
          latitude: { type: 'number', example: 22.5134 },
          longitude: { type: 'number', example: 88.3995 },
          coordinates: {
            type: 'array',
            items: { type: 'number' },
            example: [22.5134, 88.3995]
          },
          coordsDescription: { type: 'string', example: 'EM Bypass & Rashbehari Conn.' },
          serviceSpan: { type: 'string', example: '05:30 AM – Midnight' },
          tier: { type: 'string', example: 'TIER-1 INTERCHANGE HUB' },
          isStand: { type: 'boolean', example: true }
        }
      },
      Route: {
        type: 'object',
        properties: {
          id: { type: 'string', example: 'ruby-gariahat' },
          code: { type: 'string', example: 'AK-14' },
          name: { type: 'string', example: 'Ruby More ⇄ Gariahat' },
          bengaliName: { type: 'string', example: 'রুবি মোড় ⇄ গড়িয়াহাট' },
          originStandId: { type: 'string', example: 'ruby-more' },
          destinationStandId: { type: 'string', example: 'gariahat' },
          fareRange: { type: 'string', example: '₹12 - ₹15' },
          fareFixed: { type: 'string', example: '₹16.00 Fixed' },
          distance: { type: 'string', example: '~4.2 km' },
          estTravelMin: { type: 'integer', example: 18 },
          hasValidGeometry: { type: 'boolean', example: true },
          pathCoordinates: {
            type: 'array',
            items: {
              type: 'array',
              items: { type: 'number' }
            },
            example: [[22.5134, 88.3995], [22.5150, 88.3910], [22.5190, 88.3645]]
          }
        }
      },
      RouteGeometry: {
        type: 'object',
        properties: {
          route_id: { type: 'string', example: 'ruby-gariahat' },
          route_name: { type: 'string', example: 'Ruby More ⇄ Gariahat' },
          source: {
            type: 'object',
            properties: {
              id: { type: 'string', example: 'ruby-more' },
              name: { type: 'string', example: 'Ruby More' },
              latitude: { type: 'number', example: 22.5134 },
              longitude: { type: 'number', example: 88.3995 }
            }
          },
          destination: {
            type: 'object',
            properties: {
              id: { type: 'string', example: 'gariahat' },
              name: { type: 'string', example: 'Gariahat' },
              latitude: { type: 'number', example: 22.5190 },
              longitude: { type: 'number', example: 88.3645 }
            }
          },
          intermediate_points: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                sequence: { type: 'integer', example: 1 },
                latitude: { type: 'number', example: 22.5150 },
                longitude: { type: 'number', example: 88.3910 }
              }
            }
          },
          geometry: {
            type: 'object',
            properties: {
              type: { type: 'string', example: 'LineString' },
              coordinates: {
                type: 'array',
                items: {
                  type: 'array',
                  items: { type: 'number' }
                },
                example: [[88.3995, 22.5134], [88.3910, 22.5150], [88.3645, 22.5190]]
              }
            }
          }
        }
      },
      ErrorResponse: {
        type: 'object',
        properties: {
          success: { type: 'boolean', example: false },
          error: { type: 'string', example: 'Detailed error message' },
          message: { type: 'string', example: 'Detailed error message' }
        }
      },
      RouteSubmission: {
        type: 'object',
        properties: {
          id: { type: 'string', format: 'uuid', example: 'd3b07384-d113-46d4-839e-e6afc1070243' },
          start_name: { type: 'string', example: 'Jadavpur 8B Bus Stand' },
          end_name: { type: 'string', example: 'Tollygunge Metro Station' },
          start_latitude: { type: 'number', example: 22.4988 },
          start_longitude: { type: 'number', example: 88.3712 },
          end_latitude: { type: 'number', example: 22.4998 },
          end_longitude: { type: 'number', example: 88.3456 },
          route_points: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                sequence: { type: 'integer', example: 1 },
                latitude: { type: 'number', example: 22.4988 },
                longitude: { type: 'number', example: 88.3712 },
                is_intermediate_stoppage: { type: 'boolean', example: true },
                stoppage_name: { type: 'string', example: 'Prince Anwar Shah Crossing', nullable: true }
              }
            }
          },
          route_name: { type: 'string', example: 'Jadavpur 8B – Tollygunge Metro Direct' },
          description: { type: 'string', example: 'Direct auto corridor via Prince Anwar Shah Road' },
          estimated_fare: { type: 'string', example: '₹15 Fixed' },
          distance_km: { type: 'number', example: 3.45 },
          submitted_by: { type: 'string', example: 'commuter@autopath.kolkata.in' },
          is_bidirectional: { type: 'boolean', example: true },
          direction: { type: 'string', enum: ['one_way', 'bidirectional'], example: 'bidirectional' },
          status: { type: 'string', enum: ['pending', 'approved', 'rejected'], example: 'pending' },
          verification_notes: { type: 'string', nullable: true },
          approved_route_id: { type: 'string', nullable: true },
          created_at: { type: 'string', format: 'date-time' },
          reviewed_at: { type: 'string', format: 'date-time', nullable: true }
        }
      }
    }
  },
  paths: {
    '/stops': {
      get: {
        tags: ['Stops & Stands'],
        summary: 'List all active auto stands and stops (orphan stoppages with 0 active routes are automatically excluded)',
        description: 'Returns only active stoppages associated with at least one active auto route (starting, ending, or intermediate). Orphan stoppages are automatically excluded.',
        responses: {
          200: {
            description: 'List of active auto stands',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  properties: {
                    success: { type: 'boolean', example: true },
                    count: { type: 'integer', example: 6 },
                    data: { type: 'array', items: { $ref: '#/components/schemas/Stop' } }
                  }
                }
              }
            }
          }
        }
      }
    },
    '/stops/{id}': {
      get: {
        tags: ['Stops & Stands'],
        summary: 'Get details for a specific auto stand',
        description: 'Returns stop details if connected to at least one active route. Throws 404 for orphan stops on public endpoints.',
        parameters: [
          { name: 'id', in: 'path', required: true, schema: { type: 'string' }, example: 'ruby-more' }
        ],
        responses: {
          200: { description: 'Stop details', content: { 'application/json': { schema: { $ref: '#/components/schemas/Stop' } } } },
          404: { description: 'Stop not found', content: { 'application/json': { schema: { $ref: '#/components/schemas/ErrorResponse' } } } }
        }
      }
    },
    '/stops/{id}/routes': {
      get: {
        tags: ['Stops & Stands'],
        summary: 'List all active auto corridors departing from a specific stand',
        parameters: [
          { name: 'id', in: 'path', required: true, schema: { type: 'string' }, example: 'ruby-more' }
        ],
        responses: {
          200: { description: 'List of routes originating from this stand' }
        }
      }
    },
    '/routes': {
      get: {
        tags: ['Routes'],
        summary: 'List all active auto routes',
        responses: {
          200: { description: 'List of routes' }
        }
      }
    },
    '/routes/search': {
      get: {
        tags: ['Routes'],
        summary: 'Search routes between two locations or stands',
        parameters: [
          { name: 'from', in: 'query', schema: { type: 'string' }, example: 'Ruby More' },
          { name: 'to', in: 'query', schema: { type: 'string' }, example: 'Gariahat' }
        ],
        responses: {
          200: { description: 'Search results matching origin and destination' }
        }
      }
    },
    '/routes/{id}': {
      get: {
        tags: ['Routes'],
        summary: 'Get full route details with road geometry and intermediate stops',
        parameters: [
          { name: 'id', in: 'path', required: true, schema: { type: 'string' }, example: 'ruby-gariahat' }
        ],
        responses: {
          200: { description: 'Complete route details' },
          404: { description: 'Route not found' }
        }
      }
    },
    '/routes/{id}/geometry': {
      get: {
        tags: ['Routes'],
        summary: 'Get route geometry in GeoJSON and Leaflet formats with ordered coordinates',
        parameters: [
          { name: 'id', in: 'path', required: true, schema: { type: 'string' }, example: 'ruby-gariahat' }
        ],
        responses: {
          200: {
            description: 'Route geometry strictly ordered by sequence',
            content: { 'application/json': { schema: { $ref: '#/components/schemas/RouteGeometry' } } }
          }
        }
      }
    },
    '/routes/{id}/stops': {
      get: {
        tags: ['Routes'],
        summary: 'Get ordered intermediate boarding and drop-off stops along a route',
        parameters: [
          { name: 'id', in: 'path', required: true, schema: { type: 'string' }, example: 'ruby-gariahat' }
        ],
        responses: {
          200: { description: 'List of ordered intermediate stops' }
        }
      }
    },
    '/locations/search': {
      get: {
        tags: ['Locations'],
        summary: 'Autocomplete search for locations and stands',
        parameters: [
          { name: 'q', in: 'query', schema: { type: 'string' }, example: 'Garia' }
        ],
        responses: {
          200: { description: 'Autocomplete suggestions' }
        }
      }
    },
    '/admin/auth/login': {
      post: {
        tags: ['Admin Auth'],
        summary: 'Admin login for JWT authentication token and HTTP-only cookie',
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['username', 'password'],
                properties: {
                  username: { type: 'string', example: 'admin' },
                  password: { type: 'string', example: 'Admin@AutoPath2026' }
                }
              }
            }
          }
        },
        responses: {
          200: { description: 'Login successful with JWT token and cookie' },
          401: { description: 'Invalid credentials' }
        }
      }
    },
    '/admin/auth/logout': {
      post: {
        tags: ['Admin Auth'],
        summary: 'Admin logout (clears session cookie)',
        security: [{ bearerAuth: [] }],
        responses: {
          200: { description: 'Logout successful' }
        }
      }
    },
    '/admin/auth/me': {
      get: {
        tags: ['Admin Auth'],
        summary: 'Get authenticated administrator profile',
        security: [{ bearerAuth: [] }],
        responses: {
          200: { description: 'Current admin details' }
        }
      }
    },
    '/admin/dashboard/stats': {
      get: {
        tags: ['Admin Dashboard'],
        summary: 'Fetch real-time administrative statistics',
        security: [{ bearerAuth: [] }],
        responses: {
          200: { description: 'Dashboard metrics for routes, contributions, and stops' }
        }
      }
    },
    '/admin/dashboard/recent-activity': {
      get: {
        tags: ['Admin Dashboard'],
        summary: 'Fetch recent administrative audit activity',
        security: [{ bearerAuth: [] }],
        parameters: [
          { name: 'limit', in: 'query', schema: { type: 'integer', default: 20 } }
        ],
        responses: {
          200: { description: 'Recent audit logs' }
        }
      }
    },
    '/admin/routes': {
      get: {
        tags: ['Admin Routes'],
        summary: 'List all routes (active and inactive) with pagination and search',
        security: [{ bearerAuth: [] }],
        parameters: [
          { name: 'status', in: 'query', schema: { type: 'string', enum: ['active', 'inactive', 'all'] }, example: 'all' },
          { name: 'search', in: 'query', schema: { type: 'string' } },
          { name: 'page', in: 'query', schema: { type: 'integer', default: 1 } },
          { name: 'limit', in: 'query', schema: { type: 'integer', default: 20 } }
        ],
        responses: {
          200: { description: 'Paginated routes' }
        }
      },
      post: {
        tags: ['Admin Routes'],
        summary: 'Create a new auto route with starting point, destination, and intermediate coordinates (Transactional)',
        security: [{ bearerAuth: [] }],
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['route_name', 'source_stop_id', 'destination_stop_id'],
                properties: {
                  id: { type: 'string', example: 'ruby-chowbaga' },
                  route_name: { type: 'string', example: 'Ruby More ⇄ Chowbaga' },
                  source_stop_id: { type: 'string', example: 'ruby-more' },
                  destination_stop_id: { type: 'string', example: 'chowbaga' },
                  fare_fixed: { type: 'string', example: '₹14.00 Fixed' },
                  distance: { type: 'string', example: '~3.2 km' },
                  intermediate_points: {
                    type: 'array',
                    items: {
                      type: 'object',
                      properties: {
                        sequence_number: { type: 'integer', example: 1 },
                        latitude: { type: 'number', example: 22.5134 },
                        longitude: { type: 'number', example: 88.3995 }
                      }
                    }
                  }
                }
              }
            }
          }
        },
        responses: {
          201: { description: 'Route created successfully' }
        }
      }
    },
    '/admin/routes/{id}': {
      get: {
        tags: ['Admin Routes'],
        summary: 'Get single route with full details, points, and stops',
        security: [{ bearerAuth: [] }],
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
        responses: { 200: { description: 'Full route details' } }
      },
      put: {
        tags: ['Admin Routes'],
        summary: 'Update existing route metadata and endpoints',
        security: [{ bearerAuth: [] }],
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
        responses: { 200: { description: 'Route updated' } }
      },
      delete: {
        tags: ['Admin Routes'],
        summary: 'Deactivate or delete an auto route',
        security: [{ bearerAuth: [] }],
        parameters: [
          { name: 'id', in: 'path', required: true, schema: { type: 'string' } },
          { name: 'permanent', in: 'query', schema: { type: 'boolean', default: false } }
        ],
        responses: { 200: { description: 'Route deactivated or deleted' } }
      }
    },
    '/admin/routes/{id}/fare': {
      patch: {
        tags: ['Admin Routes'],
        summary: 'Update fare and distance fields',
        security: [{ bearerAuth: [] }],
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
        responses: { 200: { description: 'Fare and distance updated' } }
      }
    },
    '/admin/routes/{id}/status': {
      patch: {
        tags: ['Admin Routes'],
        summary: 'Toggle or update route active status',
        security: [{ bearerAuth: [] }],
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
        responses: { 200: { description: 'Status updated' } }
      }
    },
    '/admin/routes/{id}/points': {
      post: {
        tags: ['Admin Coordinates'],
        summary: 'Add intermediate coordinates to an existing route',
        security: [{ bearerAuth: [] }],
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                properties: {
                  points: {
                    type: 'array',
                    items: {
                      type: 'object',
                      properties: {
                        sequence_number: { type: 'integer' },
                        latitude: { type: 'number' },
                        longitude: { type: 'number' }
                      }
                    }
                  }
                }
              }
            }
          }
        },
        responses: { 201: { description: 'Points added successfully' } }
      },
      put: {
        tags: ['Admin Coordinates'],
        summary: 'Update or reorder all intermediate coordinates transactionally',
        security: [{ bearerAuth: [] }],
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
        responses: { 200: { description: 'Points updated and reordered' } }
      }
    },
    '/admin/routes/{id}/points/{pointId}': {
      delete: {
        tags: ['Admin Coordinates'],
        summary: 'Delete a specific intermediate coordinate point',
        security: [{ bearerAuth: [] }],
        parameters: [
          { name: 'id', in: 'path', required: true, schema: { type: 'string' } },
          { name: 'pointId', in: 'path', required: true, schema: { type: 'integer' } }
        ],
        responses: { 200: { description: 'Point deleted' } }
      }
    },
    '/contributions': {
      post: {
        tags: ['Contributions'],
        summary: 'Submit a new community auto route for review',
        description: 'Allows website visitors to submit manually selected auto route coordinates within the Kolkata service area.',
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['start_name', 'end_name', 'start_latitude', 'start_longitude', 'end_latitude', 'end_longitude', 'route_points'],
                properties: {
                  start_name: { type: 'string', example: 'Jadavpur 8B Bus Stand' },
                  end_name: { type: 'string', example: 'Tollygunge Metro Station' },
                  start_latitude: { type: 'number', example: 22.4988 },
                  start_longitude: { type: 'number', example: 88.3712 },
                  end_latitude: { type: 'number', example: 22.4998 },
                  end_longitude: { type: 'number', example: 88.3456 },
                  route_name: { type: 'string', example: 'Jadavpur 8B – Tollygunge Metro Direct' },
                  description: { type: 'string', example: 'Shared auto route along Prince Anwar Shah Road' },
                  estimated_fare: { type: 'string', example: '₹15 Fixed' },
                  submitted_by: { type: 'string', example: 'visitor@autopath.kolkata.in' },
                  route_points: {
                    type: 'array',
                    items: {
                      type: 'object',
                      properties: {
                        sequence: { type: 'integer', example: 1 },
                        latitude: { type: 'number', example: 22.4988 },
                        longitude: { type: 'number', example: 88.3712 }
                      }
                    }
                  }
                }
              }
            }
          }
        },
        responses: {
          201: {
            description: 'Contribution accepted and awaiting review',
            content: { 'application/json': { schema: { $ref: '#/components/schemas/RouteSubmission' } } }
          },
          400: { description: 'Validation error (malformed coordinates, out of service area, etc.)' },
          409: { description: 'Duplicate route corridor detected' },
          429: { description: 'Rate limit exceeded' }
        }
      }
    },
    '/admin/contributions': {
      get: {
        tags: ['Admin Contributions'],
        summary: 'List and filter community route contributions',
        security: [{ bearerAuth: [] }],
        parameters: [
          { name: 'status', in: 'query', schema: { type: 'string', enum: ['pending', 'approved', 'rejected', 'all'] }, example: 'pending' },
          { name: 'page', in: 'query', schema: { type: 'integer', default: 1 } },
          { name: 'limit', in: 'query', schema: { type: 'integer', default: 20 } },
          { name: 'search', in: 'query', schema: { type: 'string' } }
        ],
        responses: { 200: { description: 'List of submissions with breakdown counts' } }
      }
    },
    '/admin/contributions/{id}': {
      get: {
        tags: ['Admin Contributions'],
        summary: 'Get details of a specific route submission',
        security: [{ bearerAuth: [] }],
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } }],
        responses: { 200: { description: 'Full submission details with route coordinates' } }
      }
    },
    '/admin/contributions/{id}/approve': {
      post: {
        tags: ['Admin Contributions'],
        summary: 'Approve and publish route contribution to production catalog',
        security: [{ bearerAuth: [] }],
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } }],
        requestBody: {
          content: {
            'application/json': {
              schema: {
                type: 'object',
                properties: {
                  notes: { type: 'string', example: 'Verified against Kolkata municipal stand permits.' }
                }
              }
            }
          }
        },
        responses: { 200: { description: 'Submission approved and published to production routes' } }
      }
    },
    '/admin/contributions/{id}/reject': {
      post: {
        tags: ['Admin Contributions'],
        summary: 'Reject a route contribution with verification notes',
        security: [{ bearerAuth: [] }],
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } }],
        requestBody: {
          content: {
            'application/json': {
              schema: {
                type: 'object',
                properties: {
                  reason: { type: 'string', example: 'Duplicate corridor with existing metro corridor.' }
                }
              }
            }
          }
        },
        responses: { 200: { description: 'Submission marked as rejected' } }
      }
    },
    '/admin/stops': {
      get: {
        tags: ['Admin Stops'],
        summary: 'List all stops and auto stands with search and pagination',
        security: [{ bearerAuth: [] }],
        parameters: [
          { name: 'search', in: 'query', schema: { type: 'string' } },
          { name: 'isActive', in: 'query', schema: { type: 'boolean' } },
          { name: 'page', in: 'query', schema: { type: 'integer', default: 1 } },
          { name: 'limit', in: 'query', schema: { type: 'integer', default: 20 } }
        ],
        responses: { 200: { description: 'List of stops' } }
      },
      post: {
        tags: ['Admin Stops'],
        summary: 'Create a new stop or auto stand',
        security: [{ bearerAuth: [] }],
        responses: { 201: { description: 'Stop created' } }
      }
    },
    '/admin/stops/{id}': {
      get: {
        tags: ['Admin Stops'],
        summary: 'Get details of a stop with departing and arriving routes',
        security: [{ bearerAuth: [] }],
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
        responses: { 200: { description: 'Stop details' } }
      },
      put: {
        tags: ['Admin Stops'],
        summary: 'Update stop name, coordinates, or format',
        security: [{ bearerAuth: [] }],
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
        responses: { 200: { description: 'Stop updated' } }
      },
      delete: {
        tags: ['Admin Stops'],
        summary: 'Delete or deactivate a stop (protected against referenced stops)',
        security: [{ bearerAuth: [] }],
        parameters: [
          { name: 'id', in: 'path', required: true, schema: { type: 'string' } },
          { name: 'permanent', in: 'query', schema: { type: 'boolean', default: false } }
        ],
        responses: {
          200: { description: 'Stop deleted or deactivated' },
          409: { description: 'Referenced by active routes' }
        }
      }
    },
    '/admin/stops/{id}/routes': {
      get: {
        tags: ['Admin Stops'],
        summary: 'Get all routes connected to a stop',
        security: [{ bearerAuth: [] }],
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
        responses: { 200: { description: 'Connected routes' } }
      }
    },
    '/admin/activity-logs': {
      get: {
        tags: ['Admin Audit Logs'],
        summary: 'Query administrative activity audit trail',
        security: [{ bearerAuth: [] }],
        parameters: [
          { name: 'adminId', in: 'query', schema: { type: 'integer' } },
          { name: 'entityType', in: 'query', schema: { type: 'string' } },
          { name: 'action', in: 'query', schema: { type: 'string' } },
          { name: 'page', in: 'query', schema: { type: 'integer', default: 1 } },
          { name: 'limit', in: 'query', schema: { type: 'integer', default: 20 } }
        ],
        responses: { 200: { description: 'Audit logs' } }
      }
    }
  }
};

export const serveSwagger = swaggerUi.serve;
export const setupSwagger = swaggerUi.setup(swaggerSpec);

