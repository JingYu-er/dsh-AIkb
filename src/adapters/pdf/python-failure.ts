/**
 * Turn a bare Python failure into one the user can act on.
 *
 * PyMuPDF ships native wheels; on Windows a missing Visual C++ runtime surfaces as
 * "DLL load failed" and otherwise looks like an unexplained import error.
 */
export function explainPythonFailure(message: string): string {
  if (/DLL load failed/i.test(message)) {
    return message + ' — on Windows, PyMuPDF needs the Microsoft Visual C++ 2015-2022 Redistributable (x64); install it from https://aka.ms/vs/17/release/vc_redist.x64.exe and retry.';
  }
  return message;
}
