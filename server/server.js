require('dotenv').config();

const express = require('express');
const session = require('express-session');
const { pool, initializeDatabase } = require('./db/database');
const { ROLE_PERMS } = require('./config/Permissions');
const { getSession, requirePerm } = require('./middleware/Auth');
const { httpError } = require('./utils/HttpError');
const dashboard = require('./services/DashboardService');
const employees = require('./services/EmployeeService');
const attendance = require('./services/AttendanceService');
const reports = require('./services/ReportService');
const imports = require('./services/ImportService');
const audit = require('./services/AuditService');
const announcements = require('./services/AnnouncementService');
const changelog = require('./services/ChangelogService');
const inbox = require('./services/InboxService');
const accounts = require('./services/AccountService');
const userForms = require('./services/FormService');
const assets = require('./services/AssetService');
const incidents = require('./services/IncidentWorkflowService');
const tasks = require('./services/TaskService');
const responsibilities = require('./services/EmployeeResponsibilityService');
const performance = require('./services/PerformanceService');
const signatures = require('./services/SignatureService');
const incidentArchive = require('./services/incident-management/Archive');
const incidentConduct = require('./services/incident-management/Conduct');
const { verifyPassword } = require('./utils/Password');
const { resolveAccountIdentity } = require('./utils/EmployeeIdentity');
const { sendAttachment } = require('./utils/AttachmentResponse');

const app = express();
const port = Number(process.env.API_PORT || 3001);
const ACTIVE_SESSION_WINDOW_MS = 15 * 60 * 1000;
const activeSessions = new Map();

function pruneActiveSessions(now = Date.now()) {
  for (const [id, entry] of activeSessions) {
    if (now - entry.lastSeenAt > ACTIVE_SESSION_WINDOW_MS) {
      activeSessions.delete(id);
    }
  }
}

function touchActiveSession(req, sessionInfo = null) {
  const sid = req.sessionID;
  const email = sessionInfo?.email || req.session?.userEmail;
  if (!sid || !email) return;
  const now = Date.now();
  const existing = activeSessions.get(sid);
  activeSessions.set(sid, {
    email,
    loginEmail: sessionInfo?.login_email || existing?.loginEmail || email,
    fullName: sessionInfo?.full_name || existing?.fullName || '',
    role: sessionInfo?.role || existing?.role || '',
    loggedInAt: existing?.loggedInAt || now,
    lastSeenAt: now
  });
}
const sessionSecret = process.env.SESSION_SECRET;
if (!sessionSecret || sessionSecret.length < 32) {
  throw new Error(
    'Set SESSION_SECRET to a random value of at least 32 characters in your .env file.'
  );
}

app.disable('x-powered-by');
const corsOrigins = (
  process.env.CORS_ORIGINS || 'http://localhost,http://127.0.0.1'
)
  .split(',')
  .map((origin) => origin.trim())
  .filter(Boolean);
app.use((req, res, next) => {
  const origin = req.get('Origin');
  if (origin && corsOrigins.includes(origin)) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Vary', 'Origin');
    res.setHeader('Access-Control-Allow-Credentials', 'true');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  }
  if (req.method === 'OPTIONS') return res.sendStatus(204);
  next();
});
app.use(express.json({ limit: '25mb' }));
app.use(
  session({
    name: 'hr_dashboard_session',
    secret: sessionSecret,
    resave: false,
    saveUninitialized: false,
    cookie: {
      httpOnly: true,
      sameSite: 'lax',
      secure: false,
      maxAge: 8 * 60 * 60 * 1000
    }
  })
);

app.post('/api/login', async (req, res, next) => {
  try {
    const email = String(req.body.email || '')
      .trim()
      .toLowerCase();
    const password = req.body.password;
    const [rows] = await pool.execute(
      'SELECT email, login_email, employee_record_id, role, active, password_hash, is_setup_admin FROM user_roles WHERE login_email = ? LIMIT 1',
      [email]
    );
    const user = rows[0];
    if (
      !user ||
      !user.active ||
      !verifyPassword(password, user.password_hash)
    ) {
      return res.status(401).json({ error: 'Invalid email or password.' });
    }
    if (!Object.prototype.hasOwnProperty.call(ROLE_PERMS, user.role)) {
      return res
        .status(403)
        .json({ error: 'This account has an unrecognized role.' });
    }
    const { authorized } = await resolveAccountIdentity(user);
    if (!authorized) {
      return res.status(403).json({
        error:
          'This employee record is archived or cannot be uniquely linked. Contact HR.'
      });
    }
    await new Promise((resolve, reject) =>
      req.session.regenerate((error) => (error ? reject(error) : resolve()))
    );
    req.session.userEmail = user.email;
    const sessionData = await getSession(req);
    touchActiveSession(req, sessionData);
    res.json(sessionData);
  } catch (error) {
    next(error);
  }
});

app.post('/api/logout', (req, res, next) => {
  activeSessions.delete(req.sessionID);
  req.session.destroy((error) => {
    if (error) return next(error);
    res.clearCookie('hr_dashboard_session', {
      httpOnly: true,
      sameSite: 'lax'
    });
    res.json({ ok: true });
  });
});

const methods = {
  takeReviewTask: (req, type, id) => tasks.takeTask(req, type, id),
  reassignReviewTask: (req, type, id, email, reason) =>
    tasks.reassignTask(req, type, id, email, reason),
  getReviewTaskRevision: (req) => tasks.getRevision(req),
  getReviewTaskAssignees: (req, type, id) => tasks.assignees(req, type, id),
  getHrPerformance: (req, filters) => performance.getDashboard(req, filters),
  getPerformanceForm: (req, id) => userForms.getPerformanceForm(req, id),
  getReviewTaskHistory: (req, id) => performance.history(req, id),
  getSession: async (req) => {
    const data = await getSession(req);
    if (data && !data.error) touchActiveSession(req, data);
    return data;
  },
  getActiveUsers: async (req) => {
    const user = await requirePerm(req, 'admin.manage');
    if (user.role !== 'ADMIN') {
      throw httpError('Only Admin can view active users.', 403);
    }
    const now = Date.now();
    pruneActiveSessions(now);
    const byEmail = new Map();
    for (const entry of activeSessions.values()) {
      const current = byEmail.get(entry.email);
      if (!current) {
        byEmail.set(entry.email, { ...entry, sessions: 1 });
      } else {
        current.sessions += 1;
        current.loggedInAt = Math.min(current.loggedInAt, entry.loggedInAt);
        current.lastSeenAt = Math.max(current.lastSeenAt, entry.lastSeenAt);
        if (!current.fullName && entry.fullName) current.fullName = entry.fullName;
        if (!current.role && entry.role) current.role = entry.role;
      }
    }
    const users = [...byEmail.values()]
      .sort((a, b) => b.lastSeenAt - a.lastSeenAt)
      .map((entry) => ({
        email: entry.loginEmail || entry.email,
        fullName: entry.fullName || entry.loginEmail || entry.email,
        role: entry.role,
        sessions: entry.sessions,
        loggedInAt: new Date(entry.loggedInAt).toISOString(),
        lastSeenAt: new Date(entry.lastSeenAt).toISOString()
      }));
    return {
      count: users.length,
      windowMinutes: Math.round(ACTIVE_SESSION_WINDOW_MS / 60000),
      users
    };
  },
  getMySavedSignature: (req) => signatures.getMySavedSignature(req),
  saveMySavedSignature: (req, signature) =>
    signatures.saveMySavedSignature(req, signature),
  deleteMySavedSignature: (req) => signatures.deleteMySavedSignature(req),
  getFilterOptions: (req) => dashboard.getFilterOptions(req),
  getDashboard: (req, filters) => dashboard.getDashboard(req, filters),
  getExecutiveSummary: (req, filters) =>
    dashboard.getExecutiveSummary(req, filters),
  listEmployees: (req, params) => employees.listEmployees(req, params),
  getAttendanceContext: (req) => attendance.getAttendanceContext(req),
  listAttendance: (req, filters) => attendance.listAttendance(req, filters),
  getMyDailyAttendance: (req, input) =>
    attendance.getMyDailyAttendance(req, input),
  getMyEmployeeProfile: (req) => employees.getMyEmployeeProfile(req),
  getEmployee: (req, recordId) => employees.getEmployee(req, recordId),
  getFormOptions: (req) => employees.getFormOptions(req),
  getFormMeta: (req) => employees.getFormMeta(req),
  saveEmployee: (req, data) => employees.saveEmployee(req, data),
  archiveEmployee: (req, recordId, handover) =>
    employees.archiveEmployee(req, recordId, handover),
  getEmployeeResponsibilityHandover: (req, recordId) =>
    responsibilities.preview(req, recordId),
  applyEmployeeResponsibilityHandover: (req, recordId, input) =>
    responsibilities.apply(req, recordId, input),
  listOpenEmployeeResponsibilities: (req) => responsibilities.listOpen(req),
  listHrFormReviewerCorrections: (req, applicantEmails) =>
    responsibilities.listCorrections(req, applicantEmails),
  correctHrFormReviewer: (
    req,
    formId,
    reviewerEmail,
    secondaryReviewerEmail,
    reason,
    revision,
    policy,
    stage
  ) =>
    responsibilities.correctForm(
      req,
      formId,
      reviewerEmail,
      secondaryReviewerEmail,
      reason,
      revision,
      policy,
      stage
    ),
  restoreEmployee: (req, recordId, activeStatus) =>
    employees.restoreEmployee(req, recordId, activeStatus),
  importEmployees: (req, records, commit) =>
    imports.importEmployees(req, records, commit),
  listReports: (req) => reports.listReports(req),
  runReport: (req, id, filters, options) =>
    reports.runReport(req, id, filters, options),
  exportReportCsv: (req, id, filters) =>
    reports.exportReportCsv(req, id, filters),
  getAuditLogs: (req, limit, filters) =>
    audit.getAuditLogs(req, limit, filters),
  createAnnouncement: (req, title, message) =>
    announcements.createAnnouncement(req, title, message),
  listAnnouncementsForManagement: (req) =>
    announcements.listAnnouncementsForManagement(req),
  listUnseenAnnouncements: (req) => announcements.listUnseenAnnouncements(req),
  markAnnouncementsSeen: (req, ids) =>
    announcements.markAnnouncementsSeen(req, ids),
  publishChangelogEntry: (req, message, roles) =>
    changelog.publish(req, message, roles),
  listChangelogEntries: (req, cursor) => changelog.listEntries(req, cursor),
  listUnseenChangelogEntries: (req) => changelog.listUnseen(req),
  getChangelogUnreadCount: (req) => changelog.unreadCount(req),
  markChangelogEntriesRead: (req, ids) => changelog.markRead(req, ids),
  getInbox: (req) => inbox.getInbox(req),
  getInboxNotificationCount: (req) => inbox.getInboxNotificationCount(req),
  markInboxSeen: (req) => inbox.markInboxSeen(req),
  listAssignableHeads: (req) => accounts.listAssignableHeads(req),
  getAccountManagement: (req) => accounts.getAccountManagement(req),
  getAccountRequestCount: (req) => accounts.getAccountRequestCount(req),
  addEmployeeLookupValue: (req, listName, value) =>
    accounts.addEmployeeLookupValue(req, listName, value),
  assignAccountHead: (req, email, headEmail) =>
    accounts.assignAccountHead(req, email, headEmail),
  saveAccountChanges: (req, changes) =>
    accounts.saveAccountChanges(req, changes),
  approveAccountRequest: (req, requestId) =>
    accounts.approveAccountRequest(req, requestId),
  rejectAccountRequest: (req, requestId) =>
    accounts.rejectAccountRequest(req, requestId),
  changeMyPassword: (req, currentPassword, newPassword) =>
    accounts.changeMyPassword(req, currentPassword, newPassword),
  listMyForms: (req) => userForms.listMyForms(req),
  getMyLeaveBalances: (req, year) =>
    require('./services/LeaveService').getMyLeaveBalances(req, year),
  getReviewLeaveBalances: (req, formId) =>
    require('./services/LeaveService').getReviewLeaveBalances(req, formId),
  searchFormEmployees: (req, query) =>
    userForms.searchFormEmployees(req, query),
  submitLeaveForm: (req, data) => userForms.submitLeaveForm(req, data),
  submitUserForm: (req, templateKey, data) =>
    userForms.submitUserForm(req, templateKey, data),
  updateMyForm: (req, formId, templateKey, data) =>
    userForms.updateMyForm(req, formId, templateKey, data),
  checkAccountabilityTags: (req, rows) =>
    assets.checkAccountabilityTags(req, rows),
  getMyReturnableAssets: (req, formId) =>
    assets.getMyReturnableAssets(req, formId),
  listEmployeeAssets: (req, filters) => assets.listEmployeeAssets(req, filters),
  listLeaveAllowance: (req, filters) =>
    require('./services/LeaveService').listLeaveAllowance(req, filters),
  saveLeaveAllowances: (req, changes) =>
    require('./services/LeaveService').saveLeaveAllowances(req, changes),
  getEmployeeAssets: (req, recordId) => assets.getEmployeeAssets(req, recordId),
  listFormsForReview: (req, scope, filters) =>
    userForms.listFormsForReview(req, scope, filters),
  getFormReviewSummary: (req, scope) =>
    userForms.getFormReviewSummaryForUser(req, scope),
  reviewUserForm: (
    req,
    formId,
    decision,
    notes,
    signature,
    hrFields,
    expectedReview,
    overtimeCutoffMark
  ) =>
    userForms.reviewUserForm(
      req,
      formId,
      decision,
      notes,
      signature,
      hrFields,
      expectedReview,
      overtimeCutoffMark
    ),
  setOvertimeCutoffMark: (req, formId, mark, expectedRevision) =>
    userForms.setOvertimeCutoffMark(req, formId, mark, expectedRevision),
  getIncidentFileContext: (req) => incidents.getIncidentFileContext(req),
  getIncidentWorkflowConfiguration: (req) =>
    incidents.getIncidentWorkflowConfiguration(req),
  saveIncidentWorkflowConfiguration: (req, data) =>
    incidents.saveIncidentWorkflowConfiguration(req, data),
  submitIncidentGroup: (req, data) => incidents.submitIncidentGroup(req, data),
  incidentWorkflowAction: (req, id, action, data) =>
    incidents.incidentWorkflowAction(req, id, action, data),
  getIncidentCorrectiveAction: (req, id, severity) =>
    incidents.getIncidentCorrectiveAction(req, id, severity),
  searchIncidentEmployees: (req, query, purpose) =>
    incidents.searchIncidentEmployees(req, query, purpose),
  submitIncidentReport: (req, input) =>
    incidents.submitIncidentReport(req, input),
  listIncidentsForTrack: (req) => incidents.listIncidentsForTrack(req),
  getIncidentTrackingVersion: (req, incidentId) =>
    incidents.getIncidentTrackingVersion(req, incidentId),
  listIncidentsForHistory: (req, filters) =>
    incidents.listIncidentsForHistory(req, filters),
  listIncidentViolations: (req, filters) =>
    incidentArchive.listIncidentViolations(req, filters),
  getIncidentCodeGuide: (req) => incidentConduct.getIncidentCodeGuide(req),
  saveIncidentMatrix: (req, matrix) =>
    incidentConduct.saveIncidentMatrix(req, matrix),
  listIncidentsForReview: (req) => incidents.listIncidentsForReview(req),
  getIncidentReviewDashboard: (req, filters) =>
    incidents.getIncidentReviewDashboard(req, filters),
  getIncidentCase: (req, incidentId) =>
    incidents.getIncidentCase(req, incidentId),
  signIncidentCase: (req, incidentId, role, signature) =>
    incidents.signIncidentCase(req, incidentId, role, signature),
  transitionIncident: (req, incidentId, action, details) =>
    incidents.transitionIncident(req, incidentId, action, details),
  saveIncidentNteDraft: (req, incidentId, data) =>
    incidents.saveIncidentNteDraft(req, incidentId, data),
  issueIncidentNte: (req, incidentId, data) =>
    incidents.issueIncidentNte(req, incidentId, data),
  saveIncidentExplanationDraft: (req, incidentId, explanation, files) =>
    incidents.saveIncidentExplanationDraft(req, incidentId, explanation, files),
  submitIncidentExplanation: (req, incidentId, explanation, files) =>
    incidents.submitIncidentExplanation(req, incidentId, explanation, files),
  startIncidentEvaluation: (req, incidentId) =>
    incidents.startIncidentEvaluation(req, incidentId),
  saveIncidentEvaluation: (req, incidentId, data) =>
    incidents.saveIncidentEvaluation(req, incidentId, data),
  issueIncidentDecision: (req, incidentId, data) =>
    incidents.issueIncidentDecision(req, incidentId, data),
  closeIncidentDecision: (req, incidentId, reason) =>
    incidents.closeIncidentDecision(req, incidentId, reason),
  submitIncidentExplanationAddendum: (req, incidentId, statement, files) =>
    incidents.submitIncidentExplanationAddendum(
      req,
      incidentId,
      statement,
      files
    ),
  listDailyNteReminders: (req) => incidents.listDailyNteReminders(req),
  listIncidentRequestRecipients: (req, incidentId) =>
    incidents.listIncidentRequestRecipients(req, incidentId),
  requestIncidentInformation: (req, incidentId, recipient, text) =>
    incidents.requestIncidentInformation(req, incidentId, recipient, text),
  requestIncidentInformationBatch: (req, incidentId, requests) =>
    incidents.requestIncidentInformationBatch(req, incidentId, requests),
  addIncidentInvestigationNote: (req, incidentId, text, files) =>
    incidents.addIncidentInvestigationNote(req, incidentId, text, files),
  respondToIncidentInformation: (req, incidentId, requestId, text, files) =>
    incidents.respondToIncidentInformation(
      req,
      incidentId,
      requestId,
      text,
      files
    ),
  getIncidentBadgeCounts: (req) => incidents.getIncidentBadgeCounts(req),
  listPendingIncidentNotifications: (req) =>
    incidents.listPendingIncidentNotifications(req),
  markIncidentNotificationSeen: (req, notificationId) =>
    incidents.markIncidentNotificationSeen(req, notificationId)
};

app.post('/api/:method', async (req, res, next) => {
  try {
    const method = Object.prototype.hasOwnProperty.call(
      methods,
      req.params.method
    )
      ? methods[req.params.method]
      : null;
    if (!method) return res.status(404).json({ error: 'Unknown API method.' });
    if (req.params.method.endsWith('MySavedSignature'))
      res.setHeader('Cache-Control', 'no-store, private');
    const args = Array.isArray(req.body.args) ? req.body.args : [];
    if (req.session?.userEmail && req.params.method !== 'getSession') {
      touchActiveSession(req);
    }
    res.json(await method(req, ...args));
  } catch (error) {
    next(error);
  }
});

// Access checks and audit logging stay in each evidence service.
for (const [path, getFile] of [
  ['evidence', incidents.getIncidentEvidence],
  ['nte-evidence', incidents.getIncidentNteEvidence],
  ['explanation-evidence', incidents.getIncidentExplanationEvidence],
  ['explanation-draft-evidence', incidents.getIncidentExplanationDraftEvidence],
  [
    'explanation-addendum-evidence',
    incidents.getIncidentExplanationAddendumEvidence
  ]
]) {
  app.get(`/api/incidents/${path}/:evidenceId`, async (req, res, next) => {
    try {
      sendAttachment(res, await getFile(req, req.params.evidenceId));
    } catch (error) {
      next(error);
    }
  });
}

app.use((error, req, res, next) => {
  console.error(error);
  if (res.headersSent) return next(error);
  const status = Number(error.status) || 500;
  res.status(status).json({
    error:
      status >= 500
        ? 'The request failed. Check the Node.js server log.'
        : error.message
  });
});

initializeDatabase()
  .then(async () => {
    const { run2026LeaveClosure } = require('./db/Close2026Leave');
    const closure = await run2026LeaveClosure({
      database: process.env.DB_NAME,
      db: pool
    });
    console.log(`2026 leave closure: ${closure.result}`);
    await tasks.releaseAdminOwnedTasks();
    const {
      processDueSeparationArchives
    } = require('./services/EmployeeArchiveService');
    await processDueSeparationArchives();
    setInterval(
      () =>
        processDueSeparationArchives().catch(() =>
          console.error('Could not process due employee archives.')
        ),
      60 * 1000
    ).unref();
    const {
      processRegularizations
    } = require('./services/RegularizationService');
    await processRegularizations();
    setInterval(
      () =>
        processRegularizations().catch((error) =>
          console.error('Could not update probationary employees:', error)
        ),
      60 * 60 * 1000
    ).unref();
    incidents
      .processOverdueIncidentNtes()
      .catch((error) =>
        console.error('Could not process overdue Incident NTEs:', error)
      );
    setInterval(
      () => {
        incidents
          .processOverdueIncidentNtes()
          .catch((error) =>
            console.error('Could not process overdue Incident NTEs:', error)
          );
      },
      15 * 60 * 1000
    ).unref();
    app.listen(port, '127.0.0.1', () => {
      console.log(`NexSyncHR API ready at http://127.0.0.1:${port}`);
    });
  })
  .catch(async (error) => {
    console.error('Could not initialize the MySQL database:', error);
    await pool.end();
    process.exitCode = 1;
  });

module.exports = { app, verifyPassword };
