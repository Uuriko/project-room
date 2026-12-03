const files = [
  ["", "preview.html", "text/html"],
  ["preview.css", "preview.css", "text/css"],
  ["preview.js", "preview.js", "text/javascript"],
  ["AuthenticatedComposer.js", "AuthenticatedComposer.js", "text/javascript"],
  ["AuthenticatedRequest.js", "AuthenticatedRequest.js", "text/javascript"],
  ["SubmittedCodeDiff.js", "SubmittedCodeDiff.js", "text/javascript"],
  ["ReviewFilePicker.js", "ReviewFilePicker.js", "text/javascript"],
  ["DEPENDENCY-LICENSES.md", "DEPENDENCY-LICENSES.md", "text/plain"],
];

export const requestPreviewAssets = new Map(files.map(([suffix, file, type]) => [
  `/request-preview/${suffix}`, [`web/request-preview/${file}`, type],
]));

export const requestPreviewRedirects = new Map([["/request-preview", "/request-preview/"]]);
