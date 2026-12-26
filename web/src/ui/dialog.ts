/** For the `ref` of a <dialog>: opens it as a window over the page as soon as it is there. */
export const openDialog = (dialog: HTMLDialogElement | null) => {
  if (dialog && !dialog.open) dialog.showModal();
};
