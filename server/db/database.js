const mysql = require('mysql2/promise');
const { EMP_FIELDS, LISTS } = require('../config/EmployeeSchema');
const { manilaDate } = require('../../shared/DateUtils');

const pool = mysql.createPool({
  host: process.env.DB_HOST || '127.0.0.1',
  port: Number(process.env.DB_PORT || 3306),
  user: process.env.DB_USER || 'root',
  password: process.env.DB_PASSWORD || '',
  database: process.env.DB_NAME || 'hr_dashboard',
  waitForConnections: true,
  connectionLimit: 10,
  dateStrings: true,
  charset: 'utf8mb4'
});

const quote = (name) => '`' + name.replace(/`/g, '``') + '`';

async function assertAccountLoginSchemaReady(db = pool) {
  const [[tableCount]] = await db.execute(
    `SELECT COUNT(*) AS total FROM information_schema.TABLES
     WHERE TABLE_SCHEMA = DATABASE() AND TABLE_TYPE = 'BASE TABLE'`
  );
  if (!Number(tableCount.total)) return;
  const [columns] = await db.execute(
    `SELECT TABLE_NAME, COLUMN_NAME, IS_NULLABLE FROM information_schema.COLUMNS
     WHERE TABLE_SCHEMA = DATABASE()
       AND TABLE_NAME IN ('user_roles', 'account_requests')`
  );
  const present = new Map(
    columns.map((column) => [
      `${column.TABLE_NAME}.${column.COLUMN_NAME}`,
      column
    ])
  );
  const [indexes] = await db.execute(
    `SELECT TABLE_NAME, INDEX_NAME, COLUMN_NAME, NON_UNIQUE FROM information_schema.STATISTICS
     WHERE TABLE_SCHEMA = DATABASE()
       AND TABLE_NAME IN ('user_roles', 'account_requests')`
  );
  const groupedIndexes = new Map();
  for (const index of indexes) {
    const key = `${index.TABLE_NAME}.${index.INDEX_NAME}`;
    groupedIndexes.set(key, [...(groupedIndexes.get(key) || []), index]);
  }
  const unique = new Set(
    [...groupedIndexes.values()]
      .filter(
        (columns) => columns.length === 1 && Number(columns[0].NON_UNIQUE) === 0
      )
      .map((columns) => `${columns[0].TABLE_NAME}.${columns[0].COLUMN_NAME}`)
  );
  const required = [
    'user_roles.login_email',
    'user_roles.employee_record_id',
    'account_requests.employee_record_id'
  ];
  if (
    required.some((key) => !present.has(key)) ||
    present.get('user_roles.login_email')?.IS_NULLABLE !== 'NO' ||
    !unique.has('user_roles.login_email') ||
    !unique.has('user_roles.employee_record_id') ||
    !unique.has('account_requests.employee_record_id')
  )
    throw Object.assign(
      new Error(
        'Account login migration is incomplete. The startup identity migrations must finish before the API can start.'
      ),
      { code: 'ACCOUNT_LOGIN_MIGRATION_REQUIRED' }
    );
}

async function migrateAccountRoles(db = pool) {
  const [columns] = await db.query(
    "SHOW COLUMNS FROM account_requests LIKE 'assigned_role'"
  );
  if (columns[0]?.Default !== 'USER')
    await db.query(
      "ALTER TABLE account_requests ALTER COLUMN assigned_role SET DEFAULT 'USER'"
    );

  const connection = await db.getConnection();
  try {
    await connection.beginTransaction();
    for (const table of ['user_roles', 'account_requests']) {
      const column = table === 'user_roles' ? 'role' : 'assigned_role';
      await connection.execute(
        `UPDATE ${table} SET ${column} = 'USER' WHERE ${column} IN ('STAFF', 'MANAGER', 'EXECUTIVE')`
      );
      await connection.execute(
        `UPDATE ${table} SET ${column} = 'OFFICER' WHERE ${column} = 'SUPERVISOR'`
      );
      await connection.execute(
        `UPDATE ${table} SET ${column} = 'HR' WHERE ${column} = 'HR_STAFF'`
      );
      await connection.execute(
        `UPDATE ${table} SET ${column} = 'ADMIN' WHERE ${column} IN ('SYSTEM_ADMIN', 'HR_ADMIN')`
      );
    }
    await connection.commit();
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }
}

function employeeColumn(field) {
  const [key, , type] = field;
  if (key === 'record_id') return `${quote(key)} VARCHAR(191) NOT NULL`;
  if (key === 'seq_no') return `${quote(key)} INT NULL`;
  if (type === 'json') return `${quote(key)} JSON NULL`;
  if (type === 'date') return `${quote(key)} DATE NULL`;
  if (type === 'number') return `${quote(key)} DECIMAL(12,2) NULL`;
  if (key === 'emp_no') return `${quote(key)} VARCHAR(191) NULL`;
  return `${quote(key)} TEXT NULL`;
}

async function initializeDatabase() {
  await pool.query(`CREATE TABLE IF NOT EXISTS employees (
    ${EMP_FIELDS.map(employeeColumn).join(',\n    ')},
    PRIMARY KEY (${quote('record_id')}),
    UNIQUE KEY uq_employee_seq (${quote('seq_no')}),
    UNIQUE KEY uq_employee_number (${quote('emp_no')}),
    KEY idx_employee_company (${quote('company')}(64)),
    KEY idx_employee_department (${quote('department')}(64)),
    KEY idx_employee_location (${quote('location')}(64)),
    KEY idx_employee_status (${quote('status')}(64)),
    KEY idx_employee_rank (${quote('rank')}(64)),
    KEY idx_employee_employment_date (${quote('date_employed')})
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`);

  const [separationDateColumn] = await pool.query(
    "SHOW COLUMNS FROM employees LIKE 'separation_date'"
  );
  if (!separationDateColumn.length)
    await pool.query(
      'ALTER TABLE employees ADD COLUMN separation_date DATE NULL AFTER status'
    );

  await pool.query(`CREATE TABLE IF NOT EXISTS attendance_employee_links (
    provider_account VARCHAR(64) COLLATE utf8mb4_bin NOT NULL,
    scanner_no VARCHAR(191) COLLATE utf8mb4_bin NOT NULL,
    scanner_name VARCHAR(500) NOT NULL,
    employee_id VARCHAR(191) NOT NULL,
    confirmed_by VARCHAR(191) NOT NULL,
    confirmed_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (provider_account, scanner_no),
    KEY idx_attendance_employee (employee_id),
    CONSTRAINT fk_attendance_employee FOREIGN KEY (employee_id) REFERENCES employees(record_id) ON UPDATE CASCADE
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`);

  const [regularizedColumn] = await pool.query(
    "SHOW COLUMNS FROM employees LIKE 'regularized_on'"
  );
  if (!regularizedColumn.length)
    await pool.query(
      'ALTER TABLE employees ADD COLUMN regularized_on DATE NULL'
    );

  // Preserve the legacy login migration; Corporate Email is now a separate optional field.
  const [personalEmailColumn] = await pool.query(
    "SHOW COLUMNS FROM employees LIKE 'personal_email'"
  );
  const [legacyCorpEmailColumn] = await pool.query(
    "SHOW COLUMNS FROM employees LIKE 'corp_email'"
  );
  if (!personalEmailColumn.length) {
    if (legacyCorpEmailColumn.length) {
      await pool.query(
        'ALTER TABLE employees CHANGE COLUMN corp_email personal_email TEXT NULL'
      );
    } else {
      await pool.query(
        'ALTER TABLE employees ADD COLUMN personal_email TEXT NULL'
      );
    }
  }
  if (!legacyCorpEmailColumn.length || !personalEmailColumn.length)
    await pool.query('ALTER TABLE employees ADD COLUMN corp_email TEXT NULL');

  const [secondaryEmailColumn] = await pool.query(
    "SHOW COLUMNS FROM employees LIKE 'secondary_email'"
  );
  if (!secondaryEmailColumn.length)
    await pool.query(
      'ALTER TABLE employees ADD COLUMN secondary_email TEXT NULL AFTER personal_email'
    );

  const [landlineColumn] = await pool.query(
    "SHOW COLUMNS FROM employees LIKE 'landline_no'"
  );
  if (landlineColumn.length)
    await pool.query('ALTER TABLE employees DROP COLUMN landline_no');

  const [fteColumn] = await pool.query(
    "SHOW COLUMNS FROM employees LIKE 'fte'"
  );
  if (fteColumn.length)
    await pool.query('ALTER TABLE employees DROP COLUMN fte');

  const [hmoDetailsColumn] = await pool.query(
    "SHOW COLUMNS FROM employees LIKE 'hmo_details'"
  );
  if (!hmoDetailsColumn.length)
    await pool.query(
      'ALTER TABLE employees ADD COLUMN hmo_details TEXT NULL AFTER hmo'
    );

  await pool.query(`CREATE TABLE IF NOT EXISTS user_roles (
    email VARCHAR(191) NOT NULL,
    login_email VARCHAR(191) NOT NULL,
    employee_record_id VARCHAR(191) NULL,
    full_name VARCHAR(191) NOT NULL DEFAULT '',
    role VARCHAR(40) NOT NULL,
    is_setup_admin TINYINT(1) NOT NULL DEFAULT 0,
    active TINYINT(1) NOT NULL DEFAULT 1,
    extra_perms TEXT NOT NULL,
    password_hash VARCHAR(255) NOT NULL,
    saved_signature MEDIUMTEXT NULL,
    saved_signature_updated_at DATETIME NULL,
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (email),
    UNIQUE KEY uq_user_roles_login_email (login_email),
    UNIQUE KEY uq_user_roles_employee (employee_record_id)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`);

  const [userColumns] = await pool.query(
    "SHOW COLUMNS FROM user_roles LIKE 'full_name'"
  );
  if (!userColumns.length) {
    await pool.query(
      "ALTER TABLE user_roles ADD COLUMN full_name VARCHAR(191) NOT NULL DEFAULT '' AFTER email"
    );
  }
  const [savedSignatureColumns] = await pool.query(
    "SHOW COLUMNS FROM user_roles LIKE 'saved_signature'"
  );
  if (!savedSignatureColumns.length)
    await pool.query(
      'ALTER TABLE user_roles ADD COLUMN saved_signature MEDIUMTEXT NULL AFTER password_hash'
    );
  const [savedSignatureUpdatedColumns] = await pool.query(
    "SHOW COLUMNS FROM user_roles LIKE 'saved_signature_updated_at'"
  );
  if (!savedSignatureUpdatedColumns.length)
    await pool.query(
      'ALTER TABLE user_roles ADD COLUMN saved_signature_updated_at DATETIME NULL AFTER saved_signature'
    );
  const [setupAdminColumns] = await pool.query(
    "SHOW COLUMNS FROM user_roles LIKE 'is_setup_admin'"
  );
  if (!setupAdminColumns.length) {
    await pool.query(
      'ALTER TABLE user_roles ADD COLUMN is_setup_admin TINYINT(1) NOT NULL DEFAULT 0 AFTER role'
    );
  }
  const [headColumns] = await pool.query(
    "SHOW COLUMNS FROM user_roles LIKE 'assigned_head_email'"
  );
  if (!headColumns.length) {
    await pool.query(
      'ALTER TABLE user_roles ADD COLUMN assigned_head_email VARCHAR(191) NULL AFTER role'
    );
  }
  const [secondaryHeadColumns] = await pool.query(
    "SHOW COLUMNS FROM user_roles LIKE 'secondary_head_email'"
  );
  if (!secondaryHeadColumns.length)
    await pool.query(
      'ALTER TABLE user_roles ADD COLUMN secondary_head_email VARCHAR(191) NULL AFTER assigned_head_email'
    );
  const [hrHeadColumns] = await pool.query(
    "SHOW COLUMNS FROM user_roles LIKE 'is_hr_head'"
  );
  if (!hrHeadColumns.length) {
    await pool.query(
      'ALTER TABLE user_roles ADD COLUMN is_hr_head TINYINT(1) NOT NULL DEFAULT 0 AFTER assigned_head_email'
    );
  }
  await pool.query(`CREATE TABLE IF NOT EXISTS account_requests (
    id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
    full_name VARCHAR(191) NOT NULL,
    email VARCHAR(191) NOT NULL,
    employee_record_id VARCHAR(191) NULL,
    assigned_role VARCHAR(16) NOT NULL DEFAULT 'USER',
    assigned_head_email VARCHAR(191) NULL,
    password_hash VARCHAR(255) NOT NULL,
    requested_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (id),
    UNIQUE KEY uq_account_request_email (email),
    UNIQUE KEY uq_account_request_employee (employee_record_id),
    KEY idx_account_request_date (requested_at)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`);
  const accountRequestColumns = [
    ['assigned_role', "VARCHAR(16) NOT NULL DEFAULT 'USER' AFTER email"],
    ['assigned_head_email', 'VARCHAR(191) NULL AFTER assigned_role'],
    ['secondary_head_email', 'VARCHAR(191) NULL AFTER assigned_head_email']
  ];
  for (const [column, definition] of accountRequestColumns) {
    const [existing] = await pool.query(
      `SHOW COLUMNS FROM account_requests LIKE '${column}'`
    );
    if (!existing.length) {
      await pool.query(
        `ALTER TABLE account_requests ADD COLUMN \`${column}\` ${definition}`
      );
    }
  }
  await migrateAccountRoles();

  await pool.query(`CREATE TABLE IF NOT EXISTS user_forms (
    id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
    control_no VARCHAR(32) NULL,
    user_email VARCHAR(191) NOT NULL,
    template_key VARCHAR(64) NOT NULL,
    form_data JSON NOT NULL,
    status VARCHAR(20) NOT NULL DEFAULT 'PENDING',
    review_stage VARCHAR(10) NOT NULL DEFAULT 'HR',
    review_revision INT UNSIGNED NOT NULL DEFAULT 1,
    payroll_cutoff_state VARCHAR(16) NULL DEFAULT NULL,
    payroll_cutoff_by VARCHAR(191) NULL,
    payroll_cutoff_at TIMESTAMP NULL,
    payroll_cutoff_revision INT UNSIGNED NOT NULL DEFAULT 0,
    head_reviewer_email VARCHAR(191) NULL,
    head_signature MEDIUMTEXT NULL,
    head_signed_by VARCHAR(191) NULL,
    head_signed_at TIMESTAMP NULL,
    hr_signature MEDIUMTEXT NULL,
    submitted_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    reviewed_by VARCHAR(191) NULL,
    reviewed_at TIMESTAMP NULL,
    review_notes VARCHAR(500) NOT NULL DEFAULT '',
    PRIMARY KEY (id),
    UNIQUE KEY uq_user_form_control (control_no),
    KEY idx_user_form_owner (user_email, submitted_at),
    KEY idx_user_form_status (status, submitted_at),
    KEY idx_user_form_head_queue (head_reviewer_email, review_stage, submitted_at)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`);

  const [formReviewRevisionColumn] = await pool.query(
    "SHOW COLUMNS FROM user_forms LIKE 'review_revision'"
  );
  if (!formReviewRevisionColumn.length)
    await pool.query(
      'ALTER TABLE user_forms ADD COLUMN review_revision INT UNSIGNED NOT NULL DEFAULT 1 AFTER review_stage'
    );

  await pool.query(`CREATE TABLE IF NOT EXISTS leave_accounts (
    employee_id VARCHAR(191) NOT NULL,
    leave_year SMALLINT UNSIGNED NOT NULL,
    leave_type VARCHAR(16) NOT NULL,
    allowance DECIMAL(8,2) NOT NULL DEFAULT 0,
    PRIMARY KEY (employee_id, leave_year, leave_type)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`);

  await pool.query(`CREATE TABLE IF NOT EXISTS leave_transactions (
    id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
    employee_id VARCHAR(191) NOT NULL,
    leave_year SMALLINT UNSIGNED NOT NULL,
    leave_type VARCHAR(16) NOT NULL,
    transaction_type VARCHAR(16) NOT NULL,
    days DECIMAL(8,2) NOT NULL,
    form_id BIGINT UNSIGNED NULL,
    remarks VARCHAR(255) NOT NULL DEFAULT '',
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (id),
    UNIQUE KEY uq_leave_form_year (form_id, leave_year, leave_type, transaction_type),
    KEY idx_leave_employee_year (employee_id, leave_year, leave_type)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`);

  for (const [table, column, type] of [
    ['leave_accounts', 'employee_id', 'VARCHAR(191) NOT NULL'],
    ['leave_accounts', 'leave_type', 'VARCHAR(32) NOT NULL'],
    ['leave_transactions', 'employee_id', 'VARCHAR(191) NOT NULL'],
    ['leave_transactions', 'leave_type', 'VARCHAR(32) NOT NULL'],
    ['leave_transactions', 'transaction_type', 'VARCHAR(24) NOT NULL']
  ]) {
    const [columns] = await pool.query(`SHOW COLUMNS FROM ${table} LIKE ?`, [
      column
    ]);
    if (
      columns.length &&
      !String(columns[0].Type).includes(type.match(/VARCHAR\((\d+)\)/)[1])
    )
      await pool.query(`ALTER TABLE ${table} MODIFY ${column} ${type}`);
  }
  const [leaveAllowanceColumn] = await pool.query(
    "SHOW COLUMNS FROM leave_accounts LIKE 'allowance'"
  );
  if (String(leaveAllowanceColumn[0]?.Default) !== '0')
    await pool.query(
      'ALTER TABLE leave_accounts ALTER COLUMN allowance SET DEFAULT 0'
    );

  await pool.query(`CREATE TABLE IF NOT EXISTS leave_eligibility_overrides (
    employee_id VARCHAR(191) NOT NULL,
    leave_type VARCHAR(32) NOT NULL,
    eligible TINYINT(1) NOT NULL,
    updated_by VARCHAR(191) NULL,
    updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    PRIMARY KEY (employee_id, leave_type)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`);

  await pool.query(`CREATE TABLE IF NOT EXISTS offset_leave_lots (
    id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
    employee_id VARCHAR(191) NOT NULL,
    source_form_id BIGINT UNSIGNED NOT NULL,
    amount DECIMAL(8,2) NOT NULL DEFAULT 1,
    awarded_on DATE NOT NULL,
    expires_on DATE NOT NULL,
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (id),
    UNIQUE KEY uq_offset_source_form (source_form_id),
    KEY idx_offset_employee_expiry (employee_id, expires_on)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`);

  await pool.query(`CREATE TABLE IF NOT EXISTS offset_leave_allocations (
    id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
    leave_form_id BIGINT UNSIGNED NOT NULL,
    lot_id BIGINT UNSIGNED NOT NULL,
    amount DECIMAL(8,2) NOT NULL,
    allocation_status VARCHAR(12) NOT NULL,
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    PRIMARY KEY (id),
    KEY idx_offset_allocation_form (leave_form_id, allocation_status),
    KEY idx_offset_allocation_lot (lot_id, allocation_status)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`);

  const formColumns = [
    ['review_stage', "VARCHAR(10) NOT NULL DEFAULT 'HR' AFTER status"],
    [
      'payroll_cutoff_state',
      'VARCHAR(16) NULL DEFAULT NULL AFTER review_revision'
    ],
    ['payroll_cutoff_by', 'VARCHAR(191) NULL AFTER payroll_cutoff_state'],
    ['payroll_cutoff_at', 'TIMESTAMP NULL AFTER payroll_cutoff_by'],
    [
      'payroll_cutoff_revision',
      'INT UNSIGNED NOT NULL DEFAULT 0 AFTER payroll_cutoff_at'
    ],
    ['head_reviewer_email', 'VARCHAR(191) NULL AFTER review_stage'],
    [
      'secondary_head_reviewer_email',
      'VARCHAR(191) NULL AFTER head_reviewer_email'
    ],
    ['head_signature', 'MEDIUMTEXT NULL AFTER head_reviewer_email'],
    ['head_signed_by', 'VARCHAR(191) NULL AFTER head_signature'],
    ['head_signed_at', 'TIMESTAMP NULL AFTER head_signed_by'],
    ['hr_signature', 'MEDIUMTEXT NULL AFTER head_signed_at']
  ];
  for (const [column, definition] of formColumns) {
    const [existing] = await pool.query(
      `SHOW COLUMNS FROM user_forms LIKE '${column}'`
    );
    if (!existing.length) {
      await pool.query(
        `ALTER TABLE user_forms ADD COLUMN \`${column}\` ${definition}`
      );
    }
  }
  const [headIndexes] = await pool.query(
    "SHOW INDEX FROM user_forms WHERE Key_name = 'idx_user_form_head_queue'"
  );
  if (!headIndexes.length) {
    await pool.query(
      'ALTER TABLE user_forms ADD KEY idx_user_form_head_queue (head_reviewer_email, review_stage, submitted_at)'
    );
  }
  await pool.query(
    "UPDATE user_forms SET review_stage = 'HR' WHERE review_stage NOT IN ('HEAD', 'HR')"
  );

  await pool.query(`CREATE TABLE IF NOT EXISTS incident_reports (
    id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
    case_number VARCHAR(20) NOT NULL,
    reporter_email VARCHAR(191) NOT NULL,
    reporter_employee_id VARCHAR(191) NULL,
    reporter_name VARCHAR(191) NOT NULL,
    department VARCHAR(191) NOT NULL DEFAULT '',
    position VARCHAR(191) NOT NULL DEFAULT '',
    reported_employee_id VARCHAR(191) NOT NULL,
    reported_employee_email VARCHAR(191) NOT NULL,
    reported_employee_name VARCHAR(191) NOT NULL,
    assigned_head_email VARCHAR(191) NULL,
    date_reported DATE NOT NULL,
    subject VARCHAR(191) NOT NULL,
    incident_date DATE NOT NULL,
    location VARCHAR(191) NOT NULL,
    incident_time TIME NOT NULL,
    description MEDIUMTEXT NOT NULL,
    comments TEXT NOT NULL,
    document_version CHAR(64) NULL,
    status VARCHAR(32) NOT NULL DEFAULT 'PENDING SIGNATURE',
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    PRIMARY KEY (id),
    UNIQUE KEY uq_incident_case_number (case_number),
    KEY idx_incident_reporter (reporter_email, created_at),
    KEY idx_incident_employee (reported_employee_email, status, created_at),
    KEY idx_incident_head (assigned_head_email, status, created_at),
    KEY idx_incident_status (status, created_at)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`);
  const [incidentReporterIdColumn] = await pool.query(
    "SHOW COLUMNS FROM incident_reports LIKE 'reporter_employee_id'"
  );
  if (
    incidentReporterIdColumn[0] &&
    incidentReporterIdColumn[0].Null === 'NO'
  ) {
    await pool.query(
      'ALTER TABLE incident_reports MODIFY COLUMN reporter_employee_id VARCHAR(191) NULL'
    );
  }

  const [incidentDocumentVersionColumn] = await pool.query(
    "SHOW COLUMNS FROM incident_reports LIKE 'document_version'"
  );
  if (!incidentDocumentVersionColumn.length) {
    await pool.query(
      'ALTER TABLE incident_reports ADD COLUMN document_version CHAR(64) NULL AFTER comments'
    );
  }

  await pool.query(`CREATE TABLE IF NOT EXISTS incident_case_sequences (
    case_year SMALLINT UNSIGNED NOT NULL,
    sequence_value INT UNSIGNED NOT NULL DEFAULT 0,
    PRIMARY KEY (case_year)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`);

  await pool.query(`CREATE TABLE IF NOT EXISTS incident_participants (
    id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
    incident_id BIGINT UNSIGNED NOT NULL,
    participant_type VARCHAR(16) NOT NULL,
    employee_record_id VARCHAR(191) NULL,
    full_name VARCHAR(191) NOT NULL,
    sort_order TINYINT UNSIGNED NOT NULL,
    PRIMARY KEY (id),
    KEY idx_incident_participants (incident_id, participant_type, sort_order)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`);

  await pool.query(`CREATE TABLE IF NOT EXISTS incident_signatures (
    incident_id BIGINT UNSIGNED NOT NULL,
    signatory_role VARCHAR(16) NOT NULL,
    signer_email VARCHAR(191) NOT NULL,
    signature_data MEDIUMTEXT NOT NULL,
    document_version CHAR(64) NOT NULL DEFAULT 'LEGACY-UNVERIFIED',
    signed_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (incident_id, signatory_role),
    KEY idx_incident_signature_signer (signer_email, signed_at)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`);

  const [signatureVersionColumn] = await pool.query(
    "SHOW COLUMNS FROM incident_signatures LIKE 'document_version'"
  );
  if (!signatureVersionColumn.length) {
    await pool.query(
      "ALTER TABLE incident_signatures ADD COLUMN document_version CHAR(64) NOT NULL DEFAULT 'LEGACY-UNVERIFIED' AFTER signature_data"
    );
  }

  // One case can eventually have multiple accountable employees. Existing
  // cases keep their current primary subject and are backfilled idempotently.
  await pool.query(`CREATE TABLE IF NOT EXISTS incident_case_subjects (
    id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
    incident_id BIGINT UNSIGNED NOT NULL,
    employee_record_id VARCHAR(191) NOT NULL,
    employee_email VARCHAR(191) NOT NULL,
    employee_name VARCHAR(191) NOT NULL,
    subject_role VARCHAR(24) NOT NULL DEFAULT 'REPORTED_EMPLOYEE',
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (id),
    UNIQUE KEY uq_incident_case_subject (incident_id, employee_email),
    KEY idx_incident_subject_employee (employee_email, created_at),
    KEY idx_incident_subject_case (incident_id, id)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`);
  await pool.query(`INSERT IGNORE INTO incident_case_subjects
    (incident_id, employee_record_id, employee_email, employee_name, subject_role)
    SELECT id, reported_employee_id, reported_employee_email,
           reported_employee_name, 'REPORTED_EMPLOYEE'
    FROM incident_reports`);

  await pool.query(`CREATE TABLE IF NOT EXISTS incident_evidence (
    id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
    incident_id BIGINT UNSIGNED NOT NULL,
    file_name VARCHAR(191) NOT NULL,
    mime_type VARCHAR(100) NOT NULL,
    byte_size INT UNSIGNED NOT NULL,
    file_data MEDIUMBLOB NOT NULL,
    uploaded_by VARCHAR(191) NOT NULL,
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (id),
    KEY idx_incident_evidence_case (incident_id, id)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`);

  await pool.query(`CREATE TABLE IF NOT EXISTS incident_notifications (
    id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
    incident_id BIGINT UNSIGNED NOT NULL,
    recipient_email VARCHAR(191) NOT NULL,
    notification_type VARCHAR(32) NOT NULL,
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    viewed_at TIMESTAMP NULL,
    PRIMARY KEY (id),
    UNIQUE KEY uq_incident_notification (incident_id, recipient_email, notification_type),
    KEY idx_incident_notification_inbox (recipient_email, created_at)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`);

  await pool.query(`CREATE TABLE IF NOT EXISTS incident_activity (
    id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
    incident_id BIGINT UNSIGNED NOT NULL,
    actor_email VARCHAR(191) NOT NULL,
    action VARCHAR(40) NOT NULL,
    details TEXT NOT NULL,
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (id),
    KEY idx_incident_activity_case (incident_id, created_at, id)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`);

  for (const column of [
    'previous_status',
    'new_status',
    'document_reference'
  ]) {
    const [existing] = await pool.query(
      'SHOW COLUMNS FROM incident_activity LIKE ?',
      [column]
    );
    if (!existing.length)
      await pool.query(
        'ALTER TABLE incident_activity ADD COLUMN ' +
          column +
          ' VARCHAR(191) NULL'
      );
  }

  await pool.query(`CREATE TABLE IF NOT EXISTS incident_information_requests (
    id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
    incident_id BIGINT UNSIGNED NOT NULL,
    requested_by VARCHAR(191) NOT NULL,
    recipient_email VARCHAR(191) NOT NULL,
    request_text TEXT NOT NULL,
    response_text TEXT NULL,
    status VARCHAR(20) NOT NULL DEFAULT 'PENDING',
    responded_at TIMESTAMP NULL,
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (id),
    KEY idx_incident_info_request_case (incident_id, created_at),
    KEY idx_incident_info_request_recipient (recipient_email, status)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`);

  const [incidentEvidenceRequestColumn] = await pool.query(
    "SHOW COLUMNS FROM incident_evidence LIKE 'request_id'"
  );
  if (!incidentEvidenceRequestColumn.length) {
    await pool.query(
      'ALTER TABLE incident_evidence ADD COLUMN request_id BIGINT UNSIGNED NULL AFTER incident_id'
    );
    await pool.query(
      'ALTER TABLE incident_evidence ADD KEY idx_incident_evidence_request (request_id, id)'
    );
  }

  await pool.query(`CREATE TABLE IF NOT EXISTS incident_code_provisions (
    id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
    provision_code VARCHAR(100) NOT NULL,
    title VARCHAR(191) NOT NULL,
    description TEXT NOT NULL,
    active TINYINT(1) NOT NULL DEFAULT 1,
    created_by VARCHAR(191) NOT NULL,
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    PRIMARY KEY (id),
    UNIQUE KEY uq_incident_code_provision (provision_code)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`);

  await pool.query(`CREATE TABLE IF NOT EXISTS incident_code_rules (
    id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
    provision_id BIGINT UNSIGNED NOT NULL,
    violation_title VARCHAR(191) NOT NULL,
    severity VARCHAR(24) NOT NULL,
    occurrence_scope VARCHAR(24) NOT NULL DEFAULT 'SAME_RULE',
    occurrence_window_days INT UNSIGNED NULL,
    active TINYINT(1) NOT NULL DEFAULT 1,
    created_by VARCHAR(191) NOT NULL,
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    PRIMARY KEY (id),
    KEY idx_incident_code_rules (provision_id, active, severity)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`);

  await pool.query(`CREATE TABLE IF NOT EXISTS incident_code_rule_actions (
    id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
    rule_id BIGINT UNSIGNED NOT NULL,
    prior_offenses INT UNSIGNED NOT NULL DEFAULT 0,
    decision_type VARCHAR(32) NOT NULL DEFAULT 'OTHER_CORRECTIVE_ACTION',
    corrective_action VARCHAR(191) NOT NULL,
    details TEXT NOT NULL,
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    PRIMARY KEY (id),
    UNIQUE KEY uq_incident_code_rule_action (rule_id, prior_offenses),
    KEY idx_incident_code_action_rule (rule_id, prior_offenses)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`);

  const [incidentActionDecisionTypeColumn] = await pool.query(
    "SHOW COLUMNS FROM incident_code_rule_actions LIKE 'decision_type'"
  );
  if (!incidentActionDecisionTypeColumn.length) {
    await pool.query(
      "ALTER TABLE incident_code_rule_actions ADD COLUMN decision_type VARCHAR(32) NOT NULL DEFAULT 'OTHER_CORRECTIVE_ACTION' AFTER prior_offenses"
    );
  }

  await pool.query(`CREATE TABLE IF NOT EXISTS incident_evaluations (
    id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
    incident_id BIGINT UNSIGNED NOT NULL,
    finding VARCHAR(24) NOT NULL,
    findings MEDIUMTEXT NOT NULL,
    rule_id BIGINT UNSIGNED NULL,
    violation_title VARCHAR(191) NULL,
    code_reference VARCHAR(191) NULL,
    severity VARCHAR(24) NULL,
    previous_offenses INT UNSIGNED NOT NULL DEFAULT 0,
    suggested_action VARCHAR(191) NULL,
    recommended_action VARCHAR(191) NULL,
    recommendation_justification TEXT NOT NULL,
    remarks TEXT NOT NULL,
    evaluated_by VARCHAR(191) NOT NULL,
    evaluated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    PRIMARY KEY (id),
    UNIQUE KEY uq_incident_evaluation_case (incident_id),
    KEY idx_incident_evaluation_rule (rule_id, severity)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`);

  await pool.query(`CREATE TABLE IF NOT EXISTS incident_evaluation_allowed_actions (
    id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
    evaluation_id BIGINT UNSIGNED NOT NULL,
    prior_offenses INT UNSIGNED NOT NULL,
    decision_type VARCHAR(32) NOT NULL,
    corrective_action VARCHAR(191) NOT NULL,
    details TEXT NOT NULL,
    PRIMARY KEY (id),
    KEY idx_incident_eval_allowed_actions (evaluation_id, prior_offenses)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`);
  const [incidentEvaluationActionTypeColumn] = await pool.query(
    "SHOW COLUMNS FROM incident_evaluation_allowed_actions LIKE 'decision_type'"
  );
  if (!incidentEvaluationActionTypeColumn.length) {
    await pool.query(
      "ALTER TABLE incident_evaluation_allowed_actions ADD COLUMN decision_type VARCHAR(32) NOT NULL DEFAULT 'OTHER_CORRECTIVE_ACTION' AFTER prior_offenses"
    );
  }

  await pool.query(`CREATE TABLE IF NOT EXISTS incident_decisions (
    id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
    incident_id BIGINT UNSIGNED NOT NULL,
    evaluation_id BIGINT UNSIGNED NOT NULL,
    outcome VARCHAR(32) NOT NULL,
    violation_title VARCHAR(191) NULL,
    code_reference VARCHAR(191) NULL,
    severity VARCHAR(24) NULL,
    final_action VARCHAR(191) NULL,
    effective_date DATE NULL,
    decision_reason TEXT NOT NULL,
    approver_email VARCHAR(191) NOT NULL,
    approver_name VARCHAR(191) NOT NULL,
    approval_signature MEDIUMTEXT NOT NULL,
    status VARCHAR(16) NOT NULL DEFAULT 'ISSUED',
    issued_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    delivered_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    closed_at TIMESTAMP NULL,
    closure_reason TEXT NULL,
    PRIMARY KEY (id),
    UNIQUE KEY uq_incident_decision_case (incident_id),
    KEY idx_incident_decision_status (status, issued_at)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`);

  await pool.query(`CREATE TABLE IF NOT EXISTS incident_disciplinary_history (
    id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
    incident_id BIGINT UNSIGNED NOT NULL,
    decision_id BIGINT UNSIGNED NOT NULL,
    employee_email VARCHAR(191) NOT NULL,
    rule_id BIGINT UNSIGNED NULL,
    violation_title VARCHAR(191) NOT NULL,
    code_reference VARCHAR(191) NOT NULL,
    severity VARCHAR(24) NOT NULL,
    corrective_action VARCHAR(191) NOT NULL,
    effective_date DATE NULL,
    finalized_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (id),
    UNIQUE KEY uq_incident_disciplinary_case (incident_id),
    KEY idx_incident_disciplinary_employee (employee_email, finalized_at),
    KEY idx_incident_disciplinary_rule (rule_id, finalized_at),
    KEY idx_incident_disciplinary_severity (severity, finalized_at)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`);

  await pool.query(`CREATE TABLE IF NOT EXISTS incident_ntes (
    id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
    incident_id BIGINT UNSIGNED NOT NULL,
    provision_id BIGINT UNSIGNED NOT NULL,
    provision_code VARCHAR(100) NOT NULL,
    provision_title VARCHAR(191) NOT NULL,
    provision_text TEXT NOT NULL,
    allegation MEDIUMTEXT NOT NULL,
    issuance_date DATE NOT NULL,
    receipt_date DATE NOT NULL,
    response_working_days TINYINT UNSIGNED NOT NULL DEFAULT 5,
    deadline_date DATE NOT NULL,
    signer_email VARCHAR(191) NOT NULL,
    signer_name VARCHAR(191) NOT NULL,
    signature_data MEDIUMTEXT NOT NULL,
    status VARCHAR(16) NOT NULL DEFAULT 'DRAFT',
    issued_at TIMESTAMP NULL,
    overdue_at TIMESTAMP NULL,
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    PRIMARY KEY (id),
    UNIQUE KEY uq_incident_nte_case (incident_id),
    KEY idx_incident_nte_deadline (status, deadline_date, overdue_at)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`);

  // A COC provision is optional on an NTE; keep existing captured references.
  const optionalNteProvisionColumns = [
    ['provision_id', 'BIGINT UNSIGNED NULL'],
    ['provision_code', 'VARCHAR(100) NULL'],
    ['provision_title', 'VARCHAR(191) NULL'],
    ['provision_text', 'TEXT NULL']
  ];
  for (const [column, definition] of optionalNteProvisionColumns) {
    const [columns] = await pool.query(
      `SHOW COLUMNS FROM incident_ntes LIKE ?`,
      [column]
    );
    if (columns.length && columns[0].Null !== 'YES') {
      await pool.query(
        `ALTER TABLE incident_ntes MODIFY COLUMN \`${column}\` ${definition}`
      );
    }
  }

  await pool.query(`CREATE TABLE IF NOT EXISTS incident_nte_evidence (
    id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
    nte_id BIGINT UNSIGNED NOT NULL,
    file_name VARCHAR(191) NOT NULL,
    mime_type VARCHAR(100) NOT NULL,
    byte_size INT UNSIGNED NOT NULL,
    file_data MEDIUMBLOB NOT NULL,
    uploaded_by VARCHAR(191) NOT NULL,
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (id),
    KEY idx_incident_nte_evidence (nte_id, id)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`);

  await pool.query(`CREATE TABLE IF NOT EXISTS incident_explanation_drafts (
    nte_id BIGINT UNSIGNED NOT NULL,
    employee_email VARCHAR(191) NOT NULL,
    explanation MEDIUMTEXT NOT NULL,
    updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    PRIMARY KEY (nte_id)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`);

  await pool.query(`CREATE TABLE IF NOT EXISTS incident_explanation_draft_evidence (
    id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
    nte_id BIGINT UNSIGNED NOT NULL,
    file_name VARCHAR(191) NOT NULL,
    mime_type VARCHAR(100) NOT NULL,
    byte_size INT UNSIGNED NOT NULL,
    file_data MEDIUMBLOB NOT NULL,
    PRIMARY KEY (id),
    KEY idx_incident_explanation_draft_files (nte_id, id)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`);

  await pool.query(`CREATE TABLE IF NOT EXISTS incident_explanations (
    id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
    nte_id BIGINT UNSIGNED NOT NULL,
    submitted_by VARCHAR(191) NOT NULL,
    explanation MEDIUMTEXT NOT NULL,
    source VARCHAR(24) NOT NULL DEFAULT 'HRIS',
    other_channel VARCHAR(191) NULL,
    submitted_at DATETIME NOT NULL,
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (id),
    KEY idx_incident_explanations (nte_id, submitted_at, id)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`);

  await pool.query(`CREATE TABLE IF NOT EXISTS incident_explanation_evidence (
    id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
    explanation_id BIGINT UNSIGNED NOT NULL,
    file_name VARCHAR(191) NOT NULL,
    mime_type VARCHAR(100) NOT NULL,
    byte_size INT UNSIGNED NOT NULL,
    file_data MEDIUMBLOB NOT NULL,
    uploaded_by VARCHAR(191) NOT NULL,
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (id),
    KEY idx_incident_explanation_evidence (explanation_id, id)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`);

  await pool.query(`CREATE TABLE IF NOT EXISTS incident_explanation_addenda (
    id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
    nte_id BIGINT UNSIGNED NOT NULL,
    submitted_by VARCHAR(191) NOT NULL,
    statement MEDIUMTEXT NOT NULL,
    submitted_at DATETIME NOT NULL,
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (id),
    KEY idx_incident_explanation_addenda (nte_id, submitted_at, id)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`);

  await pool.query(`CREATE TABLE IF NOT EXISTS incident_explanation_addendum_evidence (
    id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
    addendum_id BIGINT UNSIGNED NOT NULL,
    file_name VARCHAR(191) NOT NULL,
    mime_type VARCHAR(100) NOT NULL,
    byte_size INT UNSIGNED NOT NULL,
    file_data MEDIUMBLOB NOT NULL,
    uploaded_by VARCHAR(191) NOT NULL,
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (id),
    KEY idx_incident_explanation_addendum_evidence (addendum_id, id)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`);

  await pool.query(`CREATE TABLE IF NOT EXISTS incident_deadline_extensions (
    id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
    nte_id BIGINT UNSIGNED NOT NULL,
    previous_deadline DATE NOT NULL,
    extended_deadline DATE NOT NULL,
    reason TEXT NOT NULL,
    approved_by VARCHAR(191) NOT NULL,
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (id),
    KEY idx_incident_deadline_extensions (nte_id, created_at, id)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`);

  await pool.query(`CREATE TABLE IF NOT EXISTS incident_nte_reminders (
    id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
    nte_id BIGINT UNSIGNED NOT NULL,
    employee_email VARCHAR(191) NOT NULL,
    reminder_date DATE NOT NULL,
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (id),
    UNIQUE KEY uq_incident_nte_daily_reminder (nte_id, employee_email, reminder_date),
    KEY idx_incident_nte_reminder_employee (employee_email, reminder_date)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`);

  // Per-subject records let a single incident case hold separate notices,
  // evaluations, decisions, and finalized history for multiple employees.
  const subjectScopedTables = [
    ['incident_ntes', 'uq_incident_nte_case', 'uq_incident_nte_subject'],
    [
      'incident_evaluations',
      'uq_incident_evaluation_case',
      'uq_incident_evaluation_subject'
    ],
    [
      'incident_decisions',
      'uq_incident_decision_case',
      'uq_incident_decision_subject'
    ],
    [
      'incident_disciplinary_history',
      'uq_incident_disciplinary_case',
      'uq_incident_disciplinary_subject'
    ]
  ];
  for (const [
    table,
    legacyUniqueIndex,
    subjectUniqueIndex
  ] of subjectScopedTables) {
    const [subjectColumn] = await pool.query(
      `SHOW COLUMNS FROM \`${table}\` LIKE 'subject_id'`
    );
    if (!subjectColumn.length) {
      await pool.query(
        `ALTER TABLE \`${table}\` ADD COLUMN subject_id BIGINT UNSIGNED NULL AFTER incident_id`
      );
    }
    await pool.query(
      `UPDATE \`${table}\` scoped
       JOIN incident_case_subjects subject ON subject.incident_id = scoped.incident_id
         AND subject.subject_role = 'REPORTED_EMPLOYEE'
       SET scoped.subject_id = subject.id WHERE scoped.subject_id IS NULL`
    );
    const [legacyIndex] = await pool.query(
      `SHOW INDEX FROM \`${table}\` WHERE Key_name = ?`,
      [legacyUniqueIndex]
    );
    if (legacyIndex.length) {
      await pool.query(
        `ALTER TABLE \`${table}\` DROP INDEX \`${legacyUniqueIndex}\``
      );
    }
    const [subjectIndex] = await pool.query(
      `SHOW INDEX FROM \`${table}\` WHERE Key_name = ?`,
      [subjectUniqueIndex]
    );
    if (!subjectIndex.length) {
      await pool.query(
        `ALTER TABLE \`${table}\` ADD UNIQUE KEY \`${subjectUniqueIndex}\` (incident_id, subject_id)`
      );
    }
  }

  const [reminderIndex] = await pool.query(
    "SHOW INDEX FROM incident_nte_reminders WHERE Key_name = 'uq_incident_nte_daily_reminder'"
  );
  if (
    !reminderIndex.some((column) => column.Column_name === 'employee_email')
  ) {
    await pool.query(
      'ALTER TABLE incident_nte_reminders DROP INDEX uq_incident_nte_daily_reminder, ADD UNIQUE KEY uq_incident_nte_daily_reminder (nte_id, employee_email, reminder_date)'
    );
  }

  await pool.query(`CREATE TABLE IF NOT EXISTS form_serial_sequences (
    template_key VARCHAR(64) NOT NULL,
    serial_year SMALLINT UNSIGNED NOT NULL,
    sequence_value BIGINT UNSIGNED NOT NULL DEFAULT 0,
    PRIMARY KEY (template_key, serial_year)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`);

  await pool.query(`CREATE TABLE IF NOT EXISTS lookup_values (
    list_name VARCHAR(100) NOT NULL,
    \`value\` VARCHAR(191) NOT NULL,
    active TINYINT(1) NOT NULL DEFAULT 1,
    PRIMARY KEY (list_name, \`value\`)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`);

  await pool.query(`CREATE TABLE IF NOT EXISTS audit_logs (
    id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
    event_time TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    user_email VARCHAR(191) NOT NULL,
    action VARCHAR(40) NOT NULL,
    record_id VARCHAR(191) NOT NULL DEFAULT '',
    record_type VARCHAR(16) NOT NULL DEFAULT 'OTHER',
    detail VARCHAR(500) NOT NULL DEFAULT '',
    PRIMARY KEY (id),
    KEY idx_audit_time (event_time),
    KEY idx_audit_user_time (user_email, event_time)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`);
  const [auditTypeColumn] = await pool.query(
    "SHOW COLUMNS FROM audit_logs LIKE 'record_type'"
  );
  if (!auditTypeColumn.length)
    await pool.query(
      "ALTER TABLE audit_logs ADD COLUMN record_type VARCHAR(16) NOT NULL DEFAULT 'OTHER' AFTER record_id"
    );
  const [auditUserTimeIndexes] = await pool.query(
    "SHOW INDEX FROM audit_logs WHERE Key_name = 'idx_audit_user_time'"
  );
  if (!auditUserTimeIndexes.length) {
    await pool.query(
      'ALTER TABLE audit_logs ADD KEY idx_audit_user_time (user_email, event_time)'
    );
  }

  await pool.query(`CREATE TABLE IF NOT EXISTS hr_announcements (
    id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
    title VARCHAR(160) NOT NULL,
    message TEXT NOT NULL,
    created_by VARCHAR(191) NOT NULL,
    global_popup TINYINT(1) NOT NULL DEFAULT 0,
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (id),
    KEY idx_announcement_created (created_at)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`);
  const [globalPopupColumn] = await pool.query(
    "SHOW COLUMNS FROM hr_announcements LIKE 'global_popup'"
  );
  if (!globalPopupColumn.length)
    await pool.query(
      'ALTER TABLE hr_announcements ADD COLUMN global_popup TINYINT(1) NOT NULL DEFAULT 0 AFTER created_by'
    );

  await pool.query(`CREATE TABLE IF NOT EXISTS announcement_views (
    announcement_id BIGINT UNSIGNED NOT NULL,
    user_email VARCHAR(191) NOT NULL,
    viewed_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (announcement_id, user_email),
    KEY idx_announcement_view_user (user_email, viewed_at)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`);

  await pool.query(`CREATE TABLE IF NOT EXISTS changelog_entries (
    id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
    message TEXT NOT NULL,
    created_by VARCHAR(191) NOT NULL,
    audience_roles VARCHAR(64) NOT NULL DEFAULT 'USER,OFFICER,HEAD,HR,ADMIN',
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (id),
    KEY idx_changelog_created (created_at, id)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`);

  const [changelogAudienceColumn] = await pool.query(
    "SHOW COLUMNS FROM changelog_entries LIKE 'audience_roles'"
  );
  if (!changelogAudienceColumn.length)
    await pool.query(
      "ALTER TABLE changelog_entries ADD COLUMN audience_roles VARCHAR(64) NOT NULL DEFAULT 'USER,OFFICER,HEAD,HR,ADMIN' AFTER created_by"
    );

  await pool.query(`CREATE TABLE IF NOT EXISTS changelog_views (
    entry_id BIGINT UNSIGNED NOT NULL,
    user_email VARCHAR(191) NOT NULL,
    viewed_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (entry_id, user_email),
    KEY idx_changelog_view_user (user_email, viewed_at)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`);

  await pool.query(`CREATE TABLE IF NOT EXISTS inbox_views (
    user_email VARCHAR(191) NOT NULL,
    item_type VARCHAR(16) NOT NULL,
    item_id BIGINT UNSIGNED NOT NULL,
    viewed_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (user_email, item_type, item_id),
    KEY idx_inbox_view_user (user_email, viewed_at)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`);

  await pool.query(`CREATE TABLE IF NOT EXISTS incident_code_policies (
    id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
    version VARCHAR(100) NOT NULL,
    effective_date DATE NOT NULL,
    snapshot MEDIUMTEXT NOT NULL,
    approved_by VARCHAR(191) NOT NULL,
    approved_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    pdf_name VARCHAR(191) NULL,
    pdf_data MEDIUMBLOB NULL,
    UNIQUE KEY uq_incident_policy_version (version),
    KEY idx_incident_policy_effective (effective_date, id)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`);
  await pool.query(`CREATE TABLE IF NOT EXISTS incident_code_policy_draft (
    id TINYINT UNSIGNED NOT NULL PRIMARY KEY,
    matrix MEDIUMTEXT NOT NULL,
    updated_by VARCHAR(191) NULL,
    updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`);
  await pool.execute(
    'INSERT IGNORE INTO incident_code_policy_draft (id, matrix) VALUES (1, ?)',
    [
      JSON.stringify(
        require('../services/incident-management/PolicyDefaults').MATRIX
      )
    ]
  );
  await pool.query(`CREATE TABLE IF NOT EXISTS incident_document_policies (
    incident_id BIGINT UNSIGNED NOT NULL,
    document_type VARCHAR(16) NOT NULL,
    policy_id BIGINT UNSIGNED NULL,
    snapshot MEDIUMTEXT NOT NULL,
    captured_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (incident_id, document_type)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`);

  await pool.query(`CREATE TABLE IF NOT EXISTS system_settings (
    setting_key VARCHAR(100) NOT NULL,
    setting_value VARCHAR(255) NOT NULL,
    description VARCHAR(255) NOT NULL DEFAULT '',
    PRIMARY KEY (setting_key)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`);

  await pool.query(`CREATE TABLE IF NOT EXISTS counters (
    counter_name VARCHAR(100) NOT NULL,
    counter_value BIGINT UNSIGNED NOT NULL DEFAULT 0,
    PRIMARY KEY (counter_name)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`);

  await require('./StartupIdentityMigration').ensureStartupIdentityReady(pool);
  await require('./IncidentWorkflowSchema').initializeIncidentWorkflowSchema(
    pool
  );
  await require('./TaskSchema').initializeTaskSchema(pool);
  await require('./EmployeeResponsibilitySchema').initializeEmployeeResponsibilitySchema(
    pool
  );

  const insertLookup =
    'INSERT IGNORE INTO lookup_values (list_name, `value`, active) VALUES (?, ?, 1)';
  for (const [listName, values] of Object.entries(LISTS)) {
    for (const value of values)
      await pool.execute(insertLookup, [listName, value]);
  }
  await pool.query(
    "UPDATE employees SET status = 'Regular' WHERE status = 'Active'"
  );
  await pool.query(
    "UPDATE lookup_values SET active = 0 WHERE list_name = 'Employment_Status_List' AND value = 'Active'"
  );
  await pool.query(
    "UPDATE lookup_values SET active = 1 WHERE list_name = 'Employment_Status_List' AND value = 'Regular'"
  );
  await pool.execute(
    'INSERT IGNORE INTO system_settings (setting_key, setting_value, description) VALUES (?, ?, ?)',
    [
      'INCIDENT_NTE_REMINDER_DAYS',
      '2',
      'Working days before the explanation deadline to send an inbox reminder (0-30)'
    ]
  );
  await pool.execute(
    'INSERT IGNORE INTO system_settings (setting_key, setting_value, description) VALUES (?, ?, ?)',
    [
      'leave_accounting_cutover_date',
      manilaDate(),
      'First day of the rank-based leave accounting rules'
    ]
  );
  await pool.execute(
    'INSERT IGNORE INTO counters (counter_name, counter_value) VALUES (?, ?)',
    ['HRIS_EMP_COUNTER', 0]
  );
  const connection = await pool.getConnection();
  try {
    await syncCounter(connection);
  } finally {
    connection.release();
  }
}

async function getLists() {
  const [rows] = await pool.query(
    'SELECT list_name, `value` FROM lookup_values WHERE active = 1 ORDER BY `value`'
  );
  const result = Object.fromEntries(
    Object.keys(LISTS).map((name) => [name, []])
  );
  rows.forEach((row) => {
    if (Object.prototype.hasOwnProperty.call(result, row.list_name))
      result[row.list_name].push(row.value);
  });
  return result;
}

async function nextSequence(connection) {
  const [rows] = await connection.execute(
    'SELECT counter_value FROM counters WHERE counter_name = ? FOR UPDATE',
    ['HRIS_EMP_COUNTER']
  );
  if (!rows.length) throw new Error('Employee counter is not initialized.');
  const next = Number(rows[0].counter_value) + 1;
  await connection.execute(
    'UPDATE counters SET counter_value = ? WHERE counter_name = ?',
    [next, 'HRIS_EMP_COUNTER']
  );
  return next;
}

async function syncCounter(connection) {
  const [rows] = await connection.execute(
    'SELECT COALESCE(MAX(seq_no), 0) AS last_value FROM employees'
  );
  await connection.execute(
    'UPDATE counters SET counter_value = GREATEST(counter_value, ?) WHERE counter_name = ?',
    [Number(rows[0].last_value), 'HRIS_EMP_COUNTER']
  );
}

module.exports = {
  pool,
  initializeDatabase,
  getLists,
  nextSequence,
  syncCounter,
  quote,
  migrateAccountRoles,
  assertAccountLoginSchemaReady
};
