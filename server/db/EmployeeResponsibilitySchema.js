async function initializeEmployeeResponsibilitySchema(pool) {
  await pool.query(`CREATE TABLE IF NOT EXISTS employee_responsibility_queue (
    id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
    duty_key VARCHAR(191) NOT NULL,
    active_key VARCHAR(191) NULL,
    source_employee_id VARCHAR(191) NULL,
    source_email VARCHAR(191) NOT NULL,
    duty_kind VARCHAR(40) NOT NULL,
    resource_type VARCHAR(32) NOT NULL,
    resource_id VARCHAR(191) NOT NULL,
    slot VARCHAR(40) NOT NULL,
    detail VARCHAR(255) NOT NULL DEFAULT '',
    state VARCHAR(12) NOT NULL DEFAULT 'OPEN',
    replacement_email VARCHAR(191) NULL,
    revision INT UNSIGNED NOT NULL DEFAULT 1,
    created_by VARCHAR(191) NOT NULL,
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    resolved_by VARCHAR(191) NULL,
    resolved_at TIMESTAMP NULL,
    PRIMARY KEY (id),
    UNIQUE KEY uq_responsibility_active (active_key),
    KEY idx_responsibility_source (source_employee_id(128), state),
    KEY idx_responsibility_email (source_email(128), state),
    KEY idx_responsibility_queue (state, duty_kind, id)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`);
}

module.exports = { initializeEmployeeResponsibilitySchema };
