import * as contributionService from '../services/contributionService.js';

/**
 * Controller: POST /api/contributions
 * Public endpoint for visitors (or signed-in users) to submit new community auto routes.
 */
export async function submitContribution(req, res, next) {
  try {
    const clientMeta = {
      ip: req.headers['x-forwarded-for']?.split(',')[0].trim() || req.ip,
      userAgent: req.headers['user-agent']
    };

    const result = await contributionService.createContribution(
      req.validatedContribution,
      clientMeta,
      req.user || null
    );

    res.status(201).json({
      success: true,
      id: result.id,
      submission_id: result.id,
      status: result.status,
      contributedByUserId: result.contributedByUserId,
      contributed_by_user_id: result.contributed_by_user_id,
      message: 'Your auto route has been submitted successfully and is awaiting verification.',
      data: result
    });
  } catch (err) {
    next(err);
  }
}

/**
 * Controller: PUT /api/contributions/:id
 * Updates a pending route contribution.
 * Governed by REQUIRE_AUTH_FOR_CONTRIBUTIONS and ownership checks.
 */
export async function updateOwnContribution(req, res, next) {
  try {
    const result = await contributionService.updateUserContribution(
      req.params.id,
      req.body || {},
      req.user || null
    );

    res.json({
      success: true,
      message: 'Route contribution updated successfully.',
      data: result
    });
  } catch (err) {
    next(err);
  }
}

/**
 * Controller: GET /api/admin/contributions
 * Protected admin endpoint to list and filter contributions.
 */
export async function getContributions(req, res, next) {
  try {
    const { status, page, limit, search } = req.query;
    const result = await contributionService.getAllContributions({ status, page, limit, search });

    res.json({
      success: true,
      count: result.submissions.length,
      total: result.pagination.total,
      data: result.submissions,
      pagination: result.pagination,
      counts: result.counts
    });
  } catch (err) {
    next(err);
  }
}

/**
 * Controller: GET /api/admin/contributions/:id
 * Protected admin endpoint to retrieve a single contribution's full details.
 */
export async function getContributionById(req, res, next) {
  try {
    const result = await contributionService.getContributionById(req.params.id);

    res.json({
      success: true,
      data: result
    });
  } catch (err) {
    next(err);
  }
}

/**
 * Controller: PUT /api/admin/contributions/:id
 * Protected admin endpoint to edit a pending contribution prior to approval.
 */
export async function updateContribution(req, res, next) {
  try {
    const result = await contributionService.updateContribution(
      req.params.id,
      req.body,
      req.admin,
      req
    );

    res.json({
      success: true,
      message: 'Route contribution details updated successfully.',
      data: result
    });
  } catch (err) {
    next(err);
  }
}

/**
 * Controller: POST /api/admin/contributions/:id/approve
 * Protected admin endpoint to approve and publish a submission into production tables.
 */
export async function approveContribution(req, res, next) {
  try {
    const { notes, verification_notes, verificationNotes } = req.body || {};
    const adminNotes = notes || verification_notes || verificationNotes || '';

    const result = await contributionService.approveContribution(
      req.params.id,
      req.admin.id,
      adminNotes,
      req
    );

    res.json({
      success: true,
      message: 'Route contribution approved and published successfully into the production directory.',
      data: result
    });
  } catch (err) {
    next(err);
  }
}

/**
 * Controller: POST /api/admin/contributions/:id/reject
 * Protected admin endpoint to reject a submission with notes.
 */
export async function rejectContribution(req, res, next) {
  try {
    const { reason, notes, verification_notes, verificationNotes } = req.body || {};
    const rejectionReason = reason || notes || verification_notes || verificationNotes || '';

    const result = await contributionService.rejectContribution(
      req.params.id,
      req.admin.id,
      rejectionReason,
      req
    );

    res.json({
      success: true,
      message: 'Route contribution rejected.',
      data: result
    });
  } catch (err) {
    next(err);
  }
}

