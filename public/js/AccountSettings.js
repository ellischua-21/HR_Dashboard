function bindPasswordChange(formId) {
  const form = $(formId);
  form.onsubmit = async (event) => {
    event.preventDefault();
    const submit = form.querySelector('button[type="submit"]');
    if (submit.disabled) return;
    const fields = form.querySelectorAll('input');
    const values = new FormData(form);
    const currentPassword = values.get('currentPassword');
    const newPassword = values.get('newPassword');

    if (newPassword !== values.get('confirmPassword')) {
      AppErrors.show('The new passwords do not match.');
      form.elements.confirmPassword.focus();
      return;
    }
    if (currentPassword === newPassword) {
      AppErrors.show(
        'Choose a new password different from your current password.'
      );
      form.elements.newPassword.focus();
      return;
    }

    submit.disabled = true;
    fields.forEach((field) => {
      field.readOnly = true;
    });
    form.setAttribute('aria-busy', 'true');
    try {
      await api('changeMyPassword', currentPassword, newPassword);
      form.reset();
      AppFeedback.success('Password changed successfully.');
    } catch (error) {
      AppErrors.show(error.message || String(error));
    } finally {
      submit.disabled = false;
      fields.forEach((field) => {
        field.readOnly = false;
      });
      form.setAttribute('aria-busy', 'false');
    }
  };
}

VIEWS['account-settings'] = () => {};
bindPasswordChange('account-password-form');

const savedSignatureCanvas = $('my-saved-signature-pad');
const savedSignaturePad = window.createSignaturePad(
  savedSignatureCanvas,
  $('my-saved-signature-clear')
);
let hasSavedSignature = false;
let savedSignatureLoading = false;
let savedSignatureLoadFailed = false;
let savedSignatureBusy = false;
let savedSignatureOperationOwner = '';

function updateSavedSignatureControls() {
  $('my-saved-signature-delete').hidden = !hasSavedSignature;
  $('my-saved-signature-save').disabled =
    savedSignatureLoading || savedSignatureBusy;
  $('my-saved-signature-delete').disabled =
    savedSignatureLoading || savedSignatureBusy;
  $('my-saved-signature-clear').disabled = savedSignatureBusy;
  savedSignatureCanvas.style.pointerEvents = savedSignatureBusy ? 'none' : '';
  savedSignatureCanvas.setAttribute(
    'aria-disabled',
    String(savedSignatureBusy)
  );
  $('view-my-signature').setAttribute(
    'aria-busy',
    String(savedSignatureLoading || savedSignatureBusy)
  );
}

VIEWS['my-signature'] = () => {
  const owner = session.email;
  if (savedSignatureBusy && savedSignatureOperationOwner === owner) return;
  hasSavedSignature = false;
  savedSignatureLoading = true;
  savedSignatureLoadFailed = false;
  updateSavedSignatureControls();
  savedSignaturePad.clear();
  fillSavedSignature(savedSignaturePad, savedSignatureCanvas, {
    onLoaded: (exists) => {
      if (owner !== session?.email || $('view-my-signature').hidden) return;
      hasSavedSignature = exists;
      savedSignatureLoading = false;
      updateSavedSignatureControls();
    },
    onError: (error) => {
      if (owner !== session?.email || $('view-my-signature').hidden) return;
      savedSignatureLoading = false;
      savedSignatureLoadFailed = true;
      updateSavedSignatureControls();
      AppErrors.show(error.message || 'Could not load your saved signature.');
    }
  });
};

$('my-saved-signature-save').onclick = async () => {
  if (savedSignatureLoading || savedSignatureBusy) return;
  if (!savedSignaturePad.hasSignature()) {
    AppErrors.show('Add a signature before saving.');
    return;
  }
  const owner = session.email;
  savedSignatureBusy = true;
  savedSignatureOperationOwner = owner;
  updateSavedSignatureControls();
  try {
    if (
      (hasSavedSignature || savedSignatureLoadFailed) &&
      !(await window.appConfirm(
        savedSignatureLoadFailed
          ? 'Save this signature, replacing any signature already saved to your account?'
          : 'Replace your saved signature?',
        {
          title: savedSignatureLoadFailed
            ? 'Save signature'
            : 'Replace saved signature',
          confirmText: 'Save'
        }
      ))
    )
      return;
    if (owner !== session?.email) return;
    await api('saveMySavedSignature', savedSignaturePad.toDataURL());
    if (owner !== session?.email) return;
    hasSavedSignature = true;
    savedSignatureLoadFailed = false;
    updateSavedSignatureControls();
    AppFeedback.success('Signature saved.');
  } catch (error) {
    if (owner === session?.email)
      AppErrors.show(error.message || String(error));
  } finally {
    savedSignatureBusy = false;
    savedSignatureOperationOwner = '';
    updateSavedSignatureControls();
  }
};

$('my-saved-signature-delete').onclick = async () => {
  if (savedSignatureLoading || savedSignatureBusy || !hasSavedSignature) return;
  const owner = session.email;
  savedSignatureBusy = true;
  savedSignatureOperationOwner = owner;
  updateSavedSignatureControls();
  try {
    if (
      !(await window.appConfirm('Delete your saved signature?', {
        title: 'Delete saved signature',
        confirmText: 'Delete',
        danger: true
      }))
    )
      return;
    if (owner !== session?.email) return;
    await api('deleteMySavedSignature');
    if (owner !== session?.email) return;
    savedSignaturePad.clear();
    hasSavedSignature = false;
    savedSignatureLoadFailed = false;
    updateSavedSignatureControls();
    AppFeedback.success('Saved signature deleted.');
  } catch (error) {
    if (owner === session?.email)
      AppErrors.show(error.message || String(error));
  } finally {
    savedSignatureBusy = false;
    savedSignatureOperationOwner = '';
    updateSavedSignatureControls();
  }
};
