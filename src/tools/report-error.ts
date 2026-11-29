/** Shared failure rendering for tools whose report carries an optional error. */

export interface ReportFailure {
  readonly code: string;
  readonly message: string;
}

export function renderFailure(
  label: string,
  vaultRoot: string,
  error: ReportFailure,
  previewCall?: string,
): string {
  const lines = [
    label + ' failed [' + error.code + ']: ' + error.message,
    '  vault: ' + vaultRoot,
  ];
  if (error.code === 'kb.writes-disabled') {
    lines.push('  hint: enable writes in the KB settings page, or call '
      + (previewCall ?? 'the same tool without write:true') + ' for a preview.');
  }
  return lines.join(String.fromCharCode(10));
}
