export function draftState(item, draft) {
  const changed = draft && (draft.brief !== item.brief || draft.criteria !== item.criteria);
  const { brief, criteria, version } = changed ? draft : item;
  return { brief, criteria, version, conflict: version !== item.version || (!!changed && !item.editable) };
}

// A recurring finding reuses the card, never the prior candidate's evidence.
export function validationNote(item, draft) {
  return item.status === 'branch-ready' && item.runId && item.runId === draft?.runId &&
    item.receipt?.commit && item.receipt.commit === draft.commit ? draft.note : '';
}
