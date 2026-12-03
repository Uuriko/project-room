const files = [
  ["review.js", "text/javascript"],
  ["review.css", "text/css"],
  ["jsx-runtime.js", "text/javascript"],
  ["ReviewFilePicker.js", "text/javascript"],
  ["DEPENDENCY-LICENSES.md", "text/plain"],
];

export const roomCodeReviewAssets = new Map(files.map(([file, type]) => [
  `/room-code-review/${file}`, [`web/room-code-review/${file}`, type],
]));
