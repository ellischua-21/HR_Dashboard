function bindPasswordChange(formId) {
  const form = $(formId);
  form.onsubmit = async (event) => {
    event.preventDefault();
    const submit = form.querySelector('button[type="submit"]');
    const values = new FormData(form);
    const currentPassword = values.get('currentPassword');
    const newPassword = values.get('newPassword');

    if (newPassword !== values.get('confirmPassword')) {
      AppErrors.show('The new passwords do not match.');
      return;
    }
    if (currentPassword === newPassword) {
      AppErrors.show(
        'Choose a new password different from your current password.'
      );
      return;
    }

    submit.disabled = true;
    try {
      await api('changeMyPassword', currentPassword, newPassword);
      form.reset();
      AppFeedback.success('Password changed successfully.');
    } catch (error) {
      AppErrors.show(error.message || String(error));
    } finally {
      submit.disabled = false;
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

function updateSavedSignatureControls() {
  $('my-saved-signature-delete').hidden = !hasSavedSignature;
}

VIEWS['my-signature'] = () => {
  const owner = session.email;
  hasSavedSignature = false;
  updateSavedSignatureControls();
  savedSignaturePad.clear();
  fillSavedSignature(savedSignaturePad, savedSignatureCanvas, {
    onLoaded: (exists) => {
      if (owner !== session?.email || $('view-my-signature').hidden) return;
      hasSavedSignature = exists;
      updateSavedSignatureControls();
    },
    onError: (error) => {
      if (owner === session?.email && !$('view-my-signature').hidden)
        AppErrors.show(error.message || 'Could not load your saved signature.');
    }
  });
};

$('my-saved-signature-save').onclick = async (event) => {
  const button = event.currentTarget;
  if (!savedSignaturePad.hasSignature()) {
    AppErrors.show('Add a signature before saving.');
    return;
  }
  if (
    hasSavedSignature &&
    !(await window.appConfirm('Replace your saved signature?', {
      title: 'Replace saved signature',
      confirmText: 'Replace'
    }))
  )
    return;
  button.disabled = true;
  try {
    await api('saveMySavedSignature', savedSignaturePad.toDataURL());
    hasSavedSignature = true;
    updateSavedSignatureControls();
    AppFeedback.success('Signature saved.');
  } catch (error) {
    AppErrors.show(error.message || String(error));
  } finally {
    button.disabled = false;
  }
};

$('my-saved-signature-delete').onclick = async (event) => {
  if (
    !(await window.appConfirm('Delete your saved signature?', {
      title: 'Delete saved signature',
      confirmText: 'Delete',
      danger: true
    }))
  )
    return;
  const button = event.currentTarget;
  button.disabled = true;
  try {
    await api('deleteMySavedSignature');
    savedSignaturePad.clear();
    hasSavedSignature = false;
    updateSavedSignatureControls();
    AppFeedback.success('Saved signature deleted.');
  } catch (error) {
    AppErrors.show(error.message || String(error));
  } finally {
    button.disabled = false;
  }
};
