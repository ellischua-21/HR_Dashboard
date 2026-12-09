const loaderScript = document.currentScript;
const assetVersion = new URL(loaderScript.src).searchParams.get('v') || 'dev';
const appBaseUrl = new URL('../', loaderScript.src);
for (const [id, path] of [
  ['app-styles', 'css/Styles.css'],
  ['app-theme', 'css/Theme.css']
]) {
  const stylesheet = document.getElementById(id);
  if (stylesheet)
    stylesheet.href = new URL(
      `${path}?v=${encodeURIComponent(assetVersion)}`,
      appBaseUrl
    );
}

(async function loadDashboard() {
  let finishLoading = () => {};
  let resource = 'the dashboard';
  try {
    resource = 'Feedback.js';
    if (
      typeof window.AppFeedback?.show !== 'function' ||
      typeof window.AppErrors?.show !== 'function'
    )
      throw new Error('Startup feedback is unavailable.');
    resource = 'Loading.js';
    if (typeof window.AppLoading?.begin !== 'function')
      throw new Error('Startup loading indicator is unavailable.');
    finishLoading = AppLoading.begin();
    const fragments = [
      ['dashboard-fragment', 'views/Dashboard.html'],
      ['employees-fragment', 'views/Employees.html'],
      ['attendance-fragment', 'views/Attendance.html'],
      ['leave-allowance-fragment', 'views/LeaveAllowance.html'],
      ['assets-fragment', 'views/Assets.html'],
      ['employee-dashboard-fragment', 'views/EmployeeDashboard.html'],
      ['reports-fragment', 'views/Reports.html'],
      ['hr-performance-fragment', 'views/HrPerformance.html'],
      ['accounts-fragment', 'views/Accounts.html'],
      ['account-settings-fragment', 'views/AccountSettings.html'],
      ['user-dashboard-fragment', 'views/UserDashboard.html'],
      ['changelog-fragment', 'views/Changelog.html'],
      [
        'incident-management-fragment',
        'views/incident-management/IncidentManagement.html'
      ]
    ];
    for (const [target, path] of fragments) {
      resource = path.split('/').pop();
      const url = new URL(
        `${path}?v=${encodeURIComponent(assetVersion)}`,
        appBaseUrl
      );
      const response = await fetch(url);
      if (!response.ok)
        throw new Error(`Could not load ${path} (${response.status}).`);
      document.getElementById(target).innerHTML = await response.text();
    }
    for (const path of [
      '../shared/FormTemplates.js',
      '../shared/FormValidation.js',
      '../shared/FormStatus.js',
      '../shared/DateUtils.js',
      '../shared/WorkTime.js',
      '../shared/IncidentWorkflow.js',
      'js/DateTimeInputs.js',
      'js/incident-management/Navigation.js',
      'js/SignaturePad.js',
      'js/SavedSignature.js',
      'js/UI.js',
      'js/RequiredFields.js',
      'js/AppConfirm.js',
      'js/OutsideDismiss.js',
      'js/EmployeeSearch.js',
      'js/Main.js',
      'js/TaskUI.js',
      'js/HrPerformance.js',
      'js/Employees.js',
      'js/AttendanceUI.js',
      'js/Attendance.js',
      'js/LeaveAllowance.js',
      'js/EmployeeDashboard.js',
      'js/Reports.js',
      'js/Changelog.js',
      'js/Accounts.js',
      'js/incident-management/Assignments.js',
      'js/UserDashboard.js',
      'js/Assets.js',
      'js/AccountSettings.js',
      'js/incident-management/Documents.js',
      'js/incident-management/Evaluation.js',
      'js/incident-management/Notice.js',
      'js/incident-management/IncidentManagement.js',
      'js/incident-management/Investigation.js',
      'js/incident-management/Progress.js',
      'js/incident-management/Timeline.js',
      'js/incident-management/Workflow.js',
      'js/incident-management/Track.js',
      'js/incident-management/Review.js',
      'js/incident-management/History.js',
      'js/incident-management/CodeOfConduct.js'
    ]) {
      resource = path.split('/').pop();
      await new Promise((resolve, reject) => {
        const script = document.createElement('script');
        script.src = new URL(
          `${path}?v=${encodeURIComponent(assetVersion)}`,
          appBaseUrl
        );
        // A downloaded script may still fail while being evaluated.
        const executionError = (event) => {
          if (event.filename === script.src) {
            window.removeEventListener('error', executionError);
            reject(new Error(`Could not initialize ${path}.`));
          }
        };
        window.addEventListener('error', executionError);
        script.onload = () => {
          window.removeEventListener('error', executionError);
          resolve();
        };
        script.onerror = () => {
          window.removeEventListener('error', executionError);
          reject(new Error(`Could not load ${path}.`));
        };
        document.body.appendChild(script);
      });
    }
    resource = 'the dashboard';
    await window.initializeDashboard();
  } catch (error) {
    console.error('Dashboard startup failed:', resource, error);
    const app = document.getElementById('app');
    app.hidden = true;
    app.inert = true;
    document.getElementById('bootstrap-screen')?.remove();
    document.getElementById('login-screen')?.remove();
    document.getElementById('startup-error-message').textContent =
      `Could not load ${resource}. Reload the page to try again.`;
    document.getElementById('startup-error').hidden = false;
    document.getElementById('startup-reload').focus();
  } finally {
    finishLoading();
  }
})();
