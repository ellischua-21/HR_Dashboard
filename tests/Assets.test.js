const test = require('node:test');
const assert = require('node:assert/strict');
const Assets = require('../server/services/AssetService');

test('approved asset projection sums current quantities and retains returned and archived history', () => {
  const employees = [
    {
      record_id: 'EMP-000001',
      seq_no: 1,
      name: 'A Employee',
      emp_no: '00123456',
      personal_email: 'a@example.invalid',
      record_status: 'Active'
    },
    {
      record_id: 'EMP-000002',
      seq_no: 2,
      name: 'B Employee',
      emp_no: '00987654',
      personal_email: 'b@example.invalid',
      record_status: 'Archived'
    },
    {
      record_id: 'EMP-000003',
      seq_no: 3,
      name: 'Duplicate One',
      personal_email: 'duplicate@example.invalid',
      record_status: 'Active'
    },
    {
      record_id: 'EMP-000004',
      seq_no: 4,
      name: 'Duplicate Two',
      personal_email: 'duplicate@example.invalid',
      record_status: 'Archived'
    }
  ];
  const forms = [
    {
      id: 1,
      user_email: 'old-a@example.invalid',
      control_no: 'NAC-2026-000001',
      form_data: {
        _assetEmployeeId: 'EMP-000001',
        propertyRecords: [
          { particulars: 'Laptop', quantity: 1, tagNumber: '0000001' },
          { particulars: 'Chairs', quantity: 3, tagNumber: '0000002' },
          {
            particulars: 'Returned monitor',
            quantity: 2,
            tagNumber: '0000003',
            dateReturned: '2026-11-01'
          }
        ]
      }
    },
    {
      id: 2,
      user_email: 'a@example.invalid',
      control_no: 'NAC-2026-000002',
      form_data: {
        _assetEmployeeId: 'EMP-000001',
        propertyRecords: [
          { particulars: 'Supplies', quantity: 2, tagNumber: '' }
        ]
      }
    },
    {
      id: 3,
      user_email: 'b@example.invalid',
      control_no: 'NAC-2026-000003',
      form_data: {
        _assetEmployeeId: 'EMP-000002',
        propertyRecords: [
          {
            particulars: 'Returned chair',
            quantity: 4,
            tagNumber: 'RETURNED',
            dateReturned: '2026-12-01'
          }
        ]
      }
    },
    {
      id: 4,
      user_email: 'a@example.invalid',
      control_no: 'NAC-2026-000004',
      form_data: { particulars: 'Legacy item', quantity: '1', tagNumber: 'L-1' }
    },
    {
      id: 5,
      user_email: 'duplicate@example.invalid',
      control_no: 'NAC-2026-000005',
      form_data: {
        propertyRecords: [{ particulars: 'Unresolved', quantity: 8 }]
      }
    },
    {
      id: 6,
      user_email: 'a@example.invalid',
      control_no: 'NAC-2026-000006',
      form_data: {
        _assetEmployeeId: 'EMP-000001',
        propertyRecords: [
          {
            particulars: 'Malformed quantity',
            quantity: 'invalid',
            tagNumber: 'X'
          }
        ]
      }
    }
  ];

  const [active, archived] = Assets.projectAssets(employees, forms);
  assert.equal(active.employee.employeeId, '00123456');
  assert.equal(active.currentCount, 7);
  assert.equal(active.currentAssets.length, 5);
  assert.equal(active.returnedAssets.length, 1);
  assert.equal(active.returnedAssets[0].controlNo, 'NAC-2026-000001');
  assert.equal(
    active.currentAssets.find(
      (item) => item.particulars === 'Malformed quantity'
    ).quantity,
    null
  );
  assert.equal(archived.employee.archived, true);
  assert.equal(archived.currentCount, 0);
  assert.equal(archived.returnedAssets.length, 1);
  assert.equal(Assets.projectAssets(employees, forms).length, 2);
});

test('Tag # checks block current holdings case-insensitively but allow returned-only tags and blanks', async () => {
  const connection = {
    execute: async (sql) => {
      assert.match(sql, /status = 'APPROVED'/);
      return [
        [
          {
            id: 1,
            property_records: [
              { tagNumber: '  AbC-001  ', dateReturned: '' },
              { tagNumber: 'RETURN-1', dateReturned: '2026-11-01' }
            ]
          }
        ]
      ];
    }
  };
  await assert.rejects(
    Assets.assertAccountabilityTagsAvailable(connection, [
      { tagNumber: 'abc-001' }
    ]),
    { status: 409 }
  );
  await Assets.assertAccountabilityTagsAvailable(connection, [
    { tagNumber: 'return-1' },
    { tagNumber: '' },
    { tagNumber: '' }
  ]);
  await assert.rejects(
    Assets.assertAccountabilityTagsAvailable(connection, [
      { tagNumber: 'New' },
      { tagNumber: ' new ' }
    ]),
    { status: 409 }
  );
});

test('asset tag lock is database-scoped and released on the same connection', async () => {
  const calls = [];
  const connection = {
    execute: async (sql) => {
      calls.push(sql);
      return [[{ acquired: 1, released: 1 }]];
    },
    destroy() {
      assert.fail('A valid lock should keep its connection.');
    }
  };
  const release = await Assets.acquireAssetTagLock(connection);
  await release();
  assert.match(calls[0], /GET_LOCK\(CONCAT\('hris:asset-tags:'/);
  assert.match(calls[1], /RELEASE_LOCK\(CONCAT\('hris:asset-tags:'/);
});

test('asset tag lock timeout returns an actionable conflict without writing', async () => {
  const connection = {
    execute: async () => [[{ acquired: 0 }]],
    destroy() {
      assert.fail('A timed-out lock does not have uncertain ownership.');
    }
  };
  await assert.rejects(Assets.acquireAssetTagLock(connection), {
    status: 409,
    message: 'Company asset tags are being checked. Please try again.'
  });
});
